"""Drive the same random inputs through the C++ engine and the game's own JavaScript.

    venv/bin/python driver/parity.py TRK_DIR [slug ...]      every bit of the state must agree
"""
import os
import random
import struct
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
BIN = os.path.join(HERE, "build")
sys.path.insert(0, HERE); sys.path.insert(0, os.path.dirname(HERE))
import json                                                    # noqa: E402
import export                                                  # noqa: E402

JS = """
function _par(t, IN, F) { const b = buildTrack(t, T), c = new Car(T, b); c.placeAt(t.spawn.p, t.spawn.fwd);
  const o = []; for (let i = 0; i < IN.length; i++) { c.tick = i; c.step(T.FIXED_DT, F[IN[i]]); if (c.respawnIn > 0) break;
    if (i % 8 === 7) o.push([c.pos.x, c.pos.y, c.pos.z, c.vel.x, c.vel.y, c.vel.z, c.quat.x, c.quat.y, c.quat.z, c.quat.w, c.steer].map(x => { const d = new DataView(new ArrayBuffer(8)); d.setFloat64(0, x); return d.getUint32(0).toString(16).padStart(8, '0') + d.getUint32(4).toString(16).padStart(8, '0'); })); }
  return o; }
"""


def follow(track, steps, seed):
    """Inputs that get somewhere: hold the throttle and stab at the wheel."""
    r = random.Random(seed); out = []
    while len(out) < steps:
        b = r.choice([1, 1, 1, 1, 0, 2, 5, 3]) | r.choice([0, 0, 0, 8, 16])
        out += [b] * r.randint(2, 40)
    return out[:steps]


def main(argv):
    import tracks
    import runcheck
    d, slugs = argv[0], argv[1:] or [t["slug"] for t in tracks.TRACKS]
    os.makedirs(d, exist_ok=True)
    bad = 0
    for s in slugs:
        rt = export.runtime(); rt.eval(JS)
        p = os.path.join(d, s + ".trk"); t = tracks.get(s)
        export.export(rt, t, p, export.hotlap(s))
        rt.eval("var _F=%s;" % json.dumps([runcheck.input_fields(b) for b in range(32)]))
        n = 0
        for seed in range(6):
            IN = follow(t, 2400, seed)
            js = [" ".join(r) for r in rt.call("_par(_t, %s, _F)" % json.dumps(IN))]
            cc = subprocess.run([os.path.join(BIN, "parity"), p], input=" ".join(map(str, IN)),
                                capture_output=True, text=True, check=True).stdout.split("\n")[:-1]
            cc = [x.strip() for x in cc]
            k = next((i for i in range(min(len(js), len(cc))) if js[i] != cc[i]), None)
            if k is not None or abs(len(js) - len(cc)) > 0:
                bad += 1
                print(s, "seed", seed, "DIFFERS at step", k, len(js), len(cc))
                if k is not None:
                    f = lambda r: [struct.unpack(">d", bytes.fromhex(h))[0] for h in r.split()]
                    print("  js ", f(js[k])); print("  c++", f(cc[k]))
                break
            n += len(js) * 8
        else:
            print(s, "identical over", n, "steps", flush=True)
    return bad


if __name__ == "__main__":
    sys.exit(1 if main(sys.argv[1:]) else 0)
