"""Marking the hero's decisions, and being honest about how each mark was made.

Every line the review prints carries **where its number came from**, because
they do not all come from the same place and they are not all equally good:

``solver``
    Read off a published equilibrium solution, for a hand that is that solution's own
    game: six players, 100bb, half a small blind, no bounty. Only then, and for a
    solved street, does the page say equilibrium. The same chart on any other hand is
    "the published chart", and the note says what it was made for.
``derived``
    A solved range moved by a stated argument - the equal blinds, or the stack
    depth. The argument is printed with it.
``heuristic``
    No solve exists for the spot. Two things wear it: the equal-blind small
    blind in ``ranges.py``, and every chart from ``solved_preflop.py``, which was
    computed for this exact game but is not proven to be the answer to it. The
    second kind is never called equilibrium on the page.
``model``
    **Exact against this table, not against equilibrium.** Every bot's strategy
    is a known function, so the range each one is on can be computed by Bayes
    rather than guessed, and your equity against those ranges is then a real
    number. It is exactly right about the question "what is this worth against
    Ronit, Bell and Sanjay" and says nothing at all about equilibrium.
``solved``
    **The equilibrium of a simplified game, computed here.** A street played
    against one opponent, solved by ``solver/`` from the ranges that got to it,
    with a few bet sizes instead of all of them. The line prints how far from
    equilibrium the solution still is, which sizes it was offered and what it
    assumed about the ranges, because it is exactly as good as those three
    things. It is not ``solver``: nobody has published it and nobody else has
    checked this particular spot.
``arithmetic``
    Pot odds, break-even frequencies, minimum defence. True by definition.

**Every mark carries a price when the native pricer is there.** ``price.py`` says
what each option was worth against these five, always, and what it is worth in
equilibrium where a street could be solved. Without the binary this file is what
it was before: a raise into several people is ``unpriced``, because a number
that came from nowhere is worse than none. Somebody learning from this needs to
be able to tell the difference between "this is wrong" and "nobody knows", and
the difference is in the label.

**Nor will it invent the missing comparison.** An exploit is reported as worth
what it is worth *against these ranges*, because that is the only thing that was
computed. Saying "and it would lose against a solid opener" would be a second
claim, about a range nobody evaluated, and it is not always even true - at four
to one, calling is a profit against everybody.

**The bounty is priced into the odds, not bolted on afterwards.** Folding breaks
a streak exactly as surely as losing does, so the streak's value is not a bonus
for continuing - it is added to the pot, because it is part of what winning is
worth and no part of what folding is worth.
"""

import bounty
import equity as eq
import price
import ranges
import rollout
import solved_preflop
import texture
from cards import cards_str, hole_class

CONFIDENCE_TEXT = {
    "solver": "from a published solved equilibrium",
    "solved": "solved here: the equilibrium of a simplified game, to the accuracy stated",
    "derived": "adjusted from a solved equilibrium",
    "heuristic": "a considered starting point - no solve covers this spot",
    "model": "an estimate against this table, not against equilibrium",
    "arithmetic": "true by definition",
}

#: What ``model`` says on a line whose number was counted rather than dealt out:
#: one opponent, turn or river, every card and every answer of his enumerated.
#: Everything else wearing the label is an estimate and says so.
EXACT_TEXT = "exact against this table, not against equilibrium"

#: What a line read off a computed preflop chart says. Same label as the other
#: starting points, its own sentence.
COMPUTED_TEXT = ("computed for this game by self-play with the play after the flop "
                 "simplified, and not proven")

#: How often equilibrium has to take an action before doing it is not a mistake.
#: A strategy that plays a hand three ways is not three quarters wrong.
MIXED_FLOOR = 0.20
CORRECT_FLOOR = 0.75
RARE_FLOOR = 0.02
#: Below this a solution does not really play it, whatever the values say.
RARELY = 0.05

#: Big blinds an off-chart line has to be worth against this table before it is
#: called an exploit rather than a rounding error. It reads in both directions:
#: a call the chart folds, and a fold that passed one up.
EXPLOIT_FLOOR = 0.05

#: Equity a holding the board has already beaten needs before the bucket split
#: calls it live rather than dead. A gutshot on the flop is about 16% and an
#: overcard pair-out about 24%; below a tenth there is no draw worth counting,
#: and on the river the bucket is empty by construction because there is nothing
#: left to come.
LIVE_FLOOR = 0.12

#: Big blinds a better bet size has to be worth before the sizing curve is
#: allowed to say the size you chose was wrong, and before it calls it an error
#: rather than thin. The model behind the curve is one street deep - see
#: ``rollout.py`` - so it systematically understates a small bet that sets up
#: the next one, and these are set wide enough that it takes a real gap to
#: overcome that rather than a modelling artefact.
SIZING_FLOOR = 0.25
SIZING_ERROR = 1.00

#: Big blinds a preflop action has to give up in a computed chart to be a mistake
#: at all, and to be an ``error`` rather than ``thin``. The first is raised to
#: twice the measuring error where that is more, and to what the whole chart is
#: known to give up a hand in that seat (``_Computed.floor``). The second is lower than after the flop because the whole of what an
#: ordinary opening hand is worth is about this much.
CHART_FLOOR = 0.25
CHART_ERROR = 0.50

#: A raise more than this many times the chart's own is not the raise it valued.
OWN_SIZE_LIMIT = 2.0

#: Chart action names, by node, for each thing the hero can do.
_CHART_ACTION = {
    "rfi": {"raise": "raise", "bet": "raise", "check": "check", "fold": "fold"},
    "vs_rfi": {"raise": "3bet", "bet": "3bet", "call": "call", "fold": "fold"},
    "vs_3bet": {"raise": "4bet", "bet": "4bet", "call": "call", "fold": "fold"},
}


def _no_minus_zero(text):
    return text.replace("-0.00bb", "+0.00bb")


class Line:
    """One labelled number or statement in a review.

    ``chart`` is an optional structure the page draws rather than prints - a
    sizing curve, a bucket split. It is never the only place a number appears:
    the ``text`` always says the thing in words too, because a chart that fails
    to render must not take the finding with it.
    """

    def __init__(self, label, text, confidence, value=None, note=None,
                 chart=None, exact=False, source=None):
        self.label = label
        self.text = _no_minus_zero(text)
        self.confidence = confidence
        self.value = value
        self.note = note
        self.chart = chart
        self.exact = exact
        #: Said instead of the label's usual sentence, where that is not quite it.
        self.source = source

    def to_dict(self):
        return {
            "label": self.label, "text": self.text, "value": self.value,
            "confidence": self.confidence,
            "confidence_text": self.source or (
                EXACT_TEXT if self.exact and self.confidence == "model"
                else CONFIDENCE_TEXT.get(self.confidence, "")),
            "note": self.note, "chart": self.chart,
        }

    def __repr__(self):
        return f"<{self.label}: {self.text} [{self.confidence}]>"


class DecisionReview:
    """One decision, marked."""

    def __init__(self, decision, verdict, headline, lines, loss_bb=None,
                 price=None, solved=None, valued=None):
        self.decision = decision
        #: What the chosen action and the best one were worth against folding.
        #: ``priced_by`` is the label those two numbers wear: the same one the
        #: verdict was reached from, so a mark never quotes one and judges by
        #: the other.
        self.ev_bb = self.best_bb = self.priced_by = None
        if valued is not None:
            self.ev_bb, self.best_bb = valued
            self.priced_by = "chart"
        elif solved is not None:
            self.ev_bb, self.best_bb = solved.mine["ev"], solved.best["ev"]
            self.priced_by = "solved"
        elif price is not None:
            self.ev_bb, self.best_bb = price.mine.ev, price.best.ev
            self.priced_by = "model"
        self.verdict = verdict
        self.headline = _no_minus_zero(headline)
        self.lines = lines
        self.loss_bb = loss_bb

    def to_dict(self):
        d = self.decision
        return {
            "street": d.street,
            "position": d.position,
            "hole": cards_str(d.hole),
            "board": cards_str(d.board) if d.board else "",
            "action": d.action,
            "amount": d.amount,
            "verdict": self.verdict,
            "headline": self.headline,
            "loss_bb": None if self.loss_bb is None else round(self.loss_bb, 2),
            "ev_bb": None if self.ev_bb is None else round(self.ev_bb, 2),
            "best_bb": None if self.best_bb is None else round(self.best_bb, 2),
            "priced_by": self.priced_by,
            "lines": [x.to_dict() for x in self.lines],
        }


# ------------------------------------------------------------------ pieces


def _what_you_had(d):
    if d.board:
        return Line("Your hand",
                    f"{cards_str(d.hole)} on {cards_str(d.board)} - "
                    f"{texture.describe_hand(d.hole, d.board)}",
                    "arithmetic")
    return Line("Your hand", f"{cards_str(d.hole)} ({hole_class(d.hole)})",
                "arithmetic")


# ------------------------------------------------------- a computed chart

_DOING = {"fold": "folding", "call": "calling", "check": "checking",
          "raise": "raising", "3bet": "3-betting", "4bet": "4-betting",
          "5bet": "5-betting", "jam": "going all in"}
_DOES = {"fold": "folds", "call": "calls", "check": "checks", "raise": "raises",
         "3bet": "3-bets", "4bet": "4-bets", "5bet": "5-bets", "jam": "goes all in"}


