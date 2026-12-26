"""Acting answers first and marks afterwards, and nothing is lost in between.

The marks used to be computed in the response that ends the hand, which made
their cost a wait before the first bot moved. Now the hand is written down in
that request, unmarked, and marked by a thread. What can go wrong with that is
what these are: a hand dealt on top of an unfinished marking, a worker that dies
holding one, a decision counted before it has a verdict.
"""

import os
import tempfile
import threading
import time
from datetime import datetime, timedelta

import pytest

os.environ.setdefault("DATABASE_URL",
                      "sqlite:///" + tempfile.mkdtemp() + "/review-api.db")

import app as gto_app                                          # noqa: E402
import native                                                  # noqa: E402
import price                                                   # noqa: E402
from models import GtoDecision, GtoReview, db                  # noqa: E402


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("GTO_REVIEW_INLINE", "1")
    # The solving slot is one per machine, and another run of these tests has it.
    monkeypatch.setattr(native, "LOCK", str(tmp_path / "gtoprice.lock"))
    quick = price.price_hand
    monkeypatch.setattr(price, "price_hand",
                        lambda t, **kw: quick(t, **{"boards": 30, "walk": 0.02, **kw}))
    monkeypatch.setattr(native, "SOLVE_SECONDS", 0.0)
    return gto_app.app.test_client()


def play_one(client):
    """Check and call hands down until one ends with a review to wait for."""
    for _ in range(80):
        r = client.post("/api/hand")
        if r.status_code == 409:
            client.post("/api/rebuy", json={})
            continue
        state = r.get_json()["state"]
        for _ in range(40):
            legal = {a["action"] for a in state.get("legal") or []}
            if not legal:
                break
            pick = "check" if "check" in legal else "call" if "call" in legal else "fold"
            r = client.post("/api/act", json={"action": pick})
            assert r.status_code == 200, r.get_json()
            data = r.get_json()
            state = data["state"]
            if data.get("review_token"):
                return data
    pytest.fail("no hand asked the hero anything in 80 deals")


def test_the_answer_carries_the_events_and_not_the_marks(client, monkeypatch):
    monkeypatch.setattr(gto_app, "start_review", lambda: None)
    data = play_one(client)
    assert "review" not in data
    got = client.get("/api/review/" + data["review_token"]).get_json()
    assert got["status"] == "pending" and got["marks"] == []
    with gto_app.app.app_context():
        job = GtoReview.query.filter_by(token=data["review_token"]).one()
        rows = GtoDecision.query.filter_by(hand_id=job.hand_id).all()
        assert rows and {r.verdict for r in rows} == {"pending"}


def test_unmarked_decisions_are_in_no_statistic(client, monkeypatch):
    monkeypatch.setattr(gto_app, "start_review", lambda: None)
    play_one(client)
    s = client.get("/api/state").get_json()["session"]
    assert s["hands"] >= 1 and s["decisions"] == 0


def test_the_marks_arrive_and_are_what_the_rows_say(client):
    data = play_one(client)
    got = client.get("/api/review/" + data["review_token"]).get_json()
    assert got["status"] == "done" and got["marks"]
    assert got["session"]["decisions"] >= len(got["marks"])
    with gto_app.app.app_context():
        for m in got["marks"]:
            row = db.session.get(GtoDecision, m["decision_id"])
            assert (row.verdict, row.headline) == (m["verdict"], m["headline"])
            assert row.verdict != "pending"
            if native.available():
                assert m["ev_bb"] is not None


def queue_up(client, monkeypatch, n=1):
    """``n`` finished hands that nothing has started on, oldest first."""
    with monkeypatch.context() as m:
        m.setattr(gto_app, "start_review", lambda: None)
        return [play_one(client)["review_token"] for _ in range(n)]


@pytest.fixture
def empty_queue(client):
    with gto_app.app.app_context():
        GtoReview.query.delete()
        db.session.commit()
    gto_app._served.clear()


def look(token):
    """The row as it is on disk now, detached."""
    with gto_app.app.app_context():
        row = GtoReview.query.filter_by(token=token).one()
        db.session.expunge(row)
        return row


def change(token, **values):
    with gto_app.app.app_context():
        GtoReview.query.filter_by(token=token).update(values)
        db.session.commit()


