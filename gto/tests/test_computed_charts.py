"""Marking a dealt preflop decision from the computed charts.

Two halves. ``solved_preflop.find`` has to match the exact hand or say it does
not, and that is tested against the real file's keys and sizes. What ``review``
then says is tested on charts made up here, because ``charts.json`` gets replaced
by better ones and a test that quotes its numbers would fail for being improved on.
"""

import json
import os
import re
import subprocess
import sys

import pytest

import bots
import price
import profiles
import ranges
import review
import solved_preflop as sp
from cards import parse
from table import Decision, Table, preflop_node
from test_review import _Priced

needs_charts = pytest.mark.skipif(not sp.available(), reason="no charts.json")

SEATS = ranges.POSITIONS[6]
BB = 25


class Dealt:
    """As much of a ``Table`` as the lookup reads."""

    def __init__(self, seats=6, stacks=None, streaks=None, bounty_on=False, sb=BB, bb=BB):
        order = ranges.POSITIONS[seats]
        self.sb, self.bb, self.bounty_on = sb, bb, bounty_on
        self.seat_names = [p.lower() for p in order]
        self.positions = dict(enumerate(order))
        stacks = {**{p: 200 for p in order}, **(stacks or {})}
        self.opened = {"stacks": {p.lower(): int(stacks[p] * bb) for p in order},
                       "streaks": {p.lower(): (streaks or {}).get(p, 0) for p in order}}
        self.bots = {}


def spot(line, pos, hole="AsKs", action="fold", to=0.0, table=None, streak=0, **kw):
    """``(table, decision)`` after ``line``, e.g. ``"UTG:f HJ:r2.5 CO:c"``."""
    table = table or Dealt()
    seat = {p: i for i, p in table.positions.items()}
    acts, level, put = [], 1.0, {p: 0.0 for p in seat}
    put["BB"], put["SB"] = 1.0, 1.0
    for tok in line.split():
        p, a = tok.split(":")
        if a[0] == "r":
            level = put[p] = float(a[1:])
        elif a == "c":
            put[p] = level
        acts.append({"seat": seat[p], "name": p.lower(), "street": "preflop",
                     "action": {"f": "fold", "x": "check", "c": "call", "r": "raise"}[a[0]],
                     "to": int(round(put[p] * table.bb)), "amount": 0, "pot_before": 0})

    class H:
        actions = acts
    d = dict(street="preflop", position=pos, node=preflop_node(H, table.positions),
             hole=parse(hole), board=[], pot=int(sum(put.values()) * table.bb),
             to_call=int((level - put[pos]) * table.bb), stack=5000,
             legal=[{"action": "raise", "min": 50, "max": 5000}], opponents=1,
             seats=len(seat), depth_bb=200.0, streak=streak, in_position=True,
             opponents_in=[], actions_before=acts, action=action,
             amount=int(to * table.bb))
    return table, Decision(**dict(d, **kw))


# --------------------------------------------------------- which chart


@needs_charts
@pytest.mark.parametrize("line, pos, key", [
    ("", "UTG", "rfi UTG"),
    ("UTG:f HJ:f CO:f BTN:f", "SB", "rfi SB"),
    ("UTG:f HJ:f CO:f BTN:f SB:x", "BB", "rfi BB"),
    ("UTG:f HJ:f CO:r2.5 BTN:f SB:f", "BB", "vs_rfi CO BB"),
    ("UTG:r2.5 HJ:c CO:f", "BTN", "vs_rfi UTG BTN HJ"),
    ("UTG:c HJ:f CO:f BTN:f SB:x", "BB", "limped UTG BB"),
])
def test_the_line_that_was_played_finds_its_own_chart(line, pos, key):
    got = sp.find(*spot(line, pos))
    assert got.chart.name == key and got.state == "base" and got.why is None


