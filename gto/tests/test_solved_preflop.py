"""The computed preflop charts, and what the loader is allowed to claim about them.

Three things are at stake. The file has to decode to playable strategies. The
**labels** have to stay modest: a six-player self-play run in a simplified game
is not a solved equilibrium, and ``review.py`` would tell a learner whatever the
chart says it is. And the charts have to have the shape poker forces on them, in
places where it is forced: aces never fold, a free check is never a fold, later
seats open wider.
"""

import os
import shutil
import subprocess
from pathlib import Path

import pytest

import ranges
import review
import solved_preflop as sp

SEATS = ranges.POSITIONS[6]
SRC = Path(sp.__file__).parent / "solver" / "preflop"

needs_charts = pytest.mark.skipif(not sp.available(), reason="charts.json is missing or still a draft")


def test_a_draft_is_not_served(tmp_path, monkeypatch):
    """Unfinished numbers, or a file that does not say, must read as no charts."""
    for meta in ('{"draft":true}', "{}"):
        path = tmp_path / "charts.json"
        path.write_text('{"meta":%s,"states":{"base":{}}}' % meta)
        monkeypatch.setattr(sp, "PATH", str(path))
        monkeypatch.delenv(sp.DRAFT_ENV, raising=False)
        sp._data.cache_clear()
        assert not sp.available()
    monkeypatch.undo()
    sp._data.cache_clear()


def charted():
    """Every node the trainer looks up today, as (node, hero)."""
    out = [(("rfi",), s) for s in SEATS[:5]]
    for i, a in enumerate(SEATS):
        for b in SEATS[i + 1:]:
            out += [(("vs_rfi", a), b), (("vs_3bet", b), a)]
    return out


@needs_charts
@pytest.mark.parametrize("node,hero", charted())
def test_every_node_the_trainer_uses_has_a_playable_chart(node, hero):
    chart = sp.lookup(node, hero)
    assert chart is not None
    for cls in ranges.CLASSES:
        f = chart.freqs(cls)
        assert sum(f.values()) == pytest.approx(1.0)
        assert min(f.values()) >= 0
        assert set(chart.ev(cls)) == set(f)


@needs_charts
def test_nothing_claims_to_be_solved():
    for key in sp.nodes():
        chart = sp._chart("base", key)
        assert chart.confidence == "heuristic"
        assert chart.confidence in review.CONFIDENCE_TEXT
        assert "Not a proven equilibrium" in " ".join(chart.notes)
    m = sp.meta()
    assert m["best_response_gain_bb"] and m["limits"]


@needs_charts
def test_action_names_are_the_ones_review_maps():
    for node, hero in charted():
        have = set(sp.lookup(node, hero).freqs("AA"))
        want = {"rfi": {"raise", "call", "check", "fold"}, "vs_rfi": {"3bet", "call", "fold"},
                "vs_3bet": {"4bet", "call", "fold"}}[node[0]]
        assert have <= want


@needs_charts
def test_the_free_check_is_never_a_fold():
    for hero in ("SB", "BB"):
        chart = sp.lookup(("rfi",), hero)
        assert chart.residual == "check"
        assert "fold" not in chart.freqs("72o")


@needs_charts
def test_folding_is_worth_nothing_and_aces_never_do_it():
    for node, hero in charted():
        chart = sp.lookup(node, hero)
        if chart.residual != "fold":
            continue
        assert chart.freqs("AA")["fold"] < 0.01
        assert abs(chart.ev("AA")["fold"]) < 0.02
        assert chart.loss("AA", "fold") > 1.0


@needs_charts
def test_opening_widens_with_position():
    width = [100 - ranges.Range({c: sp.lookup(("rfi",), s).freqs(c)["fold"] for c in ranges.CLASSES}).pct()
             for s in ("UTG", "HJ", "CO", "BTN")]
    assert width == sorted(width)
    assert 12 < width[0] < 35 and 35 < width[3] < 80


