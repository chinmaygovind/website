"""The computer's lap as a ghost: offered where there is a file, and never a time.

`driver/publish_ghosts.py` writes `tracks/<slug>/claude.json` and `app._claude_lap`
serves it. The lap in here is made up and lives in a temp folder, so none of this
depends on which tracks have a real one.
"""

import json
import os
import re
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import jsrt                                                   # noqa: E402
import runcheck                                               # noqa: E402
import tracks                                                 # noqa: E402
from conftest import boot_app, close_app                      # noqa: E402
from driver import publish_ghosts as pub                      # noqa: E402
from test_rules_js import GAME_JS, _ctx, _fn                  # noqa: E402

FRAMES = [[i * 1.0, 0.5, 0.0, 0.0, 0.0, 0.0, 1.0, 0, 1] for i in range(244)]


def _lap(**over):
    return dict({"slug": "sunrise", "state": "done", "time": 16238,
                 "splits": [3833, 7567, 12567], "ghost": FRAMES, "inputs": [1, 2],
                 "anchors": [[1]], "respawns": 0, "missed": False,
                 "verify": {"ok": True}}, **over)


@pytest.fixture()
def env(tmp_path, monkeypatch):
    """The app, looking for `claude.json` in a folder where only sunrise has one."""
    A, path = boot_app(verify="0")
    for slug in ("sunrise", "twist"):
        (tmp_path / slug).mkdir()
    pub.publish("sunrise", _lap(), str(tmp_path))
    monkeypatch.setattr(A.tracks_mod, "HERE", str(tmp_path))
    A._claude_laps.clear()
    yield A
    close_app(path, verify="0")


# --- what may be published ---------------------------------------------------

@pytest.mark.parametrize("over", [
    {"verify": {"ok": False}}, {"verify": {}}, {"verify": None}, {"verify": {"ok": "yes"}},
    {"respawns": 1}, {"respawns": None}, {"state": "running"}, {"missed": True},
    {"slug": "twist"}])
def test_a_lap_that_is_not_clean_is_refused(tmp_path, over):
    (tmp_path / "sunrise").mkdir()
    with pytest.raises(ValueError):
        pub.publish("sunrise", _lap(**over), str(tmp_path))
    assert not (tmp_path / "sunrise" / "claude.json").exists()


def test_what_is_written_is_the_ghost_and_not_the_evidence(tmp_path):
    """Inputs and anchors are what `/api/run` checks a lap against, so shipping them
    would be handing out a lap that passes."""
    (tmp_path / "sunrise").mkdir()
    got = json.load(open(pub.publish("sunrise", _lap(), str(tmp_path))))
    assert set(got) == {"note", "time_ms", "splits", "stamp", "ghost"}
    assert "computer" in got["note"]
    assert len(runcheck.unpack_ghost(got["ghost"])) == len(FRAMES)


def test_every_shipped_lap_still_fits_its_track():
    for slug, track in tracks.BY_SLUG.items():
        path = os.path.join(tracks.HERE, slug, "claude.json")
        if not os.path.exists(path):
            continue
        lap = json.load(open(path))
        assert lap["stamp"] == tracks.stamp(track), (
            "%s has moved since its claude.json was driven - search it again or "
            "delete the file" % slug)
        assert len(runcheck.unpack_ghost(lap["ghost"])) > 2


# --- what the game is told ----------------------------------------------------

def test_the_lap_is_served_and_says_a_bot_drove_it(env):
    c = env.app.test_client()
    assert c.get("/api/track/sunrise").get_json()["claude_ms"] == 16238
    d = c.get("/api/ghost/sunrise?who=claude").get_json()
    assert d["time_ms"] == 16238 and len(d["ghost"]) == len(FRAMES) and d["hz"] == 15
    assert "bot" in d["who"]


