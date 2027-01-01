"""Hot spring terraces: shelves of white rim and blue water, stepping down a hill.

The lap's own line weaves down the first face by the ramps; `special_terraces-daily.js`
lays the whole face, 96 wide, and anybody may go straight off the edges instead.
"""

from tracks.open_dailies import E, _cp, _doc, _go, _jump, _mark, _pal, _turn

WIDE = (26, E, 26, E)
WALL = (6.5, E, 6.5, E)       # the channel wall
RIM = (6.5, E, 6.5, E)        # between pool and pool
SHELF = (10, E, 10, E)


def _weave(t, drops):
    """Down the face: a bend along each shelf, and a ramp to the next."""
    out = [_turn(t * 42, 30, 0, WIDE)]
    for k, d in enumerate(drops):
        t = -t
        out.append(_go(20, -d, WIDE))
        out.append(_turn(t * (84 if k < len(drops) - 1 else 42), 30, 0, WIDE))
    return out


DOC = _doc("terraces-daily", "Terraces Daily", _pal(
    (0xcfdff0, 0x8fb7e2, 0x4a82c4), (0xffdca4, 2.35, 0.62), (0xcfe0ff, 0xc9d8f8, 1.95),
    0xc3d6ea, 300, 1300, (0.95, 0.34, 0xfff0d0),
    below={"kind": "void", "deck": 22}), "sunrise", [
    # Out along the top, past the spring.
    _go(50, 0, (13, 6, 13, E)), _turn(90, 36, 0, (16, E, 16, E)),
    _cp(WIDE, w=26),
    *_weave(1, (6.5, 7, 7.5, 8)),
    _mark(WIDE, w=34),
    _turn(104, 26, 0, (12, E, 12, E)), _go(26, 0, SHELF), _turn(82, 24, 0, (11, E, 11, E)),
    _cp(),
    # Up the top of the old channel wall.
    _turn(-44, 40, 5, WALL, 14), _turn(62, 34, 6, WALL, 14), _turn(-50, 36, 6, WALL, 14), _turn(32, 40, 3, WALL, 14),
    _mark(),
    # Over the petrified falls.
    _turn(-92, 24, 0, (12, E, 12, E)), _go(12), _jump(3.5, 16, 34, 9), _go(42), _turn(-88, 24, 0, (12, E, 12, E)),
    _cp(),
    # Along the rims.
    _turn(66, 21, -1, RIM, 14), _turn(-118, 20, -1, RIM, 14), _turn(112, 21, -1, RIM, 14), _turn(-60, 24, -1, RIM, 14),
    _mark(),
    _go(20, 0, SHELF), _jump(2.6, 14, 32, 8), _go(40), _turn(-128, 21, 0, (12, E, 12, E)),
])
