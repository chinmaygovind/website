"""Writes presets.js: the trainer's own preflop charts as solver ranges. Run from gto/: python solver/web/presets.py"""
import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2]))
import bounty  # noqa: E402
import ranges  # noqa: E402

R = "AKQJT98765432"


def text(weights):
    """Compact: runs of equal weight along a row become X-Y, or X+ when they reach the top."""
    out = []

    def row(name, hands):
        i = 0
        while i < len(hands):
            w = weights.get(hands[i], 0)
            j = i
            while j + 1 < len(hands) and weights.get(hands[j + 1], 0) == w:
                j += 1
            if w > 0.02:
                a, b = hands[i], hands[j]
                t = a if i == j else b + "+" if i == 0 else f"{a}-{b}"
                out.append(t + ("" if w > 0.98 else f":{w:g}"))
            i = j + 1

    row("pairs", [r + r for r in R])
    for kind in "so":
        for i, hi in enumerate(R[:-1]):
            row(hi, [hi + lo + kind for lo in R[i + 1:]])
    return ",".join(out)


def grab(strategy, action):
    w = {c: round(strategy.actions.get(action, {}).get(c, 0), 2) for c in ranges.CLASSES}
    return text(w)


out = []
for equal, tag in ((True, "equal blinds, 200bb"), (False, "half blind small blind, 100bb")):
    depth = 200 if equal else 100
    look = lambda node, pos: ranges.lookup(node, pos, 6, depth, equal)  # noqa: E731
    for pos in ("UTG", "HJ", "CO", "BTN", "SB"):
        s = look(("rfi",), pos)
        if s:
            for a in s.actions:
                if a in ("raise", "open"):
                    out.append([tag, f"{pos} opens", grab(s, a), s.confidence])
    for op in ("UTG", "HJ", "CO", "BTN", "SB"):
        s = look(("vs_rfi", op), "BB")
        if s:
            out.append([tag, f"BB calls a {op} open", grab(s, "call"), s.confidence])
            out.append([tag, f"BB 3-bets a {op} open", grab(s, "3bet"), s.confidence])
    for op in ("CO", "BTN"):
        s = look(("vs_3bet", "BB"), op)
        if s:
            out.append([tag, f"{op} opens and calls a 3-bet", grab(s, "call"), s.confidence])
streak = [round(bounty.streak_value(n, 5), 1) for n in range(5)]
p = pathlib.Path(__file__).with_name("presets.js")
p.write_text("// Written by presets.py from the trainer's ranges.py and bounty.py. Do not edit.\n// [game, name, range, label]: label is the trainer's own word for where a chart comes from.\n"
             "const RANGES = " + "[\n" + ",\n".join(json.dumps(r) for r in out) + "\n];\n// What winning this hand is worth on top of the pot, in big blinds, by wins in a row so far. Six seats.\nconst STREAK = " + json.dumps(streak) + ";\n")