def test_no_file_is_no_option(env):
    """And never somebody's own PB, which is what an unknown `who` falls to."""
    c = env.app.test_client()
    assert c.get("/api/track/twist").get_json()["claude_ms"] is None
    assert c.get("/api/ghost/twist?who=claude").get_json()["ghost"] is None


def test_a_track_that_moved_takes_the_lap_away(env, tmp_path):
    path = tmp_path / "sunrise" / "claude.json"
    path.write_text(json.dumps(dict(json.loads(path.read_text()), stamp="old")))
    assert env._claude_lap("sunrise") is None


def test_the_lap_is_on_no_board_and_in_no_table(env):
    A, c = env, env.app.test_client()
    c.get("/api/ghost/sunrise?who=claude")
    assert c.get("/api/board/sunrise").get_json()["rows"] == []
    assert c.get("/api/track/sunrise").get_json()["record_ms"] is None
    assert c.get("/api/ghost/sunrise?who=wr").get_json()["ghost"] is None
    for page in ("/track/sunrise", "/leaderboard"):
        html = c.get(page).get_data(as_text=True)
        assert "Claude" not in html and "16.238" not in html
    with A.app.app_context():
        assert A.DriveTime.query.count() == 0
        assert A.DriveRunCheck.query.count() == 0


def test_the_choice_is_not_an_account_setting(env):
    assert env._clean_prefs({"ghost": "claude"}) == {}


@pytest.mark.parametrize("entry", ["/solo/sunrise", "/solo/sunrise?portal=crazygames"])
def test_solo_offers_it_in_both_builds_hidden_until_the_game_says(env, entry):
    html = env.app.test_client().get(entry, follow_redirects=True).get_data(as_text=True)
    assert re.search(r'data-ghost="claude"[^>]*hidden', html)
    assert re.search(r'id="claudeLap" hidden', html)


# --- what the game does with it -----------------------------------------------

STUB = """
CFG = {mode: 'solo'};
var S = {track: {slug: 'sunrise', claude_ms: 16238}, ghostMode: 'wr'};
var wrote = [], asked = [];
var GHOST_CYCLE = ['off', 'me', 'wr'], GHOST_CYCLE_ROOM = ['off', 'me', 'pole', 'wr'],
    GHOST_CYCLE_DRAFT = ['off'];
function $(id) { return id === 'ghostOpts' ? {querySelectorAll: () => []} : null; }
function rememberPref(k, v) { wrote.push(v); }
function ghostKey() { return 'drive.ghost'; }
function loadGhost(who) { asked.push(who); }
function showGhostNow() {} function toast() {} function ghostDescription() {}
"""


@pytest.mark.skipif(not jsrt.HAVE_QUICKJS, reason="needs the optional quickjs package")
def test_the_key_reaches_it_only_alone_on_a_track_that_has_one():
    ctx = _ctx(STUB)
    ctx.eval(_fn("hasClaude") + _fn("nextGhostMode"))
    assert ctx.eval("nextGhostMode()") == "claude"
    ctx.eval("S.track.claude_ms = null")
    assert ctx.eval("nextGhostMode()") == "off"
    ctx.eval("S.track.claude_ms = 16238; CFG.mode = 'room'")
    assert ctx.eval("nextGhostMode()") == "off"


@pytest.mark.skipif(not jsrt.HAVE_QUICKJS, reason="needs the optional quickjs package")
def test_choosing_it_loads_the_lap_and_writes_nothing_down():
    ctx = _ctx(STUB)
    ctx.eval(_fn("setGhostMode"))
    ctx.eval("setGhostMode('claude')")
    assert ctx.eval("asked.join()") == "claude" and ctx.eval("wrote.length") == 0
    ctx.eval("setGhostMode('wr')")
    assert ctx.eval("wrote.join()") == "wr"


def test_the_visible_words_use_no_middle_dot():
    src = open(GAME_JS).read()
    for line in src.splitlines():
        if "laude" in line:
            assert "·" not in line and "&middot;" not in line, line
