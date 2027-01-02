"""The special dailies: the shift that makes room for one, the tracks themselves,
and who is allowed to wear the Christmas lights."""

import copy
import json
import os
import sys
from datetime import date

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__))), "tools"))

from conftest import boot_app, close_app                      # noqa: E402
import garage                                                 # noqa: E402
import tracks as tracks_mod                                   # noqa: E402
from tracks import open_dailies, special_dailies                            # noqa: E402

SPECIALS = list(special_dailies.SPECIALS)
XMAS = date(2026, 12, 25)
EVE = date(2026, 12, 24)


@pytest.fixture()
def env(monkeypatch):
    # Christmas alone, but for the one test that asks for both.
    monkeypatch.setattr(special_dailies, "SPECIALS", special_dailies.SPECIALS[:1])
    A, path = boot_app(verify="0")
    with A.app.app_context():
        for n in ("chinmay", "ada", "bob"):
            A.db.session.add(A.User(username=n, email=n + "@example.com"))
        A.db.session.commit()
        for k in range(4):                       # #89 on the 24th to #92
            n = 89 + k
            A.db.session.add(A.DriveUserTrack(
                slug="daily-%d" % n, name="Daily #%d" % n, author_id=1,
                status="live", difficulty=2, daily_on=date(2026, 12, 24 + k),
                doc_json=json.dumps({"slug": "daily-%d" % n, "was": n})))
        A.db.session.commit()
    yield A
    tracks_mod.set_resolver(None)
    close_app(path, verify="0")


def _calendar(A):
    return [(r.slug, r.daily_on.day, r.doc.get("was"), r.name)
            for r in A.DriveUserTrack.query.order_by(A.DriveUserTrack.daily_on)]


def test_christmas_takes_its_number_and_the_rest_move_on_one(env):
    A = env
    with A.app.app_context():
        assert A.maker.schedule_specials(EVE) == ["christmas-2026"]
        want = [("daily-89", 24, 89, "Daily #89"), ("daily-90", 25, None, "Daily #90"),
                ("daily-91", 26, 90, "Daily #91"), ("daily-92", 27, 91, "Daily #92"),
                ("daily-93", 28, 92, "Daily #93")]
        assert _calendar(A) == want
        # Every restart runs it again.
        for day in (EVE, XMAS, date(2026, 12, 26)):
            assert A.maker.schedule_specials(day) == []
        assert _calendar(A) == want


def test_a_day_somebody_has_raced_is_not_moved(env):
    A = env
    with A.app.app_context():
        A.db.session.add(A.DriveDailyTime(day=XMAS, user_id=2, track="daily-90",
                                          time_ms=30000))
        A.db.session.commit()
        before = _calendar(A)
        assert A.maker.schedule_specials(XMAS) == []
        assert _calendar(A) == before


def test_a_special_whose_day_has_gone_is_left_alone(env):
    A = env
    with A.app.app_context():
        before = _calendar(A)
        assert A.maker.schedule_specials(date(2026, 12, 26)) == []
        assert _calendar(A) == before


def test_lights_go_by_place_on_the_christmas_board(env, monkeypatch):
    """White for finishing, colored for the top five, gold for the winner."""
    A = env
    lit = lambda uid: {g[7:] for g in garage.earned(A.db.session.get(A.User, uid))   # noqa: E731
                       if g.startswith("lights_")}
    with A.app.app_context():
        for n in "cdefg":
            A.db.session.add(A.User(username=n * 3, email=n + "@example.com"))
        A.db.session.add(A.User(username="robot", email="r@example.com", is_bot=True))
        A.db.session.commit()
        # Users 2 to 8 in order, with fifth place shared; the bot is fastest.
        for uid, ms in ((2, 29000), (3, 30000), (4, 31000), (5, 32000),
                        (6, 33000), (7, 33000), (8, 34000), (9, 20000)):
            A.db.session.add(A.DriveDailyTime(day=XMAS, user_id=uid,
                                              track="daily-90", time_ms=ms))
        A.db.session.commit()
        monkeypatch.setattr(garage, "_today", lambda: XMAS)
        assert [lit(u) for u in (1, 2, 8)] == [set(), {"white"}, {"white"}]
        monkeypatch.setattr(garage, "_today", lambda: date(2027, 6, 1))
        five = {"white", "color"}
        assert [lit(u) for u in range(1, 10)] == [
            set(), five | {"golden"}, five, five, five, five, five, {"white"}, set()]
        have = garage.earned(A.db.session.get(A.User, 3))
        assert garage.resolve({"lights": "color"}, "bob", have)["lights"] == "color"
        assert garage.resolve({"lights": "golden"}, "bob", have)["lights"] == "off"


