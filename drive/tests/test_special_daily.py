"""The Christmas 2026 daily: the shift that makes room for it, the track itself,
and who is allowed to wear the lights."""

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
from tracks import special_dailies                            # noqa: E402

XMAS = date(2026, 12, 25)
EVE = date(2026, 12, 24)


@pytest.fixture()
def env():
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


@pytest.mark.parametrize("day,old,xmas", [(24, True, False), (25, False, True),
                                          (26, False, False)])
def test_the_banner_is_up_for_christmas_day_only(env, monkeypatch, day, old, xmas):
    monkeypatch.setattr(env, "daily_date", lambda at=None: date(2026, 12, day))
    page = env.app.test_client().get("/privacy").get_data(as_text=True)
    assert ("PLAY THE CHRISTMAS DAILY" in page) is xmas
    assert ("NEW TRACKS:" in page) is old
    assert ('class="newsbar"' in page) is (old or xmas)


@pytest.mark.slow
def test_the_track_passes_what_every_daily_has_to():
    import gen_daily
    doc = copy.deepcopy(special_dailies.CHRISTMAS)
    n = len(doc["moves"])
    track, why = gen_daily.judge(doc)
    assert not why
    # Shipped as judged: nothing had to be repaired.
    assert len(doc["moves"]) == n


def test_the_road_lies_nearly_level_with_the_snow():
    """So a car that runs wide drives back on. `judge` sets its own ground, so
    the one that ships is checked here."""
    doc = special_dailies.CHRISTMAS
    track = tracks_mod.from_document("daily-90", doc, timed=False)
    low = min(e["p"][1] for e in track["line"])
    assert 0.1 <= low - track["ground"] <= 0.5