class _Computed:
    """One decision against its computed chart. ``chart`` is ``None`` when these
    charts are about the hand and cannot mark it; ``why`` says so."""

    def __init__(self, d, spot, bb):
        self.d, self.spot, self.bb = d, spot, bb
        self.chart, self.why = spot.chart, spot.why
        self.standing = self.mine = self.own_size = None
        self.far_size = False
        if self.chart is None:
            return
        self.cls = cls = hole_class(d.hole)
        self.freqs, evs = self.chart.freqs(cls), self.chart.ev(cls)
        #: Measured from doing nothing: from folding, or from the free check.
        self.rest = self.chart.residual
        self.evs = {a: v - evs[self.rest] for a, v in evs.items()}
        self.ranked = sorted(self.evs, key=lambda a: -self.evs[a])
        self.standing = self.chart.standing(cls)
        up = [a for a in self.freqs if a not in ("fold", "call", "check")]
        self.mine = ((up or [None])[0] if d.action in ("raise", "bet") else
                     d.action if d.action in self.freqs else None)
        if self.mine in up:
            size, did = self.chart.sizes[self.mine], d.amount / bb
            if did > OWN_SIZE_LIMIT * size:
                self.why = (f"The computed chart only knows a raise to {size:g}bb here. "
                            f"Yours was to {did:.1f}bb, more than twice that, so the "
                            f"chart has no answer for it.")
            elif abs(did - size) >= 0.1:
                self.far_size = abs(did - size) > solved_preflop.SIZE_LIMIT * size
                self.own_size = (f"The chart raises to {size:g}bb and you made it "
                                 f"{did:.1f}bb. It says nothing about that size.")
        if self.why is None and self.standing == "unknown":
            self.why = ("The computed chart has no firm answer for this hand, so it is "
                        "judged on what it was worth against this table.")

    @property
    def marks(self):
        """Whether the chart gives a verdict on what was done."""
        return self.why is None and self.mine is not None

    @property
    def top(self):
        """The action the chart plays most."""
        return max(self.freqs, key=self.freqs.get)

    @property
    def folds_too(self):
        """Whether folding is something the chart itself does with this hand."""
        return self.chart is not None and self.freqs.get("fold", 0) >= MIXED_FLOOR

    @property
    def folds(self):
        """How often a chart for this very spot folds the hand, however rough the
        chart, or ``None``. Not for marking with."""
        chart = self.chart or self.spot.rough
        return chart.freqs(hole_class(self.d.hole)).get("fold") if chart else None

    def loss(self, action):
        return self.evs[self.ranked[0]] - self.evs[action]

    def error(self, action):
        """One standard error of ``loss``, never less than the one that was measured."""
        measured = self.chart.gap(self.cls)[1]
        if action in self.ranked[:2]:
            return measured
        return max(measured, 1.5 * (self.chart.ev_error or 0.0))

    @property
    def floor(self):
        """The least an action has to give up here to be called a mistake."""
        return max(CHART_FLOOR, 2 * self.error(self.mine),
                   solved_preflop.gain(self.spot.state, self.d.position,
                                       self.spot.seats, self.spot.solved) or 0.0)

    def line(self):
        """What the chart says, and what it is. The name is kept off equilibrium."""
        if self.chart is None:
            return Line("Preflop chart", self.why, "heuristic", source=COMPUTED_TEXT)
        plays = ", ".join(f"{_DOES[a]} {100 * f:.0f}%" for a, f in
                          sorted(self.freqs.items(), key=lambda x: -x[1]) if f >= 0.01)
        text = f"With {self.cls} here it {plays}."
        if self.standing == "unknown":
            text += " It has no firm answer for this hand, so that is not a mark."
        elif len(self.evs) > 1:
            worth = " and ".join(f"{_DOING[a]} {self.evs[a]:+.2f}bb"
                                 for a in self.ranked if a != self.rest)
            text += f" Measured from {_DOING[self.rest]}, it has {worth}."
        for was, x in self.spot.off:
            text += f" It assumed a raise to {was:g}bb where you faced {x:.1f}bb."
        if self.own_size:
            text += f" {self.own_size}"
        seats = {5: "five", 6: "six"}[self.spot.seats]
        note = (f"Computed for this game, {seats} seats and equal blinds at "
                f"{self.spot.solved:g}bb, by a "
                "program playing against itself with the play after the flop "
                "simplified. It is a starting point and not proven to be right.")
        if self.spot.depth_bb and abs(self.spot.depth_bb - self.spot.solved) >= self.spot.solved / 10:
            note += f" The most you could play for here was {self.spot.depth_bb:.0f}bb."
        if self.spot.state not in ("base", "even"):
            seat, wins = self.spot.state.split(":")
            who = "you had" if seat == self.d.position else f"the {seat} had"
            note += f" It counts the bounty, and that {who} won the last hand."
        elif self.spot.state == "even":
            note += " It counts the bounty, with nobody on a streak."
        left = solved_preflop.gain(self.spot.state, self.d.position, self.spot.seats,
                                   self.spot.solved)
        if left:
            note += (f" Somebody trained to beat it from this seat still won at least "
                     f"{left:.2f}bb a hand from it.")
        if self.marks:
            note += (" The values assume the rest of the hand is played well. A hand is "
                     "only called a mistake where two separate runs agreed on it and it "
                     f"gives up more than {self.floor:.2f}bb.")
        return Line("Preflop chart", text, "heuristic", note=note, source=COMPUTED_TEXT,
                    value=self.freqs.get(self.mine))


def _computed_verdict(c, crude, m):
    """The chart's verdict where it has one. Only for ``c.marks``.

    ``crude`` is the call shown down, ``m`` the dealt-out price or ``None``. The
    chart is the baseline, beating this table with a line it does not take is an
    exploit, and a fold it makes too is never a mistake.
    """
    d, mine, loss, often = c.d, c.mine, c.loss(c.mine), c.freqs[c.mine]
    doing, best = _DOING[mine], c.ranked[0]
    pays = _pays(crude, m)
    if c.standing == "close" and mine not in c.ranked[:2]:
        return ("mixed", f"No verdict. The computed chart cannot separate "
                            f"{_DOING[c.ranked[0]]} from {_DOING[c.ranked[1]]} with this "
                            f"hand and has {doing} {loss:.2f}bb behind them.", None)
    if c.standing == "close":
        return ("correct", f"Either is fine. The computed chart has "
                           f"{_DOING[c.ranked[0]]} and {_DOING[c.ranked[1]]} within "
                           f"{solved_preflop.CLOSE_BB:.2f}bb of each other with this "
                           f"hand.", None)
    if mine == "fold" and c.folds_too:
        if pays is not None:
            return ("exploit", f"The computed chart folds this {100 * often:.0f}% of the "
                               f"time too, so folding is no mistake. {pays} That is a "
                               f"read you could have taken. It holds only while they "
                               f"play like this.", None)
        return ("correct", f"Standard. The computed chart folds this "
                           f"{100 * often:.0f}% of the time.", None)
    if loss <= c.floor:
        if often >= CORRECT_FLOOR:
            return ("correct", f"Standard. The computed chart {_DOES[mine]} this "
                               f"{100 * often:.0f}% of the time.", None)
        if often >= MIXED_FLOOR:
            other = max((a for a in c.freqs if a != mine), key=c.freqs.get)
            return ("mixed", f"Fine. The computed chart plays this hand more than one "
                             f"way: it {_DOES[mine]} {100 * often:.0f}% and "
                             f"{_DOES[other]} {100 * c.freqs[other]:.0f}%.", None)
        return ("mixed", f"Close. The computed chart mostly {_DOES[c.top]} this hand, "
                         f"but it has {doing} only {loss:.2f}bb behind, which is too "
                         f"little to call a mistake.", None)
    if often >= MIXED_FLOOR:
        return ("mixed", f"No verdict. The computed chart {_DOES[mine]} this "
                         f"{100 * often:.0f}% of the time and also has it {loss:.2f}bb "
                         f"behind, so it has not settled here.", None)
    if pays is not None and mine in ("call", "check"):
        return ("exploit", f"The computed chart {_DOES[best]} this hand and has {doing} "
                           f"{loss:.2f}bb behind. {pays} So it is a read rather than a "
                           f"mistake, and it holds only while they play like this.", None)
    return ("thin" if loss < CHART_ERROR else "error",
            f"{doing.capitalize()} gives up about {loss:.2f}bb in the computed chart, "
            f"which {_DOES[best]} this hand {100 * c.freqs[best]:.0f}% of the time.",
            loss)


def _pays(crude, m):
    """What calling made against this table, in words, if it made anything.

    A profit twice over: shown down as it stands, and dealt out by more than the
    error. Dealt out alone, nearly any hand played well enough is one.
    """
    if crude is None or crude <= EXPLOIT_FLOOR:
        return None
    if m is None:
        return (f"Against these ranges calling comes out at {crude:+.2f}bb if it is "
                f"simply shown down.")
    call = next((x for x in m.moves if x.kind == "call"), None)
    if call is None or call.ev < max(EXPLOIT_FLOOR, 2 * call.se):
        return None
    return (f"Against this table calling was worth about {call.ev:+.2f}bb with the rest "
            f"of the hand played well.")


def _uncharted_verdict(c, crude, m):
    """The computed charts are about this hand and do not mark it: the price does."""
    d = c.d
    # A limp that was not on the chart's menu has a lead of its own.
    if c.chart is not None and c.mine is None and d.action == "call":
        lead = (f"The computed chart was not given a limp to choose here. It "
                f"{_DOES[c.top]} this hand {100 * c.freqs[c.top]:.0f}% of the time"
                + (", though it has no firm answer for it." if c.standing == "unknown"
                   else "."))
        if m is None:
            return "unpriced", f"{lead} See what it was worth against this table.", None
        return _limp_verdict(d, c.top, lead, m)
    why = c.why or "The computed chart does not have what you did as a choice here."
    if m is None:
        verdict, headline, loss = _verdict(d, None, crude, computed=c)
    else:
        verdict, headline, loss = _model_verdict(d, m, crude, computed=c)
    if verdict in ("thin", "error"):
        # The price knows these five and plays the rest of the hand very well, so it
        # likes a raise with nearly anything. That is not enough to call the chart's
        # own play a mistake, firm or not.
        if c.standing == "unknown" and c.freqs.get(c.mine, 0) >= MIXED_FLOOR:
            headline = (f"No mark against it. The computed chart {_DOES[c.mine]} this "
                        f"{100 * c.freqs[c.mine]:.0f}% of the time, though it has no firm "
                        f"answer for this hand.")
            if m is not None:
                headline += (f" Against this table {_say(m.best.kind, m.best.to, d)} came "
                             f"out about {m.loss:.2f}bb better, for somebody who plays "
                             f"the rest of the hand well.")
            return "mixed", headline, None
    return verdict, f"{why} {headline}", loss