def test_new_year_prizes_go_by_place_and_leave_christmas_alone(env, monkeypatch):
    A, day = env, garage.NEW_YEAR_DAY
    with A.app.app_context():
        for n in "cdef":
            A.db.session.add(A.User(username=n * 3, email=n + "@example.com"))
        A.db.session.commit()
        for uid in range(1, 8):
            A.db.session.add(A.DriveDailyTime(day=day, user_id=uid, track="daily-97",
                                              time_ms=30000 + uid))
        A.db.session.commit()
        won = lambda uid: {g for g in garage.earned(A.db.session.get(A.User, uid))   # noqa: E731
                           if g.startswith(("ny_", "lights_"))}
        monkeypatch.setattr(garage, "_today", lambda: day)
        assert won(1) == won(7) == {"ny_badge"}
        monkeypatch.setattr(garage, "_today", lambda: date(2027, 1, 2))
        top = {"ny_badge", "ny_sparklers"}
        assert [won(u) for u in range(1, 8)] == [
            top | {"ny_confetti"}, top, top, top, top, {"ny_badge"}, {"ny_badge"}]
        want = {"badge": "newyear", "lights": "sparklers", "trail": "confetti"}
        worn = lambda uid: [garage.resolve(want, "x", won(uid))[k] for k in want]   # noqa: E731
        assert worn(1) == ["newyear", "sparklers", "confetti"]
        assert worn(2) == ["newyear", "sparklers", "none"]
        assert worn(7) == ["newyear", "off", "none"]


def test_the_hundredth_gives_a_badge_to_all_a_hat_to_five_and_a_crown_to_two(env, monkeypatch):
    A, day = env, garage.HUNDRED_DAY
    # New Year's was #97.
    assert (day - garage.NEW_YEAR_DAY).days == 100 - 97
    with A.app.app_context():
        for n in "cdef":
            A.db.session.add(A.User(username=n * 3, email=n + "@example.com"))
        A.db.session.commit()
        for uid in range(1, 8):
            A.db.session.add(A.DriveDailyTime(day=day, user_id=uid, track="daily-100",
                                              time_ms=80000 + uid))
        A.db.session.commit()
        won = lambda uid: {g for g in garage.earned(A.db.session.get(A.User, uid))   # noqa: E731
                           if g.startswith(("d100_", "ny_"))}
        monkeypatch.setattr(garage, "_today", lambda: day)
        assert won(1) == won(7) == {"d100_badge"}
        monkeypatch.setattr(garage, "_today", lambda: date(2027, 1, 5))
        five = {"d100_badge", "d100_hat"}
        two = five | {"d100_crown"}
        assert [won(u) for u in range(1, 8)] == [two, two, five, five, five,
                                                 {"d100_badge"}, {"d100_badge"}]
        hat = lambda uid, h: garage.resolve({"hat": h}, "x", won(uid))["hat"]   # noqa: E731
        assert [hat(2, "imperial"), hat(2, "party"), hat(3, "imperial"), hat(3, "party"),
                hat(6, "party")] == ["imperial", "party", "none", "party", "none"]


@pytest.mark.parametrize("day,up", [(date(2026, 12, 31), False), (date(2027, 1, 1), True),
                                    (date(2027, 1, 2), False)])
def test_the_banner_is_up_for_new_years_day_only(env, monkeypatch, day, up):
    monkeypatch.setattr(env, "daily_date", lambda at=None: day)
    page = env.app.test_client().get("/privacy").get_data(as_text=True)
    assert ("PLAY THE NEW YEAR DAILY" in page) is up
    assert ('class="newsbar"' in page) is up


