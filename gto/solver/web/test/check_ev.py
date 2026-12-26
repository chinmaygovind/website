"""Checks look() on river and turn spots by brute force.

    split_test --write OUT ITERS SPOT && python web/test/check_ev.py OUT

Reads the strategy file (SPEC.md section 4) and nothing of the solver's: each
hand's value is found by walking the tree against every opposing hand, one at a
time, with the trainer's own hand evaluator, and choosing the best action at each
of the hand's own later decisions. Slow on purpose; use small ranges.
"""
import json
import pathlib
import struct
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[3]))
import cards  # noqa: E402
import evaluator  # noqa: E402

SUITS = "cdhs"
raw = open(sys.argv[1], "rb").read()
size = struct.unpack("<I", raw[:4])[0]
J = json.loads(raw[4:4 + size])
data = memoryview(raw)[(4 + size + 63) // 64 * 64:].cast("H")
spot = dict((ln.split(None, 1) + [""])[:2] for ln in J["spot"].splitlines() if ln.strip() and ln[0] != "#")
board, pot = [spot["board"].strip()[i:i + 2] for i in range(0, len(spot["board"].strip()), 2)], int(spot["pot"])
win, lose = ([float(x) for x in spot.get(k, "0 0").split()] for k in ("winbonus", "losebonus"))
rake, cap = (float(x) for x in spot.get("rake", "0 0").split())
hands = [[(h[:2], h[2:]) for h in side] for side in J["hands"]]
index = [{frozenset(h): i for i, h in enumerate(side)} for side in hands]
nodes, score_memo = J["nodes"], {}


def score(h, b):
    key = (h, tuple(b))
    if key not in score_memo:
        score_memo[key] = evaluator.evaluate([cards.parse_card(c) for c in (*h, *b)])
    return score_memo[key]


def strategy(n, card):
    """Per hand, its chance of each action."""
    N = nodes[n]
    p, na, nh = N["player"], len(N["actions"]), len(hands[N["player"]])
    rep, perm = 0, SUITS
    if N["street"]:
        t = next(t for t in J["turns"] if t["card"] == card)
        rep, perm = t["rep"], t["perm"]
    at, out = N["offset"] + rep * na * nh, []
    for h in hands[p]:
        i = index[p][frozenset(c[0] + perm[SUITS.index(c[1])] for c in h)]
        x = [data[at + a * nh + i] for a in range(na)]
        out.append([v / sum(x) for v in x] if sum(x) else [1 / na] * na)
    return out


memo = {}


def strat(n, card):
    if (n, card) not in memo:
        memo[n, card] = strategy(n, card)
    return memo[n, card]


def value(n, p, i, foes, card, best):
    """What hand i of p is worth at n, summed over foes {hand: weight}, from the start of the spot."""
    N = nodes[n]
    if N["type"] == "act":
        if N["player"] == p:
            v = [value(k, p, i, foes, card, best) for k in N["children"]]
            return max(v) if best else sum(a * b for a, b in zip(v, strat(n, card)[i]))
        s = strat(n, card)
        return sum(value(k, p, i, {j: w * s[j][a] for j, w in foes.items() if w * s[j][a]}, card, best) for a, k in enumerate(N["children"]))
    if N["type"] in ("chance", "allin"):
        tot, down = 0, N.get("children")
        for c in (r + s for r in "23456789TJQKA" for s in SUITS):
            if c in board or c in hands[p][i]:
                continue
            f = {j: w / 44 for j, w in foes.items() if c not in hands[1 - p][j]}
            tot += value(down[0], p, i, f, c, best) if N["type"] == "chance" else show(N, p, i, f, board + [c])
        return tot
    if N["type"] == "fold":
        k = N["c"][N["player"]]
        w = -pot / 2 - k + lose[p] if N["player"] == p else pot / 2 + k - min(cap, rake * (pot + 2 * k)) + win[p]
        return w * sum(foes.values())
    return show(N, p, i, foes, board + ([card] if card else []))


def show(N, p, i, foes, b):
    k, mine, t = N["c"][0], score(hands[p][i], b), 0
    r = min(cap, rake * (pot + 2 * k))
    for j, w in foes.items():
        x = score(hands[1 - p][j], b)
        t += w * (pot / 2 + k - r + win[p] if mine > x else -pot / 2 - k + lose[p] if mine < x else -r / 2)
    return t


def main():
    parent = {k: (n, a) for n, N in enumerate(nodes) for a, k in enumerate(N.get("children", []))}
    seen, worst, low = 0, 0, 0
    for line in open(sys.argv[1] + ".looks"):
        n, card, *x = line.split()
        n, card, x = int(n), None if card == "-" else card, [float(v) for v in x]
        N, n0, n1 = nodes[n], len(hands[0]), len(hands[1])
        na, x = len(N["actions"]), x[2:]
        cut = lambda k: [x.pop(0) for _ in range(k)]  # noqa: E731
        reach, ev = [cut(n0), cut(n1)], [cut(n0), cut(n1)]
        cut(na * len(hands[N["player"]]))
        aev = cut(na * len(hands[N["player"]]))
        # who gets here, from the root down
        r = [[w if not card or card not in h else 0 for w, h in zip(J["weights"][p], hands[p])] for p in (0, 1)]
        k = n
        while k in parent:
            k, a = parent[k]
            if nodes[k]["type"] == "act":
                s = strat(k, card if nodes[k]["street"] else None)
                r[nodes[k]["player"]] = [w * s[i][a] for i, w in enumerate(r[nodes[k]["player"]])]
        for p in (0, 1):
            zero = pot / 2 + N["c"][p]
            for i, h in enumerate(hands[p]):
                if ev[p][i] < -1e29:
                    continue
                foes = {j: w for j, w in enumerate(r[1 - p]) if w > 0 and not set(h) & set(hands[1 - p][j])}
                den = sum(foes.values())
                if den < 1e-4 or abs(reach[p][i] - r[p][i]) > 1e-3:
                    assert den < 1e-4, ("reach", n, card, h, reach[p][i], r[p][i])
                    continue
                tests = [(ev[p][i], value(n, p, i, foes, card, True) / den + zero)]
                if p == N["player"]:
                    tests += [(aev[a * len(hands[p]) + i], value(k, p, i, foes, card, True) / den + zero) for a, k in enumerate(N["children"])]
                    low = max(low, tests[0][1] - value(n, p, i, foes, card, False) / den - zero)
                for got, want in tests:
                    seen += 1
                    # The file rounds each chance to 1/65535, which matters where hardly anyone gets here.
                    slack = 0.002 * (pot + sum(N["c"])) + 1.6e-5 * len(foes) / den * (pot + 2 * int(spot["stack"]))
                    if den > 0.05:
                        worst = max(worst, abs(got - want))
                    if abs(got - want) > slack:
                        print("WRONG", n, card, h, got, want, "opposing weight", den)
                        raise SystemExit(1)
    print(f"{seen} values checked by brute force, furthest off {worst:.3f} chips (where over 0.05 of a combination opposes) in a pot of {pot}; average play would have said up to {low:.1f} chips less")


main()
