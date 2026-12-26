"""Do the dealt-out prices hold up when somebody sits down and plays the hand?

    python3 tools/check_prices.py --seconds 300 --procs 3      # needs numpy

``solver/src/price.h`` says what limping or raising a hand earns against these
bots. This plays it: the real ``table.Table``, the real bots rolling their own
dice, the real engine paying out, and a hero written here, in Python, from the
sentence the review prints rather than from the C++. He takes every opponent for
``spots.typical()`` and does whatever would win most if the betting stopped with
that street. Then it puts the two numbers side by side.

What is shared with the thing being checked: the bots, the engine and
``typical()``, which are Python either way, and nothing in C++. The hand ranker,
the equities, the reading of ranges and the choice of action are all written
again below.

``--plain 100`` plays a second hero as well, one who knows nothing about ranges and
bets his good hands. He is not what the price claims to be; he is there to show
how much of it depends on playing well afterwards.
"""

import argparse
import json
import math
import os
import random
import sys
import time
from multiprocessing import Pool

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)

import native                                                   # noqa: E402
import priced_share                                             # noqa: E402
import ranges                                                   # noqa: E402
import spots                                                    # noqa: E402
import table as table_module                                    # noqa: E402
import texture                                                  # noqa: E402
from cards import hole_class, parse                             # noqa: E402

RUNOUTS = 10
PAIRS = np.array([(a, b) for a in range(52) for b in range(a)], dtype=np.int64)
DISJOINT = ~((PAIRS[:, None, 0] == PAIRS[None, :, 0]) | (PAIRS[:, None, 0] == PAIRS[None, :, 1])
             | (PAIRS[:, None, 1] == PAIRS[None, :, 0]) | (PAIRS[:, None, 1] == PAIRS[None, :, 1]))
CLASS = [hole_class([int(a), int(b)]) for a, b in PAIRS]


# -------------------------------------------------- ranking hands, again

def _tables():
    top = np.zeros(8192, np.int64)
    run = np.full(8192, -1, np.int64)
    for m in range(8192):
        v, left = 0, 5
        for r in range(12, -1, -1):
            if m >> r & 1 and left:
                v, left = v * 13 + r, left - 1
        top[m] = v * 13 ** left
        for r in range(12, 2, -1):
            need = sum(1 << (x % 13) for x in range(r - 4, r + 1)) if r > 3 else 0b1000000001111
            if m & need == need:
                run[m] = r
                break
    return top, run


TOP5, RUN = _tables()


