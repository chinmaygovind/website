"""A broad waterfall off a mossy cliff: over the top of it, then behind it, and out
through the water.

The cliff runs along the lap. The top leg and the ledge are 62 apart across it, which
is what makes the ground between them a cliff; `special_waterfall-daily.js` hangs the
roof, the brow and the water on that, off checkpoint 3 (the one in the cave).
"""

from tracks.open_dailies import E, _cp, _doc, _go, _jump, _mark, _pal, _sea, _turn

# The hill behind the top leg, and the cliff on the far side of it.
TOP = (11, 19, 30, E)
# Under the cliff: as level as it goes toward the rock, and then the water.
FOOT = (12, E, 34, E)
BAR = (14.5, E, 14.5, E)

DOC = _doc("waterfall-daily", "Waterfall Daily", _pal(
    (0xd3dfe6, 0xb4cde0, 0x6f9fc8), (0xfff4e2, 1.55, 0.9), (0xe4eef4, 0x6c7a5c, 1.15),
    0xd0dde4, 260, 1250, (1.15, 0.5, 0xfff8e8),
    **_sea(14.0, 0x35595c, 0x86b0ac, 0xb9ccd4, 0x86a8bc, foam=0.3)), "clouds", [
    # Along the top, and over the river just before it goes over the edge.
    _go(46, 2, TOP), _jump(3, 14, 32, 3, lie=TOP), _go(48, -1, TOP),
    _cp(TOP),
    # Down the sheep track and round the end of the cliff.
    _go(26, -6, (10, 17, 12, E)), _jump(1, 9, 20, 8, lie=(10, 17, 12, E)), _go(20, -7, (10, 17, 12, E)),
    _turn(90, 20, -4, (8, 15, 11, E)), _mark((9, 14, 12, E), pre=6, post=6), _turn(90, 20, -5, (8, 15, 11, E)),
    _go(34, 0, (10, 12, 12, E)),
    _go(48, -11, (11, E, 20, E)),
    # Behind the water, and out through it.
    _go(36, 0, FOOT), _cp(FOOT, pre=12, post=12), _go(12, 0, FOOT),
    _turn(-88, 27, 0, (12, E, 22, E)), _jump(2.6, 12, 18, 9),
    _go(50, -1),
    # Round the far shore of the pool with the whole of it in front of you.
    _mark(),
    _turn(-180, 40, 0, (11, E, 8, 14)),
    _cp((12, E, 8, 12)),
    _go(4), _turn(84, 27), _go(16),
    # Gravel bars, none of them in line with the last.
    _jump(1.8, 9, 13, 2, lie=BAR), _go(15, 0, BAR), _turn(32, 30, 0, BAR), _go(12, 0, BAR),
    _jump(1.6, 9, 15, 2, lie=BAR), _go(15, 0, BAR), _turn(-50, 34, 0, BAR), _go(22, 0, BAR),
    _jump(1.6, 9, 15, 2, lie=BAR), _go(18, 0, BAR),
    _mark(),
    _turn(176, 27, 2, (9, 15, 12, E)),
    _mark(),
    # Back over the widest of it to finish.
    _go(18, 1), _jump(2.8, 15, 27, 6), _go(32),
])
