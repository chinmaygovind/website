"""Daily runs that were restarted or left, kept a week for the swarm reel."""

import json
import os
import re
import sys
from datetime import timedelta

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from conftest import boot_app, close_app                      # noqa: E402
import tracks as tracks_mod                                   # noqa: E402

GHOST = [[i, 1.0, 0, 0, 0, 0, 1, 2, 1] for i in range(20)]


@pytest.fixture()
def env():
    A, path = boot_app(verify="0")
    with A.app.app_context():
        A.db.session.add(A.User(username="ada", email="ada@example.com"))
        for slug, on in (("daily-1", A.daily_date() - timedelta(days=1)),
                         ("daily-2", A.daily_date())):
            A.db.session.add(A.DriveUserTrack(slug=slug, name=slug, author_id=1, status="live",
                                              difficulty=2, daily_on=on, doc_json="{}"))
        A.db.session.commit()
    yield A
    tracks_mod.set_resolver(None)
    close_app(path, verify="0")


def _post(A, track="daily-2", ghost=GHOST, uid=None):
    c = A.app.test_client()
    if uid:
        with c.session_transaction() as s:
            s["user_id"] = uid
    # What a beacon sends: JSON that says it is plain text.
    return c.post("/api/unfinished", data=json.dumps({"track": track, "ghost": ghost}),
                  content_type="text/plain")


def _count(A):
    with A.app.app_context():
        return A.DriveUnfinishedLap.query.count()


def test_todays_daily_is_kept_for_members_and_guests(env):
    assert _post(env, uid=1).get_json()["stored"] and _post(env).get_json()["stored"]
    with env.app.app_context():
        rows = env.DriveUnfinishedLap.query.order_by(env.DriveUnfinishedLap.id).all()
        assert [r.user_id for r in rows] == [1, None]
        assert rows[0].size == len(rows[0].ghost)
        assert len(env.runcheck.unpack_ghost(rows[0].ghost)) == len(GHOST)


@pytest.mark.parametrize("track", ["daily-1", "daily-99", "sunrise", None, ["daily-2"]])
def test_nothing_but_todays_daily_is_kept(env, track):
    assert _post(env, track=track).get_json() == {"ok": True, "stored": False}
    assert _count(env) == 0


@pytest.mark.parametrize("ghost", [
    None, "x", [], GHOST[:1], [1, 2, 3], [[0] * 9, [0] * 7], [[0] * 3] * 5,
    [["a"] * 9] * 5, [[None] * 9] * 5, [[1e9] * 9] * 5, [[float("nan")] * 9] * 5,
    [[0] * 9] * 5401])
def test_a_replay_that_cannot_be_drawn_is_refused(env, ghost):
    assert _post(env, ghost=ghost).status_code == 400
    assert _count(env) == 0


def test_a_day_stops_taking_them_at_its_ceiling(env):
    env.UNFINISHED_DAY_BYTES = 10
    assert _post(env).get_json()["stored"]
    assert not _post(env).get_json()["stored"]


def test_they_go_after_a_week(env):
    A = env
    with A.app.app_context():
        for back in (0, 7, 8, 30):
            A.db.session.add(A.DriveUnfinishedLap(
                day=A.daily_date() - timedelta(days=back), track="daily-1", ghost="x", size=1))
        A.db.session.commit()
        assert A._drop_unfinished() == 2
        assert A.DriveUnfinishedLap.query.count() == 2


def test_the_swarm_only_sends_them_where_it_is_filmed(env, monkeypatch):
    A = env
    with A.app.app_context():
        A.db.session.add(A.DriveUnfinishedLap(
            day=A.daily_date() - timedelta(days=1), track="daily-1", size=1,
            ghost=A.runcheck.pack_ghost(GHOST)))
        A.db.session.commit()
    get = lambda: A.app.test_client().get("/api/swarm/daily-1").get_json()["unfinished"]  # noqa: E731
    assert get() == []
    monkeypatch.setenv("DRIVE_SWARM_ALL", "1")
    assert len(get()[0]["frames"]) == len(GHOST)
    # A guest has no garage, so the reel draws theirs from the color alone.
    assert get()[0]["livery"] is None and get()[0]["color"].startswith("#")
    with A.app.app_context():
        user = A.User(username="reel", email="reel@example.com", password_hash="x")
        A.db.session.add(user)
        A.db.session.flush()
        A.DriveUnfinishedLap.query.update({"user_id": user.id})
        A.db.session.commit()
    assert get()[0]["livery"]["body"]


def test_a_run_is_handed_over_once_and_only_if_it_never_finished():
    quickjs = pytest.importorskip("quickjs")
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    with open(os.path.join(here, "static", "js", "game.js")) as f:
        src = f.read()
    fn = re.search(r"\nfunction keepUnfinished\(.*?\n}\n", src, re.S).group(0)
    ctx = quickjs.Context()
    ctx.eval("""var sent = 0, solo = true;
      function fetch() { sent++; return { catch() {} }; }
      function countsForTheBoard() { return solo; }
      var S = { started: true, track: { slug: 'daily-2' } };
      function mk(o) { return Object.assign({ state: 'running', tainted: null,
        ghost: [[1,2,3,0,0,0,1,0,0], [1,2,3,0,0,0,1,0,0]] }, o); }
      """ + fn)
    n = lambda js: (ctx.eval("sent = 0"), ctx.eval(js), ctx.eval("sent"))[2]  # noqa: E731
    assert n("var r = mk(); keepUnfinished(r, {}); keepUnfinished(r, {})") == 1
    assert n("keepUnfinished(mk({ state: 'done' }), {})") == 0
    assert n("keepUnfinished(mk({ tainted: 'practice' }), {})") == 0
    assert n("S.track.slug = 'sunrise'; keepUnfinished(mk(), {})") == 0
    assert n("S.track.slug = 'daily-2'; solo = false; keepUnfinished(mk(), {})") == 0


def test_a_cut_past_a_later_road_does_not_park_the_swarm_camera():
    quickjs = pytest.importorskip("quickjs")
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    with open(os.path.join(here, "static", "js", "game.js")) as f:
        fn = re.search(r"\nfunction progressOf\(.*?\n}\n", f.read(), re.S).group(0)
    ctx = quickjs.Context()
    ctx.eval("""var THREE = { Vector3: function () { this.set = x => { this.x = x; }; } };
      var S = { course: { hint: 0, resetHint() {}, locate: p => ({ s: p.x }) } };
      """ + fn)
    got = ctx.eval("progressOf({ frames: [[10], [288], [766], [454], [450], [900]] }).join()")
    assert got == "10,288,450,450,450,900"
