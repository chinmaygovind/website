"""Dailies made by hand for one particular day.

Everything else in the calendar is generated and reviewed (`tools/gen_daily.py`).
These are written here, shipped with the code, and put on their day by
`maker.schedule_specials`, which moves whatever was already scheduled from that
day on back by one. A special daily is an ordinary `daily-N` row in every other
way: same board, same points, same numbering.
"""

import math
from datetime import date

MOON_AZ = 0.05
FOG = 0x1a2a48

# Snowy Night's sky and snowfall, with the kerbs in candy-cane red and white.
CHRISTMAS_PAL = {
    "road": 0x465064,
    "kerb": 0xffffff,
    "kerb2": 0xd8202c,
    "ground": 0xdfe7f2,
    "rail": 0xf4f8ff,
    "prop": 0x2f6b4e,
    "prop2": 0x24503d,
    "snow": 0xf4f9ff,
    "deco": 0xffc94a,
    "fog": FOG,
    "density": 0.09,
    "props": {"bigpine": 0.5, "conifer": 0.42, "rock": 0.08},
    "sky": {
        "stops": [[0.00, 0x050a18], [0.46, 0x1c2c50], [0.50, 0x3a5288],
                  [0.56, 0x22366a], [0.70, 0x111d3e], [1.00, 0x040818]],
        "stars": {"count": 1100, "seed": 7, "size": 1.8},
        "glow": 0xbcd0f4, "glowStrength": 0.45, "glowMode": "radial",
        "glowFocus": 7,
        "sun": {"az": MOON_AZ, "el": 0.32, "color": 0xf2f6ff, "size": 200},
        "light": {"color": 0xb8c8ec, "intensity": 0.9,
                  "dir": [math.sin(MOON_AZ) * 0.5, 0.8, math.cos(MOON_AZ) * 0.5]},
        "hemi": {"sky": 0x9fb4dc, "ground": 0x6a7c9c, "intensity": 0.95},
        "fog": FOG, "fogNear": 240, "fogFar": 1200,
    },
    "snowfall": {"count": 1400, "speed": 4, "size": 0.9, "wind": [1.5, 0.6],
                 "sway": 1.2},
}

# The climb: three half turns joined by two straights, one and a half times
# round the tree. HELIX_R is what the tree has to fit inside.
HELIX_R = 46.0
HALF_RISE = 9.0

CHRISTMAS_MOVES = [
    {"t": "start", "run": 40},
    {"t": "straight", "len": 40},
    {"t": "arc", "deg": -48, "rad": 40},
    {"t": "arc", "deg": 48, "rad": 55},
    {"t": "straight", "len": 46},
    {"t": "cp"},
    # Up and round the tree.
    {"t": "arc", "deg": 180, "rad": HELIX_R, "rise": HALF_RISE, "rail": "l"},
    {"t": "cp"},
    {"t": "arc", "deg": 180, "rad": HELIX_R, "rise": HALF_RISE},
    {"t": "straight", "len": 34},
    {"t": "arc", "deg": 180, "rad": HELIX_R, "rise": HALF_RISE},
    {"t": "cp"},
    # The sleigh jump, off the top and over the village.
    {"t": "boost", "len": 20},
    {"t": "jump", "rise": 3, "gap": 40, "drop": 11, "kick": 14, "land": 46,
     "rail": ""},
    {"t": "straight", "len": 120, "rise": -16},
    {"t": "cp"},
    # The village: a tight left off the long descent, a hairpin, a quick
    # right-left on a narrower road, a second hairpin, and one more tight left
    # onto the flag.
    {"t": "arc", "deg": -95, "rad": 20},
    {"t": "straight", "len": 34},
    {"t": "arc", "deg": -128, "rad": 14},
    {"t": "cp"},
    {"t": "arc", "deg": 78, "rad": 19, "w": 10.0},
    {"t": "straight", "len": 8},
    {"t": "arc", "deg": -72, "rad": 16},
    {"t": "straight", "len": 10},
    {"t": "arc", "deg": 150, "rad": 15},
    # A checkpoint here, or the snow is a way past all three corners.
    {"t": "cp"},
    {"t": "arc", "deg": -104, "rad": 17},
    {"t": "straight", "len": 24, "w": 12.0},
    {"t": "finish"},
]

