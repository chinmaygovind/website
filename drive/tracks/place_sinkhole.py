"""Sinkhole: round the inside wall of a giant pit, across the middle of it, and
out through a gash in the far side, under the ledge that was just driven.

The pit itself is in `special_sinkhole-daily.js`, which finds its middle from the
bend of the ledge. `lie` is only how wide it is level; what rises or falls beyond
that is the hill's business.
"""

from tracks.open_dailies import E, _cp, _doc, _go, _hump, _jump, _mark, _pal, _slab, _turn

LEDGE = (8.5, E, 8.5, E)
RIM = (12, E, 11, E)
NECK = (7.5, E, 7.5, E)
GASH = (8, E, 8, E)

DOC = _doc("sinkhole-daily", "Sinkhole Daily", _pal(
    (0xb9cfd0, 0x9cc3d6, 0x4b8fc0), (0xfff2d8, 1.6, 1.2), (0xdcebf0, 0x7d9468, 1.15),
    0xc4d6d6, 260, 1150, (1.1, 0.62, 0xfff6e0),
    below={"kind": "void", "deck": 20.0, "kill": True}), "dino", [
    _go(34, 0, RIM),
    # Round the rim, looking down into it.
    _turn(104, 95, 2, RIM, 14),
    _mark(RIM, w=20, pre=8, post=8),
    # Off the rim and onto the ledge.
    _turn(52, 34, 0, RIM), _jump(1.6, 11, 24, 9), _go(15, -1, LEDGE),
    _turn(22, 72, -2, LEDGE, 14),
    # The bridge: later on the lap goes out underneath it.
    _slab(_turn(64, 72, -5, w=15)),
    _turn(30, 72, -3, LEDGE, 14),
    _cp(LEDGE, w=17, pre=8, post=8),
    _turn(74, 72, -8, LEDGE, 14),
    # In along the spur, and across the middle.
    _mark(LEDGE, w=17, pre=6, post=8), _turn(124, 27, -1, (9, E, 9, E), 14), _go(14, 0, NECK), _jump(3.5, 16, 46, 20), _go(52, -1, (12, E, 12, E)),
    # The gash.
    _turn(-40, 46, -2, GASH, 16), _cp(GASH, w=16, pre=8, post=8), _turn(66, 32, -3, GASH, 16), _turn(-50, 34, -3, GASH, 16),
    _go(16, 0, GASH), _jump(3, 14, 32, 8), _go(44),
    _mark(),
    # Round a second, little one, up on its bank.
    _turn(-184, 34, 0, (10, E, 7, 15)), _cp((12, E, 8, 12), w=32, pre=24),
    _hump(4.5, 40), _go(16), _turn(118, 27, 0, (12, E, 12, E)), _go(40, -6), _turn(-60, 34),
])
