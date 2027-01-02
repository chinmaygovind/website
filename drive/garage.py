"""What a car can look like, and who has earned which parts of that.

One module owns the whole vocabulary - the palette, every slot, and every gate
together with the sentence shown for it - because the text on a locked item and
the check that enforces it must not be able to drift apart. A locked row saying
"a gold on every track" over a rule that actually wants three is worse than no
text at all.

Three rules run through everything here:

**A car with no garage row must render exactly as it does today.** Every default
below is today's value, and `trim`, `rim` and `glass` default to ``None`` meaning
"whatever the renderer already did" rather than to a colour that happens to
match. That is what stops this being a silent restyle of everybody's car, and
`test_garage.py` pins it.

**Nothing here may touch the simulation.** Not ride height, not the collision
radius, not the wheel radius, not a gram of mass. A cosmetic that changed how the
car drives would make every time on the leaderboard mean something different
depending on what its driver was wearing, and the boards would quietly stop being
comparable. Everything in this file is paint, geometry that is bolted on, and
nothing else.

**A gate is checked where the livery is read, not where it is written.**
`resolve` is called on every path that sends a livery anywhere, so an item you
have not earned cannot be worn by POSTing it - see `validate` vs `resolve`.
"""

import hashlib
import json
import random
import re
from datetime import date, datetime
from zoneinfo import ZoneInfo

import tracks as tracks_mod

# ---------------------------------------------------------------------------
# Colour
# ---------------------------------------------------------------------------
# **HASH_COLORS is frozen at eight, and that is load-bearing.**
#
# `color_for` is `HASH_COLORS[sha1(name) % len(HASH_COLORS)]`, so the *length* of
# the list it indexes is part of the answer. Hashing over the full palette below
# would have changed the modulus from 8 to 18 and with it the default colour of
# every account that already exists - and, because a ghost is drawn in its
# owner's colour, the colour of every lap ever recorded. Nobody chose those
# colours but they have been theirs for months, and a deploy is not allowed to
# repaint them.
#
# So the hash keeps its own eight for ever. Whatever is offered beside them is
# choosable and nothing else. `test_the_hashed_colours_never_move` pins the list
# and a couple of known name -> colour answers.
HASH_COLORS = [
    "#e8453c",   # red
    "#3d8bfd",   # blue
    "#f2c94c",   # yellow
    "#27ae60",   # green
    "#bb6bd9",   # purple
    "#f2994a",   # orange
    "#56ccf2",   # cyan
    "#f178b6",   # pink
]

# Every body colour you are *offered*: the eight above, plus two. It was eighteen
# for a while and eighteen swatches is two rows, which reads as a paint chart
# rather than as a choice - see `RETIRED` for what happened to the other eight.
#
# **This list is checked rather than eyeballed** (`test_garage.py`, over `BODY_OK`):
# every pair is at least DELTA_E_MIN apart in CIELAB so no two cars are confusable
# mid-pack, every entry is at least BACKDROP_MIN from tarmac, kerb, grass, a bright
# sky, a dark sky and snow so no car can hide against the world, and every L* sits
# inside a band so nothing is near-black or near-white. That check does real work:
# it threw out a handsome forest green at 14.3 from grass, a sand at 10.8 from a
# bright sky, and a gold 13.8 from the yellow already here.
PALETTE = HASH_COLORS + [
    "#17bfa8",   # teal
    "#8195b0",   # slate
]

# **Offered yesterday and still worn today.** The palette was eighteen and is ten,
# because eighteen swatches is two rows and reads as a paint chart rather than as a
# choice. These eight are the ones that came out - and `validate` still *accepts*
# them, which is the whole point of their being here: dropping a colour from the
# offered list is a change to the garage, and dropping it from the accepted list
# would repaint the car of anybody wearing one, which is the single thing this file
# is least allowed to do. They are simply no longer suggested.
#
# The visibility rules apply to these exactly as they do to the ten, because a car
# in one is still a car on the road - `test_garage.py` checks `BODY_OK` and not
# `PALETTE`.
RETIRED = [
    "#9fd63c",   # lime
    "#7b6cf6",   # violet
    "#b3a4f7",   # lavender
    "#ff8f7a",   # salmon
    "#c65f2e",   # rust
    "#8f9e3d",   # olive
    "#967440",   # bronze
    "#b24d5c",   # rose
]

# Every body colour that may be *worn*, as against offered.
BODY_OK = frozenset(PALETTE) | frozenset(RETIRED)

GUEST_COLOR = HASH_COLORS[0]

# The colour the record is drawn in on the medals card, and so the colour the
# record's own badges are. Needed up here by the badge swatch list; `RECORD_GREEN`
# below is the name the rest of the project uses and is checked against
# `render.js`'s copy by `test_garage.py`.
RECORD_GREEN_HEX = "#55e08a"

# What the *detail* slots offer, which is not what the body offers.
#
# **The body's list is held to rules that these are not, and must not be.** Every
# bar below this comment exists so that no two cars are confusable and no car can
# hide against the world - which is a rule about the thing you see from thirty
# metres, and the trim, the rim, the glass and a stripe are not that thing. White
# is the case that makes it obvious: a white *car* vanishes against a kerb and
# against snow, and a white *stripe* is the most ordinary stripe there is. There
# was no white, black or grey anywhere in the garage, so a white stripe could not
# be had at all, and the glass tint could be pink.
#
# **A shortcut and not a rule.** `validate` still takes any hex in these slots
# (`FREE_HEX`), so these lists say what is worth offering rather than what is
# allowed - and the picker is right there for everything else.
#
# **Ten at most each, so every slot is one row.** They started at twenty-four - six
# neutrals in front of the whole body palette - which is two rows and reads as a
# paint chart. Ten is about as many as can be scanned without counting.
NEUTRALS = ["#ffffff", "#9aa3af", "#101216"]
BRIGHTS = ["#e8453c", "#3d8bfd", "#f2c94c", "#27ae60", "#bb6bd9", "#f2994a",
           "#56ccf2"]

