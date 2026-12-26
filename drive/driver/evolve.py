"""Look for new ways round, not only a cleaner drive of the way already known.

    venv/bin/python driver/evolve.py TRK_DIR BEST_DIR WORK_DIR --jobs 4 --rounds 2 slug ...

`beam` only ever refines a line, so by itself it polishes whatever lap it was given. Each
round here asks `cuts find` for legal drives that leave the current best lap and regain
the road further on, carries each to the flag (`cuts done`), polishes it with `beam` as a
line of its own, and keeps the quickest. The next round hunts from the new lap. A cut is
polished even when its first drive is a little slower than the best lap: the first drive
of a new line is always rough.
"""
import argparse
import concurrent.futures as cf
import json
import math
import os
import random
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import tracks                                                  # noqa: E402

ROUGH = 700                    # ms a freshly found line may be behind and still be worth polishing


def ms_of(path):
    try:
        with open(path) as f:
            return float(f.readline().split()[1])
    except (OSError, IndexError, ValueError):
        return 1e12


def run(*cmd):
    return subprocess.run(["nice", "-n", "3", *map(str, cmd)], capture_output=True, text=True).stdout


def stretches(trk, size):
    """Launch windows along the road. A trick that starts from one particular place is one
    drive in a million when launches are spread over a whole lap."""
    slug = os.path.basename(trk)[:-4]
    p = [e["p"] for e in tracks.get(slug)["line"]] if size else []
    total = sum(math.dist(a, b) for a, b in zip(p, p[1:]))
    n = max(1, round(total / size)) if size else 1
    return [(total * i / n, total * (i + 1) / n if i + 1 < n else 1e9) for i in range(n)]


def track(a, slug):
    trk, best = os.path.join(a.trk, slug + ".trk"), os.path.join(a.best, slug)
    work = os.path.join(a.work, slug)
    os.makedirs(work, exist_ok=True)
    beam, cuts, log = os.path.join(a.bin, "beam"), os.path.join(a.bin, "cuts"), []
    start = ms_of(best)

    def polish(src, name, secs):
        out = os.path.join(work, name)
        if os.path.exists(out):
            os.remove(out)
        run(beam, trk, out, "--lap", src, "--passes", 999, "--secs", secs, "--W", a.W,
            "--threads", 1, "--seed", random.randrange(1 << 30), "--tube", random.choice([14, 16, 22]))
        return out if ms_of(out) < ms_of(src) else src

    for r in range(a.rounds):
        old, base = ms_of(best), os.path.join(work, "base")
        shutil.copy(best, base)
        found = []
        for k, (u0, u1) in enumerate(stretches(trk, a.stretch)):
            name = os.path.join(work, "f%d" % k)
            run(cuts, "find", trk, base, name, "--steps", a.steps, "--seed", random.randrange(1 << 30), "--from", u0, "--to", u1)
            try:
                with open(name + ".json") as f:
                    found += [dict(c, stream="%s.%d.in" % (name, i)) for i, c in enumerate(json.load(f)["cuts"])]
            except (OSError, ValueError):
                pass
        found.sort(key=lambda c: -c["gain_ms"])
        lines = []
        for i, c in enumerate(found[:a.top]):
            lap = os.path.join(work, "c%d" % i)
            if os.path.exists(lap):
                os.remove(lap)
            run(cuts, "done", trk, c["stream"], base, lap, "--steps", 20000000)
            if ms_of(lap) < old + ROUGH:
                lines.append((ms_of(lap), lap, c))
        for ms, lap, c in sorted(lines, key=lambda x: x[0])[:2]:
            got = polish(lap, "p", a.secs)
            if ms_of(got) < ms_of(best):
                log.append("%s skips %d units at %.2f" % (c["how"], c["skipped"], c["from"]))
                shutil.copy(got, best + ".new")
                os.replace(best + ".new", best)
        if not lines or ms_of(best) == old:
            got = polish(best, "p", a.secs)
            if got != best:
                shutil.copy(got, best + ".new")
                os.replace(best + ".new", best)
        print("%-12s round %d  %8.1f -> %8.1f  (%+.0f)  %d found, %d driven  %s" % (
            slug, r, old, ms_of(best), ms_of(best) - old, len(found), len(lines), "; ".join(log[-2:])), flush=True)
    return slug, start, ms_of(best), log


def main():
    p = argparse.ArgumentParser()
    p.add_argument("trk"), p.add_argument("best"), p.add_argument("work"), p.add_argument("slugs", nargs="*")
    p.add_argument("--jobs", type=int, default=4)
    p.add_argument("--rounds", type=int, default=1)
    p.add_argument("--secs", type=int, default=60)
    p.add_argument("--steps", type=int, default=60000000)
    p.add_argument("--stretch", type=float, default=0, help="search the lap in windows of this many units")
    p.add_argument("--top", type=int, default=4)
    p.add_argument("--W", type=int, default=2500)
    p.add_argument("--bin", default=os.path.join(HERE, "build"))
    a = p.parse_args()
    slugs = a.slugs or sorted(f[:-4] for f in os.listdir(a.trk) if f.endswith(".trk"))
    with cf.ThreadPoolExecutor(a.jobs) as pool:
        for slug, was, now, log in pool.map(lambda s: track(a, s), slugs):
            print("== %-12s %8.1f -> %8.1f  %+.0f ms  %s" % (slug, was, now, now - was, "; ".join(log)), flush=True)


if __name__ == "__main__":
    main()