# `at` is a fraction of the lap. The tree stands beside the first checkpoint on
# the climb, which is the middle of the straight side of the helix, so an offset
# of HELIX_R puts it at the centre with the road going round it.
CHRISTMAS_SCENERY = [
    {"o": "xmastree", "at": 0.181, "side": 1, "off": HELIX_R,
     "h": 62, "r": 27, "tiers": 7, "turns": 9},
    {"o": "sleigh", "at": 0.62, "side": 1, "off": 26, "up": 46, "size": 2.4},
    # The way in.
    {"o": "lightstring", "at": 0.045, "to": 0.165, "every": 9},
    {"o": "candycane", "at": 0.03, "to": 0.095, "side": -1, "off": 13.5, "every": 6},
    {"o": "candycane", "at": 0.03, "to": 0.095, "side": 1, "off": 13.5, "every": 6},
    {"o": "snowman", "at": 0.135, "side": -1, "off": 17, "h": 7},
    {"o": "presents", "at": 0.12, "side": 1, "off": 22, "count": 9, "size": 1.8},
    # Up the climb.
    {"o": "lightstring", "at": 0.35, "to": 0.55, "every": 12, "h": 8.5},
    # The village, either side of the landing.
    {"o": "cottage", "at": 0.02, "side": -1, "off": 34, "w": 13},
    {"o": "cottage", "at": 0.07, "side": -1, "off": 38, "w": 11},
    {"o": "cottage", "at": 0.12, "side": -1, "off": 40, "w": 14},
    {"o": "cottage", "at": 0.04, "side": 1, "off": 30, "w": 12},
    {"o": "cottage", "at": 0.66, "side": -1, "off": 25, "w": 13},
    {"o": "cottage", "at": 0.63, "side": -1, "off": 27, "w": 11},
    {"o": "cottage", "at": 0.975, "side": -1, "off": 36, "w": 14},
    {"o": "cottage", "at": 0.70, "side": 1, "off": 29, "w": 12},
    {"o": "cottage", "at": 0.745, "side": 1, "off": 30, "w": 11},
    {"o": "lightstring", "at": 0.70, "to": 0.76, "every": 7},
    {"o": "snowman", "at": 0.765, "side": 1, "off": 15, "h": 6},
    {"o": "presents", "at": 0.785, "side": 1, "off": 19, "count": 7, "size": 1.6},
    # The run to the flag.
    {"o": "cottage", "at": 0.80, "side": 1, "off": 32, "w": 13},
    {"o": "cottage", "at": 0.95, "side": 1, "off": 30, "w": 12},
    {"o": "xmastree", "at": 0.845, "side": 1, "off": 26, "h": 17, "r": 6.5,
     "tiers": 5, "turns": 6},
    {"o": "candycane", "at": 0.955, "to": 0.985, "side": -1, "off": 13.5, "every": 6},
    {"o": "candycane", "at": 0.955, "to": 0.985, "side": 1, "off": 13.5, "every": 6},
    {"o": "lightstring", "at": 0.80, "to": 0.835, "every": 6},
    {"o": "lightstring", "at": 0.95, "to": 0.985, "every": 6},
    {"o": "presents", "at": 0.975, "side": 1, "off": 20, "count": 10, "size": 2},
]

CHRISTMAS = {
    "name": "Christmas Daily",
    "moves": CHRISTMAS_MOVES,
    "width": 12.0,
    # Nearly level with the tarmac, so a car that runs wide drives back on.
    "ground": -0.3,
    "exposed": False,
    "rails": False,
    "difficulty": 3,
    "pal": CHRISTMAS_PAL,
    "music": "snowynight",
    "scenery": CHRISTMAS_SCENERY,
    "generated": {"look": "snowynight", "kind": "circuit",
                  "signature": "christmas", "by_hand": True},
}