SWATCHES = {
    # Trim and a stripe are contrast against the body: three neutrals - white,
    # grey, near-black - and seven colours across the wheel.
    "trim":   NEUTRALS + BRIGHTS,
    "stripe": NEUTRALS + BRIGHTS,
    # Metals, because that is what a wheel is, then four paint colours because a
    # painted rim is a thing people do. `#c9ced6` is the default and is second only
    # because white sorts before silver.
    "rim":    ["#ffffff", "#c9ced6", "#8d939c", "#101216", "#d9b45a", "#b5793f",
               "#e8453c", "#3d8bfd", "#f2c94c", "#27ae60"],
    # **Replaced rather than extended**, and it is the only one. Glass is dark and
    # neutral or it is not glass, so offering the body colours here was offering
    # eighteen wrong answers - the tint could be pink. Six darks from limo black up
    # to a light smoke, plus the two the real world actually uses: a green-blue and
    # a blue-grey. `#2b3240` is render.js's own default.
    "glass":  ["#101216", "#20242c", "#2b3240", "#1e2c33", "#26333f",
               "#3c4656", "#586475", "#7d8898"],
    # The roof is a second body colour, so it is offered the paints the car comes
    # in - a two-tone is two of those - plus white and black, which are the two
    # roofs real cars come with and which the body may not be. The eight hashed
    # ones rather than all ten, to keep it to a single row.
    "roof":   ["#ffffff", "#101216"] + list(HASH_COLORS),
    # A badge is a mark rather than a panel, so it wants the things a mark is: the
    # three it already uses by default, then metal, then contrast.
    "badge_color": [RECORD_GREEN_HEX, "#e8c34a", "#c98b4b", "#ffffff", "#101216",
                    "#c9ced6", "#e8453c", "#3d8bfd", "#f2c94c", "#56ccf2"],
}

# The bars the palette is held to, here rather than in the test so the intent
# lives with the data it constrains. **The body's only** - see `SWATCHES`.
DELTA_E_MIN = 22.0        # between any two body colours
BACKDROP_MIN = 24.0       # between a body colour and anything it is seen against
L_MIN, L_MAX = 45.0, 86.0

# What a car is seen against, sampled from the road colours in trackmesh.js and
# the extremes of the sky pool. Not exhaustive and not meant to be - it is the
# handful that a car actually disappears into.
BACKDROPS = {
    "tarmac": "#3f4450", "kerb": "#e6e6e6", "grass": "#4a7c3f",
    "bright sky": "#f0c9a0", "dark sky": "#241a3a", "snow": "#e8eef5",
}

# The colour the record is already drawn in on the medals card, and therefore the
# only colour the record's own badge can be. Green there because a record "is not
# a medal and cannot be won"; green here for the same reason.
RECORD_GREEN = RECORD_GREEN_HEX


def color_for(username):
    """The car colour that belongs to a person before they have chosen one.

    Hashed rather than handed out by seat, so somebody is one colour in a lobby,
    alone on a time trial, and as the ghost of a lap they set months ago - which
    is the whole reason it exists: a ghost has to be somebody's, and nothing
    stores whose colour it was.

    sha1 rather than `hash()`, which is salted per process and would give the
    same person a different colour after every restart. Over `HASH_COLORS` and
    never over `PALETTE` - see the note up there.
    """
    if not username:
        return GUEST_COLOR
    h = hashlib.sha1(username.lower().encode("utf-8")).hexdigest()
    return HASH_COLORS[int(h[:8], 16) % len(HASH_COLORS)]


# ---------------------------------------------------------------------------
# The slots
# ---------------------------------------------------------------------------
# `None` means "whatever the renderer does when nobody has said" and is not the
# same as a colour that happens to look the same: it is what makes an account
# with no row indistinguishable from one from before the garage existed.
# Two, and they are the two that mean something on a car made of flat-shaded
# boxes: paint that scatters and paint that reflects. Metallic and pearl were here
# and are gone - they were distinguishable from each other only after being tuned
# against each other, and three ways of saying "shiny" is two too many. A stored
# `metallic` or `pearl` therefore fails `validate` and falls back to matte, which is
# what every unknown value here has always done.
FINISHES = ("matte", "gloss", "rusted", "chrome", "glow", "radiant")
BOT_FINISHES = ("matte", "gloss")
LIVERIES = ("none", "centre", "twin", "band", "hoop", "halves", "fade",
            "pinstripe")
RIM_STYLES = ("stock", "spoke5", "spoke6", "mesh", "dish", "forged")
# A case of them rather than one. Each is a shape drawn on the bonnet in its own
# colour (`render.js`), and each is gated on something the database already
# records - which is the constraint that picked this set: `DriveStats` has wins,
# podiums, races, elo and distance, all written today, and `create_all` makes
# tables and not columns, so a badge wanting a new counter would need a migration
# by hand on the live box.
# The body. `classic` is the box car every account had before there was a
# choice, and so the default: an account with no row still drives it, and so
# does every ghost and replay recorded before this. Purely drawn - the physics
# car is the same box under every one of them (`render.js`, `CAR_BODIES`).
MODELS = ("classic", "kart", "van", "pickup", "beetle", "gt", "sixties", "bubble", "rally",
          "muscle", "monster", "proto", "bigrig", "f1")
BADGES = ("none", "laurel", "checkers", "chevrons", "crown", "podium",
          "sunburst", "ribbon", "shield", "newyear", "hundred")
# Decorations, one at a time: strings of Christmas lights (`lightString` in
# render.js) or sparklers. Each is earned on one day and kept for good, and `off`
# is how they are taken down. See `XMAS_DAY`.
LIGHTS = ("off", "white", "color", "golden", "sparklers")
# What the car leaves in the air behind it.
TRAILS = ("none", "confetti")
# What stands on the roof (`roofHat` in render.js). Both are Daily #100's prizes.
HATS = ("none", "party", "imperial")