def _computed_mark(c, crude, m):
    """``(verdict, headline, loss, (ev, best) or None)``."""
    if not c.marks:
        return _uncharted_verdict(c, crude, m) + (None,)
    verdict, headline, loss = _computed_verdict(c, crude, m)
    if c.far_size and verdict in ("correct", "mixed"):
        headline += f" {c.own_size}"
    return verdict, headline, loss, (c.evs[c.mine], c.evs[c.ranked[0]])


#: How far from 100bb a hand can be and still be the published charts' own game.
PUBLISHED_DEPTH = 20


def _not_its_game(d):
    """What the hand had that the published charts' game does not, in words.

    They are for six players, 100bb, a small blind of half a big blind, a 2.5bb open
    and no bounty. Nothing to say means the hand is theirs, and only then is what they
    do equilibrium.
    """
    out, bb = [], getattr(d, "bb_chips", None) or 25
    sb = getattr(d, "sb_chips", None)
    if d.seats != 6:
        out.append({5: "five players", 4: "four players", 3: "three players",
                    2: "two players"}.get(d.seats, f"{d.seats} players"))
    if sb is None or sb == bb:
        out.append("equal blinds")
    elif 2 * sb != bb and 2 * sb + 1 != bb and 2 * sb - 1 != bb:
        out.append(f"a small blind of {sb / bb:.2g}bb")
    if abs(d.depth_bb - 100) > PUBLISHED_DEPTH:
        out.append(f"a stack of {d.depth_bb:.0f}bb")
    opened = next((a["to"] / bb for a in getattr(d, "actions_before", None) or ()
                   if a["street"] == "preflop" and a["action"] == "raise"), None)
    if opened and abs(opened - 2.5) > solved_preflop.SIZE_LIMIT * 2.5:
        out.append(f"an open to {opened:.1f}bb")
    if getattr(d, "bounty_on", True):
        out.append("the bounty on")
    return out


def _chart_name(chart, other):
    """``(title, subject)`` for a chart from ``ranges.py``: what it may be called."""
    if chart.confidence == "heuristic":
        return "Chart set by hand", "The hand-set chart"
    if other:
        return "Published chart", "The published chart"
    return "Equilibrium", "Equilibrium"


def _mid(who):
    """The subject of a sentence, part way through one."""
    return who[0].lower() + who[1:]


def _chart_line(d):
    """What the chart in ``ranges.py`` does with this hand, or why there is none."""
    if d.street != "preflop" or d.node is None:
        return None, None
    if d.node[0] not in _CHART_ACTION:
        return None, Line(
            "Published chart",
            "No chart covers this node. Limped and multiway preflop pots are "
            "not solved anywhere, so the numbers below are against this table "
            "instead.",
            "model")

    sb, bb = getattr(d, "sb_chips", None), getattr(d, "bb_chips", None)
    chart = ranges.lookup(d.node, d.position, seats=d.seats, depth_bb=d.depth_bb,
                          equal_blinds=sb is None or not bb or sb >= bb)
    if chart is None:
        return None, Line(
            "Published chart",
            "No chart covers this spot. The numbers below are against this table.",
            "model")

    cls = hole_class(d.hole)
    freqs = chart.freqs(cls)
    ordered = sorted(freqs.items(), key=lambda kv: -kv[1])
    best, best_freq = ordered[0]

    mine = _CHART_ACTION[d.node[0]].get(d.action)
    took = freqs.get(mine, 0.0) if mine else None

    parts = ", ".join(f"{a} {v * 100:.0f}%" for a, v in ordered if v >= 0.01)
    note = " ".join(chart.notes) if chart.notes else None
    # The most frequent action that is *not* the one taken. Without it the
    # `mixed` headline read "it calls 70% and calls 70%" whenever the hand's
    # most common action was also the one the hero picked - which is most of
    # the time, since `mixed` is 20% to 75% and the top action is usually in it.
    other = next(((a, v) for a, v in ordered if a != mine), (best, best_freq))

    elsewhere = _not_its_game(d)
    title, who = _chart_name(chart, elsewhere)
    label, source = chart.confidence, None
    if title == "Published chart":
        had = ", ".join(elsewhere[:-1]) + " and " * (len(elsewhere) > 1) + elsewhere[-1]
        moved = label == "derived"
        note = (f"The published chart is for six players, 100bb, a small blind of half a "
                f"big blind, a 2.5bb open and no bounty. This hand had {had}, so it is a "
                f"starting point here." + (f" {note}" if note else ""))
        label = "derived" if moved else "heuristic"
        source = ("a published chart for another game, moved toward this one"
                  if moved else "a published chart for another game, used as it stands")
    line = Line(title, f"With {cls} here it plays: {parts}.", label, value=took,
                note=note, source=source)
    return (mine, took, best, best_freq, chart, other, who), line


class _Model:
    """What the model layer worked out for one decision, in one place.

    It is one object rather than a pile of returns because three different
    readers want the same expensive computation - the equity line, the bucket
    split and the sizing curve - and computing it three times is the difference
    between a review that lands in a quarter of a second and one that does not.
    """

    def __init__(self):
        self.live = []
        #: Hero's equity against everybody still in, however many that is.
        self.equity = None
        self.error = 0.0
        #: Heads-up only: the one opponent, their combinations, and the hero's
        #: equity against each one. ``None`` the moment a second player is in,
        #: because nothing below this is honest multiway.
        self.name = None
        self.bot = None
        self.combos = None
        self.equities = None
        self.reads = None
        self.stack = None

    @property
    def solo(self):
        return self.equities is not None


def _model(d, rng, iters, bots):
    """Everything the ``model`` label covers, computed once."""
    m = _Model()
    m.live = [o for o in getattr(d, "opponents_in", []) if o["action"] != "fold"]
    if not m.live:
        return m

    dead = list(d.hole) + list(d.board)
    pools = []
    for o in m.live:
        c = ranges.weighted_combos(o["range"], dead=dead)
        if c:
            pools.append(c)
    if not pools:
        return m

    # Heads-up the per-combination pass is affordable and is strictly more
    # information than the pooled sample - the same weighted average, plus the
    # decomposition that produced it and the range left over after a call. Its
    # error is measured rather than assumed (``combined_error``) and lands on
    # top of what the pooled sampler manages in a fifth of the iterations.
    one = m.live[0]
    bot = (bots or {}).get(one["name"])
    if len(pools) == 1 and bot is not None:
        m.name = one["name"]
        m.bot = bot
        m.stack = one.get("stack")
        m.combos = pools[0]
        m.equities = eq.combo_equities(
            d.hole, m.combos, board=d.board, rng=rng,
            budget=eq.COMBO_BUDGET if d.board else eq.PREFLOP_COMBO_BUDGET)
        m.reads = [texture.read([a, b], d.board) for a, b, _w in m.combos]
        m.equity = eq.combined(m.equities, m.combos)
        m.error = m.equities.combined_error
        return m

    try:
        e = eq.range_equity(d.hole, pools, board=d.board, rng=rng, iters=iters,
                            dead=dead)
    except ValueError:
        return m
    m.equity = e[0]
    m.error = e.error
    return m


def _range_lines(d, m):
    """Who is in, what they have, and how you do against it."""
    if not m.live:
        return []

    lines = [Line(
        "Who is in",
        "; ".join(f"{o['name']} ({o['position']}) {o['action']}s "
                  f"{o['range'].pct():.0f}% of hands" for o in m.live),
        "model")]
    if m.equity is None:
        return lines

    against = "that range" if len(m.live) == 1 else "those ranges"
    # A zero after a plus-or-minus reads as a missing number rather than as the
    # strongest thing this line can say, which is that every runout was counted.
    how = ("every runout counted" if m.error <= 0
           else f"\u00b1{m.error * 100:.1f}")
    lines.append(Line(
        "Your equity",
        f"{m.equity * 100:.1f}% against {against} ({how})",
        "model", value=m.equity))
    if m.solo:
        lines.append(_bucket_line(d, m))
    return lines


#: How the bucket split is worded, per street. Preflop there is no board to be
#: ahead of, so the split is by how far ahead or behind the runout leaves you;
#: postflop it is the count anybody can do at the table.
_BUCKET_HELP = (
    "This is a count you can do yourself, and it is the whole method. Write "
    "down the hands they can actually have here. Split them into the ones you "
    "are already beating, the ones beating you that you can still outdraw, and "
    "the ones you are dead against. Give each group one rough number - a hand "
    "you beat on a dry board is worth about 90%, a live draw about a quarter, a "
    "dead one nothing - and average them weighted by how many combinations are "
    "in each group. A pair is 6 combinations, a suited hand 4, an offsuit hand "
    "12, and a card in your own hand or on the board removes some of them. That "
    "average is your equity, and it is the same arithmetic printed above."
)


