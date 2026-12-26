"""The daily points: what a day records, what it scores, and when it freezes."""

import json
import os
import sys
from datetime import datetime, timedelta

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from conftest import boot_app, close_app                      # noqa: E402
import tracks as tracks_mod                                   # noqa: E402
from test_publish import _user, _login, _publish, _row        # noqa: E402
from test_app import _run_payload                             # noqa: E402


@pytest.fixture()
def env():
    A, path = boot_app(verify="0")
    yield A
    tracks_mod.set_resolver(None)
    close_app(path, verify="0")


def _daily(A, name, day=None):
    """A live generated track, approved - so scheduled for the next free day -
    or pinned to `day`."""
    c = A.app.test_client()
    _login(c, _user(A, "maker_" + name.split()[0].lower()))
    slug = _publish(A, c, name=name)
    with A.app.app_context():
        row = A.DriveUserTrack.query.filter_by(slug=slug).first()
        row.doc_json = json.dumps(dict(row.doc, generated=True))
        A.db.session.commit()
    _login(c, _admin(A))
    c.post("/admin/tracks/%s/approve" % slug)
    with A.app.app_context():
        slug = (A.DriveUserTrack.query
                .order_by(A.DriveUserTrack.published_at.desc()).first().slug)
    if day is not None:
        with A.app.app_context():
            row = A.DriveUserTrack.query.filter_by(slug=slug).first()
            row.daily_on = day
            A.db.session.commit()
    return slug


def _admin(A):
    with A.app.app_context():
        u = A.User.query.filter_by(username="chinmay").first()
    return u.id if u else _user(A, "chinmay")


def test_a_day_is_an_eastern_day():
    import app as A
    # 3am UTC on the 27th is still 11pm on the 26th in New York.
    assert A.daily_date(datetime(2026, 9, 27, 3, 0)).isoformat() == "2026-09-26"
    assert A.daily_date(datetime(2026, 9, 27, 4, 30)).isoformat() == "2026-09-27"
    ends = A.daily_ends_at()
    assert A.daily_date(ends.replace(tzinfo=None)) == A.daily_date() + timedelta(days=1)


def test_a_lap_on_todays_daily_is_that_days_result(env):
    A = env
    slug = _daily(A, "Foggy Ridge", day=A.daily_date())
    c = A.app.test_client()
    _login(c, _user(A, "ada"))
    with A.app.app_context():
        payload = _run_payload(A, slug)
    assert c.post("/api/run", json=payload).get_json()["ok"]
    with A.app.app_context():
        got = A.DriveDailyTime.query.all()
        assert [(g.track, g.time_ms) for g in got] == [(slug, payload["time_ms"])]


def test_nothing_is_scheduled_before_the_launch_day(env):
    A = env
    _daily(A, "Foggy Ridge")
    assert _row(A, "daily-1").daily_on >= A.maker.DAILIES_START


def test_approved_dailies_are_numbered_in_order_and_never_reuse_one(env):
    A = env
    assert _daily(A, "Foggy Ridge") == "daily-1"
    assert _daily(A, "Misty Gap") == "daily-2"
    with A.app.app_context():
        A.DriveUserTrack.query.filter_by(slug="daily-2").first().status = "deleted"
        A.db.session.commit()
    assert _daily(A, "Stony Bend") == "daily-3"
    assert _row(A, "daily-3").name == "Daily #3"


def test_only_the_days_own_track_on_its_own_day_counts(env):
    A = env
    today = A.daily_date()
    slug = _daily(A, "Foggy Ridge", day=today + timedelta(days=1))
    uid = _user(A, "ada")
    with A.app.app_context():
        A._note_daily(uid, "sunrise", 20000)          # a pool track
        A._note_daily(uid, slug, 20000)               # tomorrow's, driven today
        A.db.session.commit()
        assert A.DriveDailyTime.query.count() == 0


def _times(A, slug, day, laps):
    ids = {}
    for name, _ in laps:
        with A.app.app_context():
            u = A.User.query.filter_by(username=name).first()
            ids[name] = u.id if u else None
        ids[name] = ids[name] or _user(A, name)
    with A.app.app_context():
        for name, ms in laps:
            uid = ids[name]
            A.db.session.add(A.DriveDailyTime(day=day, user_id=uid, track=slug,
                                              time_ms=ms))
        A.db.session.commit()


