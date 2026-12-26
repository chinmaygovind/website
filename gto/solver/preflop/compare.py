"""Print an exported solve: opening ranges against published ones, or against
the hand-typed charts in ranges.py.

    python3 compare.py std EXPORT.json      standard game vs published widths
    python3 compare.py charts               charts.json vs ranges.py, every node
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(os.path.dirname(HERE)))
import ranges  # noqa: E402

W = [ranges.combos_of(c) for c in ranges.CLASSES]


def pct(row):
    return 100 * sum(w * f for w, f in zip(W, row)) / 1326


def span(row, lo=0.5):
    return " ".join(c for c, f in zip(ranges.CLASSES, row) if f >= lo)


def std(path):
    d = json.load(open(path))
    print("values bb/hand", d["values"], "iterations", d["iterations"])
    pub = {"UTG": 17.5, "HJ": 21.5, "CO": 27.5, "BTN": 45.0}
    for n in d["nodes"]:
        if any(not t.endswith(":f") for t in n["path"].split()):
            continue
        s = n["seat"]
        if s == "BB":
            continue
        up = n["freq"][-1]
        limp = n["freq"][-2]
        chart = None
        if s in pub:
            chart = ranges.lookup(("rfi",), s, equal_blinds=False).actions["raise"]
        line = f"{s:4} raise {pct(up):5.1f}%  limp {pct(limp) if len(n['freq']) > 2 else 0:4.1f}%  published {pub.get(s, 0):4.1f}%"
        if chart:
            mine = [a if len(n["freq"]) < 3 else a + b for a, b in zip(up, limp)]
            agree = sum(w * min(m, chart.weight(c)) for w, m, c in zip(W, mine, ranges.CLASSES))
            tot = sum(w * max(m, chart.weight(c)) for w, m, c in zip(W, mine, ranges.CLASSES))
            extra = [c for c, m in zip(ranges.CLASSES, mine) if m > 0.6 and chart.weight(c) < 0.2]
            miss = [c for c, m in zip(ranges.CLASSES, mine) if m < 0.4 and chart.weight(c) > 0.8]
            line += f"  overlap with published {100 * agree / tot:.0f}%  plays, chart folds: {' '.join(extra)}  folds, chart plays: {' '.join(miss)}"
        print(line)


def charts():
    import solved_preflop as sp
    print(f"{'node':22}{'hand-typed':34}{'computed':42}{'overlap':>8}")
    seats = ranges.POSITIONS[6]
    todo = [(("rfi",), s) for s in seats[:5]]
    todo += [(("vs_rfi", o), h) for i, o in enumerate(seats) for h in seats[i + 1:]]
    todo += [(("vs_3bet", t), o) for i, o in enumerate(seats) for t in seats[i + 1:]]
    for node, hero in todo:
        old, new = ranges.lookup(node, hero, depth_bb=200), sp.lookup(node, hero)
        if old is None or new is None:
            continue
        def show(s):
            return ", ".join(f"{a} {r.pct():.1f}" for a, r in s.actions.items())
        same = sum(w * sum(min(old.freqs(c).get(a, 0), new.freqs(c).get(a, 0)) for a in new.freqs(c))
                   for w, c in zip(W, ranges.CLASSES)) / 1326
        name = " ".join(node) + " " + hero + (f" [{old.confidence}]")
        print(f"{name:32}{show(old):30}{show(new):40}{100 * same:6.0f}%")


if __name__ == "__main__":
    std(sys.argv[2]) if sys.argv[1] == "std" else charts()