DOCS = pytest.mark.parametrize("name", ["CHRISTMAS", "NEWYEAR"])


@pytest.mark.slow
@DOCS
def test_the_track_passes_what_every_daily_has_to(name, monkeypatch):
    import gen_daily
    if name == "NEWYEAR":
        # Its strokes run close to each other with drops between them. Cutting
        # one is allowed; `test_every_stroke_of_the_year_has_a_checkpoint` is
        # what stops a cut from missing one out.
        monkeypatch.setattr(gen_daily.checks, "shortcuts", lambda *a, **k: [])
    doc = copy.deepcopy(getattr(special_dailies, name))
    # Its own slug: the bots keep a racing line per slug for the whole process.
    doc["generated"]["seed"] = name
    n = len(doc["moves"])
    track, why = gen_daily.judge(doc)
    assert not why
    # Shipped as judged: nothing had to be repaired.
    assert len(doc["moves"]) == n


def test_the_road_lies_nearly_level_with_the_ground():
    """So a car that runs wide drives back on. `judge` sets its own ground, so
    the one that ships is checked here."""
    track = tracks_mod.from_document("daily-90", special_dailies.CHRISTMAS, timed=False)
    low = min(e["p"][1] for e in track["line"])
    assert 0.1 <= low - track["ground"] <= 0.5


def _newyear(slug="daily-97", timed=False):
    return tracks_mod.from_document(slug, copy.deepcopy(special_dailies.NEWYEAR), timed=timed)


def test_every_stroke_of_the_year_has_a_checkpoint():
    """The road is the digits, so a stroke left out is most of the point left
    out. The 2s are gated after the bowl and after the foot, the 0 on the way in
    and past the drum on the way out."""
    track = _newyear()
    gates = [g["si"] for g in track["gates"]]
    line = track["line"]
    wall = [i for i, e in enumerate(line) if e.get("wrad")]
    drum = [i for i, e in enumerate(line) if e.get("bn")]
    curved = [any(r for _, r in e.get("pf") or ()) for e in line]
    turns = [i for i in range(1, len(line)) if curved[i] and not curved[i - 1]]
    assert any(turns[0] < g < turns[1] for g in gates)
    assert any(turns[1] < g < wall[0] for g in gates)
    assert any(drum[-1] < g < turns[2] for g in gates)
    assert any(turns[2] < g < turns[3] for g in gates)
    assert any(turns[3] < g < turns[4] for g in gates)


def test_special_scenery_reaches_every_place_a_track_is_built(env):
    """The page, the switcher's fetch and the anti-cheat. One without the drum
    is a lap that falls into the bay."""
    A = env
    with A.app.app_context():
        A.db.session.add(A.DriveUserTrack(
            slug="daily-97", name="Daily #97", author_id=1, status="live", difficulty=4,
            daily_on=date(2026, 12, 23), doc_json=json.dumps(special_dailies.NEWYEAR)))
        A.db.session.commit()
    c = A.app.test_client()
    for url in ("/solo/daily-97", "/scenery/daily-97.js"):
        page = c.get(url)
        assert page.status_code == 200
        assert b"DRIVE_SCENERY['newyear-2027']" in page.data, url
    import botsim
    tris = botsim.runtime().ctx.eval(
        "(() => { const b = buildTrack(%s, T); return JSON.stringify("
        "[(b.sceneryProblems || []).length, b.collider.k.length]); })()" % json.dumps(_newyear()))
    problems, count = json.loads(tris)
    assert problems == 0 and count > 1000


def test_only_a_special_gets_special_scenery():
    assert tracks_mod.special_scenery("../app") is None
    assert tracks_mod.special_scenery("nothing-here") is None


def test_new_year_follows_christmas_a_week_later(env, monkeypatch):
    A = env
    monkeypatch.setattr(special_dailies, "SPECIALS", SPECIALS[:2])
    with A.app.app_context():
        assert A.maker.schedule_specials(EVE) == ["christmas-2026", "newyear-2027"]
        rows = {r.daily_on: r for r in A.DriveUserTrack.query}
        assert rows[date(2027, 1, 1)].doc["special"] == "newyear-2027"