def _bucket_line(d, m):
    """The weighted average, taken apart into the three groups it came from."""
    ahead = m.equities.ahead
    groups = [[0.0, 0.0], [0.0, 0.0], [0.0, 0.0]]  # weight, weight*equity
    for (a, b, w), e, is_ahead in zip(m.combos, m.equities, ahead):
        if is_ahead is None:
            slot = 0 if e >= 0.60 else (1 if e >= 0.40 else 2)
        elif is_ahead:
            slot = 0
        else:
            slot = 1 if e >= LIVE_FLOOR else 2
        groups[slot][0] += w
        groups[slot][1] += w * e
    return _bucket_words(d, m.name, m.equity, groups)


def _bucket_words(d, who, equity, groups):
    """``groups`` is ``[combinations, combinations * equity]`` three times over:
    beaten, live, dead."""
    total = sum(g[0] for g in groups) or 1.0
    if not d.board:
        names = ("you are a clear favorite over", "it is close against",
                 "you are behind")
    elif len(d.board) >= 5:
        # No cards to come, so nothing is drawing and nothing is dead: a
        # combination is beaten, beating, or chopping. The middle group is
        # **exactly the ties** - half a pot each, which is the only way to score
        # 0.5 with no runout left - and naming it "you can still outdraw" on a
        # river reads as a mistake in the tool. Leaving it out was worse: 1 and
        # 337 were printed against a total of 339, and the missing combination
        # was a chopped pot.
        names = ("you beat", "you split the pot with", "beat you")
    else:
        names = ("you are already ahead of", "you can still outdraw",
                 "you are drawing dead against")
    said, sums = [], []
    for (weight, weighted), name in zip(groups, names):
        if weight < 0.5 or not name:
            continue
        avg = weighted / weight
        said.append(f"{weight:.0f} {name} (worth {avg * 100:.0f}% each)")
        sums.append(f"{weight:.0f}\u00d7{avg * 100:.0f}%")
    if not said:
        return None

    # Approximately equal, and it has to be: every number in that sum is
    # rounded for reading while the equity above it is not, so a reader who does
    # this arithmetic lands half a point away. An equals sign there would make
    # the page look like it cannot add up.
    text = (f"{who} can have {total:.0f} combinations here. "
            + "; ".join(said) + ". "
            + f"({' + '.join(sums)}) \u00f7 {total:.0f} \u2248 "
              f"{equity * 100:.0f}%.")
    return Line("Where that equity comes from", text, "model",
                value=equity, note=_BUCKET_HELP,
                # The same groups the sentence names, dropped on the same rule.
                # Kept apart they disagreed: an empty middle bucket vanished
                # from the text and drew a box saying "0 combinations, 0%".
                chart={"kind": "buckets",
                       "labels": [n for g, n in zip(groups, names)
                                  if n and g[0] >= 0.5],
                       "rows": [{"combos": round(g[0]),
                                 "equity": round(g[1] / g[0] * 100, 1)}
                                for g, n in zip(groups, names)
                                if n and g[0] >= 0.5]})


def _odds_lines(d, my_equity, bb, bounty_on, opponents, showdown=True):
    """Pot odds, the bounty, and what a call is worth. Facing a bet only.

    ``showdown=False`` leaves out the printed value of a call, which is what the
    hand is worth if nobody ever bets again. It is still returned: when there is
    a real price on the page, a second and cruder one under a similar name is a
    contradiction rather than a detail.
    """
    if d.to_call <= 0:
        return None, []

    lines = []
    required = eq.required_equity(d.to_call, d.pot)
    lines.append(Line(
        "Pot odds",
        f"{d.to_call / bb:.1f}bb to win {d.pot / bb:.1f}bb - you need "
        f"{required * 100:.1f}% to break even",
        "arithmetic", value=required))

    extra_chips = 0.0
    if bounty_on and d.streak > 0:
        extra_bb = bounty.streak_value(d.streak, opponents, bb_dollars=bb / 100.0)
        extra_chips = extra_bb * bb
        if extra_bb >= 0.5:
            adjusted = eq.required_equity(d.to_call, d.pot + extra_chips)
            lines.append(Line(
                "Bounty",
                bounty.describe(d.streak, opponents, bb_dollars=bb / 100.0)
                + f" That drops what you need from {required * 100:.1f}% to "
                  f"{adjusted * 100:.1f}%.",
                "arithmetic", value=adjusted,
                note="Folding breaks the streak just as surely as losing does, "
                     "so the streak's value belongs in the pot rather than as a "
                     "reason to gamble."))
            required = adjusted

    if my_equity is None:
        return None, lines

    ev_chips = eq.call_ev(my_equity, d.to_call, d.pot + extra_chips)
    ev_bb = ev_chips / bb
    if showdown:
        lines.append(Line(
            "Calling is worth",
            f"{ev_bb:+.2f}bb against folding",
            "model", value=ev_bb))
    return ev_bb, lines


def _aggression_lines(d, my_equity, bb):
    """What a bet or a check was, when nobody had bet into you.

    Neither can be *priced* without solving the subgame - what a bet is worth
    depends on what everybody does with the rest of their range afterwards, and
    that is the thing nobody can compute six-handed. But two useful things can
    still be said exactly: what a bet of that size needs to work, and whether a
    check gave up a hand that was probably best.
    """
    lines = []
    if d.to_call > 0:
        return lines

    if d.action in ("bet", "raise") and d.amount:
        pot_before = d.pot
        size = d.amount
        if pot_before > 0 and size > 0:
            need = eq.breakeven_bluff_frequency(size, pot_before)
            lines.append(Line(
                "Your sizing",
                f"{size / bb:.1f}bb into {pot_before / bb:.1f}bb - about "
                f"{100 * size / pot_before:.0f}% of the pot, which as a pure "
                f"bluff needs to work {need * 100:.0f}% of the time.",
                "arithmetic", value=need))

    if d.action == "check" and my_equity is not None and d.board:
        if my_equity > 0.65:
            lines.append(Line(
                "Checking here",
                f"You are ahead of these ranges {my_equity * 100:.0f}% of the "
                f"time. Value you do not bet on this street is value you cannot "
                f"get back on the next one.",
                "model", value=my_equity))
        elif my_equity < 0.35:
            lines.append(Line(
                "Checking here",
                f"You are behind these ranges - {my_equity * 100:.0f}% - so "
                f"checking is the cheap option and the right default.",
                "model", value=my_equity))
    return lines


#: What the sizing curve is and is not, printed under every one of them. The
#: page cannot be allowed to imply a solve happened here.
_SIZING_HELP = (
    "Every size is run against this opponent's actual strategy, hand by hand: "
    "their range here is known, their response to a bet of each size is a "
    "formula rather than a guess, so the fold, call and raise frequencies are "
    "exact and so is the range they have left after calling - which is why a "
    "bigger bet shows worse equity when it gets called. Three things it does "
    "not know. It stops at showdown on this street, so a small bet that sets up "
    "a bigger one on the next card is worth more than it says. It assumes you "
    "play the rest of the hand perfectly against a raise. And all of it is "
    "against these five people, not against equilibrium: a size that is best "
    "here can be wrong against somebody who folds properly."
)


def _sizing_lines(d, m, bb):
    """What each bet size was worth, when that can be answered at all.

    Only where the whole apparatus is honest: postflop, heads-up, and nobody has
    bet into the hero yet. Preflop is refused for a different reason from the
    others - ``Bot.preflop_action`` does not read a raise size at all, so the
    model cannot tell 2.5bb from 4bb and would print a flat line pretending it
    had an opinion.
    """
    if d.street == "preflop" or not m.solo or d.to_call > 0 or d.pot <= 0:
        return [], None
    if d.action not in ("bet", "raise", "check"):
        return [], None

    stack = m.stack if m.stack else d.stack
    sizes = rollout.price_bets(
        m.combos, m.equities, m.bot, pot=d.pot, hero_stack=d.stack,
        opp_stack=stack, board=d.board, street=d.street,
        hero_in_position=getattr(d, "in_position", True),
        yours=d.amount if d.action in ("bet", "raise") else None,
        reads=m.reads)
    # One bet against the check is still a comparison worth printing - short
    # stacked that is the entire decision. Nothing but the check is not.
    if len(sizes) < 2:
        return [], None

    best = max(sizes, key=lambda s: s.ev)
    yours = next((s for s in sizes if s.is_yours), None)
    if yours is None and d.action == "check":
        yours = sizes[0]
    if yours is None:
        return [], None

    gap = (best.ev - yours.ev) / bb
    mine = "checking" if yours.is_check else f"{yours.fraction:.0%} of the pot"
    won = "checking" if best.is_check else f"{best.fraction:.0%} of the pot"
    if best is yours or gap < SIZING_FLOOR:
        text = (f"{mine.capitalize()} was worth {yours.ev / bb:+.2f}bb, and "
                f"nothing on the curve beats it by enough to call it wrong.")
    else:
        text = (f"{won.capitalize()} was worth {best.ev / bb:+.2f}bb here; "
                f"{mine} was {yours.ev / bb:+.2f}bb, {gap:.2f}bb behind.")

    lines = [Line("What each size was worth", text, "model",
                  value=round(gap, 3), note=_SIZING_HELP,
                  chart={"kind": "sizes", "bb": bb,
                         "rows": [s.to_dict(bb) for s in sizes]})]

    # The reason, not just the number: a bet that is called more often by a
    # stronger range is the single thing a curve like this is for.
    bets = [s for s in sizes if not s.is_check and s.equity_called is not None]
    if len(bets) >= 2:
        small, big = bets[0], bets[-1]
        lines.append(Line(
            "Why the curve bends",
            f"{small.fraction:.0%} of the pot folds them out "
            f"{small.fold_pct * 100:.0f}% of the time and the hands that call it "
            f"are worth {small.equity_called * 100:.0f}% against you. "
            f"{big.fraction:.0%} folds them out {big.fold_pct * 100:.0f}% - but "
            f"what calls it is worth "
            f"only {big.equity_called * 100:.0f}%. Betting bigger buys folds and "
            f"sells you a worse showdown; which of those you want is what your "
            f"hand decides.",
            "model", value=small.equity_called - big.equity_called))
    return lines, (best, yours, gap)


