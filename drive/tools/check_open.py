"""Drive a hand-made open-terrain daily before anybody else does.

    venv/bin/python tools/check_open.py                  # all of them
    venv/bin/python tools/check_open.py glacier-daily

A careful driver and a quick one both get round clean, every checkpoint can be
left from standing, the game's own bots finish, a lap gets past the anti-cheat,
and **a driver who never brakes does not finish**, which says it is not too easy.
"""

import copy
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path[:0] = [ROOT, HERE]

SLUG = "daily-cand-open"
LAP = (28.0, 36.5)


def judge(doc):
    """Drive it. What is wrong with it, or the lap's numbers as a dict."""
    import botsim
    import jsrt
    import runcheck
    import verify
    import tracks
    import gen_daily
    track = tracks.from_document(SLUG, copy.deepcopy(doc))
    if not track.get("medals"):
        return "no medals"
    rt = jsrt.Runtime()
    rt.load_tuning_and_tracks()
    rt.eval("var TR = %s; var W0 = buildTrack(TR, T);" % json.dumps(track))
    with open(os.path.join(HERE, "open_drive.js")) as f:
        rt.eval(f.read())
    if json.loads(rt.eval("JSON.stringify(W0.sceneryProblems || [])")):
        return "scenery error"
    pro = lambda **o: json.loads(rt.eval("JSON.stringify(pro(%s))" % json.dumps(o)))
    # Cheapest and likeliest to fail first.
    quick = pro(pace=1, lives=1, max=45)
    if not quick["ok"]:
        return "quick driver fell at %s" % quick["log"][:1]
    if not LAP[0] <= quick["t"] <= LAP[1]:
        return "lap %.1f" % quick["t"]
    if pro(dumb=1, max=45, lives=3)["ok"]:
        return "too easy"
    g = json.loads(rt.eval("JSON.stringify(ground())"))
    if g["stray"] or g["lumps"]:
        return "ground %s" % g
    careful = pro(pace=.8, lives=1, max=60)
    if not careful["ok"]:
        return "careful driver fell at %s" % careful["log"][:1]
    n = int(rt.eval("gs.length"))
    for k in range(1, n - 1):
        r = json.loads(rt.eval("(() => { TRE = 0; const r = pro({pace: .8, from: %d, lives: 1, max: 30,"
                               " until: gs[%d]}); return JSON.stringify([r.fell, TRE, gs[%d]]); })()"
                               % (k, k + 1, k + 1)))
        if r[0] or r[1] < r[2]:
            return "stuck from standing at checkpoint %d" % k
    tracks.set_resolver(lambda s: track if s == SLUG else None)
    try:
        rt.eval("TRACKS.push(TR); var FIELDS = %s;"
                % json.dumps([runcheck.input_fields(b) for b in range(256)]))
        with open(os.path.join(ROOT, "tests", "driver.js")) as f:
            rt.eval(f.read())
        rt.load_racing_line(SLUG)
        lap = rt.call("driveLap('%s', {fps: 60, pace: 0.92, maxT: 60, tilt: true})" % SLUG)
        if not lap["finished"] or lap["respawns"]:
            return "anti-cheat's driver fell"
        frames = runcheck.unpack_ghost(runcheck.pack_ghost(lap["ghost"]))
        blob = runcheck.pack_verify(runcheck.unpack_inputs(lap["verify"]["i"]), lap["verify"]["a"])
        ok, why = runcheck.validate(track, lap["time"], lap["splits"], frames)
        if not ok or not verify.check(track, lap["time"], lap["splits"], frames, blob)["ok"]:
            return "anti-cheat refused a clean lap: %s" % why
    finally:
        tracks.set_resolver(None)
    stuck = gen_daily.bot_laps(track)
    if stuck:
        return stuck
    return {"quick": quick["t"], "careful": careful["t"]}


def _one(key):
    from tracks import open_dailies, special_dailies
    return key, judge({"redrock-daily": special_dailies.REDROCK, **open_dailies.ALL}[key])


if __name__ == "__main__":
    from tracks import open_dailies
    with ProcessPoolExecutor(6) as pool:
        for key, got in pool.map(_one, sys.argv[1:] or ["redrock-daily", *open_dailies.ALL]):
            print(key.ljust(16), "ok  " if isinstance(got, dict) else "BAD ", got, flush=True)
