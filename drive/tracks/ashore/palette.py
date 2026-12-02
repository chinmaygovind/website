"""What Ashore looks like.

Bright noon over a turquoise sea: sand islands with grey rock under them, a red
and white lighthouse, and a clear seabed you can see from the top of the tower.
"""

import math

from tracks.ashore.track import SEA

SUN_AZ = 2.1

PALETTE = {
    "road": 0x707884,
    "kerb": 0xf6f2ea,
    "kerb2": 0xd23f36,
    # The seabed: the ground plate is the floor of the sea.
    "ground": 0xe6cf95,
    "rail": 0xf6f2ea,
    "prop": 0x4f9a3e,
    "prop2": 0x3c7a30,
    "deco": 0xd23f36,
    "fog": 0xcde9f2,
    "density": 0.0,
    "legs": 0,
    "pad": 0x6af6ff,
    # The pad's panel in road colour: the ramp is one surface with arrows on it.
    "padBase": 0x6a717c,
    "water": {"y": SEA, "chop": 0.4, "deep": 0x0f6f8e, "shallow": 0x22b2c4,
              "horizon": 0x5cc0dc, "zenith": 0x2f86cc},
    "sky": {
        "stops": [
            [0.00, 0x9ccfdc], [0.42, 0xc4e6ee], [0.50, 0xe2f3f6],
            [0.58, 0xa9d8f0], [0.75, 0x6cb2e8], [1.00, 0x2f7fd0],
        ],
        "glow": 0xfff4d6, "glowStrength": 0.5, "glowMode": "radial",
        "glowFocus": 7,
        "sun": {"az": SUN_AZ, "el": 0.95, "color": 0xfff6dc, "size": 240},
        "light": {"color": 0xfff6e6, "intensity": 1.45,
                  "dir": [math.sin(SUN_AZ) * 0.5, 0.86, math.cos(SUN_AZ) * 0.5]},
        "hemi": {"sky": 0xd8f0ff, "ground": 0xf0d48a, "intensity": 1.05},
        "fog": 0xcde9f2, "fogNear": 340, "fogFar": 1700,
    },
}