@needs_charts
def test_every_chart_is_found_by_the_line_it_was_made_from():
    """And under its own name, so no two lines share an answer."""
    seen = 0
    for state in ("base", "even"):
        for key in sp.nodes(state):
            path = sp._chart(state, key).path
            t = Dealt(bounty_on=state != "base")
            got = sp.find(*spot(path, key.split("|")[1] if key.startswith("vs_5bet")
                                else _hero(key), table=t))
            assert got is not None and got.chart.name == key.replace("|", " "), key
            assert not got.off
            seen += 1
    assert seen > 100


@pytest.mark.skipif(not sp.available(5), reason="no charts5.json")
def test_five_seat_hands_find_five_seat_charts():
    for state in ("base", "CO:1"):
        t = Dealt(seats=5, bounty_on=state != "base", streaks={"CO": 1} if state != "base" else None)
        for key in sp.nodes(state, 5):
            chart = sp._chart(state, key, 5)
            got = sp.find(*spot(chart.path, _hero(key), table=t))
            assert got is not None and got.chart is chart and got.seats == 5 and not got.off, key
        got = sp.find(*spot("HJ:f CO:r4", "BTN", table=t))
        assert got.chart is None and "2.2bb" in got.why


@pytest.mark.skipif(not sp.available(5, 100.0), reason="no charts5_100bb.json")
def test_a_hand_is_answered_at_its_own_depth_or_not_at_all():
    def ask(bb, line="HJ:f CO:r2.2", pos="BTN", **stacks):
        t = Dealt(seats=5, stacks={**{p: bb for p in SEATS[1:]}, **stacks})
        return sp.find(*spot(line, pos, table=t))
    for bb, solved in ((70, 100.0), (100, 100.0), (139, 100.0), (140, 200.0), (300, 200.0)):
        got = ask(bb)
        assert got.solved == solved and got.chart is sp._chart("base", "vs_rfi|CO|BTN", 5, solved)
    assert ask(69) is None and ask(301) is None
    # Two hundred deep against the blinds and a hundred against the opener: neither.
    assert ask(200, CO=100) is None
    for key in sp.nodes("base", 5, 100.0):
        chart = sp._chart("base", key, 5, 100.0)
        got = ask(100, chart.path, _hero(key))
        assert got is not None and got.chart is chart and not got.off, key


def _hero(key):
    kind, *rest = key.split("|")
    return {"rfi": lambda: rest[0], "limped": lambda: rest[1], "vs_rfi": lambda: rest[1],
            "vs_iso": lambda: rest[2], "vs_3bet": lambda: rest[0],
            "cold_3bet": lambda: rest[2], "vs_4bet": lambda: rest[1],
            "vs_5bet": lambda: rest[0]}[kind]()


@needs_charts
@pytest.mark.parametrize("table, line, pos", [
    (Dealt(seats=5, stacks={p: 60 for p in SEATS[1:]}), "HJ:f CO:f", "BTN"),
    (Dealt(stacks={p: 100 for p in SEATS}), "UTG:f HJ:f CO:f", "BTN"),
    (Dealt(seats=5, bounty_on=True, streaks={"CO": 2}), "HJ:f CO:f", "BTN"),
    (Dealt(seats=5, sb=10), "HJ:f CO:f", "BTN"),
    (Dealt(sb=10), "UTG:f HJ:f CO:f BTN:f", "SB"),
    (Dealt(stacks={"SB": 100}), "UTG:f HJ:f CO:f BTN:f", "SB"),
    (Dealt(stacks={p: 400 for p in SEATS}), "UTG:f", "HJ"),
    (Dealt(stacks={"UTG": 40}), "UTG:r2.5 HJ:f CO:f BTN:f SB:f", "BB"),
    (Dealt(bounty_on=True, sb=50, bb=50), "UTG:f", "HJ"),
    (Dealt(), "UTG:r2.5 HJ:c CO:r11 BTN:f SB:f", "BB"),
])
def test_no_chart_is_stretched_to_a_hand_it_is_not_about(table, line, pos):
    """Five-handed, unequal blinds, too short, too deep, a short raiser, other
    stakes with the bounty on, a squeeze: the marks these had before stand."""
    t, d = spot(line, pos, table=table)
    assert sp.find(t, d) is None
    d.sb_chips, d.bb_chips = table.sb, table.bb
    was = review._chart_line(d)[1]
    got = review.review_decision(d, spot=sp.find(t, d))
    label = {x.label: x for x in got.lines}
    assert "Preflop chart" not in label and label[was.label].text == was.text
    assert was.label != "Equilibrium" and "quilibrium" not in got.headline


