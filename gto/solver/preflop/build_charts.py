"""Turn `preflop export` output into the charts.json that solved_preflop.py reads.

    python3 build_charts.py OUT.json META.json base=main.json UTG:1=...json ...

Each argument is ``state=file``; when a state is given twice the later file only
adds charts the earlier one lacks. ``check=file`` (``check:CO:2=file`` for a bounty
state) names another solve of the same game, from another seed: a hand whose play there differs by more than
SHIFT of its weight is marked uncertain in the output, and so is any hand whose
two best actions are closer in EV than the sampling error of the difference.
``base`` is the game with no side bet; a state
such as ``CO:2`` is the same game with the cutoff two wins into a streak. META is
a JSON object copied into the output unchanged (method, dates, measured regret).

The base strategy is meant to be the average of several seeds (`preflop merge`);
the seeds themselves go in as ``check=`` files, and ``spread`` records how far, in
points, the two most different seeds are from each other for every hand (not from
the average, which would halve it).

Frequencies are packed as one byte per hand class (value / 200) and EVs as a
signed 16-bit count of hundredths of a big blind, base64. EV is measured from the
moment of the decision, so folding is 0 and a check that later loses is negative.
``gap`` and ``gapse`` are thousandths of a big blind: the lead of the best action
over the next, and its standard error. In a bounty state only differences between
actions mean anything where folding is not an option: the side bet is in all of them.
"""
import base64
import json
import math
import struct
import sys

UP = {"rfi": "raise", "limped": "raise", "vs_rfi": "3bet", "vs_iso": "3bet",
      "vs_3bet": "4bet", "cold_3bet": "4bet", "vs_4bet": "5bet", "vs_5bet": "jam"}


COMBOS = [n for i in range(12, -1, -1) for n in [6] + [4, 12] * i]
assert len(COMBOS) == 169 and sum(COMBOS) == 1326

#: Above this share of its weight played differently elsewhere, a hand is unsure.
SHIFT = 0.15

#: Charts of a bounty state reached less often than this are left out: there are
#: 25 states, and rare spots are the ones a short solve gets wrong anyway.
STATE_FLOOR = 2.5e-3
#: The same for spots ranges.lookup has no node for (callers, limpers, 4-bets).
EXTRA_FLOOR = 1.8e-2


def floor_of(state, key, base):
    if state == "base":
        return base
    kind, *rest = key.split("|")
    plain = kind == "rfi" or kind in ("vs_rfi", "vs_3bet") and len(rest) == 2
    return STATE_FLOOR if plain else EXTRA_FLOOR


def moved(a, b):
    """Per hand class, how much of its weight two solves play differently."""
    return [sum(abs(x[h] - y[h]) for x, y in zip(a, b)) / 2 for h in range(169)]


def too_close(node):
    """Hands whose two best actions are nearer in value than that gap's error."""
    return [g < e for g, e in zip(node["gap"], node["gapse"])]


def key_of(path, hero):
    """``ranges.lookup``-shaped key for a preflop history, or None if unnamed."""
    raises, callers, limpers = [], [], []
    for tok in path.split():
        seat, act = tok.split(":")
        if act[0] == "r":
            if callers:
                return None         # a squeeze: a different pot from a plain 3-bet
            raises.append(seat)
        elif act == "c":
            (callers if raises else limpers).append(seat)
    tail = f"|{'+'.join(callers)}" if callers else ""
    if limpers and raises:
        return f"vs_iso|{'+'.join(limpers)}|{raises[0]}|{hero}{tail}" if len(raises) == 1 else None
    if limpers:
        return f"limped|{'+'.join(limpers)}|{hero}"
    if not raises:
        return f"rfi|{hero}"
    if len(raises) == 1:
        return f"vs_rfi|{raises[0]}|{hero}{tail}"
    if len(raises) == 2:
        if hero == raises[0]:
            return f"vs_3bet|{hero}|{raises[1]}{tail}"
        return f"cold_3bet|{raises[0]}|{raises[1]}|{hero}{tail}"
    if len(raises) == 3 and hero == raises[1] and raises[2] == raises[0]:
        return f"vs_4bet|{raises[0]}|{hero}{tail}"
    if len(raises) == 4 and raises[0] == raises[2] == hero and raises[1] == raises[3]:
        return f"vs_5bet|{hero}|{raises[1]}{tail}"
    return None


