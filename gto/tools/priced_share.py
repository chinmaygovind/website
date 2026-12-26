"""How many of the hero's decisions come back with a number, and how long it takes.

    python tools/priced_share.py --hands 400
    python tools/priced_share.py --hands 400 --old      # as if the binary were missing

Deals hands through the real ``table.Table`` with a hero who plays like a person
rather than folding everything: most hands he borrows one of the five profiles'
own brains, some he plays as a calling station, some as a maniac who bets odd
sizes. The mix matters, because the share of decisions that get a price depends
on which spots come up, and a hero who only folds never sees a turn.

Two counts, because they are not the same claim:

``marked``
    The verdict is something other than ``unpriced``. This is what the docs'
    old "64% still read unpriced" counted.
``priced``
    The mark carries a value in big blinds for the action taken **and** for the
    best one, so there is a loss even when the loss is zero.
"""

import argparse
import collections
import json
import os
import random
import statistics
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import bots                                                     # noqa: E402
import price                                                    # noqa: E402
import profiles                                                 # noqa: E402
import review                                                   # noqa: E402
import spots                                                    # noqa: E402
import table as table_module                                    # noqa: E402

STYLES = (("brain", 0.70), ("station", 0.15), ("maniac", 0.15))


class Hero:
    """Decides for the hero's seat. Not part of the trainer: only this harness."""

    def __init__(self, rng):
        self.rng = rng
        self.brains = [bots.Bot(p.copy(), rng) for p in profiles.FRIENDS]
        self.new_hand()

    def new_hand(self):
        self.brain = self.rng.choice(self.brains)
        self.style = self.rng.choices([s for s, _ in STYLES],
                                      [w for _, w in STYLES])[0]

    def act(self, t):
        h, idx = t.hand, t._seat_of_hero()
        legal = {a["action"]: a for a in h.legal_actions()}
        rng = self.rng
        up = "raise" if "raise" in legal else ("bet" if "bet" in legal else None)
        if self.style == "station":
            if "check" in legal:
                return {"action": "check"}
            if rng.random() < (0.45 if h.street == "preflop" else 0.75):
                return {"action": "call", "amount": legal["call"]["amount"]}
            return {"action": "fold"}
        if self.style == "maniac" and up and rng.random() < 0.45:
            want = h.current_bet + int(h.pot * rng.uniform(0.2, 1.8))
            return {"action": up, "to": max(legal[up]["min"],
                                            min(legal[up]["max"], want))}
        seat, to_call = h.seats[idx], h.call_amount(idx)
        if h.street == "preflop":
            limpers, entrants = t._preflop_entrants()
            kind, size = self.brain.preflop_action(
                table_module.preflop_node(h, t.positions), t.positions[idx],
                seat.hole, to_call, h.pot, seat.stack, seats=len(t.seat_names),
                depth_bb=seat.stack / t.bb, limpers=limpers, entrants=entrants)
        else:
            kind, size = self.brain.postflop_action(
                seat.hole, h.board, to_call, h.pot, seat.stack,
                max(1, len(h.contenders) - 1), in_position=t._in_position(idx),
                is_aggressor=t._last_aggressor() == idx, street=h.street)
        return t._legalise(kind, size, legal, idx)


def new_table(rng, buyin=5000, seats=None):
    people = [bots.Bot(p.copy(), rng) for p in profiles.STRANGERS]
    return table_module.Table("you", people, buyin=buyin, rng=rng, seats=seats)


def play(hands, seed, buyin=5000):
    """Yield ``(table, seconds of each act)`` for every finished hand."""
    rng = random.Random(seed)
    hero, t = Hero(rng), None
    for n in range(hands):
        if t is None or t.needs_rebuy() or n % 60 == 0:
            t = new_table(rng, buyin)
        hero.new_hand()
        took = []
        a = time.perf_counter()
        t.new_hand()
        took.append(time.perf_counter() - a)
        while not t.hand.complete:
            action = hero.act(t)
            a = time.perf_counter()
            t.hero_act(action)
            took.append(time.perf_counter() - a)
        yield t, took