def test_the_open_week_fills_its_days_and_brings_its_pictures(env, monkeypatch, tmp_path):
    A = env
    week = SPECIALS[2:]
    monkeypatch.setattr(special_dailies, "SPECIALS", week)
    monkeypatch.setattr(A.maker, "_COVER_DIR", str(tmp_path))
    for s in week:
        (tmp_path / ("special-%s.png" % s["key"])).write_bytes(s["key"].encode())
    with A.app.app_context():
        assert A.maker.schedule_specials(date(2027, 1, 1)) == [s["key"] for s in week]
        rows = {r.daily_on: r for r in A.DriveUserTrack.query}
        for s in week:
            slug = rows[s["day"]].slug
            assert slug.startswith("daily-")
            assert (tmp_path / (slug + ".png")).read_bytes() == s["key"].encode()
            assert (tmp_path / ("special-%s.png" % s["key"])).exists()


def test_queued_specials_can_trade_days(env, monkeypatch, tmp_path):
    A = env
    a, b, c = SPECIALS[3:6]
    monkeypatch.setattr(A.maker, "_COVER_DIR", str(tmp_path))
    for s in (a, b, c):
        (tmp_path / ("special-%s.png" % s["key"])).write_bytes(s["key"].encode())
    days = [s["day"] for s in (a, b, c)]
    with A.app.app_context():
        monkeypatch.setattr(special_dailies, "SPECIALS", [a, b, c])
        A.maker.schedule_specials(date(2027, 1, 1))
        before = {r.daily_on: (r.id, r.slug, r.name) for r in A.DriveUserTrack.query}
        moved = [dict(s, day=d) for s, d in zip((b, c, a), days)]
        monkeypatch.setattr(special_dailies, "SPECIALS", moved)
        for _ in range(2):                            # and a second boot changes nothing
            assert A.maker.schedule_specials(date(2027, 1, 1)) == []
            rows = {r.daily_on: r for r in A.DriveUserTrack.query}
            assert {d: (r.id, r.slug, r.name) for d, r in rows.items()} == before
            for s in moved:
                r = rows[s["day"]]
                assert r.doc["special"] == s["key"]
                assert (r.doc["slug"], r.doc["name"]) == (r.slug, r.name)
                assert (tmp_path / (r.slug + ".png")).read_bytes() == s["key"].encode()
        # A day that has started keeps its road.
        monkeypatch.setattr(special_dailies, "SPECIALS", [a, b, c])
        A.maker.schedule_specials(days[0])
        assert A.DriveUserTrack.query.filter_by(daily_on=days[0]).one().doc["special"] == b["key"]


def _from_checkpoint(k):
    """The rest of the course, starting stood still at checkpoint `k`."""
    import math
    full, doc = _newyear(), copy.deepcopy(special_dailies.NEWYEAR)
    at = [i for i, m in enumerate(doc["moves"]) if m["t"] == "cp"][k - 1]
    cp, gate = doc["moves"][at], full["gates"][k]["si"]
    p, q = full["line"][gate]["p"], full["line"][gate + 1]["p"]
    d = [q[0] - p[0], q[2] - p[2]]
    m = math.hypot(*d)
    # A start gate stands 14 in from where the road begins.
    doc["origin"] = [p[0] - 14 * d[0] / m, p[1], p[2] - 14 * d[1] / m,
                     math.degrees(math.atan2(d[1], d[0]))]
    doc["moves"] = [{"t": "start", "run": 17, "w": cp.get("w", 28),
                     "skin": cp.get("skin", False)}] + doc["moves"][at + 1:]
    track = tracks_mod.from_document("daily-cand-from-%d" % k, doc)
    assert math.dist(track["line"][-1]["p"], full["line"][-1]["p"]) < 0.5
    return track


