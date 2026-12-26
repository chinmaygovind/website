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
def test_five_handed_is_six_handed_with_utg_folded():
    assert sp.lookup(("rfi",), "HJ", seats=5) is sp.lookup(("rfi",), "HJ", seats=6)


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