def _defence_line(d, bb):
    """What has to keep coming back, when the hero folds facing a bet."""
    if d.to_call <= 0 or d.action != "fold":
        return None
    pot_before = d.pot - d.to_call
    if pot_before <= 0:
        return None
    mdf = eq.minimum_defence_frequency(d.to_call, pot_before)
    bluff = eq.breakeven_bluff_frequency(d.to_call, pot_before)
    return Line(
        "If you fold everything like this",
        f"A bet this size needs to work {bluff * 100:.0f}% of the time, so you "
        f"have to continue with {mdf * 100:.0f}% of your range to stop it "
        f"printing.",
        "arithmetic", value=mdf)


# ------------------------------------------------------------- the verdict


def _sizing_verdict(d, sizing, bb):
    """A mark for a bet, a raise or a check, now that one can be made.

    This is the one thing ``review.py`` used to refuse outright: "a bet cannot
    be priced without solving what happens after it". It still cannot be priced
    against equilibrium, and this does not claim to - but against *these* five,
    whose strategies are known functions, every size has an exact fold, call and
    raise frequency, and that is enough to say which size was best and by how
    much. ``rollout.py`` states what the model does and does not see, and
    ``SIZING_FLOOR`` is set wide enough to absorb the part it does not.
    """
    best, yours, gap = sizing
    won = "checking" if best.is_check else f"betting {best.fraction:.0%} of the pot"
    if gap < SIZING_FLOOR:
        if yours.is_check:
            return ("correct", f"Fine. Checking was worth "
                               f"{yours.ev / bb:+.2f}bb against this range and "
                               f"nothing beats it by enough to matter.", None)
        return ("correct", f"Good size. {yours.fraction:.0%} of the pot was "
                           f"worth {yours.ev / bb:+.2f}bb, within "
                           f"{gap:.2f}bb of the best on the curve.", None)
    if yours.is_check:
        return ("thin" if gap < SIZING_ERROR else "error",
                f"Checking was worth {yours.ev / bb:+.2f}bb; {won} was worth "
                f"{best.ev / bb:+.2f}bb. Giving up {gap:.2f}bb.", gap)
    if best.is_check:
        return ("thin" if gap < SIZING_ERROR else "error",
                f"This one did not want a bet. Checking was worth "
                f"{best.ev / bb:+.2f}bb against {yours.ev / bb:+.2f}bb for "
                f"{yours.fraction:.0%} of the pot.", gap)
    bigger = best.fraction > yours.fraction
    return ("thin" if gap < SIZING_ERROR else "error",
            f"Right idea, wrong size - {'bigger' if bigger else 'smaller'}. "
            f"{best.fraction:.0%} of the pot was worth {best.ev / bb:+.2f}bb "
            f"against {yours.ev / bb:+.2f}bb for the {yours.fraction:.0%} you "
            f"chose.", gap)


def _verdict(d, chart_bits, ev_bb, my_equity=None, sizing=None, bb=25, computed=None):
    """A word, a headline, and a number of big blinds where one is honest."""
    # An exploit is a line the chart does not take that this table pays for.
    # It comes in two directions and they are not the same event: you can take
    # one, or you can be handed one and fold it.
    took_one = ev_bb is not None and ev_bb > EXPLOIT_FLOOR and d.action in ("call", "check")
    missed_one = ev_bb is not None and ev_bb > EXPLOIT_FLOOR and d.action == "fold"

    if chart_bits:
        mine, took, best, best_freq, chart, other, who = chart_bits
        # "Not at all" beside a line that says 1% would be wrong.
        never = took is not None and took < 0.005
        if mine is None:
            return ("unpriced",
                    f"Limping is not in the chart, so it has no mark to "
                    f"give it. See what it was worth against this table.",
                    None)
        if took >= CORRECT_FLOOR:
            # **An exploit needs the chart to actually disagree, and that is
            # why this sits inside the branch where the chart approved.** A
            # fold the chart folds 100% of the time, in a pot the model prices
            # as a call, is the equilibrium/table disagreement this file exists
            # to surface: the chart is answering "against an equilibrium
            # opener", and these five are not that. Checked any earlier it also
            # swallowed folds the chart *calls* - JTo in the big blind, which
            # equilibrium calls 100% of the time - and reported a plain error
            # as a read, with a "but" joining two clauses that agreed.
            if missed_one:
                return ("exploit",
                        f"{who} {mine}s this {took * 100:.0f}% of the "
                        f"time too, so folding is no mistake. Against these "
                        f"ranges calling comes out at {ev_bb:+.2f}bb if it is "
                        f"simply shown down. The chart assumes an opener who "
                        f"plays by it and these five do not, so that is a read "
                        f"rather than a correction. It stops being true against "
                        f"a tighter table.",
                        None)
            return ("correct", f"Standard. {who} {best}s this "
                               f"{best_freq * 100:.0f}% of the time.", None)
        if took >= MIXED_FLOOR:
            return ("mixed", f"Fine. {who} plays this hand more "
                             f"than one way. It {mine}s {took * 100:.0f}% and "
                             f"{other[0]}s {other[1] * 100:.0f}%.", None)
        # **Equilibrium and this table can disagree, and when they do that is
        # the most useful thing on the screen.** Equilibrium assumes the other
        # player is also playing equilibrium. Sanjay is not. A call that a chart
        # folds can still be a profit against a 45% opening range, and being
        # told it is simply "wrong" would teach the wrong lesson - the right one
        # is that it is an exploit, that it depends on the read, and that it
        # stops working against Ronit.
        if took >= RARE_FLOOR:
            if took_one:
                return ("exploit",
                        f"{who} {mine}s this only {took * 100:.0f}% of the "
                        f"time - but against these ranges it is worth "
                        f"{ev_bb:+.2f}bb, so it is an exploit rather than a "
                        f"mistake. The profit is in the read, not in the hand: "
                        f"it lasts exactly as long as they keep playing that "
                        f"range.",
                        None)
            return ("thin", f"Thin. {who} {mine}s only "
                            f"{took * 100:.0f}% here and mostly {best}s.",
                    _loss(ev_bb, d))
        if took_one:
            return ("exploit",
                    f"{who} {'never' if never else 'almost never'} "
                    f"{mine}s this - it {best}s "
                    f"{best_freq * 100:.0f}% of the time. Against these ranges "
                    f"it is still worth {ev_bb:+.2f}bb, so it is a read rather "
                    f"than an error - but it is only worth that against these "
                    f"ranges, and nothing here has checked what it is worth "
                    f"against anybody else.",
                    None)
        return ("error", (f"{who} does not {mine} here at all" if never else
                          f"{who} almost never {mine}s here") + f" - it {best}s "
                         f"{best_freq * 100:.0f}% of the time.", _loss(ev_bb, d))

    if ev_bb is None:
        # Nothing bet into us, so there is no call to price - but a bet or a
        # check into one opponent now has a curve behind it, and that is a real
        # mark rather than a shrug.
        if sizing is not None:
            return _sizing_verdict(d, sizing, bb)
        # Say what can be said rather than shrugging: a check with the best hand
        # is a leak even though its exact cost needs a solve.
        if d.action == "check" and my_equity is not None and my_equity > 0.65:
            return ("thin",
                    f"You checked with the best hand about "
                    f"{my_equity * 100:.0f}% of the time. That is the most "
                    f"common way a winning session turns into an even one.",
                    None)
        if d.action in ("bet", "raise"):
            return ("unpriced",
                    "A bet cannot be priced without solving what happens after "
                    "it, so this is context rather than a mark. The sizing "
                    "arithmetic below is exact.", None)
        return ("unpriced",
                "Nothing to price - nobody had bet, so there was no call to "
                "compare against folding.", None)
    if d.action == "fold" and d.street == "preflop":
        return _preflop_fold_verdict(d, None, ev_bb, computed)
    if d.action == "fold" and ev_bb > 0.15:
        return ("error", f"Folding cost you about {ev_bb:.2f}bb - calling was "
                         f"profitable against these ranges.", ev_bb)
    if d.action in ("call", "check") and ev_bb < -0.15:
        return ("error", f"Calling cost about {-ev_bb:.2f}bb against these "
                         f"ranges; folding was better.", -ev_bb)
    return ("correct", "Reasonable against these ranges.", None)


def _loss(ev_bb, d):
    if ev_bb is None:
        return None
    if d.action == "fold" and ev_bb > 0:
        return ev_bb
    if d.action in ("call", "check") and ev_bb < 0:
        return -ev_bb
    return None


# ------------------------------------------------ with a price on everything

#: Big blinds a preflop line outside the charts has to be behind **folding** before
#: the rollout alone calls it an error. Wide, because what a hand is worth before the
#: flop is mostly how the rest of it is played, and the rollout plays it well.
PREFLOP_FLOOR = 1.0

#: How far behind folding a preflop play has to be before the distance is a cost:
#: this, or half of what it put in if that is less, but never under the second.
#: Measured, see ``_firm_loss``.
FIRM_BB, FIRM_LEAST_BB = 8.0, 3.0


def _say(kind, to, d, pot=None):
    """An option in words: ``call``, ``a bet of 66% of the pot``, ``raise to 9.6bb``."""
    if kind in ("fold", "check", "call"):
        return {"fold": "folding", "check": "checking", "call": "calling"}[kind]
    bb = d.bb_chips
    if to >= _all_in(d):
        return f"going all in for {to / bb:.0f}bb"
    if d.street != "preflop" and d.to_call <= 0 and d.pot > 0:
        return f"betting {100 * to / d.pot:.0f}% of the pot"
    return f"raising to {to / bb:.1f}bb"


