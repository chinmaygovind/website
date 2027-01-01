"""A freighter broken in two on a desert beach: round the tide pools, up the dune
drifted against her stern, along her listing deck, down through the torn hold and
off the bow. `special_shipwreck-daily.js` builds her round this line, so what is
between the two `SHIP` marks is a straight ship whatever the lap does inside it.
"""

from tracks.open_dailies import E, FIN, _cp, _doc, _go, _hump, _jump, _mark, _pal, _sea, _turn

OPEN = (30, E, 30, E)


def _ship(**m):
    return m, "slab"


SHIP = [
    _ship(t="straight", len=40, rise=0, w=15),                  # under the bridge
    # Round one hatch and then the other, with the deck falling away to one side.
    _ship(t="arc", deg=26, rad=34, rise=0, w=12), _ship(t="arc", deg=-63, rad=34, rise=0, w=12),
    _ship(t="arc", deg=63, rad=34, rise=0, w=12), _ship(t="arc", deg=-26, rad=34, rise=0, w=12),
    _ship(t="straight", len=14, rise=0, w=15), _ship(t="crest", rise=1, len=8, w=15),
    _ship(t="gap", len=20, drop=10, w=15),                      # where she broke
    _ship(t="straight", len=32, rise=0, w=16),
    _ship(t="cp", pre=8, post=12, w=16), _ship(t="straight", len=12, rise=0, w=16),
    _ship(t="straight", len=40, rise=10, w=15),                 # up the fallen deck
    _ship(t="straight", len=10, rise=0, w=15), _ship(t="crest", rise=3.5, len=16, w=15),
    _ship(t="gap", len=38, drop=17, w=15),
]

DOC = _doc("shipwreck-daily", "Shipwreck Daily", _pal(
    (0xcfdbe0, 0xa3c0d2, 0x4d84ac), (0xfff0d4, 1.75, 1.0), (0xe2eaee, 0xc2a67c, 1.15),
    0xc9d6da, 300, 1250, (2.5, 0.5, 0xfff4dc),
    **_sea(6.0, 0x2f7f84, 0x86c2b0, 0xa9c4ca, 0x5f93ac, chop=0.35, foam=0.5)), "harbor", [
    _go(34, -9, (13, 12, 15, E)), _turn(30, 50, 0, (16, 12, 18, E)),
    _cp((20, E, 20, E)),
    # Tide pools, and either side of each of them will do.
    _turn(-52, 30, 0, OPEN), _turn(84, 28, 0, OPEN), _turn(-78, 29, 0, OPEN), _turn(14, 40, 0, (18, E, 18, E)),
    _mark(),
    _go(12), _jump(2.6, 13, 26, 2.6), _go(18),
    _turn(-30, 40, 0, FIN, 14), _turn(40, 38, 0, FIN, 14),
    _mark(),
    _turn(108, 21, 0, (12, E, 12, E)), _go(14), _turn(66, 27, 0, (9, 14, 12, E)),
    _cp(),
    _go(50, 16, (10, E, 10, E)),
    *SHIP,
    _go(46, -3.5, (13, E, 13, E)),
    _mark(),
    _turn(-170, 27, 0, (12, E, 7, 15)),
    _mark(w=32, pre=24),
    _hump(2.4, 26), _turn(34, 40, 0, FIN, 14), _turn(-52, 34, 0, FIN, 14),
    _mark(),
    _go(16), _jump(3.2, 15, 32, 3.2), _go(34), _turn(52, 30, 0, (9, 13, 11, E)),
])