def pct(xs, q):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(q * len(xs)))] if xs else 0.0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--hands", type=int, default=300)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--buyin", type=int, default=5000)
    ap.add_argument("--old", action="store_true",
                    help="the review as it is with no solver binary")
    ap.add_argument("--solve", action="store_true",
                    help="solve the heads-up streets too: seconds a hand")
    ap.add_argument("--show", type=int, default=0, help="print this many marks")
    ap.add_argument("--json", help="write the numbers here as well")
    args = ap.parse_args()
    if args.old:
        os.environ["GTO_SOLVER_BIN"] = "/nonexistent"

    rows, act_ms, review_ms, solve_ms = [], [], [], []
    why, shown = collections.Counter(), 0
    for t, took in play(args.hands, args.seed, args.buyin):
        act_ms.extend(x * 1000 for x in took)
        a = time.perf_counter()
        hand = price.price_hand(t)
        marks = review.review_hand(t, rng=random.Random(1), iters=2500, hand=hand)
        if marks:
            review_ms.append((time.perf_counter() - a) * 1000)
        if args.solve and hand and spots.heads_up_streets(t):
            a = time.perf_counter()
            if price.solve_hand(t, hand):
                marks = review.review_hand(t, hand=hand)
            solve_ms.append((time.perf_counter() - a) * 1000)
            why.update(w.split(" ")[0] for w in hand.refused if w)
        for m in marks:
            d = m.decision
            if d.street != "preflop" and shown < args.show:
                shown += 1
                print("\n%s %s [%s] %s" % (d.street, d.action, m.verdict, m.headline))
                for x in m.lines:
                    print("   %-12s %s: %s%s" % (
                        x.confidence, x.label, x.text,
                        "\n                 why: " + x.note if x.note else ""))
            rows.append({
                "street": d.street, "opps": d.opponents,
                "facing": d.to_call > 0, "action": d.action,
                "verdict": m.verdict,
                "marked": m.verdict != "unpriced",
                "priced": getattr(m, "ev_bb", None) is not None,
                "solved": any(x.confidence == "solved" for x in m.lines),
                "loss": m.loss_bb,
            })

    def share(sel):
        n = len(sel) or 1
        return (len(sel), *(100.0 * sum(r[k] for r in sel) / n
                            for k in ("marked", "priced", "solved")))

    out = {"hands": args.hands, "decisions": len(rows), "groups": {}}

    def show(name, sel):
        if not sel:
            return
        out["groups"][name] = share(sel)
        print("%-34s %5d   marked %5.1f%%   priced %5.1f%%   solved %5.1f%%"
              % (name, *share(sel)))

    show("all", rows)
    post = [r for r in rows if r["street"] != "preflop"]
    show("postflop", post)
    for s in ("preflop", "flop", "turn", "river"):
        show("  " + s, [r for r in rows if r["street"] == s])
    for n in range(1, 6):
        show("  postflop, %d opponent%s" % (n, "" if n == 1 else "s"),
             [r for r in post if r["opps"] == n])
    show("  postflop, facing a bet", [r for r in post if r["facing"]])
    show("  postflop, nobody has bet", [r for r in post if not r["facing"]])
    if why:
        print("heads-up and not solved, by first word of why:", dict(why))
    print("verdicts", dict(collections.Counter(r["verdict"] for r in rows)))
    for name, xs in (("acting (engine and bots)", act_ms), ("review", review_ms),
                     ("solving, when there is a street", solve_ms)):
        if xs:
            out[name] = [statistics.median(xs), pct(xs, .95), max(xs)]
            print("%-32s median %6.1fms   p95 %6.1fms   worst %6.1fms"
                  % (name, *out[name]))
    if args.json:
        with open(args.json, "w") as fh:
            json.dump(out, fh, indent=1)


if __name__ == "__main__":
    main()