def _all_in(d):
    top = [a["max"] for a in d.legal if isinstance(a, dict) and "max" in a]
    return top[0] if top else 1 << 60


def _exact(d, m):
    """Counted, not dealt out or sampled: one opponent, on the turn or river."""
    return m.method == "best" and d.street in ("turn", "river")


def _table_note(m, street):
    if m.method == "best":
        how = ("Every number here is what the option earns against this one "
               "opponent if you play the rest of the hand as well as it can be "
               "played against him. His strategy is a known function, so what he "
               "does with each hand he can still have is worked out rather than "
               "sampled, and so is which hands those are. ")
        how += ("Every card to come is counted. "
                if street != "flop" or m.trials >= 2162 else
                f"{m.trials} of the 2,162 ways the last two cards can fall were "
                f"walked, and the plus-or-minus is what that costs. ")
        if street == "flop":
            how += ("On later streets you are given one size to bet and one to "
                    "raise, which sells a very strong hand a little short. ")
        how += "His bets are read as bets, not by their exact size."
    else:
        how = (f"An estimate: the rest of the hand was dealt out {m.trials:,} "
               f"times. The others play their real strategies on every street. You "
               f"take the option being priced, and after it do whatever would win "
               f"most if the betting stopped with that street. You are not told "
               f"who is who: every opponent is read as one ordinary player, the "
               f"average of these five. That is still careful play, reading hands "
               f"on every street and betting the good ones hard. Played more "
               f"loosely than that, a weak hand earns less than this and can "
               f"easily lose. ")
        if street == "preflop":
            how += ("None of them looks at how big a raise before the flop is, so "
                    "the rollout cannot tell a good size there from a bad one. ")
    return (how.rstrip() + " Folding is zero. The bounty is counted on both sides: yours "
            "if you win the pot, and your share of theirs if somebody else does.")


def _table_line(d, m):
    """What every option was worth against these five. Label: ``model``."""
    best, mine, exact = m.best, m.mine, _exact(d, m)
    err = f" (\u00b1{mine.se:.2f})" if mine.se >= 0.005 else ""
    text = f"{_say(mine.kind, mine.to, d).capitalize()} was worth {mine.ev:+.2f}bb{err}"
    if mine.kind == "fold":
        text = "Folding is zero, and the rest is measured from it"
    elif not exact:
        text = "Estimated: " + text[0].lower() + text[1:]
    well = " with the rest of the hand played well" if m.method == "play" else ""
    if mine.kind != "fold":
        text += well
    if best is mine:
        text += (". Nothing else came out above it." if mine.kind == "fold" else
                 ", the most of anything you could have done.")
    elif m.loss < 2 * m.error:
        text += (f". {_say(best.kind, best.to, d).capitalize()} came out at "
                 f"{best.ev:+.2f}bb{well}, which is closer than this can tell apart.")
    else:
        text += (f". The most was {_say(best.kind, best.to, d)}, at "
                 f"{'' if exact else 'about '}{best.ev:+.2f}bb{well}.")
    rows = [{"name": _say(x.kind, x.to, d), "ev": round(x.ev, 2),
             "se": round(x.se, 2), "yours": x.yours, "best": x is best}
            for x in m.moves]
    return Line("Against this table", text, "model", value=round(m.loss, 3),
                note=_table_note(m, d.street), chart={"kind": "moves", "rows": rows},
                exact=exact)


def _solved_lines(d, s, why_not):
    if s is None:
        if why_not and d.street != "preflop":
            return [Line("Equilibrium",
                         f"This street was heads-up and was not solved: {why_not}. "
                         f"The number below is against this table instead.",
                         "model", exact=d.street != "flop")]
        return []
    mix = ", ".join(f"{_plain(r, d, s)} {100 * r['hand']:.0f}%"
                    for r in sorted(s.rows, key=lambda r: -r["hand"])
                    if r["hand"] >= 0.01)
    text = (f"With this hand it plays: {mix}. Yours was worth "
            f"{s.mine['ev']:+.2f}bb and the best was {s.best['ev']:+.2f}bb.")
    note = (f"The equilibrium of a simplified game, solved here in "
            f"{s.seconds:.1f} seconds. Accuracy: a perfect opponent could still "
            f"win {s.exploit:.2f}% of the pot from it, {s.exploit_bb:.2f}bb. "
            f"Bet sizes it was offered, as shares of the pot: {s.menu}. Ranges: "
            f"{s.assumed}.")
    if s.off_bb >= 0.05:
        note += (f" The size used was not one it had, so this is the nearest, "
                 f"{s.off_bb:.1f}bb away.")
    if s.surprise:
        note += f" {s.surprise}."
    rows = [{"name": _plain(r, d, s), "ev": round(r["ev"], 2),
             "hand": round(100 * r["hand"]), "range": round(100 * r["range"]),
             "yours": r["yours"], "best": r is s.best} for r in s.rows]
    return [Line("Equilibrium", text, "solved", value=round(s.mine["hand"], 4),
                 note=note, chart={"kind": "solve", "rows": rows})]


def _plain(r, d, s):
    if r["kind"] in ("fold", "check", "call"):
        return r["kind"]
    if r["kind"] == "allin":
        return "all in"
    if r["kind"] == "bet":
        return f"bet {100 * r['to'] / d.bb_chips / s.pot_bb:.0f}%"
    return f"raise to {r['to'] / d.bb_chips:.1f}bb"


def _priced_range_lines(d, m, names):
    """Who is in and what they have left, from the pricer's own reading."""
    said = []
    for f in m.foes:
        name, pos = names[f["seat"]]
        said.append(f"{name} ({pos}) can still have "
                    f"{100 * f['combos'] / max(1, f['of']):.0f}% of hands")
    lines = [Line("Who is in", "; ".join(said), "model",
                  note="Worked out from everything they have done this hand, "
                       "street by street, through their own strategies. How big "
                       "they bet is not used, only that they bet.", exact=True)]
    if m.equity >= 0:
        if len(m.foes) == 1:
            how = "every runout counted" if d.board else "160 boards"
            against = "that range"
        else:
            how = f"\u00b1{50.0 / max(1, m.trials) ** 0.5:.1f}"
            against = "those ranges"
        lines.append(Line("Your equity",
                          f"{m.equity * 100:.1f}% against {against} ({how})",
                          "model", value=m.equity,
                          exact=len(m.foes) == 1 and bool(d.board)))
    if len(m.foes) == 1:
        f = m.foes[0]
        lines.append(_bucket_words(
            d, names[f["seat"]][0], f["equity"],
            [[n, n * e] for n, e in f["groups"]]))
    return lines


def _shown_down(d, m, crude):
    """``(bb, error)`` for calling if nobody ever bet again, or ``None``.

    The one estimate here that does not lean on how well the rest is played. It
    exists for a call and for nothing else. The deals come eight to a board, so
    boards are what the error is counted in.
    """
    if crude is None:
        return None
    share, deals = (m.equity, m.trials / 8) if m is not None else (0.5, 375)
    call = d.to_call / d.bb_chips
    if not 0 < share < 1:
        return crude, 0.0
    return crude, (crude + call) * ((1 - share) / share / max(1.0, deals)) ** 0.5


def _preflop_fold_verdict(d, m, crude, computed=None):
    """A preflop fold that no chart marks. **Never an error, and never a cost.**

    What the dealt-out price says a fold passed up is what somebody who reads hands
    on every street collects. Put on a fold it reads as money thrown away, and goes
    into the player's totals as that. So it is an aside here. A chart for this very
    spot, too rough to mark from, may still say that the hand is hardly ever folded.
    """
    simple = _shown_down(d, m, crude)
    if m is not None:
        won = _say(m.best.kind, m.best.to, d)
        if m.best is m.mine:
            return ("correct", "Good fold. Nothing you could have done instead came out "
                               "above zero.", None)
        if m.loss < max(SIZING_FLOOR, 2 * m.error):
            return ("correct", "Fine. Nothing you could have done instead beats folding "
                               "by enough to matter.", None)
    often = computed.folds if computed is not None else None
    if often is not None and often < RARELY and (m is not None or crude and crude > 0):
        liked = (f"{won} came to about {m.best.ev:+.2f}bb for somebody who plays the rest "
                 f"of the hand very well" if m is not None else
                 f"calling came to {crude:+.2f}bb if the hand were simply shown down")
        share = f"{100 * often:.0f}%" if often >= 0.005 else "none"
        return ("thin", f"That chart almost never folds it, {share} of the time, but it is "
                        f"not firm enough to put a cost on this. The estimate against "
                        f"this table liked playing on too: {liked}.", None)
    pays = simple is not None and simple[0] > max(EXPLOIT_FLOOR, 2 * simple[1])
    call = m and next((x for x in m.moves if x.kind == "call"), None)
    if pays and (m is None or call is not None and call.ev > 2 * call.se):
        well = (f", and about {call.ev:+.2f}bb with the rest of it played well"
                if m is not None else "")
        return ("exploit", f"Folding is no mistake, but there was a read to take. Against "
                           f"this table calling came to {crude:+.2f}bb if the hand were "
                           f"simply shown down{well}. It holds only while they play like "
                           f"this.", None)
    if m is None:
        return "correct", "Folding is fine. Nothing here says otherwise.", None
    return ("correct", f"Folding is fine. An estimate has {won} at about "
                       f"{m.best.ev:+.2f}bb for somebody who plays the rest of the hand "
                       f"very well, which is no reason to call a fold wrong.", None)


