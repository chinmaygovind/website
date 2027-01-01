"""A salt mine: into the mountain, across the cavern three times, and out of a hole in
the far cliff. `special_saltmine-daily.js` finds the cavern by its gates: the mouth is
just before the first and the hole is at the gap after the last."""

from tracks.open_dailies import E, _cp, _doc, _go, _jump, _mark, _pal, _turn

HALL = (24, E, 24, E)           # the floor of a room
ROOM = (46, E, 34, E)           # and of the big one: there is a way round both sides of a pillar
TUNNEL = (14, E, 14, E)
SIDE = (17, 8, 17, 8)           # outdoors: a gully, with the hillside either side
DIKE = (5.5, E, 5.5, E)
HAUL = (8.5, E, 8.5, E)

DOC = _doc("saltmine-daily", "Salt Mine Daily", _pal(
    (0xdcebf2, 0x8fc0e8, 0x2b70c0), (0xfff2dc, 1.6, 1.0), (0xe6f0fa, 0xd8cfc0, 1.2),
    0xd6e6f0, 620, 2400, (3.5, 0.55, 0xfff6e0),
    below={"kind": "void", "deck": 14.0}), "railway", [
    _go(24, -1, SIDE), _turn(88, 34, -3, (11, E, 17, 8)), _turn(-88, 32, -2, (17, 8, 11, E)),
    _go(14, 0, TUNNEL),
    _cp(TUNNEL),
    # Down the ramp in the dark, and the roof goes away.
    _go(38, -11, TUNNEL), _go(12, 0, ROOM),
    # Round the pillars, one side and then the other.
    _turn(-70, 25, 0, ROOM), _turn(140, 25, 0, ROOM), _turn(-140, 25, 0, ROOM), _cp(ROOM, pre=3, post=3), _turn(70, 25, 0, ROOM),
    _mark(HALL, pre=14),
    # Off the bench, over the brine, to the lower floor.
    _go(12, 0, HALL), _jump(3, 14, 29, 8, lie=HALL), _go(40, 0, HALL),
    _turn(92, 24, 0, (11, E, 24, E)), _go(22, 0, (11, E, 24, E)), _turn(92, 24, 0, (11, E, 24, E)),
    _mark(HALL),
    # The dike between two brine pools.
    _turn(44, 38, 0, DIKE, 13), _turn(-88, 32, 0, DIKE, 13), _turn(46, 36, 0, DIKE, 13),
    _mark(HALL),
    # Up the haul road, round the last room.
    _turn(-96, 25, 4, (10, E, 7, E), 16), _go(28, 4, HAUL, 16), _turn(-88, 22, 3, (10, E, 7.5, E), 18),
    _mark(HAUL),
    _turn(-46, 32, 2, HAUL), _turn(92, 28, 2, HAUL), _turn(-46, 32, 1, HAUL),
    _cp(HALL),
    # Daylight, and nothing under it.
    _go(84, 0, HALL), _jump(3.5, 16, 36, 14, lie=TUNNEL), _go(44, -2, SIDE),
    _turn(74, 32, -3, SIDE), _go(16, 0, SIDE),
], difficulty=5)
