"""Preflop charts for this exact game, computed rather than transcribed.

``ranges.py`` moves published half-blind charts towards an equal-blind game by
argument. This module reads ``solver/preflop/charts.json``, which was made by
playing the game itself: six seats (``charts5.json``: five; ``charts5_100bb.json``:
five with 100bb), both blinds one big blind, 200bb, no rake,
limping allowed, and postflop played out inside the solve on bucketed hands with
a small menu of bet sizes. ``solver/preflop/README.md`` has the method.

**What these charts are not.** They are the average strategy of a six-player
self-play run in a simplified game. With more than two players such a run is not
guaranteed to approach an equilibrium, the hand buckets lose information, and
bets come in a handful of sizes. ``META`` records what a trained opponent could
still win against each seat *inside* that simplified game; nobody has measured
the loss from the simplification itself. So a chart from here must not be
presented as ``solver``. In ``review.py``'s present vocabulary the only label
that does not overclaim is ``heuristic``, which is what every chart carries;
``PROVENANCE`` is the sentence to print, and ``METHOD`` a machine-readable tag
for whoever adds a better-fitting label.

Lookups take the same nodes as ``ranges.lookup`` and return a
``ranges.Strategy``, so this can stand in for it:

    lookup(("rfi",), "CO")                        folded to hero
    lookup(("vs_rfi", "CO"), "BB")                one raise, hero still to act
    lookup(("vs_3bet", "BB"), "CO")               hero opened, BB three-bet

Differences worth knowing before wiring it in:

* Charts are keyed by the exact seats, not by ``ranges``' buckets. Six seats and
  five are separate solves in separate files, and neither stands in for the other.
* ``rfi`` may contain a ``call`` action, a limp. ``ranges`` has none.
* The small blind first in, and the big blind after it checks, have ``check``
  as the residual action and never fold.
* More nodes exist: ``callers=`` for a raise somebody has called, and the kinds
  ``limped``, ``vs_iso``, ``cold_3bet``, ``vs_4bet`` and ``vs_5bet``.
* ``ev()`` gives each action's value in big blinds from the decision onwards, so
  folding is always 0. ``standing()`` says whether a hand is clear, close, or
  not known well enough to mark; only clear hands may be called mistakes.
* ``streaker``/``streak`` pick the chart for a table where that seat is on a
  winning streak. Only one player can be: everyone else lost the last hand.
"""

import base64
import json
import os
import struct
from functools import lru_cache

import ranges

PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                    "solver", "preflop", "charts.json")
#: The five-seat game has a file of its own, solved at the sizes this table's bots
#: really raise to. It is read the first time a five-seat hand is looked up.
PATH5 = os.path.join(os.path.dirname(PATH), "charts5.json")
#: Five seats again, with 100bb.
PATH5_100 = os.path.join(os.path.dirname(PATH), "charts5_100bb.json")

METHOD = "selfplay-abstraction"
CONFIDENCE = "heuristic"
_WORD = {5: "five", 6: "six"}
PROVENANCE = (
    "Computed for this game (equal blinds, {0} seats, {1:g}bb) by {0}-player "
    "self-play with postflop simplified to hand groups and a few bet sizes. "
    "Not a proven equilibrium: none can be proven with more than two players."
)

#: Depth the charts were solved at, unless another is asked for.
SOLVED_BB = 200.0
#: Every depth there is a solve for, and the depths that solve answers for: from
#: the first up to but not including the second. Outside them the lookup declines,
#: as ``ranges`` does for a node it lacks. No depth is in two, and a hand whose own
#: solve is missing gets nothing: the other one is never asked instead.
DEPTHS = {200.0: (140.0, 300.0 + 1e-9), 100.0: (70.0, 140.0)}


def solved_for(depth_bb):
    """The solve that answers for a hand this deep, as its depth, or ``None``."""
    return next((s for s, (low, high) in DEPTHS.items() if low <= depth_bb < high), None)