@needs_charts
def test_the_depth_is_what_can_go_in_and_not_what_you_have():
    """600bb against people with 200 is a 200bb hand."""
    t, d = spot("UTG:f", "HJ", table=Dealt(stacks={"HJ": 600}))
    assert sp.find(t, d).chart is not None and sp.find(t, d).depth_bb == 200


@needs_charts
@pytest.mark.parametrize("bounty_on, streaks, state", [
    (False, {}, "base"), (False, {"CO": 3}, "base"), (True, {}, "even"),
    (True, {"CO": 1}, "CO:1"), (True, {"UTG": 1}, "UTG:1"),
])
def test_the_streak_picks_the_chart(bounty_on, streaks, state):
    t, d = spot("", "UTG", table=Dealt(streaks=streaks, bounty_on=bounty_on))
    got = sp.find(t, d)
    assert got.state == state and got.chart is sp._chart(state, "rfi|UTG")


@needs_charts
@pytest.mark.parametrize("wins", [2, 3, 7])
def test_two_wins_and_up_are_not_marked_from(wins):
    for who, streak in (("CO", 0), ("UTG", wins)):
        t, d = spot("", "UTG", table=Dealt(streaks={who: wins}, bounty_on=True),
                    streak=streak)
        got = sp.find(t, d)
        assert got.chart is None and "too rough" in got.why
        r = mark(d, got, [("fold", 0, 0), ("raise", 63, 3.0)], "fold")
        assert r.priced_by == "model" and "quilibrium" not in r.headline


def test_the_streak_is_the_one_you_were_dealt_in_with():
    """By the time a hand is reviewed the table's own streaks have moved on."""
    t, d = spot("", "UTG", table=Dealt(streaks={"CO": 1}, bounty_on=True))
    t.streaks = type("S", (), {"streak": {p.lower(): 9 for p in SEATS}})()
    if sp.available():
        assert sp.find(t, d).state == "CO:1"


@needs_charts
def test_a_raise_of_another_size_is_said_or_refused():
    """The file knows one open. Within the limit it is used and says so; past it
    there is no verdict, from these charts or from the older ones."""
    line, limit = "UTG:f HJ:f CO:r%s BTN:f SB:f", sp.SIZE_LIMIT
    was = sp.find(*spot(line % 2.5, "BB")).chart.sizes["call"]
    for x, used in ((was, True), (was * (1 + limit) - .05, True), (was * (1 - limit) + .05, True),
                    (was * (1 + limit) + .1, False), (was * (1 - limit) - .1, False), (3 * was, False)):
        t, d = spot(line % round(x, 2), "BB", action="call")
        got = sp.find(t, d)
        assert (got.chart is not None) == used, x
        said = review._Computed(d, got, BB).line().text
        assert ("%gbb" % was in said) == (x != was)
        r = mark(d, got, [("fold", 0, 0), ("call", 0, 1.0)], "call")
        assert "quilibrium" not in r.headline
        assert used or "too different" in r.headline and r.priced_by == "model"


# --------------------------------------------------------- what is said


