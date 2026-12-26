"""What each thing the hero could have done was worth, for every decision in a hand.

Two answers per decision, from two programs that know different things, and this
file's job is to ask for both, line them up with the decisions, and hand
``review.py`` numbers in big blinds with their errors attached.

**Against this table** (``Model``, always, labelled ``model``). Everything is
measured against folding, which is zero.

* One opponent, after the flop: the value of the *best* way to play on from each
  action, found by walking every response the bot's own strategy can make.
  Exact on the turn and river; on the flop every runout is walked too, with
  one size to bet and one to raise on the streets after it.
* Before the flop, or against several: the rest of the hand is dealt out
  thousands of times with the bots playing their real strategies. After the
  action being priced the hero follows a stated policy - whatever would win most
  if the betting stopped with that street. He does not know who is who: he takes
  every opponent for the same ordinary player (``spots.typical``), when reading
  their hands and when guessing what a bet will do. So the number is an estimate
  of what the line earns played like that. It is not the most it could earn, and
  somebody who plays the rest of the hand badly earns less.
  ``tools/check_prices.py`` plays the same hands out at the real table to see
  whether it is true.

**In equilibrium** (``Solved``, when it fits, labelled ``solved``). A street that
began with the hero and one other is solved by the solver in this repository,
from the ranges that got there, offering a few bet sizes. The answer is the
equilibrium *of that simplified game*, to an accuracy it measures and reports.

The first takes a fraction of a second and the second several, so they are asked
for separately: ``price_hand`` and then ``solve_hand``.
"""

import contextlib
import json

import native
import spots
from cards import card_str

#: Past this share of the pot a solve has not settled enough to mark anybody by.
WORST_EXPLOIT = 4.0

#: Why there is no solution once the hand has left the solver's tree.
STRAYED = "a bet in it was not a size the solver had, nor close to one"


class Move:
    """One option and what it was worth. Everything in big blinds."""

    __slots__ = ("kind", "to", "yours", "ev", "se", "gap_se")

    def __init__(self, kind, to, yours, ev, se=0.0, gap_se=0.0):
        self.kind, self.to, self.yours = kind, to, yours
        self.ev, self.se, self.gap_se = ev, se, gap_se


class Model:
    """The value of every option against these five."""

    def __init__(self, raw, bb, legal):
        self.bb = bb
        self.method, self.trials = raw["method"], raw["trials"]
        self.moves = [Move(k, to, yours, ev / bb, se / bb, gap / bb)
                      for k, to, yours, ev, se, gap in raw["moves"]
                      if k != "fold" or "fold" in legal]
        self.foes = raw["foes"]
        self.pot, self.owed = raw["pot"], raw["owed"]
        #: The hero's share if everybody still in showed down now. One number
        #: against several people is counted from the deals; against one it is
        #: that one's own.
        self.equity = raw["equity"]
        if self.equity < 0 and len(self.foes) == 1:
            self.equity = self.foes[0]["equity"]
        self.best = max(self.moves, key=lambda m: m.ev)
        self.mine = next((m for m in self.moves if m.yours), None)

    @property
    def loss(self):
        return self.best.ev - self.mine.ev

    @property
    def error(self):
        """The standard error on ``loss``: how well the *difference* is known."""
        return self.mine.gap_se if self.mine is not self.best else 0.0


class Solved:
    """One decision read off a solution."""

    def __init__(self, step, answer, plan, bb, action):
        self.exploit = answer["exploit_pct"]
        self.exploit_bb = self.exploit / 100.0 * plan.pot / bb
        self.pot_bb = plan.pot / bb
        self.seconds = answer["seconds"]
        self.off_bb = max(0, step["off"]) / bb
        self.took = step["took"]
        self.rows = []
        for i, ((name, to, freq), (mine, ev)) in enumerate(
                zip(step["actions"], step["hand"])):
            self.rows.append({"kind": name, "to": to, "range": freq,
                              "hand": mine, "ev": ev / bb, "yours": i == step["took"]})
        self.mine = self.rows[step["took"]]
        self.best = max(self.rows, key=lambda r: r["ev"])
        self.menu = plan.menu
        self.assumed = plan.assumed
        self.surprise = plan.surprise

    @property
    def loss(self):
        return max(0.0, self.best["ev"] - self.mine["ev"])


class _Plan:
    def __init__(self, pot, menu, assumed, surprise):
        self.pot, self.menu = pot, menu
        self.assumed, self.surprise = assumed, surprise


class Hand:
    """Every price for one hand, by position in the hero's decisions."""

    def __init__(self, models, raw):
        self.models = models
        self.solved = [None] * len(models)
        self.raw = raw
        #: Why a street that was heads-up has no solution, in words.
        self.refused = [None] * len(models)


