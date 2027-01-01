"""Dailies made of ground instead of road: six places, one lap each.

Laid out like any other daily, but every station is `skin` and the document says
`free`, so the road is taken away and `special_<key>.js` builds what is driven on
(`DRIVE_LEDGE`, in `free.js`). Beside each move is how the ground lies along it:
(level to the left, then what, level to the right, then what). Above zero is a
bank that high to ride up; `E` is the edge.

`special_dailies.SPECIALS` puts each on its day.
"""

import glob
import importlib
import math
import os

E = -1
BOTH = (12, E, 12, E)
SLOT = (6, 21, 6, 21)
FIN = (7.5, E, 7.5, E)


def _go(length, rise=0, lie=BOTH, w=20):
    return {"t": "straight", "len": length, "rise": rise, "w": w}, lie


def _turn(deg, rad, rise=0, lie=BOTH, w=20):
    return {"t": "arc", "deg": deg, "rad": rad, "rise": rise, "w": w}, lie


def _cp(lie=BOTH, w=20, pre=17, post=17):
    return {"t": "cp", "pre": pre, "post": post, "w": w}, lie


def _mark(lie=BOTH, w=20, pre=17, post=17):
    """A checkpoint's stretch of road without the checkpoint. Three on a lap is
    plenty: each one more forbids a cut."""
    return {"t": "straight", "len": pre + post, "rise": 0, "w": w}, lie


def _jump(rise, run, gap, drop, w=20, lie=BOTH):
    return [({"t": "crest", "rise": rise, "len": run, "w": w}, lie),
            ({"t": "gap", "len": gap, "drop": drop, "w": w}, None)]


def _slab(step):
    """This stretch is a slab: an arch over the lap, or a wall on its side."""
    return step[0], "slab"


def _wall(deg, rad, bank, ramp, rise=0, w=27):
    return _slab(({"t": "wall", "deg": deg, "rad": rad, "bank": bank, "ramp": ramp,
                   "rise": rise, "w": w}, None))


def _hump(rise, length, lie=BOTH, w=20):
    return {"t": "hump", "rise": rise, "len": length, "w": w}, lie


def _doc(key, name, pal, music, steps, difficulty=5):
    from tracks import moves as moves_mod
    from tracks.builder import Builder
    flat = []
    for s in steps:
        flat += s if isinstance(s, list) else [s]
    flat = [({"t": "start", "run": 20, "w": 22}, flat[0][1])] + flat \
        + [({"t": "finish", "w": 22}, (13, E, 13, E))]
    doc = {
        "name": name, "special": key, "free": True,
        "moves": [dict(m, skin=True) for m, _ in flat],
        "width": 20.0, "ground": None, "exposed": True, "rails": False,
        "difficulty": difficulty, "music": music,
        "generated": {"look": key.split("-")[0], "kind": "sprint",
                      "signature": key, "by_hand": True},
    }
    spans = []
    moves_mod.replay(doc, Builder(20.0), spans=spans)
    rows, slabs = [], []
    for (_, lie), (a, b) in zip(flat, spans):
        if lie == "slab":
            if slabs and slabs[-1][1] >= a - 1:
                slabs[-1][1] = b
            else:
                slabs.append([a, b])
        elif lie:
            # Holds through the middle of the move, and eases across the joins.
            for f in (0.3, 0.8):
                at = round(a + (b - a) * f)
                if not rows or at > rows[-1][0]:
                    rows.append([at, *lie])
    doc["pal"] = dict(pal, lie=rows, **({"slab": slabs} if slabs else {}))
    return doc


