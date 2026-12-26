"""Turning a finished hand into questions for the C++, and nothing else.

Two questions, and they are kept apart because their answers are:

**What was it worth against these five?** ``table_request`` writes the whole hand
down - the deal, every action, and each bot's own strategy as numbers - and
``gtoprice table`` prices every decision the hero made in it. The bots are known
functions, so what each of them can still be holding is worked out action by
action from the deal, not assumed.

**What does equilibrium do here?** ``solve_plan`` finds the streets the hero
played against exactly one opponent from their first action, and ``solve_street``
writes each one as a spot for the solver, offering the bet sizes that were
actually used beside ordinary ones. Each street is solved again from the ranges
the street before it left, so the turn is played with the hands that get to that
turn and not with the hands that saw the flop.

**The hero's range is the one thing here nobody knows**, because the hero is a
person. It is taken from the charts for what he did before the flop, narrowed by
the solution on each street after it, with the hand he actually held always
kept in. ``hero_range`` says in words what it assumed, and that sentence is
printed under every number it touched.
"""

import bounty
import ranges
from cards import RANKS, card_str, hole_class, rank_of

STREETS = ("preflop", "flop", "turn", "river")
BOARD = {"preflop": 0, "flop": 3, "turn": 4, "river": 5}
_IDX = {ch: i for i, ch in enumerate(RANKS)}


def class_index(cls):
    """``model.h``'s number for a class: pairs on the diagonal, suited below it."""
    hi, lo = _IDX[cls[0]], _IDX[cls[1]]
    return hi * 13 + lo if cls.endswith("s") or hi == lo else lo * 13 + hi


def stakes(table):
    """``(win, {name: cost})`` in chips: what the bounty adds to the pot.

    Winning is worth the hero's own streak. **Somebody else winning is not
    free** either: it moves their streak on, and the hero is one of the people
    who pays for it, so a pot folded to a friend with two in a row costs a
    share of what that streak is worth.
    """
    names = table.seat_names
    n = len(names) - 1
    if not table.bounty_on or n <= 0:
        return 0.0, {x: 0.0 for x in names}
    streaks = table.opened["streaks"]
    worth = {x: bounty.streak_value(streaks.get(x, 0), n,
                                    bb_dollars=table.bb / 100.0) * table.bb
             for x in names}
    return worth[table.hero], {x: worth[x] / n for x in names}


def table_request(table, **settings):
    """The hand, for ``gtoprice table``. ``None`` if it was recorded without a deal."""
    h, opened = getattr(table, "hand", None), getattr(table, "opened", None)
    if not h or not opened or table.hero not in table.seat_names:
        return None
    names, n = table.seat_names, len(table.seat_names)
    hero = names.index(table.hero)
    win, lose = stakes(table)
    out = ["table %d %d %d %d %d" % (n, h.button, h.sb, h.bb, hero),
           "hole " + "".join(card_str(c) for c in h.seats[hero].hole),
           "board " + "".join(card_str(c) for c in h.board),
           "win %.4f" % win]
    for i, name in enumerate(names):
        out.append("seat %d %d %s %.4f" % (
            i, opened["stacks"][name], table.positions[i], lose[name]))
    for i, name in enumerate(names):
        if i != hero:
            out.extend(bot_lines(table, i, name))
            out.extend(typical_lines(table, i, name))
    for a in h.actions:
        out.append("act %d %s %d" % (a["seat"], a["action"], a["to"]))
    for k, v in settings.items():
        out.append("set %s %g" % (k, v))
    return "\n".join(out) + "\n"


_TYPICAL = []


def typical():
    """The one player the hero takes everybody for when a hand is dealt out.

    The average of the five profiles as they ship, liking nothing in particular,
    never on tilt and with no memory. Somebody who has played this game a while
    could know this much: that the table is loose, that it calls. Which seat is
    which, and by how much, he is never told.
    """
    if not _TYPICAL:
        import bots
        import profiles
        p = profiles.FRIENDS[0].copy()
        p.key = p.name = "typical"
        p.taste = dict(profiles.BASE_TASTE)
        for f in p.FIELDS:
            values = [getattr(q, f) for q in profiles.FRIENDS]
            if not isinstance(values[0], str):
                setattr(p, f, sum(values) / len(values))
        _TYPICAL.append(bots.Bot(p))
    return _TYPICAL[0]