# New Year's on Marina Bay, out on the water with the city all the way round.
# The middle of the lap is an arena: `skin` stations cross it twice, and the
# floor, its rim and the year standing in it are `special_newyear-2027.js`, which
# places them by the world coordinates this layout comes out at. A test holds the
# two together.
NEWYEAR_MOVES = [
    # The first 2: off a hotel roof, round, over a gap, and back on yourself.
    {"t": "start", "run": 20, "w": 22, "rail": "r"},
    {"t": "straight", "len": 14, "w": 24, "rail": "r"},
    {"t": "gap", "len": 38, "drop": 15, "bow": 4.5, "w": 28, "rail": ""},
    {"t": "straight", "len": 18, "w": 34, "rail": "r"},
    {"t": "pipe", "depth": 7, "floor": 0.5, "side": "l"},
    {"t": "arc", "deg": 180, "rad": 36, "w": 38, "rail": "r"},
    {"t": "flat"},
    {"t": "cp", "w": 32, "rail": "r"},
    {"t": "crest", "rise": 3, "len": 12, "w": 32, "rail": "r"},
    {"t": "gap", "len": 40, "drop": 8, "w": 32, "rail": ""},
    {"t": "straight", "len": 20, "w": 32},
    {"t": "pipe", "depth": 10, "floor": 0.5, "side": "r"},
    {"t": "arc", "deg": -130, "rad": 21, "w": 38},
    {"t": "flat"},
    {"t": "straight", "len": 18, "w": 34},
    {"t": "boost", "len": 26, "w": 28},
    {"t": "straight", "len": 22, "w": 28},
    {"t": "cp", "w": 28},
    # The 0: the whole way round the wall, and out over where you came in.
    {"t": "wall", "deg": -400, "rad": 52, "bank": 85, "ramp": 92, "rise": 38, "w": 26},
    {"t": "straight", "len": 14, "w": 26},
    {"t": "boost", "len": 24, "w": 26},
    # Off the top onto the drum, and off the drum into the second 2.
    {"t": "gap", "len": 52, "drop": 22, "w": 30, "bow": 7.3},
    {"t": "bounce", "len": 34, "w": 38, "skin": True},
    {"t": "gap", "len": 40, "drop": 2, "w": 36, "bow": 10.0},
    {"t": "straight", "len": 16, "w": 38},
    {"t": "cp", "w": 38},
    {"t": "pipe", "depth": 8, "floor": 0.3, "side": "lr"},
    {"t": "arc", "deg": 170, "rad": 36, "w": 42, "rise": -3},
    {"t": "flat"},
    {"t": "cp", "w": 34},
    {"t": "gap", "len": 36, "drop": 14, "w": 30, "bow": 4.0},
    {"t": "straight", "len": 22, "w": 36},
    {"t": "pipe", "depth": 10, "floor": 0.5, "side": "r"},
    {"t": "arc", "deg": -130, "rad": 21, "w": 38},
    {"t": "flat"},
    {"t": "straight", "len": 8, "w": 34},
    {"t": "jump", "rise": 3, "gap": 32, "drop": 3, "kick": 12, "land": 10, "w": 32},
    {"t": "cp", "w": 30},
    # The 7, from its foot: a pad, the big jump, and the bar home.
    {"t": "arc", "deg": -68, "rad": 36, "w": 34},
    {"t": "boost", "len": 22, "w": 26},
    {"t": "boost", "len": 4, "rise": 0.4, "ease": False, "w": 26},
    {"t": "boost", "len": 4, "rise": 1.0, "ease": False, "w": 26},
    {"t": "boost", "len": 6.5, "rise": 2.6, "ease": False, "w": 26},
    {"t": "gap", "len": 80, "drop": 14, "bow": 15.5, "w": 26},
    {"t": "straight", "len": 40, "w": 34},
    {"t": "pipe", "depth": 10, "floor": 0.5, "side": "r"},
    {"t": "arc", "deg": -112, "rad": 22, "w": 38},
    {"t": "flat"},
    {"t": "straight", "len": 46, "w": 32},
    {"t": "finish", "w": 40},
]

