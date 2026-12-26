"""Preflop charts for this exact game, computed rather than transcribed.

``ranges.py`` moves published half-blind charts towards an equal-blind game by
argument. This module reads ``solver/preflop/charts.json``, which was made by
playing the game itself: six seats, both blinds one big blind, 200bb, no rake,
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

* Charts are keyed by the exact seats, not by ``ranges``' buckets.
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

METHOD = "selfplay-abstraction"
CONFIDENCE = "heuristic"
PROVENANCE = (
    "Computed for this game (equal blinds, six seats, 200bb) by six-player "
    "self-play with postflop simplified to hand groups and a few bet sizes. "
    "Not a proven equilibrium: none can be proven with more than two players."
)

#: Depth the charts were solved at, and how far from it they are still offered.
#: Outside this the lookup declines, as ``ranges`` does for a node it lacks.
SOLVED_BB = 200.0
DEPTH_RANGE = (140.0, 300.0)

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


@lru_cache(maxsize=1)
def _data():
    """The chart file, or None if it is missing or still a draft."""
    try:
        with open(PATH) as f:
            d = json.load(f)
    except FileNotFoundError:
        return None
    if d["meta"].get("draft", True) and os.environ.get(DRAFT_ENV) != "1":
        return None
    return d


def available():
    return _data() is not None


def meta():
    """Method, dates, iteration counts, measured deviation gains and limits."""
    d = _data()
    return dict(d["meta"]) if d else {}


def states():
    """Every streak state there is a chart set for, ``"base"`` included."""
    d = _data()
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


@lru_cache(maxsize=4096)
def _chart(state, key):
    d = _data()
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
                       notes=[PROVENANCE], **actions)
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
    s.sizes = dict(zip(acts, raw["to"]))
    return s


def lookup(node, hero_pos, seats=6, depth_bb=200.0, equal_blinds=True,
           callers=(), limpers=(), streaker=None, streak=0, bounty=False):
    """The computed strategy for a preflop spot, or ``None`` if there is none.

    Same contract as ``ranges.lookup``: ``None`` means no chart, never the
    nearest one. ``bounty=True`` asks for the charts with the streak side game
    priced in, for the seat in ``streaker`` having won ``streak`` in a row.
    """
    if hero_pos not in ranges.POSITIONS.get(seats, ()):
        raise ValueError(f"{hero_pos} is not a seat at a {seats}-handed table")
    if not equal_blinds or not DEPTH_RANGE[0] <= depth_bb <= DEPTH_RANGE[1]:
        return None
    key = key_for(node, hero_pos, callers, limpers)
    return key and _chart(_state(streaker, streak, bounty), key)


def nodes(state="base"):
    """Every chart key in a state, most often reached first."""
    d = _data()
    charts = d["states"].get(state, {}) if d else {}
    return sorted(charts, key=lambda k: -charts[k]["reach"])
