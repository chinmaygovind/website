"""What has to be true of any ribbon, whoever authored it.

Four questions, all of them derived from the station list rather than from what
the author thought they were doing - so a track cannot pass by declaring itself
fine, and a *new* track gets every one of them for free.

Every one exists because of a bug that made a track quietly unfinishable rather
than obviously broken, which is the only kind worth a check: `self_proximity`
because a turtle makes it easy to lay road back over road and a ground probe has
no good answer for which surface you are on; `pole_side` because the grid used to
alternate sides and put half of all pole positions on the outside of turn one;
`gate_ceiling` because a flat 5-unit window let a car fly over a checkpoint it
had driven through; `crossings` because the piers under a raised road have to
know what is above them.
"""

import bisect
import math

from tracks.builder import STATION
from tuning import GRAVITY, MAX_SPEED

# A road surface may not come within this of another part of the track unless it
# is a deliberate crossing, in which case it must clear it by CROSS_CLEAR.
CROSS_CLEAR = 5.0

# How much of the road's heading has to have gone one way before that counts as
# the first corner - see `pole_side`. Small enough to catch a gentle opening
# sweep, large enough that a station's worth of noise is not a corner.
FIRST_TURN_DEG = 25.0

# Bounds on the checkpoint window's roof - see `gate_ceiling`. The margin is
# what keeps the window clear of a road passing overhead: a car on the upper
# level sits at the crossing clearance above the gate, so the roof stays that
# far below it.
GATE_CEIL_MAX = 30.0
GATE_CEIL_MIN = 5.0
GATE_CEIL_MARGIN = 4.0

# What a corner has to be to be a corner.
#
# These were assertions in `tests/test_tracks.py` and nowhere else, which was
# fine while every track was a file somebody wrote on purpose. The track maker
# changes that: a document arrives from an editor - or from somebody's AI - and
# the rules have to be sayable to the person who caused them rather than only to
# a test runner. Same numbers, one home.
MIN_RADIUS = 12.0          # under this nothing can drive the corner at all
MIN_LOOP_RADIUS = 18.0     # under this only gravity holds the car over the top
RADII_DISTINCT = 4         # how many different radii a real circuit uses
RADII_SPREAD = 1.8         # widest over tightest: below this every corner is
                           # the same corner, which is the complaint that
                           # started the rewrite - the grid version could only
                           # make one shape, a 90 on a four-unit radius.
MIN_CHECKPOINTS = 2

# Shortcuts - see `shortcuts`. Speeds are the game's: `MAX_SPEED` on the road and
# the hard velocity clamp (`MAX_SPEED * 1.7`) through the air, since a car
# leaving a ramp can be carrying a boost.
CUT_ROAD_SPEED = MAX_SPEED
CUT_AIR_SPEED = MAX_SPEED * 1.7
CUT_GRAVITY = GRAVITY
CUT_LAUNCH = 10.0          # extra fall height a car thrown up off a ramp gets
CUT_LANDING = 1.0          # seconds a landing costs before the car is quick again
CUT_GRASS = 2.0            # grass is about half road speed
CUT_LEVEL = 6.0            # a chord within this height is driven, not flown
CUT_MIN_ROAD = 60.0        # less road than this is a corner's own apex
CUT_MIN_GAIN = 30.0        # road units saved before a shortcut counts