@pytest.mark.slow
def test_new_year_can_be_finished_from_a_standstill_at_every_checkpoint():
    """A car that falls in the bay is put back at the last gate, stopped, so
    everything ahead of one has to be possible from there or it is stuck."""
    import botsim
    rt = botsim.runtime()
    try:
        for k in range(1, len(_newyear()["gates"]) - 1):
            track = _from_checkpoint(k)
            tracks_mod.set_resolver(lambda s: track if s == track["slug"] else None)
            rt.ctx.eval("TRACKS.push(%s);" % json.dumps(track))
            for level in ("max", "easy"):
                lap = botsim.solo_lap(track["slug"], level, max_t=60)
                assert lap["finished"] and not lap["fell"], (k, level)
    finally:
        tracks_mod.set_resolver(None)


def test_the_drum_throws_a_car_that_lands_past_the_ribbon():
    """The ribbon's cap is a rectangle and the drum is round and longer. What is
    drawn has to be what a car lands on."""
    import botsim
    track = _newyear("daily-cand-drum")
    cap = [e for e in track["line"] if e.get("bn")]
    a, b = cap[0]["p"], cap[-1]["p"]
    mid = [(a[k] + b[k]) / 2 for k in range(3)]
    d = [(b[k] - a[k]) for k in range(3)]
    m = (d[0] ** 2 + d[2] ** 2) ** 0.5
    # On the drum, short of where the cap begins.
    at = [mid[0] - d[0] / m * (m / 2 + 4), mid[1] + 6, mid[2] - d[2] / m * (m / 2 + 4)]
    up = botsim.runtime().ctx.eval("""(() => {
      const c = new Car(T, buildTrack(%s, T));
      c.placeAt(%s, [%f, 0, %f]);
      let top = 0;
      for (let i = 0; i < 200; i++) {
        c.step(1 / 120, { up: false, down: false, left: false, right: false, drift: false,
                          throttle: 0, brake: 0, steer: 0 });
        top = Math.max(top, c.vel.y);
      }
      return top;
    })()""" % (json.dumps(track), json.dumps(at), d[0] / m, d[2] / m))
    assert up > 15


OPEN = {"redrock-daily": special_dailies.REDROCK, **open_dailies.ALL}


@pytest.mark.slow      # builds the ground twice and drives a lap of it: 9s
@pytest.mark.parametrize("key", OPEN)
def test_an_open_daily_can_be_driven_and_its_lap_stands(key):
    """Open terrain: the road is taken away, so without its ground there is only
    what is under it. A lap of it has to get round, and then past the anti-cheat."""
    import botsim, jsrt, runcheck, verify
    track = tracks_mod.from_document("daily-98", copy.deepcopy(OPEN[key]))
    assert track["free"]
    tracks_mod.set_resolver(lambda s: track if s == "daily-98" else None)
    try:
        r = jsrt.Runtime()
        r.load_tuning_and_tracks()
        r.eval("TRACKS.push(%s); var FIELDS = %s;" % (
            json.dumps(track), json.dumps([runcheck.input_fields(b) for b in range(256)])))
        with open(os.path.join(os.path.dirname(__file__), "driver.js")) as f:
            r.eval(f.read())
        r.load_racing_line("daily-98")
        # Nothing far from the lap may stand up out of what is below.
        spikes = r.eval("""(() => { const t = TRACKS.find(t => t.slug === 'daily-98'), L = t.line.map((e) => e.p);
          const v = buildTrack(t, T).collider.v, sea = Math.min(...L.map((p) => p[1])) - 5; let bad = 0;
          for (let i = 0; i < v.length; i += 21) if (!(v[i + 1] < sea)
            && !L.some((p) => Math.hypot(p[0] - v[i], p[2] - v[i + 2]) < 50)) bad++;
          return bad; })()""")
        assert spikes == 0
        lap = r.call("driveLap('daily-98', {fps: 60, pace: 0.92, maxT: 60, tilt: true})")
        assert lap["finished"] and not lap["respawns"]
        frames = runcheck.unpack_ghost(runcheck.pack_ghost(lap["ghost"]))
        blob = runcheck.pack_verify(runcheck.unpack_inputs(lap["verify"]["i"]), lap["verify"]["a"])
        ok, why = runcheck.validate(track, lap["time"], lap["splits"], frames)
        assert ok, why
        res = verify.check(track, lap["time"], lap["splits"], frames, blob)
        assert res["ok"], (res["reason"], res["stats"])
    finally:
        tracks_mod.set_resolver(None)