def price_hand(table, **settings):
    """``Hand`` with every ``Model`` filled in, or ``None`` with no binary."""
    if not native.available():
        return None
    decisions = [d for d in table.decisions if d.action is not None]
    if not decisions:
        return None
    try:
        request = spots.table_request(table, **settings)
    except (KeyError, ValueError):
        native.log.exception("could not write the hand down")
        return None
    # Two or three seconds of work, but of wall time on a busy box who knows. It has
    # to end well inside `app.REVIEW_STALE`, or another worker takes the hand over.
    raw = native.run("table", request, timeout=60) if request else None
    return _hand(table, raw)


def _hand(table, raw):
    """``Hand`` out of what ``gtoprice table`` printed."""
    decisions = [d for d in table.decisions if d.action is not None]
    if raw is None or len(raw["decisions"]) != len(decisions):
        return None
    models = []
    for d, one in zip(decisions, raw["decisions"]):
        legal = {a["action"] if isinstance(a, dict) else a for a in d.legal}
        models.append(Model(one, table.bb, legal))
        if models[-1].mine is None:
            return None
    return Hand(models, raw)


def pack(table, hand):
    """The pricing as text, for ``unpack`` to pick up in another process.

    Solving is a second job and may be somebody else's. Pricing the hand again
    there would cost as much as it did here, and come out a little different.
    """
    foes = {s.street: str(s.foe) for s in spots.heads_up_streets(table)}
    raw = dict(hand.raw, streets=[
        dict(x, ranges={k: v for k, v in x["ranges"].items()
                        if k == foes.get(spots.STREETS[x["street"]])})
        for x in hand.raw["streets"]])
    return json.dumps(raw)


def unpack(table, text):
    return _hand(table, json.loads(text)) if text else None


def solve_hand(table, hand, seconds=None, mb=None, wait=None, beat=None, held=False):
    """Fill in ``hand.solved`` wherever a street can be solved. ``True`` if any was.

    Holds the one solving slot for the whole hand, so two people finishing at
    once are answered one after the other rather than both slowly. ``beat`` is
    called before each street, for whoever is watching that this is still alive.
    ``held`` says the caller has the solving slot already.
    """
    if not solvable(table, hand):
        return False
    streets = [s for s in spots.heads_up_streets(table) if s.decisions]
    with (contextlib.nullcontext(True) if held
          else native.one_at_a_time(wait)) as mine:
        if not mine:
            for s in streets:
                _refuse(table, hand, s, "the solver was busy with somebody else's hand")
            return False
        return _solve_streets(table, hand, spots.heads_up_streets(table),
                              seconds or native.SOLVE_SECONDS, mb or native.SOLVE_MB,
                              beat or (lambda: None))


def solvable(table, hand):
    """Whether there is anything ``solve_hand`` could add to this hand."""
    return bool(hand is not None and native.can_solve()
                and any(s.decisions for s in spots.heads_up_streets(table)))


def questions(table):
    """The spot for each heads-up street, richest menu first, for a browser.

    Only the first street can be written down without solving anything. The ones
    after it start from ranges its solution leaves, so the browser carries those
    forward itself: ``line`` is what happened, and ``next`` holds the spots after
    it with their two ranges left open.
    """
    hand = price_hand(table, boards=1, walk=0)      # for the ranges, not the prices
    if hand is None:
        return []
    at = {spots.STREETS[x["street"]]: x["ranges"] for x in hand.raw["streets"]}
    mine, assumed = spots.hero_range(table)
    hero = table.seat_names.index(table.hero)
    win, lose = spots.stakes(table)
    out = []
    for st in spots.heads_up_streets(table):
        theirs = at.get(st.street, {}).get(str(st.foe))
        if not theirs:
            continue
        ranges = ("{hero}", "{foe}") if out else (
            spots.keep(mine, table.hand.seats[hero].hole), theirs)
        texts, player = spots.spot_texts(table, st, ranges)
        out.append({"street": st.street, "spots": texts, "hero": player,
                    "line": [[k, min(to, st.stack)] for _s, k, to in st.actions],
                    "decisions": _positions(table, st),
                    "assumed": "%s; %s's is what that bot can have after what it "
                               "has done" % (assumed, table.seat_names[st.foe]),
                    "menus": [menu_words(x, st.street) for x in texts],
                    "hole": "".join(card_str(c) for c in sorted(
                        table.hand.seats[hero].hole, reverse=True)),
                    # A fold is zero everywhere on the page, and the solver
                    # counts it as this.
                    "fold": -lose[table.seat_names[st.foe]],
                    "pot": st.pot, "bb": table.bb})
    return out


def _refuse(table, hand, st, why):
    for i in _positions(table, st):
        hand.refused[i] = why


def _positions(table, st):
    """Which of the hero's decisions, in the whole hand, fall on this street."""
    decisions = [d for d in table.decisions if d.action is not None]
    return [i for i, d in enumerate(decisions) if d.street == st.street]