def self_proximity(track, clearance=None):
    """Places the road runs too close to another part of itself.

    A turtle makes it easy to lay a track back over its own path. Two road
    surfaces a couple of units apart is not a crossing, it is a car trap: the
    ground probe has no good answer for which one you are on. This is the one
    check that replaces every per-shape rule the grid version needed, and it
    catches the failure for corners, hills, gaps and loops alike.

    A genuine over/under crossing is fine and shows up here as a pair with a
    large vertical gap, which is why the test is "close in plan AND close in
    height".
    """
    line = track["line"]
    n = len(line)
    if clearance is None:
        clearance = CROSS_CLEAR
    # Stations closer than this *along the road* are neighbours, not a crossing.
    #
    # Measured as real distance rather than as a count of stations, because
    # station spacing is not uniform any more: `Builder.wall` lays them as fine
    # as `MAX_TWIST` needs, which on a tight wall is under two units apart. A
    # fixed count of nine then spans thirteen units of road instead of thirty,
    # and the check reads a wall's own next corner-and-a-bit as a car trap - six
    # of them on the first track that had any. With uniform spacing this is the
    # same window it always was.
    near = 30.0
    run = [0.0] * n
    for i in range(1, n):
        run[i] = run[i - 1] + math.dist(line[i]["p"], line[i - 1]["p"])
    total = run[-1]
    # On a closed circuit the ribbon is a ring, so the last station is the first
    # station's neighbour however far apart their indices are. Measuring the gap
    # linearly would read the join as the worst car trap on the track and, via
    # `crossings`, collapse `gate_ceiling` to its floor - which would make the
    # checkpoints unreachable on the one track that closes.
    closed = track.get("closed")
    bad = []
    for i in range(n):
        a = line[i]
        if a.get("air"):
            continue
        j = i + 1
        while j < n and run[j] - run[i] < near:
            j += 1
        for j in range(j, n):
            if closed and total - (run[j] - run[i]) < near:
                break
            b = line[j]
            if b.get("air"):
                continue
            dx = a["p"][0] - b["p"][0]
            dz = a["p"][2] - b["p"][2]
            plan = math.hypot(dx, dz)
            reach = a["hw"] + b["hw"]
            # The second half: a deck wider than `near` is not close to itself.
            if plan > reach or run[j] - run[i] < 1.25 * reach:
                continue
            dy = abs(a["p"][1] - b["p"][1])
            if dy < clearance:
                bad.append({"i": i, "j": j, "plan": round(plan, 2),
                            "dy": round(dy, 2)})
    return bad


def pole_side(track):
    """Which side of the road the inside of the first corner is on.

    ``-1`` is the left-hand side, ``+1`` the right - the same sign the starting
    grid places cars with, so pole always lines up on the inside of the corner
    it is about to reach. That used to be nobody's decision: the grid simply
    alternated sides every race, which meant half the time the car that earned
    pole started on the outside of turn one and lost the place it had qualified
    for.

    Nothing here has to understand corners. Every station already carries
    ``curv``, signed the way ``arc`` is (positive turns right) and left at zero
    by hills, crests and loops - a loop is pitch, not yaw - so this is just
    "integrate the road's heading from the start line until it has committed to
    a direction". A track that never commits gets the left, arbitrarily and
    harmlessly.
    """
    line = track["line"]
    start = next((g for g in track["gates"] if g["kind"] == "start"), None)
    i0 = start["si"] if start else 0
    limit = math.radians(FIRST_TURN_DEG)
    total = 0.0
    # `curv` is per unit of road, so it is integrated against the real gap to the
    # previous station rather than against `STATION`. They are the same number
    # everywhere except inside a `wall`, which lays its stations as fine as the
    # twist needs - and counting those as a full station each would read its
    # first corner as several times the angle it actually turns.
    for k in range(i0 + 1, len(line)):
        total += line[k].get("curv", 0.0) * math.dist(line[k]["p"],
                                                      line[k - 1]["p"])
        if abs(total) >= limit:
            break
    return 1 if total > 0 else -1


def gate_ceiling(track):
    """How far above a checkpoint's centre still counts as passing through it.

    A gate is credited on a plane crossing inside a window, and the window's
    roof used to be a flat 5 units on every track. That is lower than the car
    gets: land a jump slightly long, or come out of a tow over a crest, and you
    fly straight over a checkpoint without being credited for it - which loses
    a lap you actually drove.

    It cannot simply be raised, because the roof is what stops a car on a
    bridge triggering the gate on the road underneath it. So it is per track,
    and it is derived from the one number that decides the answer: the closest
    any part of this track passes over any other part of itself. Tracks that
    never cross themselves - which is most of them, including the one made of
    jumps - get the full ceiling; Spiral Ascent, whose helix stacks 10 units
    above itself, gets a low one and keeps it honest.
    """
    line = track["line"]
    clears = [abs(line[i]["p"][1] - line[j]["p"][1]) for i, j in crossings(track)]
    # `crossings` skips airborne stations, so it misses road that passes over a
    # gate's mouth without being a pier crossing (Costco's travelator, 19 over
    # a checkpoint). Measure what is directly over each gate as well.
    for g in track.get("gates", []):
        for st in line:
            q = st["p"]
            ahead = sum((q[k] - g["p"][k]) * g["f"][k] for k in range(3))
            side = (q[0] - g["p"][0]) * g["r"][0] + (q[2] - g["p"][2]) * g["r"][2]
            up = q[1] - g["p"][1]
            if abs(ahead) < 20 and abs(side) < g["hw"] + 2.5 + st["hw"] and up > CROSS_CLEAR:
                clears.append(up)
    if not clears:
        return GATE_CEIL_MAX
    return round(max(GATE_CEIL_MIN, min(GATE_CEIL_MAX,
                                        min(clears) - GATE_CEIL_MARGIN)), 2)