DEFAULTS = {
    "body": None,          # None -> color_for(username)
    # The spoiler, its stays and the darkened detail. Was called the trim and did
    # double duty: it painted these *and* the roof, whenever the `two_tone` toggle
    # was on. The roof is its own slot now, so this is only ever the wing.
    "trim": None,          # None -> body darkened, which is what render.js does
    # The cabin. `two_tone` was a boolean that put the roof in the trim colour, and
    # a colour picker says that and more, so the toggle is gone - picking a roof
    # colour *is* two-tone. A car wearing the old toggle goes back to a
    # body-coloured roof, which is the one repaint in this change and was asked for.
    "roof": None,          # None -> the body colour, i.e. no two-tone
    "rim": None,           # None -> the tyre colour, i.e. no rim at all
    "glass": None,         # None -> render.js's own #2b3240
    "stripe": None,        # None -> trim; only read when `livery` is not "none"
    # None -> the badge's own colour (`BADGE_COLOR` in render.js): green for the
    # three about records, gold for the sunburst, bronze for the podium. So the
    # meaning survives for anybody who does not go looking, and a gold laurel is
    # available to anybody who does.
    "badge_color": None,
    "finish": "matte",
    "livery": "none",
    "rim_style": "stock",
    "badge": "none",
    "model": "classic",
    "lights": "off",
    "trail": "none",
    "hat": "none",
}

FREE_HEX = ("trim", "roof", "rim", "glass", "stripe", "badge_color")
_HEX = re.compile(r"^#[0-9a-fA-F]{6}$")


def _hex_or_none(v):
    if not isinstance(v, str):
        return None
    v = v.strip().lower()
    return v if _HEX.match(v) else None


def validate(raw):
    """A livery with everything unrecognised thrown away.

    **Never raises.** A key this version has not heard of is a client from after
    the next deploy, or somebody poking the endpoint; either way the answer is to
    ignore it rather than to 500. A slot with a bad value falls back to its
    default, so a malformed body colour is today's car and not a black one.

    This does *not* check gates - that is `resolve`, and the split is deliberate:
    what somebody asked for is worth storing even if they cannot wear it yet, so
    that earning the item later puts it on without them having to ask twice.
    """
    raw = raw if isinstance(raw, dict) else {}
    out = dict(DEFAULTS)
    for k in FREE_HEX:
        h = _hex_or_none(raw.get(k))
        if h:
            out[k] = h
    body = _hex_or_none(raw.get("body"))
    # `BODY_OK` and not `PALETTE`: a colour that is no longer offered is still worn
    # by whoever chose it while it was. See `RETIRED`.
    if body in BODY_OK:
        out["body"] = body
    if raw.get("finish") in FINISHES:
        out["finish"] = raw["finish"]
    if raw.get("livery") in LIVERIES:
        out["livery"] = raw["livery"]
    if raw.get("rim_style") in RIM_STYLES:
        out["rim_style"] = raw["rim_style"]
    if raw.get("badge") in BADGES:
        out["badge"] = raw["badge"]
    if raw.get("model") in MODELS:
        out["model"] = raw["model"]
    if raw.get("lights") in LIGHTS:
        out["lights"] = raw["lights"]
    if raw.get("trail") in TRAILS:
        out["trail"] = raw["trail"]
    if raw.get("hat") in HATS:
        out["hat"] = raw["hat"]
    return out