def chart(freqs, evs, gap=None, unsure=False, seed=True, error=0.02, sizes=None):
    """A computed chart that says the same for every hand."""
    acts = list(evs)
    residual = "fold" if "fold" in acts else "check"
    s = sp.SolvedStrategy("made up", sp.CONFIDENCE, residual=residual, notes=[], **{
        a: ranges.Range({c: freqs.get(a, 0) for c in ranges.CLASSES})
        for a in acts if a != residual})
    s.evs = {a: [round(100 * v)] * 169 for a, v in evs.items()}
    lead = sorted(evs.values())
    s.gaps = [[round(1000 * (gap if gap is not None else lead[-1] - lead[-2]))] * 169,
              [round(1000 * error)] * 169]
    s.unsure, s.ev_error = bytes([255 if unsure else 0] * 22), error
    s.spreads = [0] * 169 if seed else None
    s.sizes = sizes or {a: None if a == "fold" else 2.5 for a in acts}
    s.path = ""
    return s


def mark(d, got, moves, yours, se=0.1, equity=0.3):
    return review._review_priced(d, BB, False, 5, _Priced(moves, yours, se=se, equity=equity),
                                 None, None, {}, got)


def judged(c, action, to=0.0, moves=None, equity=0.05, se=0.1, line="UTG:r2.5", pos="HJ", **kw):
    """The mark for ``action`` when the chart is ``c``, and the table pays little."""
    t, d = spot(line, pos, action=action, to=to, **kw)
    kind = "raise" if action == "raise" else action
    moves = moves or [("fold", 0, 0), ("call", 0, -0.5), ("raise", int(to * BB) or 200, -0.7)]
    if kind == "check":
        moves = [("check", 0, 0), ("raise", 75, .1)]
    return mark(d, sp.Spot(c, state="base", depth_bb=200), moves, kind, se=se, equity=equity)


CLEAR_FOLD = dict(freqs={}, evs={"fold": 0, "call": -0.9, "3bet": -0.4})


def test_a_clear_hand_is_judged_by_what_it_gives_up():
    r = judged(chart(**CLEAR_FOLD), "call")
    assert r.verdict == "error" and r.loss_bb == pytest.approx(0.9)
    assert "0.90bb" in r.headline and "folds this hand 100%" in r.headline
    assert r.priced_by == "chart" and r.best_bb - r.ev_bb == pytest.approx(r.loss_bb)
    r = judged(chart(**CLEAR_FOLD), "raise", to=2.5)
    assert r.verdict == "thin" and r.loss_bb == pytest.approx(0.4)
    assert judged(chart(**CLEAR_FOLD), "fold").verdict == "correct"


def test_it_is_never_a_mistake_because_it_is_rare():
    """Never played, and a twentieth of a big blind behind."""
    c = chart({"3bet": 1.0}, {"fold": 0, "call": 0.95, "3bet": 1.1}, error=0.02)
    assert c.standing("AKs") == "clear"
    r = judged(c, "call")
    assert r.verdict == "mixed" and r.loss_bb is None and "too little" in r.headline


@pytest.mark.parametrize("error, verdict", [(0.05, "thin"), (0.17, "mixed")])
def test_the_floor_moves_with_the_error(error, verdict):
    c = chart({"3bet": 1.0}, {"fold": 0, "call": 0.9, "3bet": 1.2}, gap=0.5, error=error)
    assert judged(c, "call").verdict == verdict


def test_the_floor_is_no_lower_than_what_the_chart_itself_gives_up(monkeypatch):
    c = chart({"3bet": 1.0}, {"fold": 0, "call": 0.8, "3bet": 1.2})
    monkeypatch.setattr(sp, "gain", lambda *a: 0.1)
    assert judged(c, "call").verdict == "thin"
    monkeypatch.setattr(sp, "gain", lambda *a: 0.45)
    assert judged(c, "call").verdict == "mixed"


def test_a_line_the_chart_takes_is_never_its_mistake():
    """Its frequencies and its values can disagree, and then it has not settled."""
    r = judged(chart({"3bet": 0.7, "call": 0.3}, {"fold": 0, "call": 0.2, "3bet": 1.2}), "call")
    assert r.verdict == "mixed" and "No verdict" in r.headline and r.loss_bb is None


