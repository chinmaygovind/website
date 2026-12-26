"""Hand the C++ driver one track, exactly as the anti-cheat sees it.

The world comes out of the same QuickJS bundle `verify.py` runs (`jsrt`), built by
the game's own `buildTrack`, so the collider the search drives on is the collider
a submitted lap is judged against - not a second copy of the geometry.

    venv/bin/python driver/export.py OUT_DIR slug [slug ...]
"""
import json
import os
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)
sys.dont_write_bytecode = True

import jsrt                                                    # noqa: E402
import tuning                                                  # noqa: E402

DUMP = """
function _dump(t) {
  const b = buildTrack(t, T), c = b.collider, H = [];
  for (const [k, a] of c.hash) { H.push(k, a.length); for (const i of a) H.push(i); }
  const num = (m, k) => (typeof m[k] === 'number' ? m[k] : (m[k] ? 1 : null));
  const F = %s;
  const mv = (b.movers.list || []).map(m => {
    const o = {}; for (const k of F) o[k] = num(m, k);
    o.path = m.path ? Array.from(m.path) : []; o.cum = m.cum ? Array.from(m.cum) : [];
    o.lat = m.lat ? Array.from(m.lat) : []; return o; });
  return { v: Array.from(c.v), n: Array.from(c.n), k: Array.from(c.k), cell: c.cell, hash: H,
    killY: b.killY, water: b.water, movers: mv, total: b.total, s: Array.from(b.s),
    line: b.line.map(e => [e.p[0], e.p[1], e.p[2], e.lat[0], e.lat[1], e.lat[2], e.hw || 4.5, e.air ? 1 : 0]) };
}
"""
MOVER_FIELDS = ["ax", "az", "bx", "bz", "y", "period", "phase", "hx", "hy", "hz", "sphere",
                "tumble", "ghost", "geyser", "x", "z", "r", "reach", "vel", "burst",
                "active", "len", "v0", "off0", "off1", "hw"]
TUNE = ["RIDE_HEIGHT", "MAX_SPEED", "ACCEL", "BRAKE", "COAST", "DRAG", "REVERSE_MAX",
        "REVERSE_ACCEL", "STEER_RATE_LOW", "STEER_RATE_HIGH", "STEER_SMOOTH", "STEER_RETURN",
        "DRIFT_STEER_BONUS", "GRIP", "DRIFT_GRIP", "AIR_GRIP", "GRAVITY", "WATER_GRAVITY",
        "WATER_DRAG", "AIR_STEER", "AIR_PITCH", "ALIGN_GROUND", "ALIGN_AIR", "COYOTE",
        "STICK_TILT", "STICK_SPEED", "STICK_FORCE", "SNAP", "SUSP", "OFFROAD_DRAG",
        "OFFROAD_GRIP", "ICE_GRIP", "WALL_BOUNCE", "WALL_SCRUB", "PROBE", "CAR_RADIUS",
        "CAR_LEN", "PAD_BOOST", "PAD_ACCEL_MULT", "BOUNCE_VEL", "BOUNCE_REST", "BOUNCE_LOCK",
        "FIXED_DT"]


def runtime():
    rt = jsrt.Runtime(memory_mb=1024)
    rt.eval("var T = %s;" % tuning.as_json())
    rt.eval(DUMP % json.dumps(MOVER_FIELDS))
    return rt


def reference(track, hot=None):
    """[(x, y, z, speed, t)] the search starts from: a real lap, or laptime's line."""
    if hot:
        hz = hot.get("hz", 15)
        return [(p[0], p[1], p[2], v, i / hz) for i, (p, v) in enumerate(zip(hot["p"], hot["v"]))]
    import laptime
    pts, speeds, _ = laptime.speed_profile(track)
    out, t = [], 0.0
    for i, p in enumerate(pts):
        if i:
            d = sum((a - b) ** 2 for a, b in zip(p, pts[i - 1])) ** 0.5
            t += d / max(4.0, (speeds[i] + speeds[i - 1]) / 2)
        out.append((p[0], p[1], p[2], speeds[i], t))
    return out


def export(rt, track, path, hot=None):
    rt.eval("var _t = %s;" % json.dumps(track))
    d = rt.call("_dump(_t)")
    gates = [g for g in track["gates"] if g["kind"] == "cp"]
    gates += [g for g in track["gates"] if g["kind"] == "finish"][:1]
    tune = tuning.as_dict()
    out = [b"DRV1"]
    f64 = lambda xs: out.append(struct.pack("<%dd" % len(xs), *[float(x) for x in xs]))
    i32 = lambda xs: out.append(struct.pack("<%di" % len(xs), *[int(x) for x in xs]))
    f64([tune[k] for k in TUNE])
    i32([len(d["k"])])
    out.append(struct.pack("<%df" % len(d["v"]), *d["v"]))
    out.append(struct.pack("<%df" % len(d["n"]), *d["n"]))
    i32(d["k"])
    f64([d["cell"]])
    i32([len(d["hash"])]); i32(d["hash"])
    f64([d["killY"], d["water"] if d["water"] is not None else -1e300,
         track.get("gate_ceil") or 5.0, 1 if track.get("wide_gates") else 0,
         1 if track.get("closed") else 0, d["total"]])
    f64(list(track["spawn"]["p"]) + list(track["spawn"]["fwd"]))
    i32([len(gates)])
    for g in gates:
        # Which kerbs are walled is the ribbon's to say, not the gate's (`runcheck._pads`).
        e = track["line"][g["si"]] if 0 <= g.get("si", -1) < len(track["line"]) else {}
        f64(list(g["p"]) + list(g["f"]) + list(g["r"]) +
            [g["hw"], 1 if e.get("wl") else 0, 1 if e.get("wr") else 0])
    i32([len(d["movers"])])
    for m in d["movers"]:
        if not m["geyser"] and not m["ghost"] and (m["period"] is None or m["phase"] is None):
            raise ValueError("mover without a clock: %r" % m)
        f64([m[k] if m[k] is not None else 0 for k in MOVER_FIELDS])
        for k in ("path", "cum", "lat"):
            i32([len(m[k])]); f64(m[k])
    i32([len(d["line"])])
    for e, s in zip(d["line"], d["s"]):
        f64(e + [s])
    ref = reference(track, hot)
    i32([len(ref)])
    for r in ref:
        f64(r)
    tmp = path + ".tmp"
    with open(tmp, "wb") as f:
        f.write(b"".join(out))
    os.replace(tmp, path)
    return d


def hotlap(slug):
    p = os.path.join(ROOT, "tracks", slug, "hotlap.json")
    return json.load(open(p)) if os.path.exists(p) else None


def main(argv):
    import tracks
    out, slugs = argv[0], argv[1:]
    os.makedirs(out, exist_ok=True)
    for s in slugs:
        rt = runtime()                    # fresh each time: QuickJS keeps its pages
        t = tracks.get(s)
        d = export(rt, t, os.path.join(out, s + ".trk"), hotlap(s))
        print(s, len(d["k"]), "tris", len(d["movers"]), "movers", flush=True)


if __name__ == "__main__":
    main(sys.argv[1:])