def crossings(track):
    """Station pairs that legitimately pass over each other, for the piers."""
    line = track["line"]
    n = len(line)
    skip = int(30.0 / STATION) + 1
    closed = track.get("closed")
    out = []
    for i in range(n):
        a = line[i]
        if a.get("air"):
            continue
        for j in range(i + skip, n):
            # See `self_proximity`: on a ring the two ends are neighbours.
            if closed and n - (j - i) < skip:
                break
            b = line[j]
            if b.get("air"):
                continue
            if math.hypot(a["p"][0] - b["p"][0], a["p"][2] - b["p"][2]) > a["hw"] + b["hw"]:
                continue
            if abs(a["p"][1] - b["p"][1]) >= CROSS_CLEAR:
                out.append((i, j))
    return out



def _can_leave(line, i):
    """Can a car get off the road here? Not over a barrier on both edges -
    unless the road is a wall of death (its low edge is open), a kicker, or runs
    out into a gap, which is how Playground's record laps leave the Climb."""
    a = line[i]
    if not (a.get("wl") and a.get("wr")):
        return True
    if a.get("wrad") or a.get("kick"):
        return True
    return any(e.get("air") for e in line[i + 1:i + 8])


def _walled_towards(a, b):
    """Is there a barrier on the edge of `a` that faces `b`? `wl` is on the
    -lat edge and `wr` on the +lat edge (`edge(a, -1)` in trackmesh.js)."""
    side = ((b["p"][0] - a["p"][0]) * a["lat"][0]
            + (b["p"][2] - a["p"][2]) * a["lat"][2])
    return bool(a.get("wr") if side > 0 else a.get("wl"))


def shortcuts(track, min_gain=CUT_MIN_GAIN):
    """Road a car can leave and rejoin further on, with no checkpoint between.

    A lap is credited for passing every checkpoint in order and for nothing
    else, so any way from station `i` to a later station `j` that skips road
    and no gate is a legal lap. There are two ways to make that trip:

      * **across the ground**, at road level, on a track that has any. It pays
        when the road skipped is over `CUT_GRASS` times the chord, and a
        barrier on the edge facing the other stretch stops it. This is the
        screen `tools/cut_check.py` runs over the pool, without the collider.
      * **through the air**, off a higher piece of road onto a lower one. The
        car falls `dy` (plus `CUT_LAUNCH` for being thrown up off a ramp) at the
        air speed limit, so it reaches anything within `CUT_AIR_SPEED * t` in
        plan. This is how every top Playground time skips the Climb: off the top
        at y 194 onto the road 367 units further on, 243 units away in plan.

    Returns `[{"i", "j", "kind", "gain"}]`, worst first. Deliberately
    generous - it is a screen for a generator that can throw a candidate away,
    not a verdict on a hand-made track.
    """
    line = track["line"]
    n = len(line)
    along = [0.0] * n
    for k in range(1, n):
        along[k] = along[k - 1] + math.dist(line[k]["p"], line[k - 1]["p"])
    gates = sorted(g["si"] for g in track.get("gates") or ()
                   if g.get("kind") != "start")
    grounded = track.get("ground") is not None
    out = []
    for i in range(n):
        a = line[i]
        if a.get("air") or not _can_leave(line, i):
            continue
        g = bisect.bisect_right(gates, i)
        stop = gates[g] if g < len(gates) else n
        ax, ay, az = a["p"]
        for j in range(i + 1, stop):
            road = along[j] - along[i]
            if road < CUT_MIN_ROAD:
                continue
            b = line[j]
            if b.get("air"):
                continue
            bx, by, bz = b["p"]
            plan = math.hypot(ax - bx, az - bz)
            dy = ay - by
            if dy > CUT_LEVEL:
                t = math.sqrt(2.0 * (dy + CUT_LAUNCH) / CUT_GRAVITY)
                if plan > CUT_AIR_SPEED * t + a["hw"] + b["hw"]:
                    continue
                gain = road - CUT_ROAD_SPEED * (t + CUT_LANDING)
                kind = "drop"
            elif grounded and abs(dy) <= CUT_LEVEL:
                if _walled_towards(a, b) or _walled_towards(b, a):
                    continue
                gain = road - CUT_GRASS * plan
                kind = "grass"
            else:
                continue
            if gain >= min_gain:
                out.append({"i": i, "j": j, "kind": kind, "gain": round(gain, 1)})
    out.sort(key=lambda c: -c["gain"])
    return out