# ---------------------------------------------------------------------------
# Gates
# ---------------------------------------------------------------------------
# Each entry is the slot it lives in, the value that is locked, and the sentence
# shown on the locked row. The sentence sits beside the predicate on purpose:
# they are one fact, and a UI that renders its own wording is a UI that will one
# day promise something the server refuses.
#
# Most are counters that only ever go up. Two are **records held right now**,
# which can be taken off you - so those are earned once and kept (`KEPT`), from
# either a live check or an already-recorded earn. That is also why they need no
# backfill: every current record holder qualifies the first time the garage looks
# at them, and the earn is written down then.
#
# `sunburst` deliberately shares `pinstripe`'s condition. Two items may want the
# same achievement, and a gold on every track is the thing the sunburst was asked
# for; giving it a different bar to keep the list tidy would be tidiness deciding
# what the game rewards.
GATES = {
    # `text` is what the *locked* chip says: the thing still to do. `done` is what
    # the *worn* chip says, and it is a separate string rather than the same one
    # bent into shape, because half of these are instructions ("Finish every
    # track") and half are noun phrases ("A gold on any 3 tracks") - anything that
    # reads them into one sentence gets half of them wrong. "Unlocked for finish
    # every track" is that failure.
    "pinstripe": {"slot": "livery",    "value": "pinstripe",
                  "text": "A gold on every track",
                  "done": "a gold on every track"},
    "forged":    {"slot": "rim_style", "value": "forged",
                  "text": "Finish every track",
                  "done": "finishing every track"},
    "laurel":    {"slot": "badge",     "value": "laurel",
                  "text": "Set a track record",
                  "done": "setting a track record"},
    "checkers":  {"slot": "badge",     "value": "checkers",
                  "text": "Finish 10 tracks",
                  "done": "finishing 10 tracks"},
    "podium":    {"slot": "badge",     "value": "podium",
                  "text": "Drive 500 km",
                  "done": "driving 500 km"},
    "chevrons":  {"slot": "badge",     "value": "chevrons",
                  "text": "A gold on any 15 tracks",
                  "done": "a gold on any 15 tracks"},
    "sunburst":  {"slot": "badge",     "value": "sunburst",
                  "text": "A gold on every track",
                  "done": "a gold on every track"},
    "ribbon":    {"slot": "badge",     "value": "ribbon",
                  "text": "Drive 100 km",
                  "done": "driving 100 km"},
    # **The one gate about the whole pool rather than about one lap.** It asked
    # for three track records at once, which is the same achievement the laurel
    # already names, three times over - so the top two badges on the list were
    # about the same thing and a driver quick on three tracks and nowhere else
    # outranked one who was second on every other one. Topping the Time Trial board
    # is the thing a crown should mean: best over the whole pool, by the board's
    # own scoring, which already counts a track you have never driven against
    # you. It is `KEPT` for the same reason the laurel is - it can be taken off
    # you tomorrow and the badge cannot.
    "crown":     {"slot": "badge",     "value": "crown",
                  "text": "Top the Time Trials leaderboard",
                  "done": "topping the Time Trials leaderboard"},
    # **This gate used to be the pearl finish.** Metallic and pearl went, and its
    # condition - three golds - is a real rung on the ladder that would otherwise
    # have earned nothing at all, so it moved to a badge rather than being deleted
    # with the finish it happened to be attached to.
    "shield":    {"slot": "badge",     "value": "shield",
                  "text": "A gold on any 3 tracks",
                  "done": "a gold on any 3 tracks"},
    # The bodies, one rung each, cheapest first. Several share a bar with a
    # badge or a rim, which is allowed for `sunburst`'s reason.
    "bubble":    {"slot": "model", "value": "bubble",
                  "text": "Finish 8 tracks", "done": "finishing 8 tracks"},
    "beetle":    {"slot": "model", "value": "beetle",
                  "text": "Drive 2,500 km", "done": "driving 2,500 km"},
    "kart":      {"slot": "model", "value": "kart",
                  "text": "Drive 100 km", "done": "driving 100 km"},
    "van":       {"slot": "model", "value": "van",
                  "text": "Finish 5 tracks", "done": "finishing 5 tracks"},
    "pickup":    {"slot": "model", "value": "pickup",
                  "text": "Drive 1,000 km", "done": "driving 1,000 km"},
    "gt":        {"slot": "model", "value": "gt",
                  "text": "A gold on any 3 tracks",
                  "done": "a gold on any 3 tracks"},
    "sixties":   {"slot": "model", "value": "sixties",
                  "text": "Drive 5,000 km", "done": "driving 5,000 km"},
    "rally":     {"slot": "model", "value": "rally",
                  "text": "Finish every track", "done": "finishing every track"},
    "muscle":    {"slot": "model", "value": "muscle",
                  "text": "A gold on any 10 tracks",
                  "done": "a gold on any 10 tracks"},
    "proto":     {"slot": "model", "value": "proto",
                  "text": "A gold on any 15 tracks",
                  "done": "a gold on any 15 tracks"},
    # The finishes past matte and gloss, and the hardest things in the garage:
    # distance nobody has driven yet, and records held. A record finish stays
    # once earned (`KEPT`), like the laurel - losing the records later does not
    # strip the paint off.
    "rusted":     {"slot": "finish", "value": "rusted",
                   "text": "Drive 20,000 km", "done": "driving 20,000 km"},
    "chrome":     {"slot": "finish", "value": "chrome",
                   "text": "Set 25 records", "done": "setting 25 records"},
    "glow":       {"slot": "finish", "value": "glow",
                   "text": "Set 50 records", "done": "setting 50 records"},
    "radiant":    {"slot": "finish", "value": "radiant",
                   "text": "Set 100 records", "done": "setting 100 records"},
    # The three long chases, by distance: nobody had driven 25,000 km when
    # these were set (the most was under 15,000).
    "monster":   {"slot": "model", "value": "monster",
                  "text": "Drive 10,000 km", "done": "driving 10,000 km"},
    "bigrig":    {"slot": "model", "value": "bigrig",
                  "text": "Drive 15,000 km", "done": "driving 15,000 km"},
    "f1":        {"slot": "model", "value": "f1",
                  "text": "Drive 25,000 km", "done": "driving 25,000 km"},
    # The Christmas 2026 daily. White is for finishing it on the day, colored
    # for the top five when the day ended and gold for the fastest - so the
    # winner has all three.
    "lights_white": {"slot": "lights", "value": "white",
                     "text": "Finish the Christmas 2026 daily on Christmas Day",
                     "done": "finishing the Christmas 2026 daily"},
    "lights_color": {"slot": "lights", "value": "color",
                     "text": "Finish top 5 on the Christmas 2026 daily",
                     "done": "a top 5 finish on the Christmas 2026 daily"},
    "lights_golden": {"slot": "lights", "value": "golden",
                      "text": "Win the Christmas 2026 daily",
                      "done": "winning the Christmas 2026 daily"},
    # The New Year 2027 daily, on the same terms.
    "ny_badge": {"slot": "badge", "value": "newyear",
                 "text": "Finish the New Year 2027 daily on New Year's Day",
                 "done": "finishing the New Year 2027 daily"},
    "ny_sparklers": {"slot": "lights", "value": "sparklers",
                     "text": "Finish top 5 on the New Year 2027 daily",
                     "done": "a top 5 finish on the New Year 2027 daily"},
    "ny_confetti": {"slot": "trail", "value": "confetti",
                    "text": "Win the New Year 2027 daily",
                    "done": "winning the New Year 2027 daily"},
    # Daily #100. The crown is for the top two, who have the hat as well.
    "d100_badge": {"slot": "badge", "value": "hundred",
                   "text": "Finish Daily #100 on its day",
                   "done": "finishing Daily #100"},
    "d100_hat": {"slot": "hat", "value": "party",
                 "text": "Finish top 5 on Daily #100",
                 "done": "a top 5 finish on Daily #100"},
    "d100_crown": {"slot": "hat", "value": "imperial",
                   "text": "Finish top 2 on Daily #100",
                   "done": "a top 2 finish on Daily #100"},
}

# The gates whose condition can stop being true, and which are therefore written
# down the first moment it is. Named here rather than in `app.py`, which used to
# carry the literal `{"laurel"}` - the vocabulary belongs with the vocabulary, and
# adding a second losable gate should not mean remembering a set in another file.
KEPT = frozenset({"laurel", "crown", "chrome", "glow", "radiant"})

# The bars for the counter gates. Out here because they are the numbers most
# likely to want moving after somebody has actually played, and hunting them
# through the predicates is how a threshold ends up disagreeing with its own text.
ACE_ELO = 1250            # `DriveStats.elo_tier`'s own boundary for "Ace"
PODIUMS_NEEDED = 10
RIBBON_METRES = 100_000   # a lap is roughly 0.9-2.8 km, so this is ~50-100 runs
KART_KM, PICKUP_KM, BEETLE_KM, SIXTIES_KM = 100, 1000, 2500, 5000
BUBBLE_TRACKS = 8
VAN_TRACKS, MUSCLE_GOLDS, PROTO_GOLDS = 5, 10, 15
MONSTER_KM, BIGRIG_KM, F1_KM = 10000, 15000, 25000
RUSTED_KM, CHROME_RECORDS, GLOW_RECORDS, RADIANT_RECORDS = 20000, 25, 50, 100
CHECKERS_TRACKS, PODIUM_KM = 10, 500


def _or_already(met, have, need):
    """`(have, need)`, or full marks for somebody who met the gate's old
    multiplayer condition. Nobody plays multiplayer, so those gates moved to solo
    counters (Nov 2026) - and a badge somebody already earned stays earned."""
    return (need, need) if met else (min(have, need), need)