def invested(path, hero, sb):
    """Chips hero has in, and the bet he faces, after this history."""
    x, top = {"SB": sb, "BB": 1.0}.get(hero, 0.0), 1.0
    for tok in path.split():
        seat, act = tok.split(":")
        if act[0] == "r":
            top = float(act[1:])
            x = top if seat == hero else x
        elif act == "c" and seat == hero:
            x = top
    return x, top


def pack(node, key, sb):
    inv, top = invested(node["path"], node["seat"], sb)
    up = UP[key.split("|")[0]]
    # Paths are written to two decimals and sizes are not: a call of 15.1312 is no
    # raise over "r15.13". No real raise is this small.
    acts = ["fold" if t < 0 else up if t > top + 0.02 else "call" if top > inv + 1e-3 else "check"
            for t in node["to"]]
    assert len(set(acts)) == len(acts), (node["path"], acts, node["to"])
    out = {
        "a": acts,
        "to": [None if t < 0 else round(t, 2) for t in node["to"]],
        "reach": float(f"{node['reach']:.3g}"),
        "f": [base64.b64encode(bytes(min(200, round(200 * v)) for v in f)).decode() for f in node["freq"]],
        "path": node["path"],
    }
    if node["gain"] >= 0:
        out["gain"] = round(node["gain"], 3)
    base = -inv
    if acts[0] == "fold":           # the same number for every hand, side bets included
        seen = sorted(v for v in node["ev"][0] if v)
        base = seen[len(seen) // 2] if seen else -inv
    out["ev"] = [base64.b64encode(struct.pack("<169h", *(
        max(-32000, min(32000, round(100 * (v - base)))) for v in e))).decode() for e in node["ev"]]
    for name in ("gap", "gapse"):
        out[name] = base64.b64encode(struct.pack("<169H", *(
            min(65535, math.ceil(1000 * v)) for v in node[name]))).decode()
    ses = sorted(s for row in node["se"][-1:] for s in row)
    out["se"] = round(ses[len(ses) // 2], 3)
    return out


def main(argv):
    dest, meta, *files = argv
    with open(meta) as f:
        meta = json.load(f)
    floor = float(meta.pop("reach_floor", 1e-4))
    sb = float(meta.get("small_blind_bb", 1.0))
    out = {"meta": meta, "states": {}}
    checks = {}
    for item in files:
        state, path = item.split("=", 1)
        with open(path) as f:
            raw = json.load(f)
        checking = state == "check" or state.startswith("check:")
        of = state[6:] or "base" if checking else state
        charts = {} if checking else out["states"].setdefault(state, {})
        for node in raw["nodes"]:
            key = key_of(node["path"], node["seat"])
            if not key or node["reach"] < floor_of(of, key, floor) or key in charts:
                continue
            if checking:
                checks.setdefault((of, key), []).append((node["to"], node["freq"]))
                continue
            packed = pack(node, key, sb)
            # The solver lets no more callers in than its cap. At a table they may
            # call, so what is best without calling says nothing about them.
            if key.startswith("vs_") and "call" not in packed["a"]:
                continue
            charts[key] = packed
            charts[key]["_f"] = node["freq"], node["to"], node["own"], too_close(node)
        if not checking:
            out["meta"].setdefault("runs", {}).setdefault(state, []).append(
                {"iterations": raw["iterations"], "values": raw["values"]})
    for state, charts in out["states"].items():
        for key, chart in charts.items():
            freq, to, own, close = chart.pop("_f")
            same = [f for t, f in checks.get((state, key), []) if t == to]
            every = same if len(same) > 1 else same + [freq]
            worst = [max(x) for x in zip(*(moved(a, b) for i, a in enumerate(every)
                                           for b in every[:i]))] if same else [0] * 169
            bits = bytearray(22)
            for h, d in enumerate(worst):
                if d > SHIFT or close[h]:
                    bits[h // 8] |= 1 << h % 8
            chart["unsure"] = base64.b64encode(bytes(bits)).decode()
            if same:
                w = [c * o for c, o in zip(COMBOS, own)]
                chart["spread"] = base64.b64encode(bytes(round(100 * d) for d in worst)).decode()
                chart["moved"] = round(sum(a * b for a, b in zip(w, worst)) / sum(w), 3)
    with open(dest, "w") as f:
        json.dump(out, f, separators=(",", ":"), sort_keys=True)


if __name__ == "__main__":
    main(sys.argv[1:])