def test_close_means_either_and_never_a_mistake():
    c = chart({"3bet": 1.0}, {"fold": 0, "call": 3.0, "3bet": 3.02}, error=0.01)
    assert c.standing("AKs") == "close"
    for action in ("call", "raise"):
        r = judged(c, action, to=2.5)
        assert r.verdict == "correct" and r.headline.startswith("Either is fine")
    r = judged(c, "fold", moves=[("fold", 0, 0), ("call", 0, 9.0)], equity=0.9)
    assert r.verdict == "mixed" and r.loss_bb is None and "3.02bb behind" in r.headline


@pytest.mark.parametrize("why", [dict(unsure=True), dict(seed=False), dict(gap=0.1, error=0.2)])
def test_an_unknown_hand_is_judged_on_the_price(why):
    c = chart({"3bet": 1.0}, {"fold": 0, "call": -2.0, "3bet": 2.0}, **why)
    assert c.standing("AKs") == "unknown"
    moves = [("fold", 0, 0), ("call", 0, 2.0), ("raise", 200, 1.0)]
    r = judged(c, "call", moves=moves)
    assert r.verdict == "correct" and r.priced_by == "model" and "no firm answer" in r.headline
    c = chart({"call": 1.0}, {"fold": 0, "call": -2.0, "3bet": 2.0}, **why)
    r = judged(c, "raise", to=8, moves=[("fold", 0, 0), ("call", 0, 9.0), ("raise", 200, -3.0)])
    assert r.verdict == "thin" and r.loss_bb is None
    assert "No chart covers" not in r.headline


@pytest.mark.parametrize("folds, equity, verdict", [
    (0.0, 0.05, "thin"), (0.04, 0.9, "thin"), (0.06, 0.9, "exploit"), (0.06, 0.05, "correct")])
def test_folding_an_unknown_hand(folds, equity, verdict):
    """Thin at the worst and never a cost. The chart may say it hardly ever folds."""
    c = chart({"call": 1 - folds}, {"fold": 0, "call": 2.0, "3bet": 1.0}, unsure=True)
    r = judged(c, "fold", moves=[("fold", 0, 0), ("call", 0, 24.8)], equity=equity)
    assert r.verdict == verdict and r.loss_bb is None, r.headline
    assert ("almost never folds" in r.headline) == (verdict == "thin")
    big = [s for s in r.headline.split(". ") if "24.80" in s]
    assert big and all("plays the rest" in s or "played well" in s for s in big)
    # The chart alone is not a reason: the price has to like playing on as well.
    r = judged(c, "fold", moves=[("fold", 0, 0), ("call", 0, -1.0)])
    assert r.verdict == "correct"


@needs_charts
def test_a_streak_chart_is_asked_only_whether_it_ever_folds():
    for wins in (2, 3):
        t, d = spot("", "UTG", hole="AsAh", streak=0,
                    table=Dealt(streaks={"CO": wins}, bounty_on=True))
        got = sp.find(t, d)
        assert got.chart is None and got.rough is sp._chart(f"CO:{wins}", "rfi|UTG")
        r = mark(d, got, [("fold", 0, 0), ("raise", 63, 30.0)], "fold")
        assert r.verdict == "thin" and r.loss_bb is None and r.priced_by == "model"
    # Another size is not this spot, on a streak or off it.
    for streaks in ({}, {"CO": 2}):
        got = sp.find(*spot("UTG:f HJ:f CO:r7 BTN:f SB:f", "BB",
                            table=Dealt(streaks=streaks, bounty_on=True)))
        assert got.chart is None and got.rough is None


@pytest.mark.parametrize("unsure", [False, True])
def test_folding_what_the_chart_folds_is_never_a_mistake(unsure):
    """However much this table would have paid for it."""
    moves = [("fold", 0, 0), ("call", 0, 9.0)]
    for folds in (1.0, 0.6, 0.3):
        c = chart({"call": 1 - folds}, {"fold": 0, "call": 2.0 if folds < 1 else -1.0,
                                        "3bet": -2.0}, unsure=unsure)
        r = judged(c, "fold", moves=moves, equity=0.9)
        assert r.verdict not in ("thin", "error") and r.loss_bb is None, (folds, r.headline)