def test_places_score_15_12_10_and_a_tie_shares(env):
    A = env
    y = A.daily_date() - timedelta(days=1)
    slug = _daily(A, "Foggy Ridge", day=y)
    _times(A, slug, y, [("a", 20000), ("b", 21000), ("c", 21000), ("d", 22000)])
    with A.app.app_context():
        days = A._daily_days()
        board = [(r["user"].username, r["pos"], r["points"]) for r in days[0]["rows"]]
        assert board == [("a", 1, 15), ("b", 2, 12), ("c", 2, 12), ("d", 4, 8)]
        pts = {e["user"].username: e["points"] for e in A._daily_points(days)}
        assert pts == {"a": 15, "b": 12, "c": 12, "d": 8}


def test_today_is_a_projection_and_not_in_the_totals(env):
    A = env
    today = A.daily_date()
    y = today - timedelta(days=1)
    s1 = _daily(A, "Foggy Ridge", day=y)
    s2 = _daily(A, "Misty Gap", day=today)
    _times(A, s1, y, [("a", 20000)])
    _times(A, s2, today, [("b", 20000)])
    with A.app.app_context():
        days = A._daily_days()
        assert days[0]["today"] and days[0]["rows"][0]["points"] == 15
        assert [e["user"].username for e in A._daily_points(days)] == ["a"]
        # A week that started today holds nothing finished.
        assert A._daily_points(days, since=today) == []


def test_eleventh_scores_nothing(env):
    A = env
    y = A.daily_date() - timedelta(days=1)
    slug = _daily(A, "Foggy Ridge", day=y)
    _times(A, slug, y, [("p%d" % i, 20000 + i) for i in range(11)])
    with A.app.app_context():
        pts = [r["points"] for r in A._daily_days()[0]["rows"]]
    assert pts == [15, 12, 10, 8, 6, 5, 4, 3, 2, 1, 0]


def test_the_page_has_all_five_boards_and_the_countdown(env):
    A = env
    today = A.daily_date()
    slug = _daily(A, "Foggy Ridge", day=today)
    _times(A, slug, today, [("ada", 20000)])
    html = A.app.test_client().get("/leaderboard").get_data(as_text=True)
    at = [html.index(h) for h in ("Track Records", "Time Trials Leaderboard",
                                  "Multiplayer Leaderboard",
                                  "Today's Daily", "Daily Tracks Leaderboard")]
    assert at == sorted(at)
    assert 'class="dday-clock" data-ends=' in html
    assert ">Projected<" in html and "+15" in html
    # A track's name opens its board, not the track itself.
    assert html.count('href="/track/%s"' % slug) == 2
    assert "<h1>Daily #1</h1>" in A.app.test_client().get("/track/%s" % slug).get_data(as_text=True)


def test_an_approved_daily_is_not_out_before_its_day(env):
    A = env
    today = A.daily_date()
    now = _daily(A, "Misty Gap", day=today)
    later = _daily(A, "Foggy Ridge", day=today + timedelta(days=2))
    c = A.app.test_client()
    assert c.get("/solo/%s" % now).status_code == 200
    assert c.get("/solo/%s" % later).status_code != 200, "tomorrow's daily is not drivable today"


def test_the_lap_checker_can_find_a_daily(env):
    """The re-drive runs in its own process without `maker.py`, so it has to be
    taught about player-made tracks itself. It was not, and every quick lap on a
    daily failed "no such track" and never reached the board."""
    A = env
    slug = _daily(A, "Foggy Ridge", day=A.daily_date())
    import verify
    import models
    with A.app.app_context():
        tracks_mod.set_resolver(None)                 # what the checker starts with
        assert tracks_mod.get(slug) is None
        verify.install_user_tracks(models, tracks_mod)
        assert tracks_mod.get(slug) is not None
        row = A.DriveRunCheck(user_id=_user(A, "ada"), track=slug, time_ms=30000,
                              splits_json="[]", ghost=None, evidence=None)
        verify.run_check_row(row, tracks_mod)
        assert row.reason != "no such track"
        # And the JavaScript half, which has its own list of tracks.
        import jsrt
        if jsrt.HAVE_QUICKJS:
            v = verify.Verifier()
            v.ensure(tracks_mod.get(slug))
            v.rt.eval("built(%s);" % json.dumps(slug))   # throws "no such track" if not


