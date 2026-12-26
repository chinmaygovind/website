"""Put the searched laps into the game, as ghosts to race.

Reads what `official.py` wrote and leaves one `tracks/<slug>/claude.json` per track,
which `app._claude_lap` serves. Only a lap the anti-cheat passed, with no respawn in
it, gets a file. The input stream and the anchors stay behind: they are what a
submitted lap is checked against, and a ghost does not need them.

Opens no database and no socket. The lap is a file, so no board can list it.

    venv/bin/python driver/publish_ghosts.py LAPS_DIR [slug ...]
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)
sys.dont_write_bytecode = True

import runcheck                                                # noqa: E402
import tracks                                                  # noqa: E402

NOTE = ("Driven by Claude's computer search over the game's own physics, not by a "
        "person. A ghost to race, never a leaderboard time.")


def refusal(slug, lap):
    """Why this lap may not be published, or None."""
    if slug not in tracks.BY_SLUG or lap.get("slug") != slug:
        return "not a lap of a track in the pool"
    if (lap.get("verify") or {}).get("ok") is not True:
        return "the anti-cheat did not pass it"
    if lap.get("respawns") != 0:
        return "it has a respawn in it"
    if lap.get("state") != "done" or lap.get("missed"):
        return "it did not finish"
    return None


def publish(slug, lap, out=tracks.HERE):
    """Write one track's `claude.json`. Raises ValueError rather than publish a bad lap."""
    why = refusal(slug, lap)
    if why:
        raise ValueError(why)
    path = os.path.join(out, slug, "claude.json")
    with open(path, "w") as f:
        json.dump({"note": NOTE, "time_ms": int(lap["time"]), "splits": lap["splits"],
                   "stamp": tracks.stamp(tracks.get(slug)),
                   "ghost": runcheck.pack_ghost(lap["ghost"])}, f)
        f.write("\n")
    return path


def main(argv):
    src = argv[0]
    slugs = argv[1:] or sorted(f[:-5] for f in os.listdir(src) if f.endswith(".json"))
    bad = 0
    for s in slugs:
        with open(os.path.join(src, s + ".json")) as f:
            lap = json.load(f)
        try:
            path = publish(s, lap)
            print("%-12s %7d  %5.1f KB" % (s, lap["time"], os.path.getsize(path) / 1024))
        except ValueError as e:
            bad += 1
            print("%-12s REFUSED  %s" % (s, e))
    return bad


if __name__ == "__main__":
    sys.exit(1 if main(sys.argv[1:]) else 0)