def typical_lines(table, i, name):
    """``typical()`` sitting in seat ``i``, in the pricer's words."""
    return _lines(table, i, name, typical(), 0.0, 0, "typ", "typref")


def bot_lines(table, i, name):
    """One bot's strategy as numbers. Mirrors what ``bots.Bot`` reads."""
    opened = table.opened
    return _lines(table, i, name, table.bots[name], opened["tilt"].get(name, 0.0),
                  opened["streaks"].get(name, 0), "bot", "pref")


def _lines(table, i, name, bot, tilt, streak, tag, ptag):
    p, m, opened = bot.profile, bot.memory, table.opened
    enter = 1.0 + 0.10 * min(streak, 4) if streak >= 2 else 1.0
    folds = m.hero_folds_too_much
    out = [tag + " %d %.6f %.6f %.6f %.6f %.6f %.6f %.4f %.4f %.6f %.4f" % (
        i, p.aggression * (1 + 0.3 * tilt), p.bluff * (1 + 0.35 * folds),
        p.call_down * (1 + 0.25 * tilt), p.fold_to_cbet / 100.0, p.cbet / 100.0,
        1 + 0.30 * folds, p.limp, p.three_bet, tilt, enter)]
    pos, seats = table.positions[i], len(table.seat_names)
    depth = opened["stacks"][name] / table.bb
    mood = (1 + tilt * p.tilt_effect) * (1 + 0.12 * m.hero_plays_too_many)
    others = [x for x in table.positions.values() if x != pos]
    nodes = ([("rfi",)] + [("vs_rfi", x) for x in others]
             + [("vs_3bet", x) for x in others])
    for node in nodes:
        width, order = bot.preflop_shape(node, pos, seats, depth)
        out.append(ptag + " %d %s %.6f %s" % (
            i, ":".join(node), width * mood,
            " ".join(str(class_index(c)) for c in order)))
    return out


# ------------------------------------------------------------- equilibrium


def hero_range(table):
    """``(text, sentence)`` - the range the hero is taken to reach the flop with.

    Read off the chart for each thing he did before the flop, multiplied
    together. Where there is no chart for it - a limp, a squeeze, a four-bet -
    a stated share of all hands stands in, and the sentence says so.
    """
    import table as table_module
    h, hero = table.hand, table.seat_names.index(table.hero)
    pos, seats = table.positions[hero], len(table.seat_names)
    depth = table.opened["stacks"][table.hero] / table.bb
    weight = {c: 1.0 for c in ranges.CLASSES}
    read, guessed = [], []
    for a in h.actions:
        if a["street"] != "preflop" or a["seat"] != hero:
            continue
        node = table_module.preflop_node_before(h, table.positions, a)
        chart = None
        if node[0] in ("rfi", "vs_rfi", "vs_3bet"):
            try:
                chart = ranges.lookup(node, pos, seats=seats, depth_bb=depth)
            except (ValueError, KeyError):
                chart = None
        want = {"rfi": {"raise": "raise", "check": "check"},
                "vs_rfi": {"raise": "3bet", "call": "call"},
                "vs_3bet": {"raise": "4bet", "call": "call"},
                }.get(node[0], {}).get(a["action"])
        part = chart.actions.get(want) if chart is not None and want else None
        if part is not None and any(part.weight(c) > 0 for c in ranges.CLASSES):
            for c in ranges.CLASSES:
                weight[c] *= part.weight(c)
            read.append("%s range" % {"3bet": "three-betting", "4bet": "four-betting",
                                      "raise": "raising", "call": "calling",
                                      "check": "checking"}[want])
        else:
            share = {"raise": 12, "bet": 12, "call": 40, "check": 100}.get(a["action"], 40)
            wide = _top(share)
            for c in ranges.CLASSES:
                weight[c] *= wide[c]
            guessed.append("%s here is in no chart, so the best %d%% of hands stand in"
                           % ({"raise": "raising", "call": "calling",
                               "check": "checking"}.get(a["action"], a["action"]), share))
    if not any(w > 0 for w in weight.values()):
        weight = _top(40)
        guessed.append("no chart hand takes this line, so the best 40% of hands stand in")
    said = []
    if read:
        said.append("your range is the chart's " + " then ".join(read))
    said.extend(guessed)
    text = ",".join("%s:%.4f" % (c, w) for c, w in weight.items() if w > 0.0005)
    return text, "; ".join(said) or "your range is every hand"


_TOP = {}