def _png_url(extra=b""):
    import base64
    return "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n" + extra).decode()


def test_a_live_daily_takes_one_picture_from_chinmay_only(env, tmp_path, monkeypatch):
    """`maybeSnapCover` posts here. Admin only, live dailies only, a PNG only,
    and never over one that exists."""
    A = env
    monkeypatch.setattr(A, "_COVER_DIR", str(tmp_path))
    monkeypatch.setattr(A.maker, "_COVER_DIR", str(tmp_path))
    monkeypatch.setattr(A, "_COVERS", {})
    monkeypatch.setattr(A.maker, "_COVERS", A._COVERS)
    slug = _daily(A, "Foggy Ridge", day=A.daily_date())
    c = A.app.test_client()
    _login(c, _user(A, "ada"))
    assert c.post("/api/cover/" + slug, json={"png": _png_url()}).status_code == 404
    _login(c, _admin(A))
    assert c.post("/api/cover/" + slug, json={"png": "data:image/png;base64,aGk="}).status_code == 400
    assert c.post("/api/cover/nope", json={"png": _png_url()}).status_code == 404
    r = c.post("/api/cover/" + slug, json={"png": _png_url(b"one")})
    assert r.status_code == 200 and r.json["image"].startswith("/static/img/tracks/%s.png" % slug)
    assert c.post("/api/cover/" + slug, json={"png": _png_url(b"two")}).status_code == 404
    assert (tmp_path / (slug + ".png")).read_bytes().endswith(b"one")
    with A.app.app_context():
        cards = {x["slug"]: x for x in A._daily_cards()}
    assert cards[slug]["image"] is True


def test_approving_a_daily_in_review_keeps_its_picture(env, tmp_path, monkeypatch):
    """The picture rides on the Approve press and lands under `daily-N`, the
    slug approval gives it - not the draft slug it was reviewed under."""
    A = env
    monkeypatch.setattr(A.maker, "_COVER_DIR", str(tmp_path))
    monkeypatch.setattr(A.maker, "_COVERS", {})
    c = A.app.test_client()
    _login(c, _user(A, "maker_foggy"))
    slug = _publish(A, c, name="Foggy Ridge")
    with A.app.app_context():
        row = A.DriveUserTrack.query.filter_by(slug=slug).first()
        row.doc_json = json.dumps(dict(row.doc, generated=True))
        A.db.session.commit()
    _login(c, _admin(A))
    r = c.post("/admin/review/" + slug, data={"action": "approve", "cover": _png_url(b"x" * 900_000)})
    assert r.status_code == 302
    with A.app.app_context():
        new = A.DriveUserTrack.query.filter_by(status="live").first().slug
    assert new.startswith("daily-") and (tmp_path / (new + ".png")).exists()


def test_todays_daily_hides_other_ghosts_until_it_ends(env):
    A = env
    slug = _daily(A, "Foggy Ridge", day=A.daily_date())
    ada, bob = A.app.test_client(), A.app.test_client()
    _login(ada, _user(A, "ada"))
    _login(bob, _user(A, "bob"))
    with A.app.app_context():
        payload = _run_payload(A, slug)
    assert ada.post("/api/run", json=payload).get_json()["ok"]
    lap = ada.get("/api/board/" + slug).get_json()["rows"][0]
    assert lap["has_ghost"]                                    # her own
    assert ada.get("/api/ghost/%s?who=%d" % (slug, lap["id"])).get_json()["ghost"]
    assert not bob.get("/api/board/" + slug).get_json()["rows"][0]["has_ghost"]
    page = lambda c: c.get("/track/" + slug).get_data(as_text=True)
    assert '"has_ghost": false' in page(bob) and '"sealed": true' in page(bob)
    for who in (str(lap["id"]), "wr"):
        assert bob.get("/api/ghost/%s?who=%s" % (slug, who)).get_json()["ghost"] is None
    with A.app.app_context():                                  # the day is over
        A.DriveUserTrack.query.filter_by(slug=slug).first().daily_on -= timedelta(days=1)
        A.db.session.commit()
    assert bob.get("/api/ghost/%s?who=wr" % slug).get_json()["ghost"]
    assert '"has_ghost": true' in page(bob) and '"sealed": false' in page(bob)