def _firm_loss(d, m):
    """What a preflop call or raise lost against folding, or ``None`` where that is
    not known.

    The estimate plays the rest of the hand well and folding is zero, so nobody who
    plays it no better loses less than this. A perfect player would. With the
    exact best line from every heads-up flop in place of the estimate's, 122 plays it
    had behind folding came out about 2bb better on average, and 23 of them ahead. The
    room asked for below leaves out all 23 and keeps 58, none of them ahead. The
    bounty needs the room too: a streak is priced for somebody who wins one hand in
    six. All in there is nothing left to play, and the error is all there is to clear.

    How far a line is behind some **other** line is never a cost before the flop: both
    figures lean on good play and nothing says by how much.
    """
    mine, streak = m.mine, getattr(d, "streak", 0) or 0
    behind = -mine.ev
    if behind <= 2 * mine.se:
        return None
    if mine.kind in ("bet", "raise") and mine.to >= _all_in(d) and not streak:
        return behind
    put = mine.to / d.bb_chips if mine.kind in ("bet", "raise") else d.to_call / d.bb_chips
    near = FIRM_BB if streak else min(FIRM_BB, max(FIRM_LEAST_BB, put / 2))
    return behind if behind >= near else None


def _behind_kind(m, cost):
    return "thin" if cost < PREFLOP_FLOOR + 2 * m.mine.se else "error"


def _behind_folding(d, m, cost):
    return (f"{_say(m.mine.kind, m.mine.to, d).capitalize()} came out about {cost:.2f}bb "
            f"behind folding against this table, and that is at least what it costs "
            f"anybody who plays the rest of the hand no better than the estimate, which "
            f"plays it well.")


def _fold_verdict(d, m, call_bb):
    """A fold after the flop that some line beat.

    Folding is only a mistake if the hand was good enough to go on with as it
    stood, on its plain equity at the price offered. Otherwise what beat it was
    playing on cleverly against people whose habits the price knows, and that is an
    opportunity rather than something the fold gave away.
    """
    best, gap = m.best, m.loss
    won = _say(best.kind, best.to, d)
    if call_bb is None or call_bb <= EXPLOIT_FLOOR:
        return ("correct", f"Folding is fine: the price was not there for what you held. "
                           f"Against this table {won} came "
                           f"out at {'' if _exact(d, m) else 'about '}{best.ev:+.2f}bb, "
                           f"but only for somebody who then plays the rest of the "
                           f"hand well.", None)
    kind = "thin" if gap < SIZING_ERROR else "error"
    if _exact(d, m):
        return (kind, f"Folding passed up {gap:.2f}bb: {won} was worth that much "
                      f"against what they can have.", gap)
    return (kind, f"Folding passed up an estimated {gap:.2f}bb: that is what {won} "
                  f"came to against this table with the rest of the hand played "
                  f"well.", gap)


def _limp_verdict(d, best, lead, m):
    """Calling the blind where the charts only raise or fold.

    Never standard. It is a read only when the charts would play the hand at all
    and the estimate clears zero by more than twice its error, and the headline
    says the estimate assumes good play afterwards.

    A hand the charts throw away is never praised, whatever the estimate. The
    estimate is not wrong: ``tools/check_prices.py`` plays it out and collects
    about that much. But it is collected by reading hands carefully on every
    street, and the same tool's plainer player does not collect it.

    ``best`` is what the chart does with the hand instead.
    """
    mine, gap, cost = m.mine, m.loss, _firm_loss(d, m)
    if cost is not None:
        return _behind_kind(m, cost), f"{lead} {_behind_folding(d, m, cost)}", cost
    if mine.ev <= 2 * mine.se:
        return ("thin", f"{lead} It came out at an estimated {mine.ev:+.2f}bb "
                f"(\u00b1{mine.se:.2f}) against this table even with the rest of the "
                f"hand played well, so there is nothing here to limp for.", None)
    if gap > max(SIZING_FLOOR, 2 * m.error):
        return ("thin",
                f"{lead} Limping came to an estimated {mine.ev:+.2f}bb against this "
                f"table and {_say(m.best.kind, m.best.to, d)} to {m.best.ev:+.2f}bb, "
                f"both assuming you play the rest of the hand well.", None)
    if best == "fold":
        return ("thin",
                f"{lead} The estimate against this table is {mine.ev:+.2f}bb, but "
                f"all of that assumes good play on every street after this one. "
                f"Played more simply this hand can lose, so folding is still the "
                f"habit to have.", None)
    return ("exploit",
            f"{lead} The estimate against this table is {mine.ev:+.2f}bb, and it "
            f"assumes good play on every street after this one, so expect less than "
            f"that. It is a read, good for as long as they play like this.", None)


def _loose(gap, error):
    """Whether an estimate too loose to settle a gap still leans against the play.

    "Nothing beats it by more than the estimate can tell" is no reason to say Fine
    when the gap is several blinds and only the error is larger: a shove was once Fine
    at 48bb behind folding, give or take 42.
    """
    return gap >= SIZING_ERROR and error <= gap < 2 * error


def _loosely_behind(did, best, d, gap, error):
    return ("thin", f"{did.capitalize()} came out about {gap:.2f}bb behind "
                    f"{_say(best.kind, best.to, d)}, give or take {2 * error:.2f}bb. "
                    f"That leans against it and does not settle it, so no cost is put "
                    f"on it.", None)


def _preflop_play_verdict(d, m, computed=None):
    """A preflop check, call or raise that no chart marks."""
    mine, raised = m.mine, m.mine.kind in ("bet", "raise")
    none = "" if computed is not None else "No chart covers this spot. "
    cost = _firm_loss(d, m)
    if cost is not None:
        return _behind_kind(m, cost), none + _behind_folding(d, m, cost), cost
    did, if_so = _say(mine.kind, mine.to, d), "if you play the rest of the hand well"
    # The bots do not look at how big a raise is, so one size beating another says
    # nothing. A raise is only ever behind doing something else.
    best = max((x for x in m.moves if x is mine
                or not (raised and x.kind in ("bet", "raise"))), key=lambda x: x.ev)
    gap = best.ev - mine.ev
    error = m.error if best is m.best else (mine.se ** 2 + best.se ** 2) ** 0.5
    if best is mine:
        aside = ("nothing was worth more" if m.best is mine else
                 "nothing but another size of raise was worth more. Sizes are not marked "
                 "before the flop")
        return ("correct", f"Good. {did.capitalize()} was worth about {mine.ev:+.2f}bb "
                           f"against this table, {if_so}, and {aside}.", None)
    if _loose(gap, error):
        return _loosely_behind(did, best, d, gap, error)
    if gap < max(SIZING_FLOOR, 2 * error):
        return ("correct", f"Fine. {did.capitalize()} was worth about {mine.ev:+.2f}bb, "
                           f"{if_so}, and nothing beats it by "
                           + ("enough to matter." if gap < SIZING_FLOOR else
                              "more than the estimate can tell."), None)
    if best.kind == "fold":
        return ("thin", f"{none}{did.capitalize()} came out about {gap:.2f}bb behind "
                        f"folding against this table, {if_so}. That is near enough for "
                        f"very good play later to win it back, so no cost is put on "
                        f"it.", None)
    return ("thin", f"{none}{did.capitalize()} was worth about {mine.ev:+.2f}bb against "
                    f"this table and {_say(best.kind, best.to, d)} {best.ev:+.2f}bb, "
                    f"{if_so}. Both depend on how the rest is played, so no cost is put "
                    f"on it.", None)


def _model_verdict(d, m, call_bb=None, computed=None):
    """The mark when the table model is the only thing with an opinion."""
    best, mine, gap = m.best, m.mine, m.loss
    if d.street == "preflop" and mine.kind == "fold":
        return _preflop_fold_verdict(d, m, call_bb, computed)
    if d.street == "preflop":
        return _preflop_play_verdict(d, m, computed)
    did, won = _say(mine.kind, mine.to, d), _say(best.kind, best.to, d)
    floor = max(SIZING_FLOOR, 2 * m.error)
    about = "" if _exact(d, m) else "about "
    if_so = (", if you play the rest of the hand well" if m.method == "play" else "")
    if gap < floor:
        if best is mine:
            if mine.kind == "fold":
                return ("correct", "Good fold. Nothing you could have done instead "
                                   "came out above zero.", None)
            return ("correct", f"Good. {did.capitalize()} was worth {about}"
                               f"{mine.ev:+.2f}bb against this table{if_so}, and "
                               f"nothing was worth more.", None)
        if mine.kind == "fold":
            return ("correct", "Fine. Nothing you could have done instead beats "
                               "folding by enough to matter.", None)
        if _loose(gap, m.error):
            return _loosely_behind(did, best, d, gap, m.error)
        return ("correct", f"Fine. {did.capitalize()} was worth {about}"
                           f"{mine.ev:+.2f}bb{if_so}, and nothing beats it by "
                           + ("enough to matter." if gap < SIZING_FLOOR else
                              "more than the estimate can tell."), None)
    if mine.kind == "fold":
        return _fold_verdict(d, m, call_bb)
    kind = "thin" if gap < SIZING_ERROR else "error"
    same = {mine.kind, best.kind} <= {"bet", "raise"}
    lead = ("Right idea, wrong size - "
            + ("bigger. " if best.to > mine.to else "smaller. ")) if same else ""
    return (kind, f"{lead}{did.capitalize()} was worth {about}{mine.ev:+.2f}bb "
                  f"against this table and {won} {best.ev:+.2f}bb{if_so}. Giving up "
                  f"{gap:.2f}bb.", gap)