def _golds(user):
    st = getattr(user, "drive", None)
    return (getattr(st, "golds", 0) or 0) + (getattr(st, "authors", 0) or 0)


def _stat(user, name, missing=0):
    """One counter off the stats row, or `missing` when there is no row.

    `getattr` twice rather than a join, so this works against the stub user
    `test_garage.py` hands `payload` - and so an account that has never finished
    anything reads as zero rather than as an exception.
    """
    st = getattr(user, "drive", None)
    v = getattr(st, name, None)
    return missing if v is None else v


# `DriveStats.elo`'s own default, repeated rather than imported because this
# module is deliberately free of `models` at import time. A fresh account is 1000
# and not 0, so defaulting to 0 would put "(0/1250)" on the chip for somebody who
# has simply never raced - a number that is wrong rather than just unflattering.
START_ELO = 1000


def _elo(user):
    return _stat(user, "elo", START_ELO)


def _tracks_finished(user):
    """How many tracks in the current pool this account has a time on.

    Scoped to the pool rather than to every row, so a time on a retired track
    cannot quietly count toward finishing the ones that exist.
    """
    from models import DriveTime
    pool = {t["slug"] for t in tracks_mod.TRACKS}
    rows = DriveTime.query.filter_by(user_id=user.id).all()
    return len({r.track for r in rows if r.track in pool})


def record_rows():
    """The record on every track: ``(slug, ms, user_id, set_at, User)``, by slug.

    One query, not one per track. The earliest of two equal laps holds the
    record, so the first row seen for a track is the one that is kept. `User` is
    None where the account is gone, and comes with its profile, because every
    page that prints a holder prints their display name.
    """
    from models import db, DriveTime, User
    from sqlalchemy import and_, func
    from sqlalchemy.orm import joinedload
    best = (db.session.query(DriveTime.track.label("track"),
                             func.min(DriveTime.time_ms).label("ms"))
            .group_by(DriveTime.track).subquery())
    rows = (db.session.query(DriveTime.track, DriveTime.time_ms, DriveTime.user_id,
                             DriveTime.updated_at, User)
            .join(best, and_(DriveTime.track == best.c.track,
                             DriveTime.time_ms == best.c.ms))
            .outerjoin(User, User.id == DriveTime.user_id)
            .options(joinedload(User.profile))
            .order_by(DriveTime.track, DriveTime.updated_at, DriveTime.id).all())
    out, seen = [], set()
    for row in rows:
        if row[0] not in seen:
            seen.add(row[0])
            out.append(tuple(row))
    return out


def records_held():
    """**How many** records each account holds, as ``{user_id: count}``.

    A dict rather than a set, which reads the same for the one question anybody
    asks of it: `user.id in records_held()` is "do they hold one", exactly as it
    was. The counts are what the Records page shows beside a name.

    Computed **once for everybody** rather than once per person, because the
    obvious shape - "does this user hold a record" - is thirteen queries, and a
    room broadcasting its roster would ask it eight times for a hundred queries
    to draw eight cars. The answer is the same table whoever is asking.

    Same rule the Records page draws (`_records` in app.py): the lowest
    `time_ms` on a track, earliest on a tie, since whoever got there first holds
    it.
    """
    out = {}
    for slug, _, user_id, _, _ in record_rows():
        if slug in tracks_mod.BY_SLUG and user_id:
            out[user_id] = out.get(user_id, 0) + 1
    return out


def time_trial_board():
    """Every driver's Time Trial Score: their placing on each track, added up.

    Golf scoring, so **low is good** and a clean sweep of the pool scores one
    per track. Firsts everywhere but two tracks, and thirds on those, scores
    four over the sweep.

    Three rules make that sum well defined:

    - **A tie shares a place**, which is the answer `_my_rank_map` in app.py
      already gives for one track: a placing is the number of strictly faster
      laps plus one.
    - **A track you have never driven scores one worse than last on it** - the
      place you would take by turning up and being slowest. Adding up only the
      tracks somebody *has* driven would make driving fewer of them the way to a
      better score, which is the opposite of what a board is for: one lonely
      first place would beat a full sweep. A track *nobody* has driven is worth
      1 to everybody by the same rule, which cannot reorder anyone. The
      `driven` count is what keeps a big score from being a mystery.
    - **It is worked out on the way to the screen and stored nowhere.** A
      personal best does not only change *your* score, it demotes everybody you
      overtook, so a number kept per driver would have to rewrite most of the
      board on every lap and would be wrong for as long as one write path was
      missed. Derived from `drive_times` on each render it cannot go stale, and
      the whole pool is one query.

    Only laps driven alone against the clock are in `drive_times` at all (see
    `countsForTheBoard` in game.js), so nothing set in a room reaches this
    board either.

    **It lives here rather than in app.py because the crown is gated on it.** A
    gate has to ask the same question the board answers or the badge is about
    something nobody can see; `_time_trial_board` is now this plus the ordinals
    the page prints. `best` is an int here for the same reason - a placing is a
    number until something decides to say it out loud.
    """
    from models import db, DriveTime, User
    from sqlalchemy.orm import joinedload

    slugs = [t["slug"] for t in tracks_mod.TRACKS]
    pool = set(slugs)

    # One query for the lot. The join is what drops bots and any row whose
    # account is gone - the same two things the ratings board filters out.
    rows = (db.session.query(DriveTime.track, DriveTime.time_ms, User)
            .join(User, User.id == DriveTime.user_id)
            .options(joinedload(User.profile))    # the tie-break reads every name
            .filter(User.is_bot.isnot(True)).all())

    by_track = {}
    for track, ms, user in rows:
        if track in pool:      # a retired track's times are not places in the pool
            by_track.setdefault(track, []).append((ms, user))

    field = {}                 # slug -> how many drivers have a time there
    places = {}                # user id -> {slug: placing}
    who = {}                   # user id -> User
    for slug, entries in by_track.items():
        field[slug] = len(entries)
        place = {}
        for i, ms in enumerate(sorted(e[0] for e in entries)):
            place.setdefault(ms, i + 1)   # first index wins, so equal times tie
        for ms, user in entries:
            who[user.id] = user
            places.setdefault(user.id, {})[slug] = place[ms]

    board = [{"user": who[uid],
              "score": sum(mine.get(s, field.get(s, 0) + 1) for s in slugs),
              "driven": len(mine),
              "of": len(slugs),
              "best": min(mine.values())}
             for uid, mine in places.items()]

    # The score is the order. Everything after it in the key only decides who
    # comes first *inside* a tie, which the shared position below then hides.
    board.sort(key=lambda r: (r["score"], -r["driven"], r["user"].display.lower()))
    for i, r in enumerate(board):
        r["pos"] = (board[i - 1]["pos"] if i and r["score"] == board[i - 1]["score"]
                    else i + 1)
    return board