def rank7(c):
    """A score per row of ``c`` (rows of 5 to 7 cards): bigger wins, equal ties."""
    rows, n = c.shape
    r, s = c >> 2, c & 3
    cnt = np.zeros((rows, 13), np.int64)
    at = np.arange(rows)
    for k in range(n):
        cnt[at, r[:, k]] += 1
    bits = 1 << np.arange(13)
    mask = ((cnt > 0) * bits).sum(1)
    flush = np.full(rows, -1, np.int64)
    for x in range(4):
        hit = s == x
        m = np.zeros(rows, np.int64)
        for k in range(n):
            m |= np.where(hit[:, k], 1 << r[:, k], 0)
        flush = np.where(hit.sum(1) >= 5, m, flush)

    def highest(ok):
        return np.where(ok.any(1), 12 - np.argmax(ok[:, ::-1], axis=1), -1)

    def without(*ranks):
        m = mask.copy()
        for x in ranks:
            m &= ~np.where(x >= 0, 1 << np.maximum(x, 0), 0)
        return m
    four, three = highest(cnt == 4), highest(cnt == 3)
    others = cnt.copy()
    others[at, np.maximum(three, 0)] = np.where(three >= 0, 0, others[at, np.maximum(three, 0)])
    full = highest(others >= 2)
    pair = highest(cnt == 2)
    second = cnt.copy()
    second[at, np.maximum(pair, 0)] = 0
    pair2 = highest(second == 2)
    big = 13 ** 6
    high = lambda m: TOP5[m]
    out = high(mask)
    out = np.where(pair >= 0, big + pair * 13 ** 5 + high(without(pair)) // 13 ** 2, out)
    out = np.where((pair >= 0) & (pair2 >= 0),
                   2 * big + pair * 169 + pair2 * 13 + high(without(pair, pair2)) // 13 ** 4, out)
    out = np.where(three >= 0, 3 * big + three * 13 ** 5 + high(without(three)) // 13 ** 3, out)
    straight = RUN[mask]
    out = np.where(straight >= 0, 4 * big + straight, out)
    out = np.where(flush >= 0, 5 * big + high(np.maximum(flush, 0)), out)
    out = np.where((three >= 0) & (full >= 0), 6 * big + three * 13 + full, out)
    out = np.where(four >= 0, 7 * big + four * 13 + high(without(four)) // 13 ** 4, out)
    sf = np.where(flush >= 0, RUN[np.maximum(flush, 0)], -1)
    return np.where(sf >= 0, 8 * big + sf, out)


def alive(dead):
    ok = np.ones(1326, bool)
    for c in dead:
        ok &= (PAIRS[:, 0] != c) & (PAIRS[:, 1] != c)
    return ok


def scores(board, ok):
    c = np.zeros((int(ok.sum()), len(board) + 2), np.int64)
    c[:, :2] = PAIRS[ok]
    c[:, 2:] = board
    return rank7(c)


def equities(hole, board, rng, runouts):
    """The hero's share against every holding, over some ways the board can end."""
    deck = [c for c in range(52) if c not in hole and c not in board]
    need = 5 - len(board)
    won, seen = np.zeros(1326), np.zeros(1326)
    for _ in range(runouts if need else 1):
        full = list(board) + rng.sample(deck, need)
        ok = alive(list(hole) + full)
        s = scores(full, ok)
        me = rank7(np.array([list(hole) + full], np.int64))[0]
        won[ok] += (me > s) + 0.5 * (me == s)
        seen[ok] += 1
    return np.where(seen > 0, won / np.maximum(seen, 1), 0.5)


class Board:
    """What ``texture.read`` says about every holding on one board."""

    def __init__(self, board):
        ok = alive(board)
        s = scores(board, ok)
        d = DISJOINT[np.ix_(ok, ok)]
        better = (s[:, None] > s[None, :]) + 0.5 * (s[:, None] == s[None, :])
        self.strength = np.zeros(1326)
        self.strength[ok] = (better * d).sum(1) / d.sum(1)
        self.outs = np.zeros(1326)
        if len(board) < 5:
            for i in np.flatnonzero(ok):
                self.outs[i] = texture.outs([int(x) for x in PAIRS[i]], list(board))
        self.wet = texture.board_texture(list(board))["wetness"]


def clip(x):
    return np.clip(x, 0.0, 1.0)


def after(bot, B, call, pot, opps, street, last, aggressor):
    """``(fold or check, call, bet or raise)`` for every holding of ``bot``:
    ``Bot.postflop_action`` with its dice replaced by their odds."""
    p = bot.profile
    if call > 0:
        conf = B.strength ** (max(1, opps) + min(1.8, 0.60 + 0.90 * call / max(pot, 1)))
        draw = np.minimum(0.45, B.outs * (0.04 if street == "flop" else 0.02))
        eq = np.maximum(conf * p.call_down, draw + conf * 0.30)
        need = call / (pot + call)
        first = np.where(conf > 0.90, clip(0.45 * p.aggression), 0.0)
        left = 1 - first
        bluff = np.where((eq <= need) & (B.outs >= texture.OESD_OUTS) & bool(last),
                         clip(0.18 * p.bluff), 0.0) * left
        rest = left - bluff
        quit_ = rest * clip(p.fold_to_cbet / 100.0 * (1 - eq))
        fold = np.where(eq > need, 0.0, np.where(eq > 0.75 * need, quit_, rest))
        return fold, 1 - first - bluff - fold, first + bluff
    conf = B.strength ** max(1, opps)
    rate = (p.cbet / 100.0 if aggressor else p.cbet / 160.0)
    rate *= (1 - 0.25 * (opps - 1)) * (0.85 + 0.4 * bool(last))
    chance = np.where(B.outs >= texture.GUTSHOT_OUTS, 1.15, p.bluff * 0.9) * rate
    bet = np.where(conf > 0.82, clip(0.85 * p.aggression), clip(chance))
    return 1 - bet, 0 * bet, bet


_PRE = {}


def before(bot, node, pos, seats, depth, calls, entrants, owed):
    """The same before the flop, by hand class."""
    key = (node, pos, seats, calls, entrants)
    if key not in _PRE:
        unopened = node[0] in ("rfi", "limped")
        look = node if node[0] in ("rfi", "vs_rfi", "vs_3bet") else ("rfi",)
        r = bot.preflop_range(look, pos, seats, depth, calls, entrants)
        enter = {c: r.weight(c) for c in ranges.CLASSES}
        up = {c: bot._raise_share(node, r, c, unopened) if enter[c] > 0 else 0.0
              for c in ranges.CLASSES}
        _PRE[key] = (np.array([enter[c] for c in CLASS]), np.array([up[c] for c in CLASS]))
    enter, up = _PRE[key]
    fold, call, more = 1 - enter, enter * (1 - up), enter * up
    if owed <= 0:
        return fold + call, 0 * call, more
    return fold, call, more


# --------------------------------------------------------------- the hero


class Hero:
    """Sees his cards, the betting and ``typical()``. Never the bots."""

    def __init__(self, table, rng):
        self.t, self.rng, self.typ = table, rng, spots.typical()
        self.hole = [int(c) for c in table.hand.seats[self.seat].hole]
        self.think = {i: alive(self.hole).astype(float)
                      for i in range(len(table.seat_names)) if i != self.seat}
        self.boards, self.eq = {}, {}

    @property
    def seat(self):
        return self.t._seat_of_hero()

    def board(self):
        k = tuple(self.t.hand.board)
        if k not in self.boards:
            self.boards[k] = Board(list(k))
        return self.boards[k]

    def shares(self):
        k = tuple(self.t.hand.board)
        if k not in self.eq:
            self.eq[k] = PREFLOP[tuple(self.hole)] if not k else equities(
                self.hole, list(k), self.rng, RUNOUTS)
        return self.eq[k]

    def odds(self, i, owed, pot, raised=False):
        """What seat ``i`` would do, if it were ``typical()``."""
        h, t = self.t.hand, self.t
        if h.street == "preflop":
            node, (calls, entrants) = table_module.preflop_node(h, t.positions), t._preflop_entrants()
            if raised:
                up = [a for a in h.actions if a["street"] == "preflop"
                      and a["action"] in ("raise", "bet")]
                me = t.positions[self.seat]
                node = (("vs_rfi", me) if not up else ("vs_3bet", me) if len(up) == 1
                        else ("multi",))
                entrants += 1
            return before(self.typ, node, t.positions[i], len(t.seat_names), 200.0,
                          calls, entrants, owed)
        opps = max(1, len(h.contenders) - 1)
        return after(self.typ, self.board(), owed, pot, opps, h.street,
                     t._in_position(i), not raised and t._last_aggressor() == i)

    def watch(self, i, act):
        """Seat ``i`` is about to act; let it, then learn from what it did."""
        h = self.t.hand
        owed, pot = h.call_amount(i), h.pot
        row = self.odds(i, owed, pot)
        if not {"bet", "raise"} & {a["action"] for a in h.legal_actions()}:
            fold, call, more = row
            row = (fold, call + more, 0 * more) if owed > 0 else (fold + more, call, 0 * more)
        street = h.street
        act(i)
        kind = h.actions[-1]["action"]
        said = row[0 if kind in ("fold", "check") else 1 if kind == "call" else 2]
        now = self.think[i] * said
        if now.sum() > 1e-6:
            self.think[i] = now
        if h.street != street:
            self.dealt()

    def dealt(self):
        ok = alive(self.t.hand.board)
        for i in self.think:
            self.think[i] = self.think[i] * ok

    def act(self):
        h, me = self.t.hand, self.seat
        self.dealt()
        seat, e = h.seats[me], self.shares()
        legal = {a["action"]: a for a in h.legal_actions()}
        foes = [i for i in self.think if not h.seats[i].folded]
        mean = lambda w: float((w * e).sum() / w.sum()) if w.sum() > 0 else 0.5
        win = math.prod(mean(self.think[i]) for i in foes)
        pot, owed = h.pot, h.call_amount(me)
        if owed > 0:
            best = (0.0, {"action": "fold"})
            v = win * pot - (1 - win) * owed
            if v > best[0]:
                best = (v, {"action": "call"})
        else:
            best = (win * pot, {"action": "check"})
        up = legal.get("raise") or legal.get("bet")
        if not up or not any(h.seats[i].live for i in foes):
            return best[1]
        P, top = pot + owed, up["max"]
        sizes = [h.current_bet + int(P * q) for q in (0.5, 1.0)]
        if top - h.current_bet <= 1.5 * P:
            sizes = [sizes[0], top]
        for to in sizes:
            to = max(up["min"], min(top, to))
            pay = to - seat.committed
            go, beat, put = [], [], []
            for i in foes:
                s, w = h.seats[i], self.think[i]
                asked = min(to - s.committed, s.stack)
                if s.all_in or asked <= 0:
                    go.append(1.0), beat.append(mean(w)), put.append(0)
                    continue
                stay = w * (1 - self.odds(i, asked, pot + pay, raised=True)[0])
                go.append(float(stay.sum() / w.sum()) if w.sum() > 0 else 0.0)
                beat.append(mean(stay) if stay.sum() > 0 else 0.0)
                put.append(asked)
            v = 0.0
            for S in range(1 << len(foes)):
                p, w, more, most = 1.0, 1.0, 0, 0
                for k, i in enumerate(foes):
                    if S >> k & 1:
                        p, w, more = p * go[k], w * beat[k], more + put[k]
                        most = max(most, h.seats[i].committed + put[k])
                    else:
                        p *= 1 - go[k]
                risk = min(pay, max(0, most - seat.committed))
                v += p * ((w * (pot + more) - (1 - w) * risk) if S else pot)
            if v > best[0]:
                best = (v, {"action": up["action"], "to": to})
        return best[1]


PREFLOP = {}


def plain(t):
    """Bets good hands, calls when the price is right, knows nobody's range."""
    h, me = t.hand, t._seat_of_hero()
    legal = {a["action"]: a for a in h.legal_actions()}
    owed = h.call_amount(me)
    if h.street == "preflop":
        if not owed:
            return {"action": "check"}
        return {"action": "call"} if owed <= 4 * t.bb else {"action": "fold"}
    r, n = texture.read(h.seats[me].hole, h.board), len(h.contenders) - 1
    conf = (r["strength"] or 0) ** (n + (1 if owed else 0))
    up = legal.get("raise") or legal.get("bet")
    if up and conf > (0.85 if owed else 0.6):
        to = h.current_bet + int((h.pot + owed) * 0.75)
        return {"action": up["action"], "to": max(up["min"], min(up["max"], to))}
    if not owed:
        return {"action": "check"}
    draw = r["outs"] * (0.04 if h.street == "flop" else 0.02)
    return {"action": "call" if max(conf, draw) > owed / (h.pot + owed) else "fold"}


# ------------------------------------------------------------- the seats


def deal(rng, cards, where):
    """A fresh table, bounty off, the hero first to put money in from ``where``."""
    t = priced_share.new_table(rng, seats=6)
    t.bounty_on = False
    t.advance = lambda: []                  # so the cards can be swapped first
    want = parse(cards)
    t.button = {"UTG": 3, "BTN": 0}[where]
    t.new_hand()
    h, me = t.hand, t._seat_of_hero()
    s = h.seats[me]
    for k, c in enumerate(want):
        if s.hole[k] == c:
            continue
        old = s.hole[k]
        for pile in [x.hole for x in h.seats] + [h.deck]:
            if c in pile:
                j = pile.index(c)
                pile[j] = old
                break
        s.hole[k] = c
    assert t.positions[me] == where and s.hole == want
    seen = [c for x in h.seats for c in x.hole] + list(h.deck)
    assert len(set(seen)) == 52
    while h.to_act != me:
        h.apply({"action": "fold"})
    del t.advance
    t.advance()
    return t


def first(t, move):
    return {"action": "call"} if move == "limp" else {"action": "raise", "to": 62}


def job(a):
    cards, where, move, who, seed, seconds = a
    rng, out = random.Random(seed), []
    hole = parse(cards)
    if who == "reads" and tuple(hole) not in PREFLOP:
        PREFLOP[tuple(hole)] = equities(hole, [], random.Random(1), 160)
    end = time.process_time() + seconds
    while time.process_time() < end:
        t = deal(rng, cards, where)
        hero = Hero(t, rng) if who == "reads" else None
        if hero:
            for i in hero.think:
                if t.hand.seats[i].folded:
                    hero.think[i] *= 0
            real = t._bot_acts
            t._bot_acts = lambda i, hero=hero, real=real: hero.watch(i, real)
        t.hero_act(first(t, move))
        while not t.hand.complete:
            t.hero_act(hero.act() if hero else plain(t))
        out.append(t.last_hand["result_cents"] / t.bb)
    return a[:4], out


def priced(cards, where, move, seconds=20.0):
    """What the review would say the same move is worth."""
    t = deal(random.Random(1), cards, where)
    t.hero_act(first(t, move))
    while not t.hand.complete:
        t.hero_act({"action": "fold"} if t.hand.call_amount(t._seat_of_hero()) > 0
                   else {"action": "check"})
    raw = native.run("table", spots.table_request(t, boards=1e6, time=seconds), 600)
    one = raw["decisions"][0]
    m = next(m for m in one["moves"] if m[2])
    return m[3] / t.bb, m[4] / t.bb


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--hands", default="Js8h,7s2h,7h6h,AsJh,AsAh")
    ap.add_argument("--seconds", type=float, default=300, help="CPU seconds a cell")
    ap.add_argument("--chunk", type=float, default=50)
    ap.add_argument("--procs", type=int, default=3)
    ap.add_argument("--plain", type=float, default=0,
                    help="CPU seconds a cell for the plain player too")
    ap.add_argument("--json")
    args = ap.parse_args()
    cells = [(c, w, m) for c in args.hands.split(",") for w in ("UTG", "BTN")
             for m in ("limp", "raise")]
    who = ["reads"] + (["plain"] if args.plain else [])
    most = {"reads": args.seconds, "plain": args.plain}
    jobs = [(*c, x, 1000 * k + 7, args.chunk)
            for k in range(math.ceil(max(most.values()) / args.chunk))
            for x in who if k * args.chunk < most[x] for c in cells]
    got = {}

    def show():
        print("%-6s %-4s %-6s %16s %16s %7s%s" % (
            "hand", "from", "move", "played", "priced", "apart",
            "   plain play" if args.plain else ""), flush=True)
        for c in cells:
            row = {}
            for x in who:
                v = got.get((*c, x), [])
                if len(v) > 2:
                    row[x] = (float(np.mean(v)), float(np.std(v, ddof=1) / len(v) ** 0.5), len(v))
            if "reads" not in row:
                continue
            (m, s, n), (p, q) = row["reads"], price_of[c]
            print("%-6s %-4s %-6s %+7.2f ± %5.2f  %+7.2f ± %5.2f %6.1fσ%s   (%d hands)" % (
                *c, m, s, p, q, (p - m) / math.hypot(s, q),
                "  %+6.2f ± %.2f" % row["plain"][:2] if "plain" in row else "", n), flush=True)

    price_of = {}
    with Pool(args.procs) as pool:
        for c, v in zip(cells, pool.starmap(priced, cells)):
            price_of[c] = v
        for k, (key, out) in enumerate(pool.imap_unordered(job, jobs), 1):
            got.setdefault(key, []).extend(out)
            if k % len(cells) == 0 or k == len(jobs):
                show()
            if args.json:
                with open(args.json, "w") as fh:
                    json.dump({"priced": [[*c, *v] for c, v in price_of.items()],
                               "played": [[*c, v] for c, v in got.items()]}, fh)


if __name__ == "__main__":
    main()
