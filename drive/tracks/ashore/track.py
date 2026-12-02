"""Ashore

A clifftop coast road, up the inside of the lighthouse and off the top into the sea.
"""

from tracks.builder import FREE

slug = "ashore"
name = "Ashore"
difficulty = 4
order = 380
width = 11.0
closed = True
scenery = True
exposed = True

# The sea's surface and the seabed, as world Y. The road is authored against
# both: the coast road runs along clifftops TOP above the water, and everything
# after the dive is laid on the seabed, which is this track's ground plate. The
# land itself is a height field in `scenery.js`, derived from the road.
SEA = 0.0
TOP = 20.0
BED = -16.0
ground = BED - 1.2
origin = (0.0, TOP, 0.0, 0.0)

# The lighthouse: the spiral's radius, how far round it goes, and how far it
# climbs. 450 degrees plus the two -45 door turns is exactly one full turn, so
# the top door faces the same way you drove in - out to sea, away from the land.
TOWER_R = 16.0
TOWER_TURN = 450.0
TOWER_RISE = 30.0


def build(b):
    b.start(run=30)
    # East along the clifftops, the sea down on the right.
    b.arc(-40, 80).straight(50, rise=-4.0)
    b.cp()
    # Over an inlet where the cliff road has fallen into the sea.
    b.straight(10)
    b.jump(rise=2.5, gap=26, drop=3.0)
    b.straight(24)
    b.arc(40, 50).straight(30)
    # Right, out along the point toward the lighthouse.
    b.arc(90, 36)
    b.straight(40, rise=-3.0)
    b.cp()
    b.straight(14)
    # One lane wide inside the tower, which is what keeps the tower slim.
    b.width(9.0)
    b.arc(-45, 24)
    b.pipe(0.0)
    b.arc(TOWER_TURN, TOWER_R, rise=TOWER_RISE, bank=4)
    b.flat()
    b.arc(-45, 24)
    b.width(11.0)
    # Out of the top door on a timber ramp over the cliff, and into the sea.
    # The whole ramp boosts, kicker included. The kicker steepens in three
    # steps rather than one crease, so the car is not jolted onto it: same 0.4
    # grade and 4 units of rise at the lip.
    b.boost(17.5)
    b.boost(4, rise=0.4, ease=False)
    b.boost(4, rise=1.0, ease=False)
    b.boost(6.5, rise=2.6, ease=False)
    drop = TOP - 10.0 + TOWER_RISE + 4.0 - BED
    b.gap(88, drop=drop, bow=(drop + 88 * 4.0 / 10) / 3.14159)
    # The seabed: a slalom between rock stacks, the gate at the exit of the
    # turn, then through the wreck, weaving round her cargo.
    b.straight(105)
    b.arc(-40, 30).arc(45, 30).arc(-5, 60)
    b.arc(90, 46)
    b.cp()
    b.straight(14)
    # The road weaves through her hold round the cargo spilled across it:
    # straight down the middle is crates.
    b.width(8.0)
    b.skin(True)
    b.arc(40, 28).arc(-80, 28).arc(40, 28)
    b.skin(False)
    b.width(11.0)
    b.straight(14)
    # The reef: an S down a canyon between coral walls, a pad on the way out,
    # and a quick flick before the last gate.
    b.arc(55, 26).arc(-110, 30).arc(55, 26)
    b.straight(10)
    b.boost(12)
    b.straight(FREE(80))
    b.arc(35, 32).arc(-35, 32)
    b.cp(pre=30)
    # Up out of the sea onto the beach, then two hairpins cut into the cliff
    # face, and back along the clifftop to the line.
    b.arc(90, 40)
    b.straight(FREE(185), rise=21.0)
    b.straight(20)
    b.arc(180, 15)
    b.straight(70, rise=5.0)
    b.arc(-180, 15)
    b.straight(120, rise=9.0)
    b.arc(90, 40)
    b.straight(54, rise=TOP - BED - 35.0)
    b.finish_at_start()
