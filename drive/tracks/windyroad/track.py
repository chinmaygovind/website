"""Windy Windy Road

Adopted from a community track by Subtocjandgrgames, reworked: regraded, widened,
laid flush in its ground.
"""

slug = 'windyroad'
name = 'Windy Windy Road'
author = 'Subtocjandgrgames'
difficulty = 4
# Derived from the ribbon when this was adopted, not cut from a board.
# Re-cut with tools/set_medals.py once it has one worth cutting from.
medals = (48.4, 52.1, 56.3)
ground = -1.2
surface = 'ice'
taper = True
order = 376
width = 13


def build(b):
    """Windy Windy Road"""
    b.width(20)
    b.rail('')
    b.start(run=40)
    b.pipe(depth=0)
    b.boost(14)
    b.boost(14)
    b.jump(7.2, 42, kick=12, land=58)
    b.width(16)
    b.arc(-69, 16)
    b.hump(1.3, 36)
    b.cp()
    b.gap(18, drop=4)
    b.boost(14)
    b.boost(14)
    b.width(26)
    b.straight(61, rise=6.542, ease=(0, 0.2145))
    b.rail('r')
    b.arc(-128, 40, rise=19.168, ease=(0.2145, 0.2145))
    b.width(20)
    b.rail('')
    b.straight(40, rise=4.29, ease=(0.2145, 0))
    b.width(18)
    b.cp()
    b.width(15)
    b.arc(126, 16, rise=2.888, ease=(0, 0.1642))
    b.width(22)
    b.straight(67, rise=10.998, ease=(0.1642, 0.1642))
    b.arc(180, 40, rise=10.314, ease=(0.1642, 0))
    b.width(16)
    b.cp()
    b.width(14)
    b.straight(40)
    b.width(16)
    b.arc(60, 40)
    b.straight(16, rise=1.692, ease=(0, 0.2115))
    b.arc(-34, 30, rise=3.766, ease=(0.2115, 0.2115))
    b.arc(68, 30, rise=7.532, ease=(0.2115, 0.2115))
    b.arc(-34, 30, rise=3.766, ease=(0.2115, 0.2115))
    b.straight(14, rise=2.962, ease=(0.2115, 0.2115))
    b.width(26)
    b.arc(52, 80, rise=15.359, ease=(0.2115, 0.2115))
    b.width(22)
    b.arc(36, 44, rise=2.924, ease=(0.2115, 0))
    b.width(20)
    b.cp()
    b.straight(40, rise=5)
    b.width(18)
    b.jump(2.4, 22, drop=6, kick=9, land=34)
    b.width(16)
    b.straight(10)
    b.boost(14)
    b.pipe(depth=2.6, floor=0.5)
    b.width(14)
    b.straight(30, rise=-2.424, ease=(0, -0.1616))
    b.arc(-60, 40, rise=-6.769, ease=(-0.1616, -0.1616))
    b.arc(-48, 60, rise=-8.122, ease=(-0.1616, -0.1616))
    b.arc(-30, 26, rise=-2.2, ease=(-0.1616, -0.1616))
    b.arc(-60, 40, rise=-6.769, ease=(-0.1616, -0.1616))
    b.straight(46, rise=-3.717, ease=(-0.1616, 0))
    b.pipe(depth=0)
    b.width(18)
    b.straight(30)
    b.cp(pre=20, post=20)
    b.width(22)
    b.arc(72, 24)
    b.straight(10)
    b.width(24)
    b.arc(48, 46)
    b.width(20)
    b.cp()
    b.width(22)
    b.straight(30, rise=-2.391, ease=(0, -0.1594))
    b.arc(-72, 28, rise=-5.608, ease=(-0.1594, -0.1594))
    b.arc(72, 30, rise=-6.008, ease=(-0.1594, -0.1594))
    b.width(28)
    b.arc(-95, 46, rise=-12.156, ease=(-0.1594, -0.1594))
    b.arc(-85, 24, rise=-2.837, ease=(-0.1594, 0))
    b.width(20)
    b.cp(pre=20, post=20)
    b.hump(1.2, 40)
    b.straight(24)
    b.arc(15, 40)
    b.boost(14)
    b.boost(14)
    b.boost(14)
    b.jump(2.6, 54, kick=7, land=37)
    b.finish()