def time_trial_leaders():
    """The user ids sitting at the top of the Time Trial board.

    A **set**, because the board shares a position on an equal score and two
    people tied for first are both first - anything that broke that tie here
    would be handing the badge out on `display.lower()`, which is not an
    achievement.

    Empty when nobody has driven anything, so a fresh database gates the crown
    rather than granting it to a board of nobody.
    """
    return {r["user"].id for r in time_trial_board() if r["pos"] == 1}


# The days the decorations were raced for. Read off `drive_daily_times`,
# which nothing can write to once its day is over, so these gates need no
# `KEPT`: the answer is frozen by the table it comes from.
XMAS_DAY = date(2026, 12, 25)
NEW_YEAR_DAY = date(2027, 1, 1)
HUNDRED_DAY = date(2027, 1, 4)                # Daily #100
_DAILY_TZ = ZoneInfo("America/New_York")      # `app.DAILY_TZ`


def _today():
    return datetime.now(_DAILY_TZ).date()


# How far down the day's board the second prize goes.
PRIZE_TOP = 5


def daily_prizes(user, day, best=1):
    """`(finished, top five, top `best`)` for this account on `day`'s daily.

    `best` is 1 for a prize only the winner gets. The last two are false until the day is over: whoever leads at noon has not
    won it. A place is one more than the number of faster people, so a tie
    shares it - and two people tied for fifth both get the prize.
    """
    from models import db, DriveDailyTime, User
    if _today() < day:
        return False, False, False
    mine = db.session.get(DriveDailyTime, (day, user.id))
    if mine is None or getattr(user, "is_bot", False):
        return False, False, False
    if _today() == day:
        return True, False, False
    faster = (DriveDailyTime.query
              .join(User, User.id == DriveDailyTime.user_id)
              .filter(DriveDailyTime.day == day,
                      DriveDailyTime.time_ms < mine.time_ms,
                      User.is_bot.isnot(True)).count())
    return True, faster < PRIZE_TOP, faster < best