def test_the_price_does_not_mark_down_what_an_unsure_chart_plays():
    """It likes a raise with nearly anything, and 100% of the chart said call."""
    c = chart({"call": 1.0}, {"fold": 0, "call": 1.0, "3bet": 0.9}, unsure=True)
    r = judged(c, "call", moves=[("fold", 0, 0), ("call", 0, 1.0), ("raise", 165, 4.0)])
    assert r.verdict == "mixed" and r.loss_bb is None
    assert "calls this 100%" in r.headline and "3.00bb better" in r.headline


def test_the_price_does_not_mark_a_size_before_the_flop():
    c = chart({"call": 1.0}, {"fold": 0, "call": 1.0, "3bet": 0.9}, unsure=True)
    r = judged(c, "raise", to=5, moves=[
        ("fold", 0, 0), ("call", 0, 0.5), ("raise", 125, 1.0), ("bet", 165, 4.0)])
    assert r.verdict == "correct" and r.loss_bb is None and "Sizes are not marked" in r.headline


def test_folding_what_the_chart_plays_is_a_mistake():
    c = chart({"call": 1.0}, {"fold": 0, "call": 0.8, "3bet": 0.1})
    r = judged(c, "fold")
    assert r.verdict == "error" and r.loss_bb == pytest.approx(0.8)


def test_beating_this_table_is_an_exploit_and_not_an_error():
    c, pays = chart(**CLEAR_FOLD), [("fold", 0, 0), ("call", 0, 1.5)]
    r = judged(c, "call", moves=pays, equity=0.9)
    assert r.verdict == "exploit" and r.loss_bb is None
    assert "0.90bb behind" in r.headline and "+1.50bb" in r.headline
    # Not if only good play afterwards made it one, nor if it is within the error.
    assert judged(c, "call", moves=pays, equity=0.05).verdict == "error"
    assert judged(c, "call", moves=pays, equity=0.9, se=0.9).verdict == "error"
    r = judged(c, "fold", moves=pays, equity=0.9)
    assert r.verdict == "exploit" and "no mistake" in r.headline and "+1.50bb" in r.headline


def test_your_own_size_is_compared_and_past_twice_it_is_not_marked():
    c = chart({"raise": 1.0}, {"fold": 0, "raise": 1.0}, sizes={"fold": None, "raise": 2.5})
    say = lambda to: judged(c, "raise", to=to, line="", pos="UTG", moves=[  # noqa: E731
        ("fold", 0, 0), ("raise", int(to * BB), 1.0)])
    assert "size" not in say(2.5).headline
    r = say(4)
    assert r.verdict == "correct" and "raises to 2.5bb and you made it 4.0bb" in r.headline
    r = say(9)
    assert "twice" in r.headline and r.priced_by == "model"


def test_a_limp_the_chart_was_not_offered():
    c = chart({}, {"fold": 0, "raise": -1.0})
    r = judged(c, "call", line="", pos="UTG", moves=[("fold", 0, 0), ("call", 0, 4.0)])
    assert r.verdict == "thin" and "not given a limp" in r.headline
    assert "quilibrium" not in r.headline


@needs_charts
@pytest.mark.parametrize("action, to", [("check", 0), ("raise", 3)])
def test_the_small_blind_guess_is_gone_from_a_matching_hand(action, to):
    t, d = spot("UTG:f HJ:f CO:f BTN:f", "SB", "Ks7d", action, to)
    r = review.review_decision(d, spot=sp.find(t, d))
    line = next(x for x in r.lines if x.label == "Preflop chart").to_dict()
    old = ranges.lookup(("rfi",), "SB", depth_bb=200)
    assert not any(n in (line["note"] or "") for n in old.notes)
    assert not any(x.label == "Equilibrium" for x in r.lines)


# ------------------------------------------------------------ honesty