@needs_charts
def test_only_hands_that_are_settled_can_be_marked():
    seen = set()
    for node, hero in charted():
        chart = sp.lookup(node, hero)
        for cls in ranges.CLASSES:
            lead, error = chart.gap(cls)
            how = chart.standing(cls)
            seen.add(how)
            if how == "clear":
                assert lead >= 2 * error and not chart.uncertain(cls)
                assert chart.spread(cls) <= 0.15
                values = chart.ev(cls)
                assert chart.freqs(cls)[max(values, key=values.get)] >= 0.5
            elif how == "close":
                assert lead + 2 * error <= sp.CLOSE_BB
    assert seen == {"clear", "close", "unknown"}
    assert sp.lookup(("rfi",), "UTG").standing("AA") == "clear"


@needs_charts
def test_declines_rather_than_guesses():
    assert sp.lookup(("rfi",), "CO", depth_bb=60) is None
    assert sp.lookup(("rfi",), "CO", equal_blinds=False) is None
    assert sp.lookup(("vs_rfi", "BB"), "CO") is None
    with pytest.raises(ValueError):
        sp.lookup(("rfi",), "UTG", seats=5)


@needs_charts
def test_five_seats_are_never_answered_from_six(monkeypatch):
    six = sp.lookup(("rfi",), "HJ", seats=6)
    five = sp.lookup(("rfi",), "HJ", seats=5)
    assert five is not six
    assert "six" in six.notes[0] and "five" not in six.notes[0]
    monkeypatch.setattr(sp, "PATH5", "/nonexistent")
    sp._data.cache_clear(), sp._decoded.cache_clear()
    try:
        assert sp.lookup(("rfi",), "HJ", seats=5) is None
        assert sp.lookup(("rfi",), "HJ", seats=6) is not None
    finally:
        monkeypatch.undo()
        sp._data.cache_clear(), sp._decoded.cache_clear()


def test_each_file_is_held_once():
    """``f()`` and ``f(6)`` are two entries to ``lru_cache``: 13MB twice, once."""
    sp._data.cache_clear()
    sp.available(), sp.meta(), sp.states(6), sp.nodes(), sp.lookup(("rfi",), "CO")
    assert sp._data.cache_info().currsize == 1


@needs_charts
@pytest.mark.parametrize("seats, solved", [(6, 200.0), (5, 200.0), (5, 100.0)])
def test_no_two_actions_share_a_name(seats, solved):
    """A call of 15.1312 was once a raise over a bet written as 15.13: the chart lost
    its call, and folding and calling hands were judged by what a raise was worth."""
    if not sp.available(seats, solved):
        pytest.skip("no such charts")
    for state, charts in sp._data(seats, solved)["states"].items():
        for key, raw in charts.items():
            assert len(set(raw["a"])) == len(raw["a"]), (state, key)
            if key.startswith("vs_"):
                assert "call" in raw["a"], (state, key)


def test_every_depth_belongs_to_one_solve_or_none():
    got = {x: sp.solved_for(x) for x in (0, 69.9, 70, 100, 139.9, 140, 200, 300, 300.1)}
    assert got == {0: None, 69.9: None, 70: 100.0, 100: 100.0, 139.9: 100.0,
                   140: 200.0, 200: 200.0, 300: 200.0, 300.1: None}


@needs_charts
def test_a_missing_depth_is_not_answered_by_the_other_one(monkeypatch):
    for seats in (5, 6):
        monkeypatch.setattr(sp, "PATH5_100", "/nonexistent")
        sp._data.cache_clear(), sp._decoded.cache_clear()
        try:
            assert sp.lookup(("rfi",), "CO", seats=seats, depth_bb=100) is None
            assert sp.lookup(("rfi",), "CO", seats=seats, depth_bb=200) is not None
        finally:
            monkeypatch.undo()
            sp._data.cache_clear(), sp._decoded.cache_clear()


# ------------------------------------------------------------- five seats

FIVE = ranges.POSITIONS[5]
needs_five = pytest.mark.skipif(not sp.available(5), reason="charts5.json is missing or still a draft")


def five_charted(state, depth=200):
    out = [(("rfi",), s) for s in FIVE]
    for i, a in enumerate(FIVE):
        for b in FIVE[i + 1:]:
            out += [(("vs_rfi", a), b), (("vs_3bet", b), a)]
    kw = {} if state == "base" else {"bounty": True, "streaker": state[:-2], "streak": 1}
    return [(node, hero, sp.lookup(node, hero, seats=5, depth_bb=depth, **kw))
            for node, hero in out]


