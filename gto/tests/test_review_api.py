"""Acting answers first and marks afterwards, and nothing is lost in between.

The marks used to be computed in the response that ends the hand, which made
their cost a wait before the first bot moved. Now the hand is written down in
that request, unmarked, and marked by a thread. What can go wrong with that is
what these are: a hand dealt on top of an unfinished marking, a worker that dies
holding one, a decision counted before it has a verdict.
"""

import os
import tempfile
from datetime import datetime, timedelta

import pytest

os.environ.setdefault("DATABASE_URL",
                      "sqlite:///" + tempfile.mkdtemp() + "/review-api.db")

import app as gto_app                                          # noqa: E402
import native                                                  # noqa: E402
import price                                                   # noqa: E402
from models import GtoDecision, GtoReview, db                  # noqa: E402


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("GTO_REVIEW_INLINE", "1")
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
    monkeypatch.setattr(gto_app, "start_review", lambda job: None)
    data = play_one(client)
    assert "review" not in data
    got = client.get("/api/review/" + data["review_token"]).get_json()
    assert got["status"] == "pending" and got["marks"] == []
    with gto_app.app.app_context():
        job = GtoReview.query.filter_by(token=data["review_token"]).one()
        rows = GtoDecision.query.filter_by(hand_id=job.hand_id).all()
        assert rows and {r.verdict for r in rows} == {"pending"}


def test_unmarked_decisions_are_in_no_statistic(client, monkeypatch):
    monkeypatch.setattr(gto_app, "start_review", lambda job: None)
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


def test_dealing_quickly_loses_nothing(client, monkeypatch):
    waiting = []
    real = gto_app.start_review
    monkeypatch.setattr(gto_app, "start_review", lambda job: waiting.append(job.id))
    tokens = [play_one(client)["review_token"] for _ in range(3)]
    with gto_app.app.app_context():
        for i in waiting:
            real(db.session.get(GtoReview, i))
    for t in tokens:
        got = client.get("/api/review/" + t).get_json()
        assert got["status"] == "done" and got["marks"]


def test_a_job_whose_worker_died_is_picked_up_by_whoever_asks(client, monkeypatch):
    real = gto_app.start_review
    monkeypatch.setattr(gto_app, "start_review", lambda job: None)
    token = play_one(client)["review_token"]
    monkeypatch.setattr(gto_app, "start_review", real)
    assert client.get("/api/review/" + token).get_json()["status"] == "pending"
    with gto_app.app.app_context():
        job = GtoReview.query.filter_by(token=token).one()
        job.touched_at = datetime.utcnow() - timedelta(minutes=10)
        db.session.commit()
    assert client.get("/api/review/" + token).get_json()["status"] == "done"


def test_a_job_nobody_asks_about_is_picked_up_by_the_next_hand(client, monkeypatch):
    real = gto_app.start_review
    monkeypatch.setattr(gto_app, "start_review", lambda job: None)
    token = play_one(client)["review_token"]
    monkeypatch.setattr(gto_app, "start_review", real)
    with gto_app.app.app_context():
        GtoReview.query.filter(GtoReview.token != token).delete()
        job = GtoReview.query.filter_by(token=token).one()
        job.touched_at = datetime.utcnow() - timedelta(minutes=10)
        db.session.commit()
    play_one(client)
    with gto_app.app.app_context():
        job = GtoReview.query.filter_by(token=token).one()
        assert job.status == "done"
        assert all(r.verdict != "pending" for r in
                   GtoDecision.query.filter_by(hand_id=job.hand_id))


def test_a_marking_that_keeps_failing_is_given_up_on(client, monkeypatch):
    real = gto_app.start_review
    monkeypatch.setattr(gto_app, "start_review", lambda job: None)
    token = play_one(client)["review_token"]
    with gto_app.app.app_context():
        job = GtoReview.query.filter_by(token=token).one()
        job.tries = gto_app.REVIEW_TRIES
        db.session.commit()
        real(job)
        assert job.status == "done"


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