LONG_AGO = datetime(2026, 1, 1)


def test_dealing_quickly_loses_nothing(client, monkeypatch, empty_queue):
    tokens = queue_up(client, monkeypatch, 3)
    gto_app.start_review()
    for t in tokens:
        got = client.get("/api/review/" + t).get_json()
        assert got["status"] == "done" and got["marks"]


def test_a_hand_waiting_its_turn_is_never_taken_for_abandoned(client, monkeypatch,
                                                              empty_queue):
    """However long the queue. It used to be started again every ninety seconds,
    which is how a queue that was behind got further behind."""
    token, = queue_up(client, monkeypatch)
    change(token, touched_at=LONG_AGO)
    job = gto_app._claim("pending")
    assert job is not None and look(token).tries == 1
    assert gto_app._claim("pending") is None, "two threads had the same hand"


def test_a_worker_killed_halfway_is_replaced_and_not_before_time(client, monkeypatch,
                                                                 empty_queue):
    token, = queue_up(client, monkeypatch)
    assert gto_app._claim("pending") is not None        # and then it is killed
    gto_app.start_review()
    assert look(token).status == "pending", "taken from a thread that was alive"
    change(token, touched_at=datetime.utcnow() - gto_app.REVIEW_STALE
           - timedelta(seconds=1))
    assert client.get("/api/review/" + token).get_json()["status"] == "done"
    with gto_app.app.app_context():
        assert all(r.verdict != "pending" for r in
                   GtoDecision.query.filter_by(hand_id=look(token).hand_id))


def test_a_late_duplicate_cannot_undo_what_replaced_it(client, monkeypatch,
                                                       empty_queue):
    """Done stays done, and the marks stay whoever finished it's."""
    token, = queue_up(client, monkeypatch)
    slow = gto_app._claim("pending")
    change(token, touched_at=LONG_AGO)
    gto_app.start_review()
    before = look(token)
    assert before.status == "done" and before.marks
    monkeypatch.setattr(price, "solvable", lambda t, hand: True)
    with pytest.raises(gto_app._Lost):
        gto_app._price_job(slow)
    with pytest.raises(gto_app._Lost):
        gto_app._touch(slow)
    after = look(token)
    assert (after.status, after.marks_json) == ("done", before.marks_json)


def test_one_hand_goes_to_one_thread(client, monkeypatch, empty_queue):
    tokens = queue_up(client, monkeypatch, 4)
    got, together = [], threading.Barrier(8)

    def take():
        together.wait()
        for _ in range(3):
            got.append(gto_app._claim("pending"))
    threads = [threading.Thread(target=take) for _ in range(8)]
    [x.start() for x in threads]
    [x.join() for x in threads]
    ids = [j.id for j in got if j]
    assert len(ids) == len(set(ids)) == len(tokens)


def test_a_marking_that_keeps_failing_is_given_up_on(client, monkeypatch, empty_queue):
    token, = queue_up(client, monkeypatch)
    went = []

    def broken(t, **kw):
        went.append(1)
        raise RuntimeError("no")
    monkeypatch.setattr(price, "price_hand", broken)
    gto_app.start_review()
    assert look(token).status == "done" and len(went) == gto_app.REVIEW_TRIES


def test_nothing_is_held_while_a_hand_is_worked_out(client, monkeypatch, empty_queue):
    """A thread per hand, each with a connection, took all fifteen the pool has
    and every request behind them stood still. One thread now, and none."""
    tokens = queue_up(client, monkeypatch, 6)
    monkeypatch.delenv("GTO_REVIEW_INLINE")
    with gto_app.app.app_context():
        pool = db.engine.pool
    held, threads, real = [], set(), price.price_hand

    def watched(t, **kw):
        held.append(pool.checkedout())
        threads.update(x.name for x in threading.enumerate())
        return real(t, **kw)
    monkeypatch.setattr(price, "price_hand", watched)
    for _ in range(3):
        gto_app.start_review()
    until = time.monotonic() + 60
    # Looking at a row takes a connection too, so not until all six were counted.
    while ((len(held) < len(tokens) or any(look(t).status != "done" for t in tokens))
           and time.monotonic() < until):
        time.sleep(0.05)
    assert all(look(t).status == "done" for t in tokens)
    assert held and max(held) == 0
    assert "review" not in threads
    assert sum(x.name == "marker" for x in threading.enumerate()) == 1
    marker, gto_app._marker = gto_app._marker, None
    gto_app._wake.set()
    marker.join(10)
    assert not marker.is_alive()