def _pal(sky, light, hemi, fog, near, far, sun, **kw):
    """`sky` is the horizon, the middle and the top: one hue, always."""
    az, el, suncol = sun
    lo, mid, top = sky
    return {
        "road": 0x888888, "kerb": 0xffffff, "kerb2": 0x888888, "ground": 0x888888,
        "rail": 0xffffff, "prop": 0x6f7a45, "deco": 0x19b5c9, "fog": fog,
        "density": 0.0, "gate": "free", "legs": 0, "caps": 0,
        "sky": {
            "stops": [[0.00, lo], [0.46, fog], [0.50, fog], [0.60, mid], [1.00, top]],
            "glow": suncol, "glowStrength": 0.4, "glowMode": "radial", "glowFocus": 7,
            "sun": {"az": az, "el": el, "color": suncol, "size": 220},
            "light": {"color": light[0], "intensity": light[1],
                      "dir": [math.sin(az) * 0.9, light[2], math.cos(az) * 0.9]},
            "hemi": {"sky": hemi[0], "ground": hemi[1], "intensity": hemi[2]},
            "fog": fog, "fogNear": near, "fogFar": far,
        }, **kw,
    }


def _sea(deck, deep, shallow, horizon, zenith, **kw):
    return {
        "below": {"kind": "lava", "deck": deck, "kill": True, "reach": 500,
                  "crustCover": 0.0, "spireDensity": 0.0, "lava": deep},
        "water": {"deck": deck, "chop": 0.3, "deep": deep, "shallow": shallow,
                  "horizon": horizon, "zenith": zenith, "glintPower": 260, **kw},
    }


# --- a glacier, where it breaks up into the sea --------------------------------
GLACIER = _doc("glacier-daily", "Glacier Daily", _pal(
    (0xb4cfe2, 0x8fbbe0, 0x2e6cb0), (0xfff6ea, 1.7, 1.15), (0xe2eefa, 0x8fb8d8, 1.3),
    0xcfe1ee, 330, 1500, (2.2, 0.42, 0xfff8ea),
    snowfall={"count": 380, "speed": 3, "size": 0.6, "wind": [1.0, 0.4], "sway": 0.9},
    **_sea(9.0, 0x0a3f58, 0x2b8ea0, 0x8db9d2, 0x3f7fb0)), "frost", [
    _go(40, 0, (14, 9, 14, 9)), _go(66, -8, (13, 9, 13, 9)),
    _turn(-62, 58, -3, (11, E, 12, 9)),
    _cp(),
    # Three crevasses, one after another.
    _go(14), _jump(2, 11, 15, 3), _go(30), _jump(2, 11, 15, 3), _go(30), _jump(2, 11, 16, 3), _go(28),
    # Sideways, round the face of it.
    _wall(200, 48, 76, 82, -2),
    _mark((12, 9, 12, 9), w=26, pre=44),
    _go(8), _turn(-140, 20, 0, (13, E, 13, E)),
    _mark(),
    _turn(56, 32, -3, SLOT, 14), _turn(-72, 27, -3, SLOT, 14), _turn(46, 34, -2, SLOT, 14),
    _cp(),
    _go(10), _jump(3.5, 16, 32, 7), _go(42),
    _turn(96, 30, 2, (9, 13, 11, E)),
    _cp(),
    _turn(-78, 46, 6, (9, E, 9, 12), 18), _go(12),
    _turn(135, 19, 0, (12, E, 13, E)),
    _mark(),
    _go(58, -9, (10, E, 10, E)), _jump(3, 14, 32, 7), _go(42), _turn(-52, 36),
])

# --- the rim of a volcano ------------------------------------------------------
VOLCANO = _doc("volcano-daily", "Volcano Daily", _pal(
    (0x3a1a14, 0x3c1c18, 0x120909), (0xffe0c8, 1.35, 0.95), (0x8a8088, 0xe85a20, 1.0),
    0x4a221a, 230, 1150, (3.9, 0.34, 0xff9058),
    below={"kind": "lava", "deck": 9.0, "kill": True, "reach": 600, "crustStep": 3,
           "crustCover": 0.42, "spireDensity": 0.0, "lava": 0xff5a14, "crust": 0x2a1a18}), "citadel", [
    _go(112, 0, (13, 8, 13, 8)), _turn(-40, 48, 5, (12, E, 12, 8)),
    _mark(),
    # Round the crater on its rim.
    _turn(104, 54, 8, (8.5, E, 8.5, E), 16), _cp(), _turn(92, 48, 5, (8.5, E, 8.5, E), 16),
    _go(10), _jump(3, 14, 30, 3), _go(32),
    _mark(),
    _turn(116, 24, 1, (12, E, 12, E)), _go(12),
    # An arch of old lava, back over the way in.
    _slab(_go(120, 0, w=16)),
    _go(66, -15, (8, 13, 8, 13)),
    _cp(),
    _turn(-66, 27, -3, SLOT, 14), _turn(80, 25, -3, SLOT, 14),
    _mark(),
    # Stepping stones over the flow.
    _go(16), _jump(2.6, 13, 20, 4), _go(32), _jump(2.6, 13, 20, 4), _go(30),
    _turn(-116, 22, 0, (10, E, 7, 17)),
    _cp(w=34, pre=26),
    _turn(72, 38, 0, (9, 12, 9, E)), _go(40),
    _jump(3.5, 16, 32, 8), _go(42), _turn(62, 30),
])