def _solved_verdict(d, s, m):
    """The mark where the street was solved: equilibrium first, then the table."""
    # Two things blur a solution: how far from settled it is, and that a hand it
    # is indifferent about has several right answers.
    floor = max(0.10, 2 * s.exploit_bb)
    did = _say(m.mine.kind, m.mine.to, d)
    won = _say(m.best.kind, m.best.to, d)
    beats = m.loss > max(SIZING_ERROR, 2 * m.error)
    if s.loss <= floor:
        if beats and m.mine.kind == "fold":
            return ("correct", f"Good fold: equilibrium finds nothing better. Against "
                               f"this table {won} came out at {m.best.ev:+.2f}bb, which "
                               f"is a read you could take and not something the fold "
                               f"got wrong.", None)
        if beats:
            return ("exploit",
                    f"Equilibrium has nothing against {did}. Against this table "
                    f"{won} was worth {m.loss:.2f}bb more, so there was a read to "
                    f"take: it is only there while they play like this.", None)
        often = s.mine["hand"]
        if often < RARELY and s.mine is not s.best:
            return ("mixed", f"Close. Equilibrium almost never plays {did} with this "
                             f"hand, but what that costs is less than the solution "
                             f"can tell.", None)
        if MIXED_FLOOR <= often < CORRECT_FLOOR:
            return ("mixed", f"Fine - equilibrium plays this hand more than one way "
                             f"and {did} is one of them, {100 * often:.0f}% of the "
                             f"time.", None)
        return ("correct", f"Good. {did.capitalize()} is worth "
                           f"{s.mine['ev']:+.2f}bb in equilibrium and nothing beats "
                           f"it by more than the solution can tell.", None)
    if s.mine["hand"] >= MIXED_FLOOR:
        # It cannot be both what the solution does and a mistake. This hand is
        # so rare in the range that the two never settled on each other.
        return ("mixed", f"No verdict. The solution plays {did} "
                         f"{100 * s.mine['hand']:.0f}% of the time with this hand and "
                         f"also values it {s.loss:.2f}bb behind, so it has not "
                         f"settled here.", None)
    if m.loss <= max(SIZING_FLOOR, 2 * m.error) and m.mine.ev > 0:
        return ("exploit",
                f"Equilibrium gives up {s.loss:.2f}bb by {did}. Against this table "
                f"nothing was worth much more, so it is a read rather than a mistake, "
                f"and it is only as good as the read.", None)
    b = s.best
    return ("thin" if s.loss < SIZING_ERROR else "error",
            f"{did.capitalize()} gives up {s.loss:.2f}bb in equilibrium, which "
            f"prefers to {_plain(b, d, s)} ({b['ev']:+.2f}bb against "
            f"{s.mine['ev']:+.2f}bb). It was {m.loss:.2f}bb behind the best line "
            f"against this table too.", s.loss)


def _chart_verdict_priced(d, chart_bits, ev_bb, m):
    """The chart's verdict, with a cost where the rollout can stand behind one.

    The chart still decides, and it has no values. What the rollout has a fold or a
    call passing up is what an expert would have made of it, so that is never the
    cost (``_firm_loss`` says what may be). An exploit has to be a profit twice over: in the
    crude sum, where the hand is simply shown down, and in the rollout, by more
    than its error - because the rollout plays the rest of the hand very well,
    and a hand that is only worth playing if you play it perfectly is not a
    leak to have folded.
    """
    crude = ev_bb if ev_bb is not None and m.loss >= 0 else None
    if crude is not None and crude > EXPLOIT_FLOOR:
        call = next((x for x in m.moves if x.kind == "call"), None)
        if call is None or call.ev < max(EXPLOIT_FLOOR, 2 * call.se):
            crude = None
    verdict, headline, loss = _verdict(d, chart_bits, crude, m.equity)
    if verdict in ("error", "thin"):
        loss = _firm_loss(d, m) if d.action != "fold" else None
        if loss is not None:
            headline += " " + _behind_folding(d, m, loss)
    elif verdict == "exploit" and crude is not None and d.action != "fold":
        headline += (f" Dealt out to the end it came to about {m.mine.ev:+.2f}bb, "
                     f"and that assumes you play the rest of the hand well.")
    return verdict, headline, loss


def _review_priced(d, bb, bounty_on, opponents, m, solved, why_not, names, spot=None):
    """One decision with a price on every option. The only path once there is a
    binary; everything above it is what is left when there is not."""
    d.bb_chips, d.bounty_on = bb, bounty_on
    lines = [_what_you_had(d)]
    computed = _Computed(d, spot, bb) if spot is not None else None
    chart_bits, chart_line = (None, computed.line()) if computed else _chart_line(d)
    if chart_line:
        lines.append(chart_line)
    lines.extend(_solved_lines(d, solved, why_not))
    lines.append(_table_line(d, m))
    lines.extend(_priced_range_lines(d, m, names))
    ev_bb, odds = _odds_lines(d, m.equity if m.equity >= 0 else None, bb, bounty_on,
                              opponents, showdown=False)
    lines.extend(odds)
    lines.extend(x for x in _aggression_lines(d, None, bb))
    lines.append(_defence_line(d, bb))

    valued = None
    if computed:
        verdict, headline, loss, valued = _computed_mark(computed, ev_bb, m)
    elif chart_bits and chart_bits[0] is not None:
        verdict, headline, loss = _chart_verdict_priced(d, chart_bits, ev_bb, m)
    elif chart_bits:
        best, freq, who = chart_bits[2], chart_bits[3], _mid(chart_bits[6])
        verdict, headline, loss = _limp_verdict(
            d, best, f"Limping is in no chart; {who} {best}s this hand "
                     f"{freq * 100:.0f}% of the time.", m)
    elif solved is not None:
        verdict, headline, loss = _solved_verdict(d, solved, m)
    else:
        verdict, headline, loss = _model_verdict(d, m, ev_bb)
    return DecisionReview(d, verdict, headline, [x for x in lines if x], loss,
                          price=m, solved=solved, valued=valued)


# -------------------------------------------------------------- the whole


def review_decision(d, bb=25, bounty_on=True, opponents=5, rng=None, iters=3000,
                    bots=None, spot=None):
    """Mark one decision.

    ``spot`` is what ``solved_preflop.find`` had for it. Without one the preflop
    charts are the ones in ``ranges.py``.

    ``bots`` is ``name -> Bot``. Without it the sizing curve and the bucket
    split are simply absent, because both are computed from the opponent's own
    strategy rather than from anything stored on the decision - so a review of a
    decision loaded back out of the database is the same review minus those two,
    rather than a worse version of them.
    """
    d.bb_chips, d.bounty_on = bb, bounty_on
    lines = [_what_you_had(d)]

    computed = _Computed(d, spot, bb) if spot is not None else None
    chart_bits, chart_line = (None, computed.line()) if computed else _chart_line(d)
    if chart_line:
        lines.append(chart_line)

    # Order matters: the verdict needs the EV and the sizing curve before it can
    # tell an exploit from an error or a size from a mistake, so everything the
    # model can say is computed before anything is judged.
    m = _model(d, rng, iters, bots)
    lines.extend(_range_lines(d, m))

    ev_bb, odds_lines = _odds_lines(d, m.equity, bb, bounty_on, opponents)
    lines.extend(odds_lines)

    # The curve prices the check and every bet that was not made, so the older
    # "you are ahead, bet it" advice is the same finding said worse. It stays
    # for every spot the curve refuses - multiway, and facing a bet.
    sizing_lines, sizing = _sizing_lines(d, m, bb)
    if not sizing_lines:
        lines.extend(_aggression_lines(d, m.equity, bb))
    elif d.action in ("bet", "raise"):
        lines.extend(x for x in _aggression_lines(d, m.equity, bb)
                     if x.label == "Your sizing")
    lines.extend(sizing_lines)

    defence = _defence_line(d, bb)
    if defence:
        lines.append(defence)

    if computed:
        verdict, headline, loss, valued = _computed_mark(computed, ev_bb, None)
        return DecisionReview(d, verdict, headline, [x for x in lines if x], loss,
                              valued=valued)
    verdict, headline, loss = _verdict(d, chart_bits, ev_bb, m.equity, sizing, bb)
    return DecisionReview(d, verdict, headline, [x for x in lines if x], loss)


def review_hand(table, rng=None, iters=3000, hand=None):
    """Mark every decision the hero made in the hand just finished.

    ``hand`` is ``price.price_hand(table)``. Left out, it is asked for here;
    with no binary to ask it comes back ``None`` and every decision is marked
    the way it was before there was one. ``False`` is for a caller who asked and
    got nothing: marked that way at once, without asking a second time.
    """
    opponents = len(table.seat_names) - 1
    decisions = [d for d in table.decisions if d.action is not None]
    for d in decisions:
        d.sb_chips = getattr(table, "sb", None)
    if hand is None:
        hand = price.price_hand(table)
    if hand:
        names = {i: (n, table.positions.get(i)) for i, n in enumerate(table.seat_names)}
        return [_review_priced(d, table.bb, table.bounty_on, opponents, m, s, why, names,
                               solved_preflop.find(table, d))
                for d, m, s, why in zip(decisions, hand.models, hand.solved,
                                        hand.refused)]
    return [
        review_decision(d, bb=table.bb, bounty_on=table.bounty_on,
                        opponents=opponents, rng=rng, iters=iters,
                        bots=getattr(table, "bots", None),
                        spot=solved_preflop.find(table, d))
        for d in decisions
    ]


def adaptation_notes(table):
    """What the bots have started doing differently, for the review to surface."""
    out = []
    for name, bot in table.bots.items():
        for note in bot.memory.notes():
            out.append(f"{name} {note}.")
        if bot.tilt > 0.35:
            out.append(f"{name} is steaming and is playing more hands than usual.")
    return out