def test_one_fast_player_does_not_hold_everybody_up(client, monkeypatch, empty_queue):
    fast = queue_up(client, monkeypatch, 5)
    other = queue_up(gto_app.app.test_client(), monkeypatch, 1)[0]
    order = [gto_app._claim("pending").id for _ in range(3)]
    assert look(fast[0]).id == order[0] and look(other).id == order[1]
    assert look(fast[1]).id == order[2], "his own hands go in the order he played them"


def test_solving_gets_a_turn_while_hands_are_still_coming(
        client, monkeypatch, empty_queue):
    queue_up(client, monkeypatch, 2)
    did = []
    monkeypatch.setattr(price, "solvable", lambda t, hand: True)
    monkeypatch.setattr(price, "solve_hand", lambda t, hand, **kw: did.append("solve"))
    monkeypatch.setattr(gto_app, "PRICES_PER_SOLVE", 1)
    monkeypatch.setattr(gto_app, "_priced_since", 0)
    real = gto_app._price_job
    monkeypatch.setattr(gto_app, "_price_job", lambda job: (did.append("price"), real(job)))
    gto_app.start_review()
    assert did == ["price", "solve", "price", "solve"]


def test_everything_is_priced_before_anything_is_solved(client, monkeypatch, empty_queue):
    monkeypatch.setattr(gto_app, "_priced_since", 0)
    queue_up(client, monkeypatch, 3)
    did = []
    monkeypatch.setattr(price, "solvable", lambda t, hand: True)
    monkeypatch.setattr(price, "solve_hand", lambda t, hand, **kw: did.append("solve"))
    real = gto_app._price_job
    monkeypatch.setattr(gto_app, "_price_job", lambda job: (did.append("price"), real(job)))
    gto_app.start_review()
    assert did == ["price"] * 3 + ["solve"] * 3


def test_a_player_who_has_moved_on_keeps_the_price_and_loses_the_solve(
        client, monkeypatch, empty_queue):
    tokens = queue_up(client, monkeypatch, gto_app.SOLVE_BEHIND + 2)
    solved = []
    monkeypatch.setattr(gto_app, "PRICES_PER_SOLVE", 100)
    monkeypatch.setattr(price, "solvable", lambda t, hand: True)
    monkeypatch.setattr(price, "solve_hand", lambda t, hand, **kw: solved.append(1))
    gto_app.start_review()
    assert len(solved) == gto_app.SOLVE_BEHIND
    for t in tokens:
        row = look(t)
        assert row.status == "done" and row.marks and row.priced_json == ""


@pytest.mark.skipif(not native.available(), reason="no gtoprice for this machine")
def test_the_solving_starts_from_the_prices_already_found(client, monkeypatch, empty_queue):
    """Priced twice, a hand's numbers would move under the person reading them."""
    token, = queue_up(client, monkeypatch)
    monkeypatch.setattr(gto_app, "_priced_since", 0)
    monkeypatch.setattr(price, "solvable", lambda t, hand: True)
    monkeypatch.setattr(price, "solve_hand", lambda t, hand, **kw: None)
    gto_app._mark_one()
    first = look(token)
    assert first.status == "solving" and first.owner is None
    monkeypatch.setattr(price, "price_hand", lambda t, **kw: pytest.fail("priced again"))
    gto_app._mark_one()
    last = look(token)
    assert last.status == "done" and last.tries == 0
    assert [(m["ev_bb"], m["best_bb"]) for m in last.marks] == \
        [(m["ev_bb"], m["best_bb"]) for m in first.marks]


