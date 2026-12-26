"""The lap searcher in `driver/`: its laps have to be the game's laps, and must stay offline.

The search itself is C++ and is not run here. What is checked is what it hands over: a
saved lap, driven again by the game's own code and judged by the real anti-cheat, and
(where there is a compiler) that the C++ car is the same car to the last bit.
"""
import os
import re
import shutil
import sys

import pytest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DRIVER = os.path.join(HERE, "driver")
sys.path.insert(0, DRIVER)

pytest.importorskip("quickjs")
import official                                                # noqa: E402
import tracks                                                  # noqa: E402

LAPS = os.path.join(DRIVER, "laps")


def saved():
    return sorted(os.listdir(LAPS)) if os.path.isdir(LAPS) else []


@pytest.mark.slow
def test_a_searched_lap_passes_the_anti_cheat_and_beats_the_record():
    t = tracks.get("sunrise")
    _, inputs = official.read_lap(os.path.join(LAPS, "sunrise"))
    lap, res = official.judge(t, inputs)
    assert res["ok"], res["reason"]
    assert not lap["respawns"]
    assert lap["time"] < official.target("sunrise", t)[0]


@pytest.mark.slow
def test_a_lap_with_a_wrong_time_is_refused():
    """The judge is `verify.check_run` itself, so it has to be able to say no."""
    import runcheck
    import verify
    t = tracks.get("sunrise")
    _, inputs = official.read_lap(os.path.join(LAPS, "sunrise"))
    lap, _ = official.judge(t, inputs)
    # Same hands, a car placed elsewhere half way round.
    ghost = [list(f) for f in lap["ghost"]]
    anchors = [list(a) if isinstance(a, list) else a for a in lap["anchors"]]
    cut = [b ^ 8 if i > 600 else b for i, b in enumerate(lap["inputs"])]
    res = verify.check_run(t, int(lap["time"]), lap["splits"], runcheck.pack_ghost(ghost),
                           runcheck.pack_verify(cut, anchors))
    assert not res["ok"]


def test_every_saved_lap_is_for_a_track_and_is_plain_input_bytes():
    assert saved()
    slugs = {t["slug"] for t in tracks.TRACKS}
    for s in saved():
        ms, inputs = official.read_lap(os.path.join(LAPS, s))
        assert s in slugs
        assert 0 < ms / 1000 * 120 - 240 < len(inputs) + 240
        assert all(0 <= b < 32 for b in inputs)


def test_the_driver_cannot_reach_the_board():
    """No database, no socket, no submit: these laps must never become records."""
    # Whole statements, not words: the docstrings are allowed to say what it does not do.
    bad = re.compile(r"^\s*(import|from)\s+(app|models|requests|socket|urllib|http|flask)\b"
                     r"|urlopen|/api/run['\"]", re.M)
    for f in ("official.py", "export.py", "parity.py", "page/build.py"):
        with open(os.path.join(DRIVER, f)) as g:
            assert not bad.search(g.read()), f


@pytest.mark.slow
@pytest.mark.skipif(not shutil.which("g++"), reason="needs a C++ compiler")
def test_the_cpp_car_is_the_games_car(tmp_path):
    import subprocess
    subprocess.run(["make", "-s", "-C", DRIVER, "BIN=" + str(tmp_path), str(tmp_path / "parity")], check=True)
    import parity
    old, parity.BIN = parity.BIN, str(tmp_path)
    try:
        assert parity.main([str(tmp_path), "sunrise"]) == 0
    finally:
        parity.BIN = old