def _top(pct):
    """The best ``pct`` percent of hands by the button's opening order, 0 or 1 each."""
    if pct not in _TOP:
        import bots
        import profiles
        plain = bots.Bot(next(p for p in profiles.FRIENDS if p.key == "aarav"))
        _, order = plain.preflop_shape(("rfi",), "BTN", 6, 100.0)
        seen, out = 0.0, {}
        for c in order:
            out[c] = 1.0 if seen < 1326 * pct / 100.0 else 0.0
            seen += ranges.combos_of(c)
        _TOP[pct] = out
    return _TOP[pct]


def keep(text, hole, floor=0.05):
    """The same range with the hand actually held in it.

    A hand the charts never play here still has to be asked about, and a solver
    only answers for hands in the range. A twentieth of a combination is enough
    to get an answer and too little to change anybody else's.
    """
    mine = "".join(card_str(c) for c in sorted(hole, reverse=True))
    cls, held = hole_class(hole), None
    for tok in text.split(","):
        k, _, w = tok.partition(":")
        if k in (cls, mine, mine[2:] + mine[:2]):
            held = float(w or 1)
    if held is not None and held >= floor:
        return text
    return "%s,%s:%.4f" % (text, mine, floor)


class Street:
    """One street the hero played heads-up from the start, ready to be solved."""

    def __init__(self, street, foe, pot, stack, committed, actions, decisions):
        self.street, self.foe = street, foe
        self.pot, self.stack = pot, stack
        self.committed = committed
        #: ``(seat, kind, chips put in this street by the end of it)``
        self.actions = actions
        #: Where in ``actions`` each of the hero's decisions falls.
        self.decisions = decisions


def heads_up_streets(table):
    """Every street that began with the hero and one other, both with chips."""
    h, hero = table.hand, table.seat_names.index(table.hero)
    stack = [table.opened["stacks"][n] for n in table.seat_names]
    total = [0] * len(stack)
    n = len(stack)
    sb, bb = ((h.button, (h.button + 1) % 2) if n == 2
              else ((h.button + 1) % n, (h.button + 2) % n))
    for seat, blind in ((sb, h.sb), (bb, h.bb)):
        total[seat] = min(blind, stack[seat])
    folded, out, k = set(), [], 0
    for street in STREETS:
        acts = [a for a in h.actions if a["street"] == street]
        live = [i for i in range(n) if i not in folded]
        if street != "preflop" and len(live) == 2 and hero in live and acts:
            foe = next(i for i in live if i != hero)
            behind = [stack[i] - total[i] for i in (hero, foe)]
            if min(behind) > 0:
                out.append(Street(
                    street, foe, sum(total), min(behind), list(total),
                    [(a["seat"], a["action"], a["to"]) for a in acts],
                    [i for i, a in enumerate(acts) if a["seat"] == hero]))
        for a in acts:
            if a["action"] == "fold":
                folded.add(a["seat"])
            total[a["seat"]] += a["amount"]
        k += len(acts)
    return out


#: How close to all in a size may come before the solver plays it as all in: what
#: is left behind, as a share of the pot there would be if it were called.
FORCE_ALLIN = 0.15


def _sizes(st, oop):
    """``(percentages bet and raised, force)``, per player, as the solver counts them.

    ``force`` is ``FORCE_ALLIN``, or less where that would have swallowed a size
    somebody used. With a stack short of the pot it swallows everything: a bet of
    a hundredth of the pot came back valued, and praised, as a shove.
    """
    force = FORCE_ALLIN
    put, out = {st.foe: 0, "hero": 0}, {"oop": {"bet": [], "raise": []},
                                        "ip": {"bet": [], "raise": []}}
    who = lambda s: st.foe if s == st.foe else "hero"
    for seat, kind, to in st.actions:
        me = who(seat)
        other = "hero" if me == st.foe else st.foe
        if kind == "call":
            put[me] = put[other]
        if kind not in ("bet", "raise"):
            continue
        to = min(to, st.stack)
        more, base = to - put[other], st.pot + 2 * put[other]
        if more > 0:
            what = "raise" if put[other] > 0 else "bet"
            out["oop" if (me == "hero") == oop else "ip"][what].append(
                100.0 * more / base)
            behind = st.stack - put[other] - more
            if behind > 0:
                # The solver compares in millionths, so stop a little short.
                force = min(force, int(1e6 * 0.999 * behind / (base + 2 * more)) / 1e6)
        put[me] = to
    return out, force


