"""Redwoods: an old forest where the fallen trunks are the way through it.

Each `lie` here is six numbers and not four: level to the left, how far the ground
then rises (or falls), over how far, and the same to the right.
The slabs are logs, in this order: over the creek, hollow, and the two halves of a
snapped one. `special_redwoods-daily.js` builds them.
"""

from tracks.open_dailies import _cp, _doc, _go, _hump, _mark, _pal, _slab, _turn

PATH = (11, 9, 9, 11, 9, 9)          # a trough between banks of duff and roots
RIM = (12, 3, 9, 12, 3, 9)
CREEK = (8, 30, 30, 15, 30, 27)
TIGHT = (8, 11, 8, 8, 11, 8)
BANK_L = (11, 13, 11, 10, 5, 8)      # higher on the left, for a corner to the right
BANK_R = (10, 5, 8, 11, 13, 11)
EDGE_L = (11, -66, 15, 11, 5, 8)     # and here the left is the lip of a ravine


def _crest(rise, run, w=16):
    return {"t": "crest", "rise": rise, "len": run, "w": w}


def _gap(length, drop, w=20):
    return {"t": "gap", "len": length, "drop": drop, "w": w}, None


DOC = _doc("redwoods-daily", "Redwoods Daily", _pal(
    (0xc3d2bb, 0xa9bfa2, 0x6f9178), (0xffedc4, 1.55, 1.1), (0xd6e6cc, 0x8a7450, 1.15),
    0xb3c4a8, 85, 520, (0.8, 0.62, 0xfff0c8),
    below={"kind": "void"}), "shroom", [
    _go(22, 0, PATH), _turn(64, 46, 0, BANK_L),
    # Through the one that was left standing.
    _go(42, 0, PATH, w=14),
    _cp(RIM),
    _turn(-48, 40, 2, BANK_R), _go(14, 0, RIM, w=16),
    # Along the top of one that fell across the creek.
    _slab(_go(116, 0, w=16)),
    _mark(RIM),
    # Round the stump, and down into the creek it fell across.
    _turn(172, 28, -8, EDGE_L), _mark(PATH), _go(22, -11, PATH),
    _turn(92, 27, -10, (8, 16, 11, 8, 20, 18)),
    _go(58, -1, CREEK), _cp(CREEK),
    _turn(74, 30, 0, (8, 20, 14, 8, 12, 14)), _go(10, 0, TIGHT),
    # Up the inside of a hollow one, and out of the end of it.
    _slab(_go(80, 15, w=14)), _slab((_crest(2.5, 12, 14), None)),
    _gap(26, 6), _go(26, 0, PATH),
    _cp(PATH),
    # In and out of the big ones.
    _turn(-100, 25, 2, (13, 7, 8, 9, 8, 8)), _turn(82, 26, 2, (9, 8, 8, 13, 7, 8)), _turn(-140, 23, 2, (13, 7, 8, 9, 8, 8)),
    _mark(RIM), _go(20, 0, RIM),
    # One that snapped when it came down.
    _slab(_go(34, 3, w=16)), _slab((_crest(2.5, 13), None)), _gap(28, 4), _slab(_go(40, 0, w=16)),
    _mark(RIM),
    _turn(146, 22, 0, (11, 13, 11, 8, 16, 7)), _mark(PATH),
    # Roots across the way.
    _hump(1.5, 17, PATH), _hump(1.5, 17, PATH),
    _turn(-58, 32, 0, BANK_R), _go(4, 0, PATH),
])