#: A gap that is certainly (two standard errors) under this is "either is fine".
CLOSE_BB = 0.10

_INDEX = {c: i for i, c in enumerate(ranges.CLASSES)}


class SolvedStrategy(ranges.Strategy):
    """A ``ranges.Strategy`` that also knows what each action is worth."""

    evs = None
    unsure = None
    moved = None
    spreads = None
    gaps = None
    ev_error = None
    gain_bb = None
    reach = None
    sizes = None
    path = None
    method = METHOD

    def ev(self, cls):
        """``{action: big blinds}`` from here on, folding being 0; None if absent.

        Differences are what these are for. ``ev_error`` is the typical sampling
        error of one figure, before any error from the simplified game.
        """
        if self.evs is None:
            return None
        i = _INDEX[cls]
        return {a: row[i] / 100.0 for a, row in self.evs.items()}

    def uncertain(self, cls):
        """True when this hand's answer here should not be held against anybody.

        Either another solve of the same game played it differently by more than
        15 points, or its two best actions are worth the same within the error
        of measuring them. ``moved`` is None when no second solve covers this
        chart; then only the second reason was tested.
        """
        if self.unsure is None:
            return None
        i = _INDEX[cls]
        return bool(self.unsure[i // 8] >> i % 8 & 1)

    def spread(self, cls):
        """How far apart (0 to 1) the most different seeds are here, or None."""
        return None if self.spreads is None else self.spreads[_INDEX[cls]] / 100.0

    def gap(self, cls):
        """``(lead, error)`` in bb of the best action over the next, or None.

        The error is one standard error of the measurement. It does not include
        what bucketing and the short bet menu get wrong, which nobody has measured.
        """
        if self.gaps is None:
            return None
        i = _INDEX[cls]
        return self.gaps[0][i] / 1000.0, self.gaps[1][i] / 1000.0

    def standing(self, cls):
        """How firmly this hand may be marked: ``clear``, ``close`` or ``unknown``.

        ``close``: whichever of the two best actions you take costs next to
        nothing, and that is known. ``unknown``: it might or might not. Only
        ``clear`` hands may be called a mistake, and then only by an action that
        ``loss`` says is a mistake: a hand can be close between calling and
        raising and still be a disaster to fold.

        Two more things make a hand ``unknown``: no second seed covers the chart,
        or the action the chart mostly plays is not the one its EVs rank first.
        The EVs assume the hand is played perfectly afterwards and the chart was
        learned while it was not, so where they disagree neither is an answer.
        """
        g = self.gap(cls)
        if g is not None and g[0] + 2 * g[1] <= CLOSE_BB:
            return "close"
        if g is None or self.uncertain(cls) or g[0] < 2 * g[1] or self.spreads is None:
            return "unknown"
        values, freqs = self.ev(cls), self.freqs(cls)
        if freqs.get(max(values, key=values.get), 0) < 0.5:
            return "unknown"
        return "clear"

    def loss(self, cls, action):
        """What choosing ``action`` gives up against the best one, in bb."""
        ev = self.ev(cls)
        return None if ev is None or action not in ev else max(ev.values()) - ev[action]


#: Set to ``1`` to read a file still marked as a draft. For whoever is making the
#: charts; nothing that marks a player's decisions may set it.
DRAFT_ENV = "GTO_PREFLOP_DRAFT"


@lru_cache(maxsize=3)
def _data(seats, solved):
    """The file for that many seats and that depth, or None if missing or a draft."""
    path = {(6, 200.0): PATH, (5, 200.0): PATH5, (5, 100.0): PATH5_100}.get((seats, solved))
    if path is None:
        return None
    try:
        with open(path) as f:
            d = json.load(f)
    except FileNotFoundError:
        return None
    if d["meta"].get("draft", True) and os.environ.get(DRAFT_ENV) != "1":
        return None
    return d


def available(seats=6, solved=SOLVED_BB):
    return _data(seats, solved) is not None


def meta(seats=6, solved=SOLVED_BB):
    """Method, dates, iteration counts, measured deviation gains and limits."""
    d = _data(seats, solved)
    return dict(d["meta"]) if d else {}


def states(seats=6, solved=SOLVED_BB):
    """Every streak state there is a chart set for, ``"base"`` included."""
    d = _data(seats, solved)
    return sorted(d["states"]) if d else []


def _state(streaker, streak, bounty):
    if not bounty:
        return "base"
    if streaker is None or streak <= 0:
        return "even"
    return f"{streaker}:{min(int(streak), 4)}"


def key_for(node, hero, callers=(), limpers=()):
    """The chart key for a node, seats in the order they acted."""
    kind = node[0]
    tail = f"|{'+'.join(callers)}" if callers else ""
    if kind == "rfi":
        return f"rfi|{hero}"
    if kind == "limped":
        return f"limped|{'+'.join(limpers)}|{hero}" if limpers else None
    if kind == "vs_rfi":
        if limpers:
            return f"vs_iso|{'+'.join(limpers)}|{node[1]}|{hero}{tail}"
        return f"vs_rfi|{node[1]}|{hero}{tail}"
    if kind == "vs_3bet":
        return f"vs_3bet|{hero}|{node[1]}{tail}"
    if kind == "cold_3bet":
        return f"cold_3bet|{node[1]}|{node[2]}|{hero}{tail}"
    if kind in ("vs_4bet", "vs_5bet"):
        a, b = (node[1], hero) if kind == "vs_4bet" else (hero, node[1])
        return f"{kind}|{a}|{b}{tail}"
    raise ValueError(f"unknown preflop node {node!r}")


#: A decoded chart takes a quarter of a millisecond to make again and there are 1,600
#: of them, which each of three workers would hold. So few are kept.
@lru_cache(maxsize=128)
def _decoded(state, key, seats, solved):
    d = _data(seats, solved)
    raw = d and d["states"].get(state, {}).get(key)
    if not raw:
        return None
    acts = raw["a"]
    rows = [base64.b64decode(r) for r in raw["f"]]
    residual = "fold" if "fold" in acts else "check"
    weights = {}
    for i, cls in enumerate(ranges.CLASSES):
        total = sum(r[i] for r in rows) or 1
        for a, r in zip(acts, rows):
            if a != residual and r[i]:
                weights.setdefault(a, ranges.Range())[cls] = r[i] / total
    actions = {a: weights.get(a, ranges.Range()) for a in acts if a != residual}
    s = SolvedStrategy(key.replace("|", " "), CONFIDENCE, residual=residual,
                       notes=[PROVENANCE.format(_WORD[seats], solved)], **actions)
    if "ev" in raw:
        s.evs = {a: struct.unpack("<169h", base64.b64decode(e))
                 for a, e in zip(acts, raw["ev"])}
        s.ev_error = raw.get("se")
    if "unsure" in raw:
        s.unsure, s.moved = base64.b64decode(raw["unsure"]), raw.get("moved")
    if "spread" in raw:
        s.spreads = base64.b64decode(raw["spread"])
    if "gap" in raw:
        s.gaps = [struct.unpack("<169H", base64.b64decode(raw[k])) for k in ("gap", "gapse")]
    s.gain_bb = raw.get("gain")
    s.reach = raw["reach"]
    s.path = raw["path"]
    s.sizes = dict(zip(acts, raw["to"]))
    return s


def _chart(state, key, seats=6, solved=SOLVED_BB):
    # Not cached itself: leaving the default out would make a second copy.
    return _decoded(state, key, seats, solved)


def lookup(node, hero_pos, seats=6, depth_bb=200.0, equal_blinds=True,
           callers=(), limpers=(), streaker=None, streak=0, bounty=False):
    """The computed strategy for a preflop spot, or ``None`` if there is none.

    Same contract as ``ranges.lookup``: ``None`` means no chart, never the
    nearest one. ``bounty=True`` asks for the charts with the streak side game
    priced in, for the seat in ``streaker`` having won ``streak`` in a row.
    """
    if hero_pos not in ranges.POSITIONS.get(seats, ()):
        raise ValueError(f"{hero_pos} is not a seat at a {seats}-handed table")
    solved = solved_for(depth_bb)
    if not equal_blinds or solved is None:
        return None
    key = key_for(node, hero_pos, callers, limpers)
    return key and _chart(_state(streaker, streak, bounty), key, seats, solved)


# ------------------------------------------------------- finding a dealt hand

#: Streaks of this many wins and up have charts, and nothing is marked from them:
#: the side bet is large, the solves were short, and what they give up is several
#: times what the others do (``meta()["state_gain_bb"]``).
ROUGH_STREAK = 2

#: How far a raise in front may be from the size the chart was solved with. The
#: file knows one size per raise. A tenth either way moves the price of a call by
#: under two points; an open to 3bb rather than 2.5bb already moves the big
#: blind's by three and a half and his calling range with it.
SIZE_LIMIT = 0.15

#: The stakes the bounty's dollars were turned into big blinds at.
BOUNTY_BB_CHIPS = 25


class Spot:
    """What the computed charts have for one decision in a dealt hand.

    ``chart`` is ``None`` when there is nothing to mark from, and then ``why`` says
    so for the player. ``rough`` is then the chart for this very spot, where there is
    one not good enough to mark from. It may be asked whether a hand is hardly ever
    folded, and nothing else.
    """

    def __init__(self, chart=None, why=None, state=None, off=(), depth_bb=None,
                 rough=None, seats=6, solved=SOLVED_BB):
        self.chart, self.why, self.state, self.rough = chart, why, state, rough
        #: The solve it came from: how many seats, and how deep in bb.
        self.seats, self.solved = seats, solved
        #: ``[(assumed, faced)]`` in bb, where a raise in front was another size.
        self.off = list(off)
        self.depth_bb = depth_bb


def _history(actions, positions, bb):
    """``(tokens, sizes)``: the preflop action as the charts write it."""
    out, sizes = [], []
    for a in actions:
        if a["street"] != "preflop" or a["action"] not in _TOKEN:
            continue
        token = _TOKEN[a["action"]]
        out.append(f"{positions[a['seat']]}:{token}")
        if token == "r":
            sizes.append(a["to"] / bb)
    return out, sizes


_TOKEN = {"fold": "f", "check": "x", "call": "c", "raise": "r", "bet": "r"}


def _name(tokens, hero):
    """``lookup``'s ``(node, callers, limpers)`` for a history, or ``None``."""
    raises, callers, limpers = [], [], []
    for t in tokens:
        seat, act = t.split(":")
        if act == "r":
            if callers:
                return None
            raises.append(seat)
        elif act == "c":
            (callers if raises else limpers).append(seat)
    if not raises:
        node = ("limped",) if limpers else ("rfi",)
    elif len(raises) == 1:
        node = ("vs_rfi", raises[0])
    elif limpers:
        return None
    elif len(raises) == 2:
        node = (("vs_3bet", raises[1]) if hero == raises[0] else
                ("cold_3bet", raises[0], raises[1]))
    elif len(raises) == 3 and hero == raises[1] and raises[2] == raises[0]:
        node = ("vs_4bet", raises[0])
    elif len(raises) == 4 and raises[0] == raises[2] == hero and raises[1] == raises[3]:
        node = ("vs_5bet", raises[1])
    else:
        return None
    return node, tuple(callers), tuple(limpers)


def find(table, d):
    """The ``Spot`` for preflop decision ``d`` of the hand on ``table``, or ``None``.

    ``None`` means these charts are not about this hand: another number of seats,
    unequal blinds, another depth, or a line the solve did not keep. It is never
    answered with the nearest chart. A ``Spot`` without a chart means they are
    about it and still cannot mark it.
    """
    opened = getattr(table, "opened", None)
    n = d.seats
    if d.street != "preflop" or not opened or n not in _WORD:
        return None
    if len(table.seat_names) != n or table.sb != table.bb:
        return None
    if table.bounty_on and table.bb != BOUNTY_BB_CHIPS:
        return None
    seat = {p: i for i, p in table.positions.items()}
    names, bb = table.seat_names, table.bb
    had = [opened["stacks"][name] / bb for name in names]
    me = seat[d.position]
    acts = [a for a in d.actions_before if a["street"] == "preflop"]
    folded = {a["seat"] for a in acts if a["action"] == "fold"}
    # What can go in: the smaller of his stack and the deepest one against him. And
    # nobody already in the pot may be short, because he is who it goes in against.
    depth = min(had[me], max(had[i] for i in range(n) if i != me and i not in folded))
    entered = {a["seat"] for a in acts
               if a["action"] in ("call", "raise", "bet")} - folded - {me}
    solved = solved_for(depth)
    if solved is None or any(solved_for(min(had[me], had[i])) != solved for i in entered):
        return None

    on = [(who, k) for who, k in opened["streaks"].items() if k > 0]
    if len(on) > 1:
        return None
    streaker, streak = (table.positions[names.index(on[0][0])], on[0][1]) if on else (None, 0)
    state = _state(streaker, streak, table.bounty_on)
    if state not in states(n, solved):
        return None
    chart, off, far = _exact_chart(table, d, acts, bb, depth, streaker, streak)
    if table.bounty_on and streak >= ROUGH_STREAK:
        who = "You are" if streaker == d.position else f"The {streaker} is"
        return Spot(seats=n, solved=solved, state=state, depth_bb=depth, rough=None if far else chart, why=(
            f"{who} on {streak} wins in a row. The charts computed for that are too "
            f"rough to mark a hand from."))
    if chart is None:
        return None
    if far:
        return Spot(seats=n, solved=solved, state=state, off=off, depth_bb=depth, why=(
            f"The computed chart for this spot was made with a raise to {far[0]:g}bb, "
            f"and this one was to {far[1]:g}bb. That is too different to mark from."))
    return Spot(chart, seats=n, solved=solved, state=state, off=off, depth_bb=depth)


def _exact_chart(table, d, acts, bb, depth, streaker, streak):
    """``(chart, sizes that differ, the first that differs too much)`` for a line."""
    tokens, sizes = _history(acts, table.positions, bb)
    named = _name(tokens, d.position)
    chart = named and lookup(named[0], d.position, callers=named[1], limpers=named[2],
                             seats=d.seats, depth_bb=depth, streaker=streaker, streak=streak,
                             bounty=table.bounty_on)
    path = [t.split(":") for t in chart.path.split()] if chart else []
    if not chart or [f"{s}:{a[0]}" for s, a in path] != tokens:
        return None, [], None           # none, or the same key reached some other way
    off = [(float(a[1:]), x) for (_s, a), x in
           zip([p for p in path if p[1][0] == "r"], sizes) if abs(float(a[1:]) - x) >= 0.05]
    return chart, off, next(((was, x) for was, x in off
                             if abs(x - was) > SIZE_LIMIT * was), None)


def gain(state, position, seats=6, solved=SOLVED_BB):
    """bb a hand a player trained against the chart still won in this seat, or None."""
    m = meta(seats, solved)
    per = (m.get("best_response_gain_bb") if state == "base" else
           m.get("state_gain_bb", {}).get(state)) or {}
    return per.get(position)


def nodes(state="base", seats=6, solved=SOLVED_BB):
    """Every chart key in a state, most often reached first."""
    d = _data(seats, solved)
    charts = d["states"].get(state, {}) if d else {}
    return sorted(charts, key=lambda k: -charts[k]["reach"])