#: What is offered on the street being asked about, and on the ones after it,
#: richest first. The solver takes the first that fits the time and memory it
#: has, so a deep flop comes out coarser than a river and says so.
#:   (first bet, first raise, later bet, later raise, bets and raises a street)
MENUS = (
    ([33, 75, 130], [60, "a"], [50, 100], [70], 4),
    ([33, 75], [60], [66], [70], 3),
    ([33, 75], [60], [75], [60], 2),
    ([50], [60], [75], [], 2),
    ([], [60], [75], [], 1),
)


def _pct(xs, used=0):
    """The sizes to offer. The first ``used`` are what was played and all stay."""
    out = [x for i, x in enumerate(xs[:used]) if x not in xs[:i]]
    for x in xs[used:]:
        if x != "a" and any(y != "a" and abs(x - y) < 6 for y in out):
            continue
        out.append(x)
    return ",".join(x if x == "a" else "%.8g" % x for x in out)


def spot_texts(table, st, ranges_text):
    """The spot for each menu in turn. ``ranges_text`` is ``(hero, foe)``."""
    h, hero = table.hand, table.seat_names.index(table.hero)
    n = len(table.seat_names)
    order = [(h.button + 1 + i) % n for i in range(n)]
    oop = order.index(hero) < order.index(st.foe)
    win, lose = stakes(table)
    foe = table.seat_names[st.foe]
    theirs = stakes_of(table, foe)
    bonus = ((win, theirs), (-lose[foe], -win / max(1, n - 1)))
    if not oop:
        bonus = tuple((b, a) for a, b in bonus)
    r = ranges_text if oop else ranges_text[::-1]
    board = "".join(card_str(c) for c in h.board[:BOARD[st.street]])
    used, force = _sizes(st, oop)
    first = STREETS.index(st.street)
    out = []
    for bet, up, later, later_up, cap in MENUS:
        lines = ["board " + board, "pot %d" % st.pot, "stack %d" % st.stack,
                 "oop " + r[0], "ip " + r[1],
                 "winbonus %.3f %.3f" % bonus[0], "losebonus %.3f %.3f" % bonus[1],
                 "add_allin 1.5", "force_allin %.6f" % force]
        most = max(cap, sum(1 for a in st.actions if a[1] in ("bet", "raise")))
        lines.append("raise_cap %d" % most)
        for s in STREETS[first:]:
            for who in ("oop", "ip"):
                now = s == st.street
                b = used[who]["bet"] + bet if now else later
                u = used[who]["raise"] + up if now else later_up
                for what, xs in (("bet", b), ("raise", u)):
                    said = _pct(xs, len(used[who][what]) if now else 0)
                    if said:
                        lines.append("%s.%s.%s %s" % (s, who, what, said))
        out.append("\n".join(lines) + "\n")
    return out, (0 if oop else 1)


def stakes_of(table, name):
    """What winning this pot is worth to ``name`` beyond the pot."""
    if not table.bounty_on:
        return 0.0
    return bounty.streak_value(table.opened["streaks"].get(name, 0),
                               len(table.seat_names) - 1,
                               bb_dollars=table.bb / 100.0) * table.bb


def strayed(off, to, bb):
    """Whether the size the solver had is another bet and not the one made.

    ``off`` is how far the nearest was from ``to``, in chips. The size used is
    always put in the tree, so this should never happen; when it does there is no
    answer to give, because the value of a different bet is not an estimate of
    the value of this one. ``solve.js`` has the same rule.
    """
    return off > 0.10 * to and off > 0.5 * bb


def solve_request(table, st, ranges_text, seconds, mb, threads=1, target=0.5):
    """The question for ``gtoprice solve``: these trees, this line, this hand."""
    hero = table.seat_names.index(table.hero)
    hole = table.hand.seats[hero].hole
    spots, player = spot_texts(table, st, (keep(ranges_text[0], hole), ranges_text[1]))
    out = []
    for s in spots:
        out.append(s + "---\n")
    out.append("ask\nhero %d %s\n" % (player, "".join(card_str(c) for c in hole)))
    for seat, kind, to in st.actions:
        out.append("do %s %d\n" % (kind, min(to, st.stack)))
    out.append("time %g\nmb %g\nthreads %d\ntarget %g\n" % (seconds, mb, threads, target))
    return "".join(out), spots


__all__ = ["table_request", "heads_up_streets", "solve_request", "hero_range",
           "stakes", "class_index", "keep", "rank_of"]