def _solve_streets(table, hand, streets, seconds, mb, beat):
    at = {spots.STREETS[x["street"]]: x["ranges"] for x in hand.raw["streets"]}
    mine, assumed = spots.hero_range(table)
    ours, carried, surprise, any_ = None, None, None, False
    name = {s.foe: table.seat_names[s.foe] for s in streets}
    for st in streets:
        beat()
        if carried is None:
            theirs = at.get(st.street, {}).get(str(st.foe))
            if not theirs:
                _refuse(table, hand, st, "there was no range to give the other player")
                continue
            ours = (mine, theirs)
            said = ("%s; %s's is what that bot can have after what it has done"
                    % (assumed, name[st.foe]))
            if st.street != "flop":
                said += ("; nothing you did before this street has narrowed "
                         "yours, because the streets before it were not solved")
        else:
            ours = carried
            said = ("%s; both were then narrowed by the solution of the street "
                    "before" % assumed)
        # A flop has two streets under it and gets all the time there is.
        share = seconds if st.street == "flop" else min(seconds, max(1.0, seconds / 2))
        request, texts = spots.solve_request(table, st, ours, share, mb,
                                             threads=native.SOLVE_THREADS)
        answer = native.run("solve", request, timeout=seconds * 4 + 20)
        carried = None
        if answer is None:
            _refuse(table, hand, st, "the solver could not answer for it")
            continue
        if answer.get("too_big"):
            _refuse(table, hand, st,
                    "even with the fewest bet sizes it is too much to work out in "
                    "the time" if answer.get("slow") else
                    "it needs %dMB even with the fewest bet sizes, and %dMB is what "
                    "this server can spare" % (answer["mb"], answer["cap"]))
            continue
        lost = next((k for k, (s, (_seat, _kind, to))
                     in enumerate(zip(answer["steps"], st.actions))
                     if spots.strayed(s["off"], min(to, st.stack), table.bb)), None)
        if answer["exploit_pct"] <= WORST_EXPLOIT:
            any_ = _read(table, hand, st, answer, texts, said, surprise, lost) or any_
        else:
            _refuse(table, hand, st, "%.0f seconds only got it to %.1f%% of the pot"
                    % (answer["seconds"], answer["exploit_pct"]))
        if lost is not None:
            # From here on the solver was in another hand, so nothing after it
            # may be read off it, nor any later street started from it.
            for after in streets[streets.index(st) + 1:]:
                _refuse(table, hand, after, STRAYED)
            break
        if answer.get("ranges"):
            a, b = answer["ranges"]
            hero = table.seat_names.index(table.hero)
            oop = _hero_first(table, hero, st.foe)
            carried = (a, b) if oop else (b, a)
            rare = [s for (seat, _k, _t), s in zip(st.actions, answer["steps"])
                    if seat == st.foe and s["actions"][s["took"]][2] < 0.03]
            if rare:
                surprise = ("%s took a line on the %s that equilibrium almost "
                            "never takes, so what the solver thinks that hand "
                            "can be is a guess from there on"
                            % (name[st.foe], st.street))
    return any_


def _hero_first(table, hero, foe):
    n, b = len(table.seat_names), table.hand.button
    return (hero - b - 1) % n < (foe - b - 1) % n


def _read(table, hand, st, answer, texts, said, surprise, lost=None):
    """Fill in what the solution says, up to step ``lost``. ``True`` if anything."""
    plan = _Plan(st.pot, menu_words(texts[answer["tree"]], st.street), said, surprise)
    where = _positions(table, st)
    any_ = False
    for i, k in zip(where, st.decisions):
        if lost is not None and k >= lost:
            hand.refused[i] = STRAYED
        elif k < len(answer["steps"]) and "hand" in answer["steps"][k]:
            hand.solved[i] = Solved(answer["steps"][k], answer, plan, table.bb,
                                    st.actions[k])
            any_ = True
    return any_


def menu_words(text, street):
    """The bet sizes a spot offers, said once per street."""
    offered = {}
    for line in text.splitlines():
        key, _, value = line.partition(" ")
        bits = key.split(".")
        if len(bits) == 3:
            offered.setdefault(bits[0], {}).setdefault(bits[2], set()).update(
                value.split(","))
    out = []
    for s in spots.STREETS[spots.STREETS.index(street):]:
        got = offered.get(s, {})
        said = []
        for kind in ("bet", "raise"):
            sizes = sorted((float(x) for x in got.get(kind, ()) if x != "a"))
            words = ["%.0f%%" % x for x in sizes]
            words = list(dict.fromkeys(words))
            if "a" in got.get(kind, ()):
                words.append("all in")
            if words:
                said.append("%ss of %s" % (kind, ", ".join(words)))
        out.append("%s: %s" % (s, " and ".join(said) or "no betting"))
    return "; ".join(out)