@needs_charts
@pytest.mark.parametrize("line, pos", [("", "UTG"), ("UTG:f HJ:f CO:f BTN:f", "SB"),
                                       ("UTG:f HJ:f CO:r2.2 BTN:f SB:f", "BB"),
                                       ("UTG:c HJ:f CO:f BTN:f SB:x", "BB")])
def test_no_computed_mark_overclaims_or_argues_with_itself(line, pos):
    """Every hand, every action, from the real file."""
    kinds = (("check", 0), ("raise", 3)) if pos in ("SB", "BB") and ":r" not in line else (
        ("fold", 0), ("call", 0), ("raise", 2.5))
    for cls in ranges.CLASSES:
        a, b = ranges.class_combos(cls)[0]
        for action, to in kinds:
            t, d = spot(line, pos, action=action, to=to, hole="AsKs")
            d.hole = [a, b]
            moves = [(k, int(x * BB), 0.0 if k in ("fold", "check") else 0.4) for k, x in kinds]
            r = mark(d, sp.find(t, d), moves, action)
            said = next(x for x in r.lines if x.label == "Preflop chart").to_dict()
            assert said["confidence"] == "heuristic" and "not proven" in said["confidence_text"]
            text = r.headline + said["text"] + (said["note"] or "") + said["confidence_text"]
            assert "quilibrium" not in text and "solve" not in text.lower(), text
            assert not re.search("[\u00b7\u2013\u2014]", text)
            assert (r.loss_bb is not None) <= (r.verdict in ("thin", "error"))
            for x in re.findall(r"gives up about ([\d.]+)bb", r.headline):
                assert float(x) == pytest.approx(r.loss_bb, abs=0.006)


@needs_charts
def test_the_players_across_the_table_still_play_the_old_charts(monkeypatch):
    """Review only. Their play and the price of playing them must not move."""
    monkeypatch.setattr(sp, "lookup", lambda *a, **k: pytest.fail("the bots looked"))
    monkeypatch.setattr(sp, "_data", lambda *a: pytest.fail("the bots looked"))
    import random
    t = Table("you", [bots.Bot(p.copy(), random.Random(3)) for p in profiles.STRANGERS],
              rng=random.Random(3), seats=6)
    for _ in range(5):
        t.new_hand()
        while not t.hand.complete:
            t.hero_act({"action": "check" if t.hand.call_amount(0) == 0 else "call"})
        price.price_hand(t)


@needs_charts
def test_a_whole_dealt_hand_comes_back_marked_from_the_chart():
    """Through ``review_hand``, with and without a pricer, and after storage."""
    import random
    seen = 0
    for seed in range(12):
        rng = random.Random(seed)
        t = Table("you", [bots.Bot(p.copy(), rng) for p in profiles.STRANGERS],
                  rng=rng, seats=6, bounty_on=False)
        t.new_hand()
        while not t.hand.complete:
            t.hero_act({"action": "check" if t.hand.call_amount(0) == 0 else "fold"})
        t = Table.from_dict(json.loads(json.dumps(t.to_dict())))
        for r in review.review_hand(t):
            seen += any(x.label == "Preflop chart" for x in r.lines)
    assert seen > 5


@needs_charts
def test_the_file_is_cheap_to_hold():
    """Three workers on a small box. Measured in a process of its own."""
    code = ("import ranges, solved_preflop as sp, time\n"
            "def mb(): return next(int(x.split()[1]) for x in open('/proc/self/status')"
            " if x.startswith('VmRSS')) / 1024\n"
            "a = mb(); t = time.perf_counter(); sp.lookup(('rfi',), 'SB'); t = time.perf_counter() - t\n"
            "for s in sp.states():\n for k in sp.nodes(s): sp._chart(s, k)\n"
            "print(mb() - a, t)")
    if not os.path.exists("/proc/self/status"):
        pytest.skip("no /proc")
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True,
                         cwd=os.path.dirname(sp.__file__), check=True).stdout.split()
    assert float(out[0]) < 25 and float(out[1]) < 2, out
