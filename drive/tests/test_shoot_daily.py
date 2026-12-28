"""The daily reel names whoever won the day, not whoever tops the board since."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools"))

from shoot_daily import day_board  # noqa: E402


def row(name, ms):
    return {"id": ms, "name": name, "time_ms": ms, "has_ghost": True}


def car(name, ms):
    return {"name": name, "ms": ms, "hz": 15, "color": "#fff", "livery": None, "frames": [name, ms]}


def test_a_lap_after_midnight_does_not_win_the_day():
    rows = [row("late", 25987), row("winner", 26001), row("third", 26200)]
    cars = [car("winner", 26001), car("late", 26137), car("late", 26174), car("third", 26200)]
    got = day_board(rows, cars)
    assert [(r["name"], r["time_ms"]) for r in got] == [
        ("winner", 26001), ("late", 26137), ("third", 26200)]
    assert "replay" not in got[0]
    # Their board row is the later lap, so the day's own is what gets filmed.
    assert got[1]["replay"]["ghost"] == ["late", 26137]


def test_guests_and_refused_laps_are_not_on_it():
    got = day_board([row("a", 30000)], [car("Guest", 20000), car("a", 25000), car("a", 30000)])
    assert [(r["name"], r["time_ms"]) for r in got] == [("a", 30000)]