def test_a_pricing_that_hangs_is_waited_for_once_and_the_hand_is_still_marked(
        client, monkeypatch, tmp_path, empty_queue):
    """Asked for a second time it took as long again, the job went stale, somebody
    else took it over, and after three of those the hand was closed unmarked."""
    token, = queue_up(client, monkeypatch)
    log = tmp_path / "asked"
    stuck = tmp_path / "gtoprice"
    stuck.write_text("#!/bin/sh\necho x >> %s\nexec sleep 30\n" % log)
    stuck.chmod(0o755)
    monkeypatch.setattr(native, "binary", lambda: str(stuck))
    real = native.run
    waits = []
    monkeypatch.setattr(native, "run", lambda command, request, timeout: (
        waits.append(timeout), real(command, request, 0.5))[1])
    gto_app._mark_one()
    assert log.read_text().split() == ["x"]
    # And the one wait leaves room for the older marking before the job is stale.
    assert waits[0] + 20 <= gto_app.REVIEW_STALE.total_seconds()
    row = look(token)
    assert row.status == "done" and row.marks
    assert all(m["verdict"] != "pending" and m["headline"] for m in row.marks)


@pytest.mark.parametrize("body", [
    {"action": []}, {"action": {}}, {"action": 3}, {"action": None}, "check", [1], 7,
])
def test_nonsense_is_a_400(client, body):
    client.post("/api/leave")
    state = {}
    for _ in range(30):
        r = client.post("/api/hand")
        state = r.get_json()["state"]
        if state.get("legal"):
            break
    assert state.get("legal")
    assert client.post("/api/act", json=body).status_code == 400
    assert client.post("/api/rebuy", json={"amount": "lots"}).status_code == 400
    # and it is still his turn
    assert client.get("/api/state").get_json()["legal"] == state["legal"]


@pytest.mark.parametrize("to", ["abc", [], {}, True, float("inf"), float("nan"), "1e999"])
def test_a_raise_to_nonsense_is_a_400(client, to):
    client.post("/api/leave")
    for _ in range(60):
        state = client.post("/api/hand").get_json()["state"]
        kinds = {a["action"] for a in state.get("legal") or []}
        kind = next((k for k in ("raise", "bet") if k in kinds), None)
        if kind:
            break
        while state.get("legal"):
            state = client.post("/api/act", json={"action": "fold"}).get_json()["state"]
    r = client.post("/api/act", json={"action": kind, "to": to})
    assert r.status_code == 400 and r.get_json()["error"]


def test_a_token_nobody_was_given_is_a_404(client):
    assert client.get("/api/review/nope").status_code == 404
    assert client.get("/api/review/nope/spots").status_code == 404


def test_only_the_solver_is_served_from_its_folder(client):
    assert client.get("/solver/client.js").status_code == 200
    for name in ("build.sh", "page.js", "..%2Fsrc%2Fsolver.h"):
        assert client.get("/solver/" + name).status_code == 404


@pytest.mark.skipif(not native.available(), reason="no gtoprice for this machine")
def test_the_spots_go_out_and_no_answer_comes_back(client):
    got = []
    for _ in range(15):
        token = play_one(client)["review_token"]
        got = client.get("/api/review/" + token + "/spots").get_json()["streets"]
        if got:
            break
    assert got, "no heads-up street in fifteen hands"
    assert "board " in got[0]["spots"][0] and "{hero}" not in got[0]["spots"][0]
    for method in ("post", "put", "patch"):
        assert getattr(client, method)("/api/review/" + token + "/spots",
                                       json={"ev": 9}).status_code == 405


def test_bad_settings_for_a_bot_are_ignored_or_refused():
    key = gto_app.profiles.table(private=False)[0].key
    good = [b.profile.vpip
            for b in gto_app.opponents_for(None, {})]
    for bad in ({key: 1}, {key: {"vpip": "abc"}}, {key: {"vpip": 1e9}}, {key: None}):
        now = gto_app.opponents_for(None, {"profiles": bad})
        assert [b.profile.vpip for b in now] == good
    from werkzeug.exceptions import HTTPException
    with gto_app.app.test_request_context():
        assert gto_app.tuning_of({key: {"vpip": 30, "nonsense": 1}}) == {key: {"vpip": 30.0}}
        for bad in ({key: 1}, {key: {"vpip": "abc"}}):
            with pytest.raises(HTTPException) as no:
                gto_app.tuning_of(bad)
            assert no.value.get_response().status_code == 400