# --- white dunes with rain lagoons between them ----------------------------------
LAGOONS = _doc("lagoons-daily", "Lagoons Daily", _pal(
    (0xb8dcea, 0x7dbdf0, 0x1f6fd0), (0xfff0d2, 1.9, 1.5), (0xf2efe6, 0xeadfc8, 1.35),
    0xcfe6f2, 380, 1700, (0.9, 0.5, 0xfffaea),
    **_sea(5.0, 0x0f7f86, 0x4fd0b8, 0x9fd6e6, 0x3f9fd8, chop=0.12, foam=0)), "ashore", [
    _go(34, 0, (15, 9, 15, 9)), _hump(2.6, 30, (15, 8, 15, 8)), _hump(2.6, 30, (15, 8, 15, 8)),
    _turn(92, 42, 0, (9, 14, 12, E)),
    _cp(),
    _hump(3, 32), _turn(-84, 34, 0, (12, E, 9, 14)), _go(28),
    _jump(3, 15, 28, 5), _go(36),
    _mark(),
    # Bowl into bowl.
    _turn(-122, 25, 0, (11, E, 7, 16)), _turn(104, 28, 0, (7, 16, 11, E)),
    _cp(w=34, pre=26),
    # Along the crest of the tallest one, and down its face.
    _turn(46, 48, 8, FIN, 14), _turn(-46, 48, 4, FIN, 14),
    _mark(),
    _go(56, -14, (13, E, 13, E)), _jump(3, 14, 32, 4), _go(44),
    _turn(152, 21, 0, (13, E, 13, E)),
    _mark(),
    _hump(2.4, 28), _turn(-72, 36, 0, (12, E, 9, 13)), _go(34),
    _jump(3.5, 16, 31, 8), _go(42), _turn(-104, 27, 0, (12, E, 8, 15)),
    _cp(w=30, pre=24), _hump(2.6, 30), _turn(74, 40),
])

# --- limestone islands in a green bay --------------------------------------------
KARST = _doc("karst-daily", "Karst Daily", _pal(
    (0x9fc4bc, 0x9accc8, 0x4f9fa8), (0xfff4da, 1.45, 0.66), (0xd4efe6, 0x7f9a68, 1.1),
    0xc3dcd4, 210, 950, (1.4, 0.55, 0xfff6dc),
    **_sea(24.0, 0x0c5a50, 0x2f9c84, 0x9cc8bc, 0x4f9a94, foam=0.2)), "monument", [
    _go(40, 0, (13, 8, 13, 8)), _jump(3, 14, 28, 3), _go(28),
    _turn(70, 30, 0, (12, E, 11, E)),
    _cp(),
    _go(8), _jump(2.4, 12, 22, 1), _go(24), _turn(-96, 20), _go(14),
    _mark(),
    _turn(-42, 44, 0, FIN, 14), _turn(62, 40, 1, FIN, 14),
    _cp(),
    _turn(-76, 28, 8, SLOT, 14), _turn(120, 28, 8, SLOT, 14),
    _mark(),
    _turn(160, 24, 0, (7, 17, 10, E)),
    _mark(w=34, pre=26, post=4),
    # A limestone arch, over the causeway.
    _slab(_go(96, 0, w=16)), _go(12),
    _jump(3.5, 16, 34, 9), _go(38),
    _turn(140, 22),
    _cp(),
    _go(12), _jump(2.6, 13, 20, 4), _go(32), _jump(2.6, 13, 20, 4), _go(30), _turn(-62, 32),
    _mark(), _turn(126, 21), _go(30),
])