@pytest.mark.parametrize("depth", [200, 100])
@pytest.mark.parametrize("state", ["base"] + [f"{s}:1" for s in FIVE])
def test_the_five_seat_charts_have_the_shape_poker_forces(state, depth):
    if state not in sp.states(5, float(depth)):
        pytest.skip("no such charts")
    found = [(n, h, c) for n, h, c in five_charted(state, depth) if c is not None]
    assert len(found) >= (25 if state == "base" else 20)
    for node, hero, chart in found:
        assert chart.confidence == "heuristic" and f"five seats, {depth}bb" in chart.notes[0]
        for cls in ranges.CLASSES:
            f = chart.freqs(cls)
            assert sum(f.values()) == pytest.approx(1.0) and min(f.values()) >= 0
            assert set(chart.ev(cls)) == set(f)
            if chart.standing(cls) == "clear":
                values = chart.ev(cls)
                assert f[max(values, key=values.get)] >= 0.5 and chart.spread(cls) <= 0.15
        if chart.residual == "fold":
            assert chart.freqs("AA")["fold"] < 0.01 and chart.loss("AA", "fold") > 1.0
        else:
            assert hero in ("SB", "BB") and node == ("rfi",)


@needs_five
def test_the_five_seat_charts_are_at_the_sizes_the_bots_use():
    """``Table._legalise``: the bet plus three fifths of the pot."""
    assert sp.lookup(("rfi",), "CO", seats=5).sizes["raise"] == pytest.approx(2.2)
    assert sp.lookup(("vs_rfi", "CO"), "BTN", seats=5).sizes["3bet"] == pytest.approx(4.72)
    assert sp.meta(5)["best_response_gain_bb"].keys() == set(FIVE) and sp.meta(5)["limits"]


@needs_five
def test_five_seat_openings_widen_with_position_and_with_a_streak():
    def width(pos, **kw):
        c = sp.lookup(("rfi",), pos, seats=5, **kw)
        return sum(ranges.combos_of(h) * (1 - c.freqs(h)["fold"]) for h in ranges.CLASSES) / 13.26
    seats = FIVE[:3]
    assert width("HJ") < width("CO") < width("BTN")
    for s in seats:
        assert width(s, bounty=True, streaker=s, streak=1) > width(s) + 5


@needs_charts
def test_a_streak_widens_the_player_who_is_on_it():
    if "BTN:2" not in sp.states():
        pytest.skip("no streak charts")
    def width(**kw):
        c = sp.lookup(("rfi",), "BTN", **kw)
        return 100 - ranges.Range({h: c.freqs(h)["fold"] for h in ranges.CLASSES}).pct()
    assert width(bounty=True, streaker="BTN", streak=2) > width() + 5
    assert "BTN:4" in sp.states()
    assert sp.lookup(("rfi",), "BTN", bounty=True, streaker="BTN", streak=9) is not None


@pytest.mark.exhaustive
def test_the_solver_and_its_evaluator_are_right(tmp_path):
    """Builds the C++ and runs it on games with known answers. A few minutes."""
    cxx = shutil.which("clang++") or shutil.which("g++")
    if not cxx:
        pytest.skip("no compiler")
    subprocess.run(["make", f"CXX={cxx}", f"OUT={tmp_path}"], cwd=SRC, check=True, capture_output=True)
    subprocess.run([os.path.join(tmp_path, "toys")], check=True, capture_output=True)
    from cards import RANKS, make
    from evaluator import evaluate
    out = subprocess.run([os.path.join(tmp_path, "preflop"), "evalcheck", "n=5000"],
                         check=True, capture_output=True, text=True).stdout
    rows = []
    for line in out.splitlines():
        text, score = line.split()
        cards = [make(RANKS.index(text[i]), "cdhs".index(text[i + 1])) for i in range(0, len(text), 2)]
        rows.append((evaluate(cards), int(score)))
    rows.sort()
    for a, b in zip(rows, rows[1:]):
        assert (a[0] == b[0]) == (a[1] == b[1]) and a[1] <= b[1]