def test_discord_hears_each_new_daily_record_and_one_report(env, monkeypatch):
    A = env
    sent = []
    monkeypatch.setattr(A, "DISCORD_DAILIES", "https://discord.invalid/hook")
    monkeypatch.setattr(A, "_discord", lambda *t: sent.extend(t))
    today = A.daily_date()
    slug = _daily(A, "Foggy Ridge", day=today)
    ada, bob = _user(A, "ada"), _user(A, "bob")
    with A.app.app_context():
        for uid, ms in [(ada, 50000), (bob, 51000), (bob, 49000), (ada, 49500),
                        (bob, 48512)]:
            A._note_daily(uid, slug, ms)
            A.db.session.commit()
    assert len(sent) == 3, sent                   # ada's first, bob's two
    assert "first time" in sent[0] and "new record" in sent[1]
    assert "0:49.000" in sent[1] and "beat ada by 1.000s" in sent[1]
    assert "beat bob by 0.488s" in sent[2]

    # The report is for yesterday, posts once, and not before the delay.
    sent.clear()
    from datetime import timezone
    with A.app.app_context():
        A.DriveUserTrack.query.filter_by(slug=slug).first().daily_on = today - timedelta(days=1)
        A.DriveDailyTime.query.update({"day": today - timedelta(days=1)})
        A.db.session.commit()
        start = A.daily_ends_at() - timedelta(days=1)   # today's midnight
        A._maybe_daily_report(start + timedelta(minutes=5))
        assert sent == []                         # too early: still the day before
        A._maybe_daily_report(start + timedelta(minutes=30))
        A._maybe_daily_report(start + timedelta(minutes=31))
    assert len(sent) == 1 and "is finished! 2 drivers played." in sent[0], sent
    assert sent[0].index("bob") < sent[0].index("ada") and "+15" in sent[0]


def test_solo_does_not_reopen_a_past_daily(env):
    A = env
    old = _daily(A, "Old Ridge", day=A.daily_date() - timedelta(days=1))
    today = _daily(A, "New Ridge", day=A.daily_date())
    c = A.app.test_client()
    assert c.post("/api/last-track", json={"track": old}).get_json()["ok"]
    with c.session_transaction() as s:
        assert s["last_track"] == old
    with A.app.test_request_context():
        from flask import session
        session["last_track"] = old
        assert A._last_track() == today
        session["last_track"] = today
        assert A._last_track() == today
        pool = tracks_mod.TRACKS[1]["slug"]
        session["last_track"] = pool
        assert A._last_track() == pool


def test_discord_hears_pool_wrs_and_pbs(env, monkeypatch):
    A = env
    sent = []
    monkeypatch.setattr(A, "DISCORD_TIMES", "https://discord.invalid/times")
    monkeypatch.setattr(A, "_discord", lambda *t, url=None: sent.extend(t))
    slug = tracks_mod.TRACKS[0]["slug"]
    ada, bob = _user(A, "ada"), _user(A, "bob")
    with A.app.app_context():
        def lap(uid, ms):
            row = A.DriveTime.query.filter_by(user_id=uid, track=slug).first()
            A._maybe_time_post(uid, slug, ms, row.time_ms if row else None)
            if row is None:
                A.db.session.add(A.DriveTime(user_id=uid, track=slug, time_ms=ms, medal=None))
            elif ms < row.time_ms:
                row.time_ms = ms
            A.db.session.commit()
        for uid, ms in [(ada, 50000), (bob, 51000), (bob, 50500), (bob, 52000),
                        (bob, 49000), (bob, 48750)]:
            lap(uid, ms)
    assert len(sent) == 4, sent          # ada first, bob's PB, bob's WR, bob's own WR
    assert "first time" in sent[0]
    assert "PB" in sent[1] and "-0.500s" in sent[1]
    assert "new WR" in sent[2] and "beat ada by 1.000s" in sent[2]
    assert "improved own WR by 0.250s" in sent[3]
