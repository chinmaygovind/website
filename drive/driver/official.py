"""Turn a searched lap into evidence, and let the game's own anti-cheat judge it.

The C++ engine's word counts for nothing here. The input bytes are driven through the
real `Car` and the real `Run` in QuickJS, frame by frame as a 60Hz browser would; that
produces the time, the splits, the ghost and the anchors a player would have submitted,
and those go to `verify.check_run` unchanged.

Nothing in this file, or anywhere in `driver/`, opens a database or a socket. A lap made
here can not reach the board: `/api/run` is never called.

    venv/bin/python driver/official.py LAP_DIR OUT_DIR [slug ...]
"""
import hashlib
import json
import multiprocessing
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)
sys.dont_write_bytecode = True

import runcheck                                                # noqa: E402
import verify                                                  # noqa: E402

DRIVE = """
function _drive(slug, IN) {
  const t = TRACKS.find(x => x.slug === slug), b = built(slug);
  const car = new Car(T, b), course = new Course(b), run = new Run(course, t);
  car.placeAt(t.spawn.p, t.spawn.fwd);
  let now = 100000, k = 0, resp = 0; car.onRespawned = () => resp++;
  const st = { T: T, acc: 0 }, at = (i) => FIELDS[IN[Math.min(i, IN.length - 1)]];
  run.start(now); run.update(car, now, at(0), st);
  while (run.state === 'running' && k < IN.length + 240) {
    for (let j = 0; j < 2; j++) {
      const inp = at(k); run.noteStep(car, inp, now + j * T.FIXED_DT * 1000);
      car.tick = run.stepIndex() - 1; car.step(T.FIXED_DT, inp); k++;
    }
    now += 2 * T.FIXED_DT * 1000; run.update(car, now, at(k - 1), st);
  }
  return { state: run.state, time: run.time, splits: run.splits, ghost: run.ghost, inputs: run.inputs,
           anchors: run.anchors, respawns: resp, missed: run.missed, distance: run.distance };
}
"""


def read_lap(path):
    with open(path) as f:
        ms = float(f.readline().split()[1])
        return ms, [int(b) for b in f.readline().split()]


def judge(track, inputs, verifier=None):
    """Drive the inputs for real, then `check_run`. -> (lap dict, verdict dict)."""
    v = verifier or verify.Verifier()
    v.ensure(track)
    v.rt.eval(DRIVE)
    lap = v.rt.call("_drive(%s, %s)" % (json.dumps(track["slug"]), json.dumps(inputs)))
    if lap["state"] != "done":
        return lap, {"ok": False, "reason": "did not finish", "stats": {}}
    res = verify.check_run(track, int(lap["time"]), lap["splits"],
                           runcheck.pack_ghost(lap["ghost"]),
                           runcheck.pack_verify(lap["inputs"], lap["anchors"]), verifier=v)
    return lap, res


def target(slug, track):
    """(ms, what it is): the saved human record, or gold where nobody has one."""
    p = os.path.join(ROOT, "tracks", slug, "hotlap.json")
    if os.path.exists(p):
        with open(p) as f:
            return json.load(f)["time_ms"], "record"
    return round(track["medals"]["gold"] * 1000), "gold"


def one(job):
    """Judge one lap, unless the same inputs were judged by the same code before."""
    import tracks
    src, out, s, code = job
    t, path = tracks.get(s), os.path.join(out, s + ".json")
    ms, inputs = read_lap(os.path.join(src, s))
    key = hashlib.sha256((code + json.dumps(t, sort_keys=True, default=str) + str(inputs)).encode()).hexdigest()
    lap = None
    if os.path.exists(path):
        with open(path) as f:
            old = json.load(f)
        lap = old if old.get("key") == key else None
    if lap is None:
        lap, res = judge(t, inputs)
        lap.update(verify=res)
    res, (want, kind) = lap["verify"], target(s, t)
    beat, ok = lap["time"] < want, bool(res["ok"]) and not lap["respawns"]
    lap.update(slug=s, search_ms=ms, key=key, record_ms=want if kind == "record" else None,
               gold_ms=round(t["medals"]["gold"] * 1000))
    with open(path, "w") as f:
        json.dump(lap, f, separators=(",", ":"))
    return ok and beat, "%-12s %7d  %-6s %7d  %+6d  %s %s %s" % (
        s, lap["time"], kind, want, lap["time"] - want, "PASS" if ok else "FAIL",
        "beats" if beat else "SLOWER", res["reason"] or res["stats"].get("median"))


def main(argv):
    src, out, slugs = argv[0], argv[1], argv[2:]
    os.makedirs(out, exist_ok=True)
    h = hashlib.sha256()
    for f in ("verify.py", "runcheck.py", "tuning.py", "driver/official.py", "static/js/physics.js",
              "static/js/course.js", "static/js/trackmesh.js"):
        with open(os.path.join(ROOT, f), "rb") as g:
            h.update(g.read())
    slugs = slugs or sorted(f for f in os.listdir(src) if os.path.isfile(os.path.join(src, f)))
    bad = 0
    with multiprocessing.Pool(int(os.environ.get("JOBS", "3")), maxtasksperchild=1) as pool:
        for good, line in pool.imap(one, [(src, out, s, h.hexdigest()) for s in slugs]):
            bad += not good
            print(line, flush=True)
    print("%d of %d pass the anti-cheat and beat their target" % (len(slugs) - bad, len(slugs)))
    return bad


if __name__ == "__main__":
    sys.exit(1 if main(sys.argv[1:]) else 0)
