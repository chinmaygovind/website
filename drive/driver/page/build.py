"""Build the "Claude vs the record" page: static files only, ready to publish.

    drive/venv/bin/python drive/driver/page/build.py OUTDIR [--laps DIR] [--media DIR]

Rerun it whenever a lap lands: every readable <slug>.json in --laps is included. It
only reads the repository and the laps. The game's own modules are copied as they are;
the single change is that `/static/img/` becomes `img/`, because the page is not
served from the root of a host.

`src/status.json` (what is needed, done, running) and `src/extras.json` (daily tracks,
medal proposals, shortcuts, reels) are copied through, so the page's text can change
without touching its code. --media is copied to `media/`, for reels to point at.
"""
import argparse
import datetime
import json
import os
import re
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, ROOT)
sys.dont_write_bytecode = True

import runcheck                                                # noqa: E402
import tracks                                                  # noqa: E402
import tuning                                                  # noqa: E402

LAPS = "/tmp/claude-0/s/328827789825/scratchpad/out"
MODULES = ["trackmesh.js", "physics.js", "course.js", "scenery_kit.js", "render.js",
           "vendor/three.module.js"]
EXTRAS = ("daily", "medals", "shortcuts", "reels")


def text(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if not isinstance(data, str):
        data = json.dumps(data, separators=(",", ":"), ensure_ascii=False)
    with open(path, "w", encoding="utf-8") as f:
        f.write(data)


def local(s):
    return s.replace("/static/img/", "img/")


def rle(xs):
    out = []
    for x in xs:
        if out and out[-2] == x:
            out[-1] += 1
        else:
            out += [x, 1]
    return out


def record_of(slug):
    """The saved human lap -> (summary for the table, path for the ghost)."""
    p = os.path.join(ROOT, "tracks", slug, "hotlap.json")
    if not os.path.exists(p):
        return None, None
    d = json.loads(text(p))
    why = d.get("why") or ""
    m = re.match(r"board #(\d+)", why)
    # `tools/hotlap.py` passes over laps its bots cannot follow, so on a few tracks
    # the saved lap is not the fastest one the board had. Say so, never hide it.
    rank = int(m.group(1)) if m else 1
    note = ""
    if rank > 1:
        note = "The board had %d faster laps when this one was saved." % (rank - 1)
    elif d.get("spliced"):
        note = "The time is the record's. Part of the saved path was redrawn to go round a skip."
    return ({"ms": d["time_ms"], "who": d["who"], "captured": d["captured"],
             "rank": rank, "note": note},
            {"hz": d.get("hz", 15), "p": d["p"], "air": d.get("air")})


def lap_of(laps, slug):
    p = os.path.join(laps, slug + ".json")
    if not os.path.exists(p):
        return None, None
    try:
        d = json.loads(text(p))
    except ValueError:
        print("  ! %s: unreadable (still being written?), left out" % p)
        return None, None
    if d.get("state", "done") != "done":
        print("  ! %s: lap not finished, left out" % slug)
        return None, None
    v = d.get("verify") or {}
    ok = bool(v.get("ok")) and not d.get("respawns")
    reason = v.get("reason") or ("fell off during the lap" if d.get("respawns") else "")
    return ({"ms": d["time"], "ok": ok, "reason": reason},
            {"ms": d["time"], "splits": d["splits"], "hz": 15, "inputs": rle(d["inputs"]),
             "ghost": [[round(x, 3) for x in f[:3]] + [round(x, 5) for x in f[3:7]] + f[7:9]
                       for f in d["ghost"]]})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--laps", default=LAPS)
    ap.add_argument("--media")
    a = ap.parse_args()
    out = os.path.abspath(a.out)
    js = os.path.join(ROOT, "static", "js")
    # Only ever clear what this script itself makes.
    for d in ("game", "data", "img", "fonts", "media"):
        shutil.rmtree(os.path.join(out, d), ignore_errors=True)

    for f in ("index.html", "page.css", "page.js", "tables.js"):
        write(os.path.join(out, f), text(os.path.join(HERE, "src", f)))
    status = json.loads(text(os.path.join(HERE, "src", "status.json")))
    extras = json.loads(text(os.path.join(HERE, "src", "extras.json")))
    unknown = set(extras) - set(EXTRAS)
    if unknown:
        raise SystemExit("extras.json: unknown section %s" % ", ".join(sorted(unknown)))
    write(os.path.join(out, "status.json"), json.dumps(status, indent=1, ensure_ascii=False))
    write(os.path.join(out, "extras.json"), json.dumps(extras, indent=1, ensure_ascii=False))
    for m in MODULES:
        write(os.path.join(out, "game", m), local(text(os.path.join(js, m))))
    shutil.copytree(os.path.join(ROOT, "static", "fonts"), os.path.join(out, "fonts"))
    for d in ("sponsors", "art"):
        shutil.copytree(os.path.join(ROOT, "static", "img", d), os.path.join(out, "img", d))
    if a.media:
        shutil.copytree(a.media, os.path.join(out, "media"))

    # Every Claude lap in one file, so a new lap changes two files and not forty.
    rows, claude = [], {}
    for t in tracks.TRACKS:
        slug = t["slug"]
        rec, rec_path = record_of(slug)
        lap, lap_path = lap_of(a.laps, slug)
        sc = os.path.join(ROOT, "tracks", slug, "scenery.js")
        has_sc = os.path.exists(sc)
        if has_sc:
            write(os.path.join(out, "data", slug + ".scenery.js"), local(text(sc)))
        write(os.path.join(out, "data", slug + ".json"),
              local(json.dumps({"track": t, "record": rec_path},
                               separators=(",", ":"), ensure_ascii=False)))
        if lap_path:
            claude[slug] = lap_path
        rows.append({"slug": slug, "name": t["name"], "difficulty": t["difficulty"],
                     "medals": {k: round(v * 1000) for k, v in t["medals"].items()},
                     "record": rec, "claude": lap, "scenery": has_sc})
    write(os.path.join(out, "data", "laps.json"), claude)
    write(os.path.join(out, "data", "index.json"), {
        "built": datetime.date.today().isoformat(), "tuning": tuning.as_dict(),
        "keys": [runcheck.input_fields(b) for b in range(32)], "tracks": rows})

    total = big = n = 0
    for d, _, fs in os.walk(out):
        for f in fs:
            s = os.path.getsize(os.path.join(d, f))
            total, big, n = total + s, max(big, s), n + 1
    done = [r for r in rows if r["claude"]]
    print("%d tracks, %d with a lap (%s)" % (len(rows), len(done), " ".join(r["slug"] for r in done)))
    print("%d files, %.1f MB, largest %.1f MB -> %s" % (n, total / 1e6, big / 1e6, out))


if __name__ == "__main__":
    main()