def _counts(user, holders, leaders):
    """Every gate's (have, need), which is the one place either is worked out.

    `earned` and `progress` are both this, read two ways - "is have >= need" and
    "what are the two numbers". They used to be separate lists of predicates, and
    that is a shape where a threshold and the count shown beside it can disagree
    while both look right.
    """
    n = len(tracks_mod.TRACKS)
    golds = _golds(user)
    finished = _tracks_finished(user)
    km = int(_stat(user, "distance", 0.0) // 1000)
    # Records ever set, not just the ones still held: the tracks this account
    # has held the record on (`record_tracks`), floored by what it holds now
    # in case a record predates the column.
    held = holders.get(user.id, 0) if isinstance(holders, dict) else 0
    ever = _stat(user, "record_tracks", "[]")
    try:
        ever = len(json.loads(ever)) if isinstance(ever, str) else 0
    except Exception:
        ever = 0
    records = max(ever, held)
    lit, top, won = daily_prizes(user, XMAS_DAY)
    ny_lit, ny_top, ny_won = daily_prizes(user, NEW_YEAR_DAY)
    d100_in, d100_top, d100_best = daily_prizes(user, HUNDRED_DAY, best=2)
    return {
        "shield":    (min(golds, 3), 3),
        "pinstripe": (min(golds, n), n),
        "forged":    (finished, n),
        # A thing you have or have not done, so 0 or 1 out of 1 - "0/1 records"
        # would be a worse sentence than the text already on the chip, and the
        # garage only shows a count when `need` is more than one.
        "laurel":    (1 if user.id in holders else 0, 1),
        # These three asked for multiplayer results and were all but unreachable;
        # they are solo now, and an old earn still counts (`_or_already`).
        "checkers":  _or_already(_stat(user, "wins") >= 1, finished, CHECKERS_TRACKS),
        "podium":    _or_already(_stat(user, "podiums") >= PODIUMS_NEEDED, km, PODIUM_KM),
        "chevrons":  _or_already(_elo(user) >= ACE_ELO, golds, PROTO_GOLDS),
        "sunburst":  (min(golds, n), n),
        # In kilometres. Metres would put "(43102/100000)" on the chip, which is a
        # number nobody reads.
        "ribbon":    (min(int(_stat(user, "distance", 0.0) // 1000),
                          RIBBON_METRES // 1000), RIBBON_METRES // 1000),
        # First on the Time Trial board, which is 0 or 1 out of 1 for the same
        # reason the laurel is: it is a thing you are or are not, and "0/1
        # leaderboards" is a worse sentence than the text already on the chip.
        # Deliberately not "how far off the top you are" - the board's scores are
        # placings added up, so a bar from 47 to 12 would be measuring a distance
        # that has nothing to do with how much driving is left in it.
        "crown":     (1 if user.id in leaders else 0, 1),
        "bubble":    (min(finished, BUBBLE_TRACKS), BUBBLE_TRACKS),
        "beetle":    (min(km, BEETLE_KM), BEETLE_KM),
        "kart":      (min(km, KART_KM), KART_KM),
        "van":       (min(finished, VAN_TRACKS), VAN_TRACKS),
        "pickup":    (min(km, PICKUP_KM), PICKUP_KM),
        "gt":        (min(golds, 3), 3),
        "sixties":   (min(km, SIXTIES_KM), SIXTIES_KM),
        "rally":     (finished, n),
        "muscle":    (min(golds, MUSCLE_GOLDS), MUSCLE_GOLDS),
        "proto":     (min(golds, PROTO_GOLDS), PROTO_GOLDS),
        "monster":   (min(km, MONSTER_KM), MONSTER_KM),
        "bigrig":    (min(km, BIGRIG_KM), BIGRIG_KM),
        "f1":        (min(km, F1_KM), F1_KM),
        "rusted":     (min(km, RUSTED_KM), RUSTED_KM),
        "chrome":     (min(records, CHROME_RECORDS), CHROME_RECORDS),
        "glow":       (min(records, GLOW_RECORDS), GLOW_RECORDS),
        "radiant":    (min(records, RADIANT_RECORDS), RADIANT_RECORDS),
        "lights_white": (int(lit), 1),
        "lights_color": (int(top), 1),
        "lights_golden": (int(won), 1),
        "ny_badge": (int(ny_lit), 1),
        "ny_sparklers": (int(ny_top), 1),
        "ny_confetti": (int(ny_won), 1),
        "d100_badge": (int(d100_in), 1),
        "d100_hat": (int(d100_top), 1),
        "d100_crown": (int(d100_best), 1),
    }


def earned(user, already=(), holders=None, leaders=None):
    """Which gated ids this account has, as a set.

    `already` is whatever has been written down before, and it matters for the
    `KEPT` gates and only those: the rest are recomputed from counters that cannot
    go down, so storing them would be a second copy of a fact the database holds.

    `holders` and `leaders` are `records_held()` and `time_trial_leaders()` when
    the caller is asking about more than one person and has worked them out once -
    a room's roster is eight people and one board.
    """
    if user is None:
        return set()
    if holders is None:
        holders = records_held()
    if leaders is None:
        leaders = time_trial_leaders()
    counts = _counts(user, holders, leaders)
    got = {gid for gid, (have, need) in counts.items() if have >= need}
    # A record can be taken off you and the badge for it cannot, so an earn that
    # was written down outranks a condition that has since stopped being true.
    return got | (set(already or ()) & KEPT)


def progress(user, holders=None, leaders=None):
    """How far along each gate this account is, as ``{gid: (have, need)}``.

    Only for the line the garage shows: "Pinstripe needs a gold on every track
    (9/12)". The gate's *text* is still the authority on what it wants - this is
    the count behind it, and both come out of `_counts`, so they cannot describe
    different rules.
    """
    if user is None:
        return {}
    return _counts(user,
                   records_held() if holders is None else holders,
                   time_trial_leaders() if leaders is None else leaders)


def resolve(livery, username, got):
    """The livery to actually draw: their choices, minus anything unearned.

    Called on **every** path that sends a livery to anybody - the play page, the
    roster, a ghost, a stored replay - which is what makes the gates real. A
    client can POST `finish: pearl` all day; it is stored, and it is replaced
    here until the golds arrive.
    """
    out = dict(validate(livery))
    for gid, g in GATES.items():
        if gid not in got and out.get(g["slot"]) == g["value"]:
            out[g["slot"]] = DEFAULTS[g["slot"]]
    if out["body"] is None:
        out["body"] = color_for(username)
    return out


def payload(user, livery, got, prog=None):
    """Everything the garage screen needs, in one object.

    Sent with the page as well as from `/api/garage`, so the car on screen is
    right on the first paint rather than after a request - the same reason
    `_track_payload` is embedded in the play page.

    `prog` is optional, and that is not laziness: this function is also called
    against a user object with no database behind it, and `progress` runs two
    queries. Made unconditional it would turn every caller into one that needs a
    session. A gate with no progress simply has no numbers on it.
    """
    prog = prog or {}
    return {
        "livery": resolve(livery, user.username if user else None, got),
        "palette": list(PALETTE),
        # What each detail slot offers, which is a different question from what
        # the body offers - see `SWATCHES`. Sent as its own key rather than
        # folded into `palette` because `palette` *is* the body's list, and the
        # rules it is checked against are the body's rules.
        "swatches": {k: list(v) for k, v in SWATCHES.items()},
        "finishes": list(FINISHES),
        "liveries": list(LIVERIES),
        "rim_styles": list(RIM_STYLES),
        "badges": list(BADGES),
        "models": list(MODELS),
        "lights": list(LIGHTS),
        "trails": list(TRAILS),
        "hats": list(HATS),
        "defaults": dict(DEFAULTS),
        "record_green": RECORD_GREEN,
        # Every gate, whether it is open, the words for it, and how far along it
        # you are. Shown greyed with this text when it is shut, so the thing to
        # chase is visible - and the words come from here rather than from the
        # template, so they cannot say something the server will not honour.
        "gates": [dict(GATES[g], id=g, got=(g in got),
                       have=prog.get(g, (0, 0))[0], need=prog.get(g, (0, 0))[1])
                  for g in GATES],
    }


def dumps(livery):
    """Storage form. Only the keys that differ from the defaults.

    So a row is small, and so that a default which changes later moves the cars
    of everybody who never touched that slot - which is what a default is for.
    """
    v = validate(livery)
    return json.dumps({k: x for k, x in v.items() if DEFAULTS.get(k) != x},
                      separators=(",", ":"))


def loads(blob):
    try:
        return validate(json.loads(blob) if blob else {})
    except (ValueError, TypeError):
        return dict(DEFAULTS)


# ---------------------------------------------------------------------------
# Bot paint
# ---------------------------------------------------------------------------
# **A bot's car is not held to the body palette's rules**, because the palette
# exists so that *people* are told apart, and a bot has nobody to confuse with
# anybody. So the bots get the whole wheel plus white, grey and black - which
# the body palette may never offer - and every one of them wears a pattern out
# of the garage. Hashed off the name over `HASH_COLORS` they came out of the
# same eight a person does, which is how a grid of bots ended up looking like
# the lobby it was sitting in.
BOT_BODIES = [
    "#e8453c",   # red
    "#a8182e",   # crimson
    "#ff7a45",   # orange
    "#f2c94c",   # yellow
    "#c3dc3a",   # lime
    "#2fb344",   # green
    "#0f7b5f",   # emerald
    "#17bfa8",   # teal
    "#3bc9db",   # cyan
    "#3d8bfd",   # blue
    "#2340a8",   # navy
    "#7b6cf6",   # violet
    "#bb6bd9",   # purple
    "#e64fb0",   # magenta
    "#f178b6",   # pink
    "#8b5a2b",   # brown
    "#c9a96e",   # tan
    "#f4f4f2",   # white
    "#9aa1ab",   # silver
    "#555b66",   # gunmetal
    "#16171b",   # black
]
# Closer than this to a car already in the room and a bot is repainted.
BOT_CLASH_DE = 20.0
# Patterns a bot may wear: everything but "none", and not the pinstripe, which
# is a gate and means somebody earned it.
BOT_PATTERNS = tuple(v for v in LIVERIES
                     if v != "none" and v != GATES["pinstripe"]["value"])
BOT_RIMS = tuple(v for v in RIM_STYLES if v != GATES["forged"]["value"])
# Bodies a bot may drive: everything but the top two rungs, so a prototype or a
# Formula car on the grid still means a person earned it. The mid-tier bodies
# are gated too, and bots get them anyway - a grid of box cars beside players
# in vans and F1s looked like a different game.
BOT_MODELS = tuple(m for m in MODELS if m not in ("monster", "proto", "bigrig", "f1"))


def lab(hex_):
    """CIELAB (D65) of a ``#rrggbb`` colour.

    Parameters
    ----------
    hex_ : str

    Returns
    -------
    tuple of float
        ``(L, a, b)``.
    """
    r, g, b = (int(hex_[i:i + 2], 16) / 255.0 for i in (1, 3, 5))

    def lin(c):
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    r, g, b = lin(r), lin(g), lin(b)
    x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047
    y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883

    def f(t):
        return t ** (1 / 3) if t > 0.008856 else (7.787 * t + 16 / 116)

    fx, fy, fz = f(x), f(y), f(z)
    return (116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz))


def delta_e(a, b):
    """CIE76 distance between two ``#rrggbb`` colours.

    Parameters
    ----------
    a, b : str

    Returns
    -------
    float
    """
    return sum((x - y) ** 2 for x, y in zip(lab(a), lab(b))) ** 0.5


def _nearest(hex_, others):
    return min((delta_e(hex_, o) for o in others), default=999.0)


def pick_bot_body(avoid, rng=random):
    """A body colour for a bot that stands apart from the cars around it.

    Parameters
    ----------
    avoid : iterable of str
        Colours already in the room - people first, other bots too.
    rng : random.Random, optional

    Returns
    -------
    str
        One of `BOT_BODIES`: a random one of those at least `BOT_CLASH_DE` from
        everything in `avoid`, or the furthest there is if none are.
    """
    avoid = [a for a in avoid if isinstance(a, str) and _HEX.match(a)]
    clear = [c for c in BOT_BODIES if _nearest(c, avoid) >= BOT_CLASH_DE]
    if clear:
        return rng.choice(clear)
    return max(BOT_BODIES, key=lambda c: _nearest(c, avoid))


def bot_livery(seed, body):
    """The whole car a bot drives: `body` plus a pattern, stripe, rims and roof.

    Parameters
    ----------
    seed : str
        The bot seat's session key, so a bot keeps its look for as long as it
        is in the room.
    body : str
        The body colour, from `pick_bot_body`.

    Returns
    -------
    dict
        A livery in the shape `resolve` returns. Not passed through `validate`,
        which would throw away every body colour outside `BODY_OK`.
    """
    rng = random.Random(seed)
    out = dict(DEFAULTS)
    out["body"] = body
    out["livery"] = rng.choice(BOT_PATTERNS)
    # A stripe you can see: white, grey, black and the brights, but only the
    # ones that are far enough from the paint underneath.
    stripes = [c for c in NEUTRALS + BRIGHTS if delta_e(c, body) >= 35.0]
    out["stripe"] = rng.choice(stripes or NEUTRALS)
    out["finish"] = rng.choice(BOT_FINISHES)
    out["rim_style"] = rng.choice(BOT_RIMS)
    out["rim"] = rng.choice(SWATCHES["rim"])
    if rng.random() < 0.35:
        roofs = [c for c in SWATCHES["roof"] if delta_e(c, body) >= 25.0]
        out["roof"] = rng.choice(roofs) if roofs else None
    # Drawn last so every earlier draw, and so every bot's paint, is unchanged.
    out["model"] = rng.choice(BOT_MODELS)
    return out


# The unlock pop-up's words: what kind of thing it is and what it is called.
# The names are the garage's (`TITLE` in garage.js); a test keeps the two equal.
UNLOCK_KIND = {"model": "New car", "badge": "New badge", "livery": "New livery",
               "rim_style": "New rims", "finish": "New finish",
               "lights": "New decoration", "trail": "New trail",
               "hat": "New hat"}
UNLOCK_NAME = {
    "pinstripe": "Pinstripe", "forged": "Split 5", "laurel": "Laurel",
    "checkers": "Checkers", "podium": "Podium", "chevrons": "Chevrons",
    "sunburst": "Sunburst", "ribbon": "Ribbon", "crown": "Crown", "shield": "Shield",
    "kart": "Kart", "van": "Van", "pickup": "Pickup", "beetle": "Beetle", "gt": "GT",
    "sixties": "60s Racer", "bubble": "Bubble", "rally": "Rally", "muscle": "Muscle",
    "monster": "Monster Truck", "proto": "Prototype", "bigrig": "Big Rig", "f1": "Formula",
    "rusted": "Rusted", "chrome": "Chrome", "glow": "Glow", "radiant": "Radiant",
    "lights_white": "White lights", "lights_color": "Colored lights",
    "lights_golden": "Gold lights",
    "ny_badge": "2027", "ny_sparklers": "Sparklers",
    "ny_confetti": "Confetti",
    "d100_badge": "100", "d100_hat": "Party hat", "d100_crown": "Imperial crown",
}


def unlocks(got, seen):
    """What to announce, and what counts as seen afterwards.

    `seen` None is a player never checked before: everything they have is taken
    as already known, **except the cars**, which were all new together - so the
    first look after they shipped tells a long-time player which ones they had
    already earned rather than leaving them to find out.
    """
    if seen is None:
        seen = {g for g in got if GATES[g]["slot"] != "model"}
    new = sorted(got - seen, key=list(GATES).index)
    out = [{"id": g, "slot": GATES[g]["slot"], "value": GATES[g]["value"],
            "kind": UNLOCK_KIND.get(GATES[g]["slot"], "Unlocked"),
            "name": UNLOCK_NAME.get(g, g), "done": GATES[g]["done"]} for g in new]
    return out, seen | got