# Where the shells go up from: a rank up the bay behind the standing year, a few
# to the south, and two close over the middle.
NY_SHELLS = [
    {"at": 0.566, "off": -235, "h": 78, "r": 46},
    {"at": 0.088, "off": -140, "h": 92, "r": 54},
    {"at": 0.604, "off": -190, "h": 70, "r": 44},
    {"at": 0.767, "off": -300, "h": 88, "r": 50},
    {"at": 0.986, "off": 130, "h": 104, "r": 60},
    {"at": 0.944, "off": 105, "h": 82, "r": 48},
    {"at": 0.663, "off": -215, "h": 74, "r": 46},
    {"at": 0.498, "off": 140, "h": 80, "r": 48},
    {"at": 0.255, "off": 110, "h": 70, "r": 46},
    {"at": 0.727, "off": -205, "h": 84, "r": 50},
    {"at": 0.124, "off": 220, "h": 76, "r": 46},
    {"at": 0.620, "off": -90, "h": 96, "r": 56},
]

NIGHT = 0x0d1424
NEWYEAR_PAL = {
    "road": 0x434a62, "kerb": 0xffc860, "kerb2": 0xffc860,
    "ground": 0x37343a, "rail": 0xe8b04a, "prop": 0x2f4a3c, "prop2": 0x3a3f4a,
    "deco": 0xffc94a, "pad": 0xffc94a, "padBase": 0x33280e,
    "fog": NIGHT, "density": 0.0, "legs": 0, "caps": 0,
    # The bay. Touch it and you are back at the last checkpoint.
    "below": {"kind": "lava", "deck": 6.0, "kill": True, "reach": 500,
              "crustCover": 0.0, "spireDensity": 0.0, "lava": 0x02080e},
    "water": {"chop": 0.2, "lift": 0.36, "deep": 0x04202C, "shallow": 0x116070,
              "glint": 0xF0C878, "foam": 0, "city": {"h": 0.42}},
    "fireworks": {"spots": NY_SHELLS},
    # Singapore's sky: one navy from the horizon up.
    "sky": {
        "stops": [[0.00, 0x05070d], [0.44, 0x0b1220], [0.50, 0x1a2640],
                  [0.54, 0x131d33], [0.62, 0x0d1528], [0.78, 0x070c1a],
                  [1.00, 0x03060f]],
        "stars": {"count": 380, "seed": 65, "size": 1.6},
        "sun": {"az": 2.4, "el": 0.55, "color": 0xdfe6f0, "size": 40},
        "light": {"color": 0xf4f6ff, "intensity": 1.15, "dir": [0.16, 0.97, 0.18]},
        "hemi": {"sky": 0x6a748c, "ground": 0x34343c, "intensity": 0.85},
        "fog": NIGHT, "fogNear": 420, "fogFar": 1900,
    },
}

NEWYEAR = {
    "name": "New Year Daily",
    "special": "newyear-2027",
    "moves": NEWYEAR_MOVES,
    "width": 22.0,
    "ground": None,
    "origin": [0.0, 60.0, 0.0, -50.0],
    "exposed": True,
    "rails": False,
    "difficulty": 4,
    "pal": NEWYEAR_PAL,
    "music": "singapore",
    "generated": {"look": "singapore", "kind": "sprint",
                  "signature": "newyear", "by_hand": True},
}

SPECIALS = [{"day": date(2026, 12, 25), "key": "christmas-2026", "doc": CHRISTMAS},
            {"day": date(2027, 1, 1), "key": "newyear-2027", "doc": NEWYEAR}]
