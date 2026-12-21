"""Rally 1

Adopted from a community track by Subtocjandgrgames, reworked: regraded, widened,
laid flush in its ground.
"""

from ..builder import FREE

slug = 'rally1'
name = 'Rally 1'
author = 'Subtocjandgrgames'
difficulty = 3
# Derived from the ribbon when this was adopted, not cut from a board.
# Re-cut with tools/set_medals.py once it has one worth cutting from.
medals = (44.9, 48.4, 52.3)
ground = -1.2
closed = True
taper = True
order = 355
width = 11

# Placements, drawn by `placeAll` in trackmesh - the same interpreter
# a community track goes through, so nothing here had to be rewritten.
placed = [
    {
        "at": 0.1247,
        "h": 3,
        "len": 6,
        "o": "shed",
        "off": 63,
        "side": -1,
        "w": 4
    },
    {
        "at": 0.0,
        "h": 2.6,
        "o": "boards",
        "off": 14,
        "side": -1,
        "to": 0.0286
    },
    {
        "at": 0.1076,
        "high": 5,
        "o": "tyres",
        "off": 25,
        "side": -1,
        "wide": 6
    },
    {
        "at": 0.0,
        "bays": 8,
        "h": 6,
        "o": "pits",
        "off": 26,
        "side": -1
    }
]


def build(b):
    """Rally 1"""
    b.width(16)
    b.rail('')
    b.start(run=40)
    b.pipe(depth=0)
    b.arc(-69, 40, rise=5)
    b.cp(pre=14, post=14)
    b.arc(-117, 14)
    b.straight(8)
    b.hump(2, 34)
    b.straight(8)
    b.cp(pre=14, post=14)
    b.straight(6)
    b.arc(110, 14)
    b.jump(2.6, 20, drop=5, kick=11, land=44)
    b.gap(18, drop=3)
    b.straight(12)
    b.hump(-7, 100)
    b.cp(pre=19, post=20)
    b.crest(-2, 20)
    b.arc(-60, 50.5, rise=-5)
    b.hump(2.6, 44)
    b.width(21)
    b.straight(40)
    b.width(16)
    b.cp()
    b.jump(2.4, 20, drop=5, land=34)
    b.crest(-2.6, 20)
    b.width(21)
    b.straight(41)
    b.width(16)
    b.arc(77, 55)
    b.hump(-2, 62)
    b.cp()
    b.arc(-150, 36)
    b.boost(14)
    b.width(21)
    b.straight(80)
    b.arc(-61, 60)
    b.straight(70, rise=1.374, ease=(0, 0.0393))
    b.arc(38, 70, rise=1.822, ease=(0.0393, 0.0393))
    b.arc(-38, 70, rise=1.822, ease=(0.0393, 0.0393))
    b.straight(50, rise=0.981, ease=(0.0393, 0))
    b.width(16)
    b.jump(2.4, 22, drop=3, kick=9, land=36)
    b.cp()
    b.arc(-55, 30)
    b.straight(34)
    b.arc(55, 30)
    b.straight(26, rise=0.851, ease=(0, 0.0654))
    b.width(21)
    b.arc(-28, 110, rise=3.518, ease=(0.0654, 0.0654))
    b.arc(28, 110, rise=3.518, ease=(0.0654, 0.0654))
    b.width(16)
    b.straight(FREE(40), rise=1.113, ease=(0.0654, 0))
    b.hump(2.2, 40)
    b.cp()
    b.arc(-90, 34, rise=FREE(5.6))
    b.boost(14)
    b.width(21)
    b.straight(FREE(172))
    b.finish_at_start()