# --- granite ridges standing out of a sea of cloud ----------------------------------
CLOUDS = _doc("clouds-daily", "Cloud Sea Daily", _pal(
    (0xe6eef6, 0x9cc4ee, 0x2f74c4), (0xffeccc, 1.7, 0.85), (0xe4ecfa, 0xc4c8d0, 1.15),
    0xdfeaf4, 300, 1400, (5.2, 0.36, 0xfff0cc),
    below={"kind": "void"}), "clouds", [
    _go(44, -5, (12, 8, 12, 8)), _turn(-46, 40, -1, (9, E, 9, E)),
    _mark(),
    # Switchbacks down the face.
    _turn(162, 18), _go(38, -7, (10, E, 10, E)),
    _mark(),
    _turn(-166, 18), _go(28, -6, (10, E, 10, E)),
    _cp(),
    _turn(50, 46, -1, FIN, 14), _turn(-60, 38, -2, FIN, 14), _turn(70, 40, -1, FIN, 14),
    _cp(),
    _jump(3, 14, 32, 9), _go(38),
    # Sideways, along the cliff.
    _wall(-196, 48, 74, 80, -2),
    _cp((12, 9, 12, 9), w=26, pre=44),
    # Giant's stairs.
    _go(10), _jump(0.8, 7, 14, 4), _go(28), _jump(0.8, 7, 14, 4), _go(28), _jump(0.8, 7, 14, 4), _go(30),
    _turn(122, 21),
    _mark(),
    _go(42, 2, (10, E, 10, E)), _jump(3.5, 16, 34, 8), _go(44), _turn(86, 32),
])

# --- a coral reef, all of it under the sea --------------------------------------------
REEF = _doc("reef-daily", "Reef Daily", _pal(
    (0x1b86ac, 0x4fc0d8, 0xa6ecf4), (0xf4fdff, 2.2, 1.3), (0xd6f6fa, 0x5fb0bc, 1.7),
    0x2f9fc2, 140, 760, (0.6, 0.9, 0xeaffff),
    below={"kind": "void"},
    water={"y": 34.0, "chop": 0.35, "deep": 0x1b86b4, "shallow": 0x52c4de,
           "horizon": 0x8fd8ea, "zenith": 0x3fa8d0}), "harbor", [
    _go(40, -4, (13, 8, 13, 8)), _turn(56, 44, -2, (9, 11, 11, E)),
    _cp(),
    _go(10), _jump(3, 14, 40, 5), _go(40),
    # The canyon, and straight out of it onto the knife.
    _turn(-140, 21, 0, (12, E, 12, E)),
    _mark(),
    _turn(74, 21, -2, SLOT, 14), _turn(-92, 19, -2, SLOT, 14), _turn(66, 22, -2, SLOT, 14),
    _cp(),
    _turn(-64, 30, 4, FIN, 14), _turn(72, 28, 3, FIN, 14), _turn(-50, 30, 2, FIN, 14),
    _cp(),
    _go(10), _jump(3.5, 16, 44, 10), _go(42),
    _turn(158, 15, 0, (12, E, 12, E)),
    _mark(),
    _go(16), _jump(2.6, 13, 23, 3), _go(32), _jump(2.6, 13, 23, 3), _go(34), _turn(-128, 16, 0, (12, E, 12, E)),
    _mark(), _turn(104, 19, 0, (11, E, 11, E)), _turn(-66, 26, 0, FIN, 14), _go(16),
])

ALL = {d["special"]: d for d in (GLACIER, VOLCANO, LAGOONS, KARST, CLOUDS, REEF)}

# One file each from here on: `place_<name>.py` holds a `DOC`.
for _f in sorted(glob.glob(os.path.join(os.path.dirname(__file__), "place_*.py"))):
    _d = importlib.import_module("tracks." + os.path.basename(_f)[:-3]).DOC
    ALL[_d["special"]] = _d
