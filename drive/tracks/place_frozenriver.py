"""A river frozen solid at the bottom of a gorge, its banks iced into a half-pipe.

Rows are (level to the left, bank that high, level to the right, bank that high), with
`E` for open water that side; `special_frozenriver-daily.js` puts the gorge over them.
"""

from tracks.open_dailies import E, _cp, _doc, _go, _jump, _mark, _pal, _turn

PIPE = (7, 13, 7, 13)
LEFT, RIGHT = (6, 17, 7, 9), (7, 9, 6, 17)          # which wall is the high one
TIGHT = (5, 10, 5, 10)
POOL = (14, 12, 14, 12)

DOC = _doc("frozenriver-daily", "Frozen River Daily", _pal(
    (0xbcd6ea, 0x86b6e2, 0x2f6fbe), (0xffe9c6, 2.3, 1.25), (0xe2f0fc, 0xccbfae, 1.7),
    0xc4d8e6, 260, 1200, (0.9, 0.6, 0xfff0d0),
    below={"kind": "lava", "deck": 5.0, "kill": True, "reach": 300, "crustCover": 0.0,
           "spireDensity": 0.0, "lava": 0x0e3138}), "superg", [
    _go(60, -1, PIPE),
    # The bobsled run: wall to wall.
    _turn(120, 25, -2, LEFT), _go(22, 0, PIPE), _turn(-146, 24, -2, RIGHT),
    _mark(PIPE, w=38),
    _turn(138, 24, -2, LEFT),
    _cp(PIPE, w=38),
    # Two leads, where the ice has opened.
    _go(12, 0, PIPE), _jump(2.4, 12, 17, 2, lie=PIPE), _go(30, 0, PIPE),
    _jump(2.4, 12, 20, 3, lie=PIPE), _go(20, 0, PIPE), _turn(-116, 27, -1, RIGHT),
    _mark(PIPE, w=38),
    # Off the lip of a frozen waterfall, and round the pool under it, which never quite freezes.
    _go(18, 0, (8, 11, 8, 11)), _jump(0.8, 8, 27, 13, lie=(8, 11, 8, 11)), _go(32, 0, POOL),
    _turn(40, 26, 0, (7, 15, 12, 9)), _turn(110, 24, 0, (8, E, 10, 9)),
    _mark(PIPE, w=38),
    # Between the boulders.
    _turn(-50, 42, -1, TIGHT), _turn(58, 38, -1, TIGHT), _turn(-46, 40, -1, TIGHT),
    _cp(PIPE, w=38),
    # All that is left is a shelf along the cliff, one side and then the other.
    _go(12, 0, (7, 11, 7, 11)), _turn(-122, 25, 0, (5, 13, 7.5, E)), _go(16, 0, (7, 11, 7, 11)), _turn(98, 24, 0, (7.5, E, 5, 13)),
    _cp(PIPE, w=38),
    _turn(-152, 25, -2, RIGHT),
    _go(18, 0, PIPE), _jump(3.4, 16, 31, 6, lie=PIPE), _go(44, 0, PIPE),
])
DOC["surface"] = "ice"          # so the medals are cut for it; the paint and the slip are the scenery's
