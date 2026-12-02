# Things that go wrong in a track

**This is a running log, not a spec.** When you see something wrong in a render
or while driving, add a line. Do not try to generalise it, work out the rule, or
find the right section — one sentence in the right-ish place is the whole job.
The value is that it accumulates, not that any entry is well written.

It is short on purpose, so `/track` can read the whole thing before every render
and check the pictures against it. That is what this file is *for*: turning
"Chinmay will notice it eventually" into "the render step looks for it".

**Two ways an entry leaves the list below.** Either it turns out to be computable
and graduates into a real check — a test in `tests/`, or a function in
`tracks/checks.py` — in which case it moves up into **Caught automatically** with
the test named; or it turns out not to be a defect and gets deleted. Everything
else stays where it is and gets looked for by eye.

A graduating check has to **pass on all sixteen existing tracks on the day it
lands**. They are the definition of good here; a check they fail is a wrong check.

---

## Caught automatically

Listed so you do not waste a look on them. All of these fail in
`scripts/tests.sh drive` before you ever render.

- Road running too close to itself without clearing it (`self_proximity`).
- Every corner the same radius, or a corner tighter than 12 (`test_corner_radii_are_varied_and_drivable`).
- A hill so short it is really a kicker (`test_hills_are_eased_but_kickers_are_not`).
- A gap the car cannot clear (`test_every_gap_is_clearable`).
- Medals out of order, unreachable, or too far apart.
- A closed lap that does not close (`test_a_closed_lap_actually_closes`).
- A checkpoint creditable from a road passing above it.
- Pole starting on the outside of turn one.
- A track folder that fails to load (`test_every_track_folder_loads`).
- **The road buried in its own ground plane**
  (`test_the_road_is_never_buried_in_its_own_ground`). Graduated from the list
  below. Exempt if the palette has a `terrain` height field, which is why Spa
  can fall 63 units and stay above its ground.

## Measured against the pool

```bash
cd drive && venv/bin/python tools/pool_stats.py <slug>
```

A second net, and a different one. The checks above say *broken*; this says
*unlike the sixteen tracks that are already good*, on 26 numbers — length, corner
radii, longest straight, climb, gaps, loops, scatter density, fog distances, sky
stops, medal pace. It compares against the other fifteen, never against itself.

**It cannot tell you something is wrong**, and it flags Big Red's 223-unit drop
every time, because that is genuinely unlike everything else and is the whole
point of the track. What it is good at is the mistake with no visual signature:
a density of 3.5 where the pool runs 0 to 0.34, a `fogFar` of 60 where the pool
runs 780 to 2100, a two-stop sky where every good one has six to nine. Those are
typos and unit slips, and they look plausible in code.

Run it before the render, not after. Half of what it finds you would otherwise
find by looking at a bad picture.

## In the plan view

- **A leg that left the building.** Something ran further than it read in the
  code and the layout is now a different shape.
- **A hairpin bulging into the one beside it.** Legal by `self_proximity` and
  still wrong to look at.
- **A closing stretch half as long as it read in the code.** Straight lengths do
  not feel like their numbers until you see them against the rest.
- **A crossing that is not where you meant it to be.**
- **A U-turn you can jump across.** Monument's two legs of a hairpin ran close
  enough that a car could leave one and land on the other over the river. Close
  it with a checkpoint, distance, or a wall; `tools/cut_check.py` should see it.
- **The whole track drifting off in one direction** instead of returning near
  where it started. Fine for a point-to-point, worth noticing anyway.

## In the road views

- **Scenery at the kerb on an exposed track reads as a barrier it is not.** Citadel's
  first battlements stood at `hw + 3`, road height, uncollided - a wall you can see
  and fall through. Keep uncollided scenery well back from the edge, or collide it.
- **`below: lava` crust ignores the road.** Its plates are up to four units tall with
  no `clear()` test, so under a grate (a `skin` run) one stands in the road as a
  black block. Citadel turns it off (`crustCover: 0`) and lays its own.
- **Geometry floating in the sky.** Buildings, racking, props standing at a Y
  that has nothing to do with the ground under them. The built-in scatter cannot
  do this — it stands things at `terrain.height()` or `gy` — so when it happens
  it is almost always hand-placed geometry in a `scenery.js`.
  *Mechanical: this should graduate, `test_scenery.py` already knows where every triangle is.*
- **A corner that arrives with no warning.** No sightline into it, nothing to
  brake against.
- **A crest that hides the next braking point.**
- **A ceiling the camera is about to clip.** The chase camera rides ~4.3 above
  the car and trails ~11.6 behind, so it goes through an opening a beat after the
  car does. Cross walls square on a straight, keep openings full height, no lintel.
- **The road is not as wide as you meant.** The car is in frame deliberately —
  it is the only object with a known size.
- **A jump that is longer than it is good.** `AIR_PITCH` noses the car down at a
  constant rate for as long as the throttle is held, so a longer flight lands
  further past level, not further downrange. A shallower kicker buys drop and
  distance back more cheaply. See Big Red.

## Palette and sky

- **The sky washes the kerbs out.**
- **The glow has eaten the whole dome.** `glowStrength` with a low `glowFocus`
  smears a long way from the sun's azimuth. At 0.85/4 a midnight track rendered
  as a bright pink dusk - the mood was wrong and nothing else in the palette was
  at fault. Look at the *top* of the frame: the zenith stop should still be
  reaching the camera.
- **`hemi.ground` has repainted the world.** It is the bounce and it is the
  strongest number in any palette, so a saturated one is not a tint, it is a
  second key light: a sodium orange picked for wet asphalt turned every
  upward-facing surface on the track brown, shoulders and hillside included.
  Dim and desaturate until it reads on the car's underside and nowhere else.
- **The scatter has become a junkyard.** Density that looks reasonable in a
  number carpets the whole bounding box out to the horizon. 0.10 was far too
  much; Sandy Cove's beach is 0.035. There is no *building* in the vocabulary -
  `block` is a crate at any distance - so a city cannot be made out of scatter,
  and trying is what makes it look like a scrapyard.
- **The road and the ground are the same value, so `plan.png` is a solid blob.**
  Distinguish them by lightness rather than hue: the plan view is lit and
  shadowless, so two colours a few points apart in value are the same colour from
  above however different they look side by side. Costly on a dark track, where
  the render is the only check on layout there is.
- **The road has gone to mud.** A light's colour goes through sRGB-to-linear and
  a vertex colour does not, so a warm key light multiplies a neutral grey road
  down. Pick every base colour cooler than it looks.
- **Everything is black.** A missing required palette key reads as `undefined`,
  three.js turns it into NaN. `tracks/look.py:REQUIRED`.
- **A palette change that did nothing.** A misspelled optional key
  (`glowStrenth`) is not an error in either language. `look.py` refuses unknown
  keys now, so this should be caught — if it is not, that is a bug in the check.
- **Fog you cannot see the next corner through**, or fog so far it never reads.
  *Mechanical: comparable against the pool, see `tools/pool_stats.py`.*
- **Scatter density wrong for the place.** A beach is mostly empty sand; the
  first pass at Sandy Cove was a palm plantation.

## Closed laps

- **The seam is a kink** because the lap ended mid-corner. End on a straight.
- **The solver refused** because the ribbon was more than ~10% from closing. It
  will not stretch a straight past 15% or move a corner past 8 degrees.
- **`FREE()` silently lost.** `FREE(330) - CP` is an ordinary float by the time
  the Builder sees it. Wrap the whole expression: `FREE(330 - CP)`.

## Custom `scenery.js`

- **A station's `lat` is rounded to three places**, so a straight on a diagonal
  dots to only 0.99996 with itself. Harvest's tunnel finder used 0.99999 and
  found no straight there at all; 0.9999 still rejects a 120-radius arc.
- **The collider is missing on one path and nowhere else.** Scenery reaches the
  game three ways — inlined by the play page, fetched by the switcher, bundled
  into QuickJS for the anti-cheat. Miss one and that path builds the track
  without its collider, silently.
- **`scenery = True` and no file, or a file and no flag.**
- **A quad wound the wrong way is invisible, and nothing says so.** `solid` is
  `MeshLambertMaterial`, which is `FrontSide`: reverse the vertex order and the
  face points away, gets drawn, gets costed, and cannot be seen from anywhere
  anybody stands. A tessellated ground built this way looked *identical* to not
  having written it. Copy the winding from the engine's own equivalent - its
  ground quad goes `(x0,z0) → (x0,z1) → (x1,z1) → (x1,z0)` - or use `bright`,
  which is `DoubleSide`. Same trap that made Spa's pit building an invisible
  shed with a roof floating in the sky.
- **A `scenery.js` that throws can leave the suite green.** `test_scenery.py`
  pins the *collider* triangle count, so scenery that is mesh-only - towers,
  trees, anything you cannot hit - has an unchanged count whether it ran or died
  on line one. A missing name in the `ctx` destructure took out this track's
  entire city and 58 tests still passed. What catches it is
  `tools/validate_track.py`, whose browser step reports `uncaught:` - so run the
  validator, not just pytest, after touching a scenery file. Same shape as the
  bug that left Spa rendering no frames at all with a green suite.
- **Hand-placed geometry that does not move when the road does.** Anything with a
  literal coordinate in it is a thing that will be wrong after the next layout
  change. Derive from the ribbon where you can; Costco's shell is authored
  because deriving it would be circular, and that is the exception.

---

## Things that only bite certain tracks

- **`pal.terrain` and road over road were mutually exclusive, and a single
  crossing is handled now.** It samples one height per (x, z) cell taken from the
  *nearest* road, which is single-valued by construction - so over a helix, a
  stacked crossing or a rooftop deck it filled the whole volume solid and the
  upper road ended up buried in a mound with ground flush against both kerbs. No
  apron or blend setting reaches it. Found on Tokyo Drift, whose car-park helix
  is three storeys of exactly this.
  **`buildTerrain` now drops any station with road underneath it**, which is
  what Suzuka needed: its crossing measured 12.8 units of ground over the road
  you drive under, in the collider. The set is seeded on a real overlap of
  tarmac and then grown *along the ribbon*, and that order is the whole of it -
  growing by plan distance instead marked 568 of Spa's 906 stations and put
  ground over Spa's own tarmac in 185 places, because a circuit on a hillside
  has lower road within fifty units of most of itself. An empty seed stays
  empty, so a track that never crosses itself is untouched by construction.
  **A helix is still out of reach**: this leaves the lower road's ground and
  takes the upper road's away, which is right for a bridge and wrong for three
  storeys that all want ground. Mount Joy's lower envelope of upward cones,
  built in `scenery.js`, is still the pattern for that.
  **This is a limit of `pal.terrain`, not of height fields.** Mount Joy stacks
  switchbacks a hundred units over each other and has ground under all of them,
  because its field is built in `scenery.js` on a different rule - a lower
  envelope of upward cones, one per station, which is at most `y - drop` at
  every station and therefore *arithmetically* cannot come up through any road,
  for any layout. That is the pattern to copy for a track that wants both.
- **On a helix, `gate_ceiling` is set by the road's *width*, not its climb.**
  Two stations count as overlapping while they are within `hw + hw` in plan, so a
  wider ramp overlaps the turn below it across a wider arc - and the far end of
  that arc is where the two are furthest apart in height. A 10-unit storey at
  width 11 measured 8.2 and pinned the whole track's ceiling to its floor of 5.
  Narrowing the ramp fixes it more cheaply than climbing higher.
- **A brand-new track fails `test_every_track_has_a_usable_hot_lap` until
  somebody drives it.** `hotlap.py` takes the line off the standing record via
  `/api/ghost/<slug>?who=wr`, so it cannot be generated for a track nobody has
  driven. Set a lap locally and run `tools/hotlap.py <slug> --site
  http://localhost:5005`. Not a defect in the track - but it is why the suite is
  red on the commit that adds one.

## Add here

New entries, unsorted, until somebody files them. One line is enough.

- **A wrongly-shaped key *inside* `sky` is silent, and `glow` turns the dome
  black.** `look.py` validates the top-level palette keys only, so nothing looks
  inside `sky`. `glow` is a colour int with `glowStrength` beside it and `sun` is
  `{az, el, color, size}`; passing `{color, size, strength}` and `{at, size}`
  instead - which is what they look like they should be - makes
  `new THREE.Color({})`, which is black, and tints the whole dome black in every
  road view. The plan view looks fine, because it points down.
- **Sky `stops` are indexed with the horizon at `u = 0.5`, not at 0.** `u` is
  `y / R * 0.5 + 0.5`, so 0 is the nadir and 1 the zenith. A gradient written
  dark-to-light from 0 to 1 is upside down and nothing catches it.

- **A groundless track with no `below` block gets a distant floor plate.**
  `buildTrack` draws one across the whole bounding box at `minY - 34` so a void
  has something to look at. On a track that has its own ground it is a grey
  rectangle over most of `plan.png` and a floor in the middle distance from the
  road. `below: {kind: "void"}` draws none. Found on The Vigil, and it took
  three renders to identify because nothing about it looks like a floor.
- **`solid.box` is axis-aligned, so its *reach* along a diagonal road is not its
  thickness.** A thin wall across a corner running at 45 degrees presents its
  corner to the driver and reaches back by `hx*|ux| + hz*|uz|`, which on The
  Vigil was twelve units against the 2.6 a painting was stood off by - so the
  painting hung inside the masonry. No error, no warning, simply no painting.
- **A `CanvasTexture` that is not tagged `SRGBColorSpace` comes out washed.**
  Since three r152 an untagged texture is treated as linear and converted again
  on output. It does not show on the sponsor boards, because flat brand colours
  survive the double conversion looking merely a bit off; on a photograph it is
  the difference between a dark oil portrait and a pale grey-green one.
- **Scenery drawn one box per grid cell will blow the render tool's budget
  before it costs a single frame.** The Vigil's first vault was ~13,000 boxes
  for a few flat sheets, and its masks were queried per cell rather than stamped
  outward from the stations. What that broke was not frame rate:
  `tools/track_views.py` allows 14s a shot, and eight of ten shots quietly
  rendered **a different track** instead. Merge horizontal sheets into runs, and
  stamp masks from the stations.
- **A wall built round the road's corridor must cut its doorways from *every*
  station, not just the ones it encloses.** The Vigil's hall is the indoor road
  grown outward, so its wall stands forty units past the first indoor station -
  a dozen stations of road that are outside the indoor range. Cutting doorways
  only over that range left the west front solid, and you drove down the lane
  and hit the front of the building.
- **An unlit surface renders at exactly its palette value, so it has to be
  authored far darker than it looks.** The gills under a `bounce` cap are drawn
  `bright`; on a night track everything else is multiplied down by a dim key
  light and they are not, so a mid-grey 0x4e5654 was the brightest thing in the
  frame and read as a flying saucer over the churchyard. Same trap as Rickety
  Rails' cave roof measuring `#605c62` from 0x201d22.
- **`tools/shoot_tracks.py <slug>` can touch other tracks' files, including
  deleting one.** A run for `chapel` left four other previews modified and
  `monza.png` **deleted**, which fails `test_every_track_has_a_preview_picture_on_disk`
  a long way from anything you changed. `git status static/img` after shooting,
  and `git checkout` everything that is not the track you meant.
- **A `bounce` cap with the pool's usual `capSpot` contrast is a toadstool.**
  The surface is drawn as a disc with spots because Shroom Street is what it was
  written for. On a gothic track a pale spot on a coloured cap lands as a
  green-grey mushroom in a churchyard. Put `capSpot` two steps off `cap`, not
  ten.

- **A roll laid on a straight cannot be driven, at any length or any speed.** On
  a banked *corner* the bank is holding the car against the centripetal demand;
  on a straight there is no demand, so gravity down the tilt is opposed by
  nothing but `GRIP`, which is a damper rather than a limit - the car settles
  into a steady slide toward the low edge and leaves. Measured at 40, 64 and 96
  units for a full turn and at 30 and 50 for a quarter: all of them, every time.
  Going faster does not help, because the drift is set by *time spent tilted* and
  going slower is more of it. `Builder.wall` exists because of this; a bank that
  is not on a corner is not a thing the car can use.

- **A road that twists faster than about six degrees per station stops being
  solid.** The collider triangulates a twisted quad into two flat facets, which
  cut below the real surface by around `hw * sin(twist) / 2` - 1.3 units on a
  15-wide road twisting 20 degrees a station, against a `SNAP` of 0.12. The car
  falls into each facet, bounces off the next, and is airborne within three
  stations; and once airborne it can never recover, because `STICK_FORCE` is
  applied only while *grounded*. So the one thing that could hold it onto a wall
  is switched off by the way it came off the road. `MAX_TWIST` in `builder.py`
  is the cap, and a `wall` lays more stations rather than twisting harder.

- **A wall's roll-up ramp has its own speed limit, and it is about 80 units of
  arc.** Under that the surface rotates out from under the car before it is
  tilted far enough for `STICK_FORCE` to hold it, and it leaves the road at
  about 24 degrees of bank - well short of where any of the wall physics starts.
  Measured: 40 and 60 units fail, 80 and 100 pass, at the same bank and radius.
  It feels *clippy* rather than hard, which is the tell.

- **How much of a wall you slide down is arithmetic, so it is a budget.** The
  rate is `(g*sin(bank) - (v^2/R)*cos(bank)) / GRIP` and the time is `arc / v`,
  so a 180-degree wall at radius 40 spends 5.8 units of a 7.5-unit half-width at
  45 u/s and the car goes off the bottom. Tight and short holds; long and wide
  does not, which is the opposite of the intuition. `STICK_FORCE` does not enter
  into it - it pulls the car *into* the road, never up it.

- **`tools/cut_check.py` over-reports badly on a track that floats.** Its model
  is "a chord across grass costs about twice its length", and a void track has
  no grass - a chord from one side of a wall's cylinder to the other is a fall,
  not a shortcut. Playground showed 787 open paying chords against Rickety
  Rails' 24, and every one of them was unreachable once the ballistics were
  worked out. Filter to chords that leave *and* arrive on road the car is
  upright on, then check whether the car can actually get there, before
  believing any of it.

- **A barrier standing on the run-off is a foot shorter than its own number.**
  Anything placed beside the road on a terrain track stands at the road's height
  less `GRASS_DROP` (1.2), so Silverstone's `BAR_H` of 1.5 leaves three tenths
  of a unit showing above the tarmac. The collision sphere still catches it, so
  it works and it is invisible, which is the worst thing a wall can be - the
  first pass of Spa's La Source wall read as nothing at all in every road view
  and I went looking for a load-path bug that was not there. Measure a barrier
  from the road, not from its footing.

- **The cut nothing checks for is the one that flies.** `cut_check.py` drops
  any chord with more than six units of height between its ends, or every loop
  in the pool reads as a shortcut - so a lap that launches off a crest and
  lands somewhere lower is invisible to it, and no barrier stops one anyway.
  Spa's record did exactly that for a month: off the top of the hill after
  Kemmel, 47 units wide of the road and 27 above it, down onto the Pouhon
  entry - 490 units of circuit and 2.8 seconds, taken between two checkpoints.
  Anywhere a long descent sits between two gates, check it, and check it by
  pulling the standing record's ghost and measuring it against the ribbon
  rather than by looking. The fix is a gate in the middle of it: a wall blocks
  a car on the ground, a checkpoint kills a span at any height.

- **An unlit accent in the same colour as the lit thing it sits on reads as a
  separate object floating beside it.** `bright` is lifted linear->sRGB on the
  way out and lifted hard, so Playground's teal knobs on teal posts came out
  pale mint against posts the key light had shaded down - and at any distance
  that is a slab hanging in the sky, not the top of a pole. An unlit accent
  wants to be a *different* colour on purpose (yellow on teal reads as a lamp),
  or it wants to be lit.

- **"Pick it cooler and darker" is advice about value, not about saturation.**
  Playground's first road was picked two steps down on the usual warning that a
  warm key light multiplies a vertex colour toward mud, and it came out a dusty
  mauve against a saturated sky. What the light eats is value; what a road needs
  to survive a strong sky is *chroma*. Desaturating to be safe is how you get
  grey.

- A city track with nothing but scatter props on it does not read as a city. The
  scatter vocabulary has no building in it, so a city needs a `scenery.js` that
  stands real towers - there is no palette setting that gets there.
- Too dark to comfortably drive. A night palette can be atmospheric in a still
  render and still be unreadable in motion; judge the brightness by whether the
  *next corner* is legible, not by whether the screenshot looks moody.
- A height profile that dives and then climbs straight back up for no reason.
  Going up the helix to 39, falling to 13, and climbing again to 62 reads as two
  unrelated ideas; staying high between them is one.
- Long for the sake of it. Cutting the last movement off a track is almost always
  free - the closing stretch is the part nobody remembers.
- **Scenery standing on nothing past the edge of the ground.** The ground quad is
  only `bbox + CELL * 7` (56 units on a CELL-8 track), which is far smaller than
  it looks from inside the track. Anything a `scenery.js` scatters beyond that is
  over the void. Clamp placement to the plate and inset by the object's own
  footprint - it is the *corner* that hangs off. Visible from the parts of the
  track nearest the bounding box, so a long thin layout shows it worst.
- Too much straight before the first real feature. A long intro reads as the
  track not having started yet.
- One boost pad on a track that has slow corners everywhere is a wasted lever.
- **A base colour checked against the swatch and not against the bounce.** The
  palette note says pick colours cooler than they look; this is the next step of
  it. A pale sand road read as *correct* in `plan.png` and as olive-grey from the
  car, because the plan view is lit flat and shadowless while in the world a sage
  `hemi.ground` lands on every upward face. Judge a road colour in a road view,
  never in the plan, and if it has gone grey suspect the bounce before the road.
- **A height field that treats a free-standing surface as ground.** Shroom
  Street's mushroom caps are road, so the first field built ground from them -
  which filled the gorge in under the one thing the gorge exists for, and every
  cap came out sitting in a shallow green bowl with its stalk buried. Anything
  that is deliberately over a void (`bn`, and `air` already) has to be excluded
  from the station list the field is derived from.
- **A terrain carve whose depth is measured off one global floor.** `minY - DEPTH`
  is the right depth only where the road is at `minY`. Thirty units higher up the
  same track it is thirty units too deep and reaches a hundred units further out
  before its wall climbs back to the surface - so two compact canyons came out as
  long diagonal trenches across the plan view, with roads elsewhere standing on
  trestles over ground dug from under them. Measure it off the nearest station of
  the feature being carved.
- **A carve switched on at a distance threshold instead of blended over one.**
  One cell at meadow height beside one cell at full carve depth is a single
  near-vertical quad falling seventy units, and a ring of those reads as grey
  shards thrown across the infield rather than as a cliff. Ramp the carve in over
  40-odd units.
- **On a void track, every station gets a trestle.** `base` is a flat
  `p[1] - 16` with no terrain, so `drop` clears the 1.5 threshold everywhere and
  supports are drawn under the whole ribbon. Fine where a height field buries
  them; anything genuinely free-standing has to opt out, or it wears steel piers.
- **A painted mark built from four vertices reads as a diamond.** Mushroom spots
  as single quads looked stencilled on. Six vertices as two trapezoids is the
  cheapest thing that reads as round, and it is worth the extra quads on a mark
  that is the signature of the track.
- **A corner you can simply leave out.** Found on Silverstone by Chinmay, before a
  single lap was driven: the arena and the Brooklands-Luffield loop each sat
  entirely between two checkpoints, so the chord across them was a legal lap. Grass
  tops out near half the road's top speed, so **a cut pays once the road distance
  is more than about twice the chord** - the arena was 2.35x and Luffield 3.42x,
  worth three or four seconds each. Two things fix it and they fix different
  cases: a **checkpoint inside the loop** kills anything that spans it, and a
  **barrier** kills a chord across one apex. A barrier alone was not enough here -
  the big cuts go round the outside of a whole complex, not over an apex - so
  the barrier is collider geometry in `scenery.js` like the Costco's parapet.
  *Not mechanical, and worth knowing why: the obvious check flags loops, walled
  interiors and hairpins on seven existing tracks, because a chord in plan says
  nothing about whether anything stands across it. `tools/cut_check.py` asks the
  collider too, which is what makes the answer real.*
- **The run-off so wide the corner stops being a shape.** Silverstone's first pass
  had a 24-unit asphalt band each side of a 16-unit road, which paves the entire
  inside of an 18-radius hairpin: the arena rendered as one grey plain with kerb
  lines painted across it, with no visible track edge and every apex open. Judge a
  run-off width against the *tightest* corner it has to sit beside, not the fastest.
- **Trackside furniture sized off the wrong palette.** `stand`'s `off` defaults to
  `armco + 5`, so a palette that moves its barrier in moves every grandstand in
  with it. Silverstone's armco is 22 against Spa's 26, and eleven ten-tier stands at
  the default put a wall of seating closer to the road than Spa's - Stowe's read as
  a tunnel mouth across the end of the Hangar Straight. Set `off` explicitly when
  the barrier is not where Spa's is.
- **A door, a sign or an apron on the face pointing away from the road.** Anything
  placed at `lat * (out * side)` has the road in the `-side` direction along `lat`,
  so a feature authored at a fixed `-D/2` faces the road on one side of the circuit
  and the empty infield on the other. Both of Silverstone's hangars came out as
  blank grey walls. Same family as the mirrored-winding trap and just as silent.
- **The floor is dead.** A ground track's plate is one flat quad in one colour,
  and however good the scenery standing on it is, half of every frame is that
  quad. Anything laid on it - street grid, light spill, puddles - is a handful of
  quads and buys more than the same effort spent on the things standing up.
  Sit them ~0.12 above `groundY`, above both the engine's plate and any the
  scenery added under it.
- **A circuit that crosses over itself cannot have `pal.terrain`, and the symptom
  is a ceiling rather than a mound.** Monaco's Beau Rivage climbs directly over
  its own harbour front - the two roads' *tarmac* overlapping in plan, 12 units of
  combined width across a 9.3-unit gap, 9.2 units apart in height. The height
  field is single-valued, so it drew the upper road's surface and run-off as a
  solid slab across the lower road, which from the car is a wall you drive into at
  speed. **No `apron` setting reaches it** - the note further up about `pal.terrain`
  and road over road reads as being about helixes and rooftop decks, and this is
  the cheaper case that looks survivable and is not: it is the road surfaces
  themselves that overlap, not their aprons. Check for it before writing a
  palette, not after rendering one: cluster the station pairs closer in plan than
  `hw + hw + 2` and look at the height gaps. The fix is Mount Joy's pattern -
  `ground = None`, the world built in `scenery.js` off a lower envelope - and on a
  street circuit it is the better architecture anyway, because a floating track
  *wants* rails and walls-on-the-kerb is what the place is.
- **A checkpoint hosted inside a corner has to keep the corner's angle.** Splitting
  an arc into two either side of a gate by holding the *radius* and shortening
  both halves silently drops the angle the gate's own straight road now occupies.
  Two such gates on Monaco cost 9 degrees of a closed lap's 360: the heading then
  does not close, the position comes out a hundred units off, and the solver
  refuses with a message about a straight it wants to lengthen by 85% - which
  points at the wrong leg entirely. Split by holding the **angle** and letting the
  radius take it.
- **A surveyed circuit's tightest corner may not fit the engine.** Monaco's
  hairpin is 16 m in real life, which at any scale that keeps the lap a sensible
  length lands under the hard 12-unit radius floor. Scale is the lever worth
  pulling first (Silverstone's 0.4586 units/m would have made this track 1531
  units long and the hairpin radius 8); past that, open the one corner and say in
  the docstring that it is the one thing on the track that was authored rather
  than measured.
- **A height field whose flank starts at the station centre buries the road.** A
  cone rising at Mount Joy's 0.62 is back at road level 2.6 units out and 2.1
  units *over* it at the kerb, so the car drives in a trench with its kerbs
  swallowed and pale scree closing over both sides. Hold the field flat for
  `hw + 4` and then rise, and pick the gradient for the place - 0.62 is a scree
  slope, 0.10 is a town.
- **A city one building deep reads as a street with desert behind it.** One rank
  of blocks along the ribbon looks right from inside the canyon and wrong from
  every spot with a sightline - the climb, a hairpin, across the water. Deal two
  or three ranks at falling density and rising height; it is the same loop and it
  is the difference between a street and a city.
- **Window bands can repaint a whole city.** Unlit bands 1.24 units tall every
  4.2 are a third of every facade, so at dark blue-grey they averaged Monaco's
  cream and terracotta to concrete in every render, and going pale to fix that
  turned the same buildings into multi-storey car parks. Thin, and *darker* than
  the wall. They also have to protrude a hair - a band inset into a wall is
  inside the building and invisible.
- **A `scenery.js` helper deleted by an edit to a different part of the file.**
  Rewriting Monaco's harbour removed the clamped grid read the ground loop used
  one section further down, so `props` threw `ReferenceError` and the track built
  with no city, no hillside and no collider. pytest did not move, for the reason
  already noted above (mesh-only scenery has no collider triangles to pin). What
  caught it was `test_closed_lap.py`, which builds the track in QuickJS - so on a
  closed track that suite is the cheap check, and `tools/validate_track.py` is the
  one everywhere else.
- **`toRoad` over a whole height field is the cost centre nobody measures.**
  12,210 cells against 695 stations is 8.5M distance tests, paid on every page
  load *and* every lap the anti-cheat re-drives in QuickJS. Bucket the stations:
  Monaco went to 1.27s a build, which is Spa's 1.35s rather than an outlier.
- **An unlit colour renders at full value, so `bright` needs picking two or three
  stops darker than `solid`.** The palette note says pick every base colour cooler
  than it looks; this is the other axis and it caught two things on Monaco at
  once. `bright` is `MeshBasicMaterial` and nothing multiplies it down, while the
  same hex in `solid` is scaled by a key light well under 1 - so a mid sea-blue
  chosen *darker than the track's own road* rendered as bright cyan plastic, and
  the window bands that had already been darkened once were still reading as pale
  belts on every facade. Judge anything unlit against the lit thing beside it in a
  render, never against the swatch.
- **Ramping a carve is wrong when the drop is short.** The advice further up - blend
  a carve in over 40-odd units rather than switching it on at a threshold - is
  about a seventy-unit cliff in open country. Monaco's harbour is a fifteen-unit
  drop and is supposed to be masonry, and ramping it over 30 units gave five
  visible terraces into the water, over 9 units still three: at a 7-unit grid every
  cell in a ramp lands at its own depth, so a short ramp *is* a staircase. One
  step, every wet cell at the same depth, draws the single near-vertical quad per
  cell that reads as a quay wall.
- **`node -e "require(scenery.js)"` proves it parses and nothing else.** The file
  registers a function; none of the geometry runs until `buildTrack` calls it. A
  refactor that split Monaco's one PRNG into four left two *call sites* still
  passing the deleted `rnd`, which parses perfectly and throws the moment the
  first building is placed - and the only symptom was `shoot_tracks.py` timing out
  after 90s on `DriveShot.S.built`, which reads as a slow track rather than a
  broken one. Run `pytest -k <slug>` after touching a scenery file, every time:
  the closed-lap and verify suites build it in QuickJS and say what threw.
- **"Road with something above it" defines a crossing, not a tunnel.** Monaco's
  bore was derived as the longest run of stations with another part of the circuit
  overhead, which sounds like a definition of a tunnel and picked the *harbour
  front* - the one place the circuit passes over itself. The bore was built along
  the quay, and its roof, set 10.5 units over that road, came up through Beau
  Rivage nine units above it: from the car, tunnel geometry cutting across the
  track just after turn one, a third of a lap from where the tunnel is supposed to
  be. **Which stretch is in a tunnel is a fact about the place, not something the
  ribbon implies** - author it as a fraction of the lap, the way Spa places its
  grandstands, so it still survives a re-solve. And cap any roof against the
  nearest road above it, so the same mistake cannot draw geometry through a road
  again whatever the span is set to.

- **Two boxes of the same footprint overlapping in height z-fight exactly like one
  box drawn twice.** Monaco's boats were a dark boot-topping and a white topside
  at identical length and beam whose height ranges overlapped by half a unit, so
  four exterior walls were coplanar over that band and the marina strobed at the
  waterline as the camera moved - the same symptom as the double-drawn faces
  `obox` was written to stop, from a different cause. Stack a two-tone solid, do
  not overlap it: the second box starts where the first ends.

- **An unlit colour is lifted on the way out, and by much more than "two or three
  stops".** The Monaco note above says pick `bright` darker than `solid`; this is
  the measurement. A vertex colour is handed to three.js as *linear* and converted
  to sRGB when the frame is written, and that conversion is steepest at the dark
  end: `0x20` renders as `0x62`. Rickety Rails' cave roof was `shade(rock,
  -0.30)`, which is 0x201d22 in the file and measured **#605c62** on screen - it
  read as an overcast sky over an open pit rather than as rock over your head, and
  nothing in the palette was at fault. Near-black in an unlit buffer means `0x05`,
  not `0x20`. Sample the render (`PIL.Image.getpixel`) rather than trusting the
  swatch; it is one tool call and it is the only way to see this.
- **Vertical trackside timber picked at the colour it should be renders as a
  silhouette.** The other half of the same problem, in the lit buffer. A key light
  pointing down gives a vertical face almost nothing, so a portal frame at a
  believable timber brown (0x33261a) came out as a black cut-out against the
  ceiling. Judge anything standing up by what a *vertical* face does with the key
  light, not by the swatch - it wants picking two or three stops lighter than the
  thing it is made of.
- **Furniture placed every N stations fans out on a tight corner.** Portal frames
  every nine stations are square to the drift down a straight and a hundred degrees
  apart round a 16-radius hairpin, which from the car is a row of gantries at wild
  angles across the corner you are trying to read. Gate repeated trackside geometry
  on `station.curv` - real props are set square to the drift for the same reason.
- **A track with a roof over all of it has no plan view.** `plan.png` looks straight
  down and sees the roof, so the layout check the plan exists for is gone. What is
  left is still usable and worth knowing about before you conclude the render is
  broken: the *corridor silhouette* is the shape of the layout, and a leg that left
  the building, a bulging hairpin and a stretch shorter than it read in the code all
  show in it. The dark disc in the middle of such a plan is the sky dome's nadir
  seen through the missing ground plate, not geometry.
- **A loop is a shortcut, and one fix is not enough.** `Builder.loop` slides its
  exit sideways so the descent does not land on the climb - and that offset is a
  chord you can simply drive: on Rickety Rails `tools/cut_check.py` found 31
  units of chord skipping 161 units of road, worth 100. A rail down the side it
  slides to closes every version of it *on the ground*, and none through the air:
  a car that falls off the climb lands past the exit and carries on with a legal
  lap. **Use the barrier and a checkpoint on the exit**, because they fail in
  different directions - the pair took the track from 384 open chords to 24.
- **A track whose floor is close enough to be lit does not read as a drop.** The
  first ravine here put the floor 26 units under the trestle, which is inside the
  key light, so it came out as a lit brown yard with rubble in it - and the
  rubble, which was there to give the floor depth, was the thing that made it
  read as a yard. Deepen it until the bottom is past what the light reaches, take
  the scatter *off* it, and colour it by depth rather than by position: what
  makes a void read is having no visible bottom, not having a dark one.
- **The engine's trestle legs are a flat `p[1] - 16`.** So on a groundless track
  with a floor deeper than sixteen units they stop short and hang in the air -
  the "geometry floating" defect, drawn by the engine rather than by your
  `scenery.js`. Either keep the drop under 16 or draw your own bents, and cap
  their length so a leg over a gap does not chase a floor that has fallen away.
- **`hemi.ground` is the only thing lighting a downward face.** The key light
  points down and there are no shadow maps, so on any track with geometry you
  look at from underneath - a loop, a raised deck, a trestle - a dark bounce
  makes all of it pure black. The note above about a saturated bounce repainting
  the world is about the *other* failure; the fix for this one is to lift and
  **desaturate**, so it lands on undersides and changes nothing else.
- **`lat` rotates with the surface, so anything placed off the ribbon lands
  inside a loop.** Every `scenery.js` in the pool offsets things sideways with
  `p + lat * o`, which is correct everywhere the road is roughly level and
  meaningless where it is not: on a loop `lat` goes vertical and then inverted,
  so "46 units to the right, standing on the floor" is authored perfectly and
  drawn *through the middle of the loop*. On Rickety Rails that put three rock
  pillars across it as floor-to-roof slabs, drew trestle legs diagonally through
  it, and stood two collidable lamp posts in the air inside it. **Nothing about
  it is visible in the numbers** - the offsets are all right, the frame they are
  measured in moved - and the same trap is waiting for any track that puts a loop
  or a corkscrew under a `scenery.js`. Gate on the station's own normal
  (`n[1] > 0.85` passes every banked corner in the pool and fails a whole loop).
- **Deep is not the same as void, and the colour ramp decides which you get.**
  Wanting the Gold Mine's "nothing under the track", the floor here went 26 -> 40
  units down and still read as a ravine: a real bottom, visibly there, just
  further away. What fixed it was not the depth but **how fast the floor goes
  black below the road** - 46 units of ramp to 16. A shallow ramp over a deep
  floor is a distant bottom; a short ramp is no bottom at all. Keep the geometry
  either way, or you see the sky dome through the hole where the floor was.
- **A height field's gradient is not a taste, it is whether the world is flat.**
  The floor under Dino Park is Mount Joy's lower envelope of upward cones, and
  the gradients it started at (0.42 near the road, 1.15 past it) put the horizon
  356 units up at the edge of the drawn floor in every direction: a V-shaped
  trench with the road in the bottom of it and a brown wall all round. A jungle
  floor is *flat*. The gradient is subtractive-safe and therefore tempting to
  turn up; relief has to come from noise **added** and gated to zero within a
  fixed distance of every station, which is the only form of it that cannot
  reach a road.
- **A carve wide enough to be a canyon is wide enough to strangle itself.** The
  same file fades a carve's depth out near any road it is not meant to undercut,
  which is correct - and the ramp (nothing within 24 units, full at 56) is wider
  than the banks of the creek the track *jumps*, so the creek came out at 4% of
  its depth. Invisible, no error. The ramp has to be about a road width, and the
  crossings themselves have to be exempt over a window measured in stations, not
  a couple either side of the gap.
- **A canyon wider than it is deep reads as an embankment.** From a camera four
  units over the road you look *across* a bowl and *into* a slot: at 58 deep and
  116 across, the far rim sat just under eye level and the whole crossing read as
  a raised causeway through jungle. Depth against *half* width is the number that
  decides it, not depth.
- **Anything at the road's edge hides everything below the road beyond it.** Two
  shoulders on the animal here, 3.5 units proud of the surface at ten units out,
  were enough to occlude the entire canyon either side - the sight line from the
  driver over the top of them is nearly horizontal. On a track whose whole point
  is a drop beside the road, scenery at the kerb has to stay under about a metre
  or it is a parapet.
- **A prop whose top is flush with the road is a mat lying in it.** The
  creature's head sat with its crown at road level so you could drive over the
  skull; from every frame of the descent it read as a blue rectangle painted on
  the tarmac. Anything on the road's own line is either clearly *above* it or
  clearly below and to one side.
- **Scenery density is a triangle budget before it is a look.** An understory
  drawn everywhere the floor is drawn came to about a million triangles and the
  cover shooter timed out taking a screenshot of it. Plant thickly where you can
  see into the scene and thin with distance: past a couple of hundred units the
  canopy is a silhouette, and nothing out there is worth a frond.
- **A limb built from a few stretched boxes is a staircase.** `bx`-style helpers
  orient in *yaw* only, so a neck climbing forward and up as five long boxes is a
  flight of steps in the sky - which is exactly what two landmark sauropods were
  until they were rebuilt as twenty small unstretched ones along the same path.
- **A moving obstacle that shares a hue with the scatter is read late.** The herd
  here was brown, on a track whose road is brown and whose boulders are tan, and
  at speed it was indistinguishable from a rock until it moved. An obstacle you
  are meant to drive around needs a colour nothing else in the palette is using.
- **A mover that is never placed is at the world origin.** `Movers.place(k)` runs
  in the frame loop, and everything that builds a track *without* running one -
  the switcher preview, the plan view, the cover shooter, the track maker - drew
  the whole herd stacked at (0,0,0) instead. Place them once at build time as
  well as per frame.
- **Taller trees alone do not make a canopy - they make a colonnade.** Raising
  Dino Park's trunks from 11-21 to 23-30 and leaving the crowns at their old size
  turned the jungle into a field of bare poles with tufts on, which is the same
  failure the short version had for the opposite reason. A canopy is three things
  together: crowns at roughly *one* height (variety belongs in a few emergents,
  not in the band), crowns wide enough to touch - about 35 across when the
  scatter stands a tree every 25 units - and the density to close what is left.
  Change one of the three and it reads worse than before.
- **A clamp that keeps foliage off the road bites hardest where the look lives.**
  The trees that fill a road view are the ones nearest the road, so cutting a
  crown back by its distance from the centre line strips exactly the trees the
  canopy is made of. The clamp still has to exist - a fully roofed road makes a
  cover that is a picture of leaves - but it wants to let the foliage reach to
  within a few units of the centre line, not stop it at the kerb.
- **A tight cover crop has a width in world units, and scenery has to be inside
  it.** Dino Park's cover was `pad=0.26`, which at `fov=50` and 69 units out is
  about sixty-four units wide where the subject is. Three attempts to get a
  landmark into it placed one at 90, 150 and 200 units off the road and
  photographed none of them; every placement change rendered a byte-identical
  picture, which reads as "the edit did nothing" rather than "the object is off
  frame". Work out the crop's width first, then decide where the thing stands.
- **The hero camera can be inside a canopy.** Once Dino Park's trees went to
  25-40 units the cover camera at `pitch=0.30` sat in the leaf layer, and every
  framing except the one that looks across the gorge came back as a crown
  filling the lens. A track with a closed canopy needs `pitch` and `pad` large
  enough to put the camera over the roof - about 0.42 and 200 units out here.
- **`pal.prop2` is the big pine's *foliage*, not just a structural colour.** `look.py`
  calls it "second structural colour: trestles, columns", and `bigpine` reads
  `pal.prop2 != null ? pal.prop2 : pal.prop` for every whorl. Monza set it to the
  weathered concrete of its banking and got a wood a fifth of which was pale
  blue-grey spikes - which reads as dead or snowed-on, not as a structural colour
  used twice. If a track has big pines, `prop2` is a leaf colour first.
- **`deadtree` is bare brown branches, so any real weight on it makes a winter
  wood.** Monza's first pass ran it at 0.14 against Spa's 0.06 to stand in for
  broadleaf crowns, and in the road views it reads as a dead forest. It is a
  seasoning, not a species.
- **A backdrop measured from station 0 instead of from the track's centre lands
  inside the track.** Monza's Alps went 820 units along the pit straight's
  heading from `line[0]` - and station 0 is on the *edge* of a circuit, not in
  the middle of it, so a 3000-unit-wide, 150-unit-tall range was dropped through
  the middle of the lap. At the Lesmos half the frame was an unfogged near-black
  wall. Anything meant to sit on the horizon needs the ribbon's bounding-box
  centre and its own radius (676 here), not a station.
- **Trackside furniture placed by lap fraction can land on top of the thing it
  was meant to sit beside.** Monza's `spans` deck at 0.362 came out 1156 units
  into the lap, which is the middle of the Roggia braking zone - two pillars and
  a deck standing across the 100 and 50 braking boards, i.e. hiding exactly the
  signage the boost pad before it depends on. A fraction says nothing about what
  is already there; check a new stand, span or flag line against the pads (`bp`)
  and the gates before trusting it.
- **A barrier on the inside kerb of a tight corner *looks* like it fills the
  corner, and measuring is the only way to tell.** Monza walls both kerbs through
  its chicanes at `hw + 1.9`; on the radius-19 Rettifilo the road's inside edge
  is already at radius 12.5 and the wall sits at 10.6, so it wraps hard round the
  apex and from the car it reads as a grey mound in the middle of the road. It was
  called a blocked corner on the strength of that render and it is not: the offset
  is the road's own half-width plus a margin, so the wall is beyond the road edge
  at every station by construction - measured worst case **+1.30 units** clear
  across all three chicanes. A render is evidence about how something *looks*; for
  "can the car get through", offset the stations and measure the clearance, which
  is ten lines of Python. Both claims went in a docstring before either was
  checked.

- **A building grown outward from the road is a tunnel, not a building, and
  nothing in the render step catches it.** The Vigil's chapel was the indoor
  road's corridor widened by a constant, so the wall was the same distance from
  the tarmac everywhere - and from the car the nave, the aisle and the gallery
  were indistinguishable. It passed every test, rendered fine in stills, and was
  rejected on the first drive with "every part makes no sense". A building has a
  *footprint*: author the plan in world coordinates the way Costco's `SHELL_X`
  is authored, lay the road inside it, and check containment on every load.
- **Still renders answer "does it look right" and cannot answer "does it make
  sense to drive".** Ten views, twenty-six pool statistics and 2,230 green tests
  all passed on a track that was binned after one lap. Nothing in this repo
  measures pacing or legibility, so do not read a clean render sheet as
  agreement about the layout - that answer only ever comes from the road.
- **A pitched roof built as two slabs that taper to a positive width has a slot
  down its ridge.** Tapering to 2.0 instead of 0 left a five-unit gap the length
  of Tenebrae's nave: invisible from inside, and from above it meant the whole
  interior was drawn in `plan.png` with no roof over it. Overlap the two slopes
  past the centreline rather than stopping either of them short of it.
- **A window has to be shorter than the wall it is in, and a section drawing is
  the only thing that will tell you.** Tenebrae's clerestory lancets were 6.5
  units tall in a band 1.6 deep, so they stood four units proud of the wall head
  and read from the aisle as a large white parallelogram hanging in mid-air. It
  looks exactly like a lighting bug and is not one.
- **A gallery's headroom is set by the eaves, not by the ceiling over the nave
  beside it.** At 32 the triforium road had six units of air over it and rendered
  as a tunnel - the chase camera alone wants 4.3 - while the nave twenty units
  away was thirty-five units tall. Measure the clearance over the *road*, per
  storey, not over the tallest space in the building.
- **Abstracting a photograph by downsampling it evenly still leaves a face.** At
  9x13 cells the remaining dark masses land as two eyes and a mouth, and
  posterising sharpens them into it - a small round region of one flat colour is
  read as a pupil however abstract the rest is. Downsampling *anisotropically*
  (5 wide by 18 tall) destroys it, because the bands that survive are vertical
  and a face needs horizontal structure. Soften the posterisation afterwards or
  the flat regions close back into shapes.

- **`capSpot` set equal to `cap` does not turn a mushroom's spots off.** The
  crown goes into `solid` and the spots into `bright`, so one number is two
  colours on screen: the disc is multiplied down by the key light and the spots
  are not. On BOO!'s ghost pads, equal values came out as a ring of floodlit
  hexagons a metre across on a dark cap. Pick the spot colour to land *under*
  where the lit crown lands, not equal to it.
- **Anything in `bright` is authored in linear, and the difference is enormous
  at the dark end.** An unlit 0x49535a measures about 0x92a0aa on screen, so a
  colour picked to be "nearly invisible" arrives as a mid grey. Roughly, author
  `(wanted / 255) ** 2.2`. Third time this has bitten a track here, after
  Rickety Rails' cave roof and The Vigil's cap gills - if a `bright` surface
  looks too light, the value is not slightly wrong, it is wrong by a power.
- **A glowing prop standing on the racing line is a wall you cannot see past.**
  BOO!'s first ghost sat centred on its `bounce` pad at cap width: an opaque
  near-white figure in the middle of the nave with the whole rest of the
  building behind it, so the one thing hidden while you were being launched was
  where you were being launched *to*. Put it beside the road and lean it over.
- **A palette block can go missing on an edit with no error in either
  language.** A careless rewrite dropped BOO!'s whole `below` key; `look.py`
  only refuses keys it does not know, never notices one that is absent, and the
  symptoms were three separate things that each looked like their own bug - no
  clouds, a grey plate under the crypt, and trestle legs coming back. Check the
  built `track['pal']` for the key, not the file you think you edited.
- **`_hero.py`'s scan finds the most interesting geometry, which on a track
  with an interior is often its roof.** BOO!'s cover scanned to the crypt, whose
  most photogenic feature from an establishing height is the top of its own
  ceiling: one flat grey slab over four fifths of the frame. Same split that
  pinned Sandy Cove and the Costco - pin `at` by hand when the track is *known
  for* something the scan cannot score.
- **A low overcast costs you the plan view entirely.** `below.above` at cover
  0.74 and a deck a hundred units up is a lid: `tools/track_views.py` shoots
  `plan.png` from above and gets nothing but cloud, and `_hero.py`'s pitch 0.52
  row comes back as cloud too. Worth it if the track wants that sky, but decide
  it knowingly - the layout can then only be checked by driving or by reading
  station coordinates.

- **A banked corner indoors sinks its inner edge into the floor.** A cross-section
  banked `d` degrees puts its inner kerb `hw * sin(d)` below the centreline - eight
  units of half-width at nine degrees is 1.25 down - so BOO!'s sanctuary hairpin,
  banked on a slab whose top is 0.12 under the road, scraped a 1.1-unit ledge every
  lap. It reads as the *surface* being bumpy rather than as something being hit,
  which is why it survived a render. Bank a corner on a drawn floor only if the
  floor is banked too.
- **A dressing block that clears the centreline does not clear the road.** BOO!'s
  altar stood 11 units off the hairpin's apex, which is 3 units off an 8-unit
  half-width - and it was also square in front of the one painting on the track.
  Measure furniture against `p +/- hw`, with a few units on top for the line a car
  actually takes, never against the ribbon.
- **A `gap` starts dropping before the road leaves the building.** BOO!'s jump lip
  was six units inside the east gable, so the last two stations sank under the
  gallery floor slab and the car flew into that slab's end face. A deck the road
  drives on has to stop where the road stops being level, not at the wall.
- **`Collider.ground` returns the nearest point on a triangle, not the point under
  the query**, so a sweep that flags "something above the road here" will also flag
  a deck edge eight units to the side. Check the returned `px/pz` before believing
  a hit.
- **A slab the road climbs onto has to begin where the road stops climbing.**
  BOO!'s gallery floor started at the top of the ramp, where the road was still
  0.2 short of deck height - so its end face stood across the full width of the
  ramp and simply stopped the car. It is a fifth of a unit and it is a wall.
- **A wall of death inherits the road width it is written in, and 13 is not
  enough.** BOO!'s helix ran at radius 34 in a 13-wide crypt over an 80-unit
  roll-up and was undrivable; Playground's three are 21 wide at radius 40-44
  over 90. Hold speed is `sqrt(radius * STICK_FORCE)`, so a tight radius caps it
  low, and the width is the budget for the slide when a car exceeds it.
- **Anything stamped off the ribbon gets stamped under the wall of death too.**
  The helix's base sits at crypt level, so it stamped a 40-unit disc of floor -
  and the car, out on an 84-degree bank with its collision sphere reaching
  sideways, met that slab's rim. Filter wall stations (`e.wrad`) out of any
  floor derived from the road.
- **`tools/cut_check.py` says "blocked" when its ray strikes a pier, not when a
  car cannot fit.** An arcade of 35-unit openings read as blocked and was a
  motorway between the nave and the aisle that skipped the only braking zone on
  the lap. If the geometry across a chord has gaps wider than a car, it is open
  whatever the tool says.
- **A mover's face points the way it walks, and the car arrives at ninety
  degrees to that.** Every ghost on BOO! was a blank white back until the face
  was drawn on all four sides. `Movers.pose` is a pure function of the step
  index and must stay one, so there is no billboarding available.
- **A `Movers` mesh is Lambert, so a mover on a night track is as dark as the
  night.** `glow` (opt-in) swaps it for `MeshBasicMaterial`; author those colours
  the way `bright`'s are authored.

- **Backdrop hills placed off the bounding box can swallow the road.** Baku's
  Flame Towers ridge was a 260-unit cone sited `bbox.x0 - 110`, and the lobe's
  west edge ran through it: after CP5 the road drove under a brown ceiling and
  into a wall. Found by Chinmay on the first drive. Site anything big by walking
  it away until *every station* clears its radius, not the bounding box.
- **A landmark checked for clearance at its centre can still sit on the road.**
  The Four Seasons is 48x28; its centre was 26 units off and its corner was on
  the track. Sample the rotated footprint's edge (`clearBox` in Baku's scenery).
- **Paint at the engine's own kerb height z-fights and shimmers in motion.** The
  kerb stripe is 0.05 over the road and the rail is a quad on the road edge, so
  an edge line at 0.05 and a wall wrap 3 cm inboard flickered as you drove -
  invisible in stills. 0.12 over the road and 0.14 off the rail hold still.
  Hairline fence wires (0.018) crawl the same way; a few wider ones do not.
- **A ring of hills built from non-integer harmonics has a slit at angle 0.**
  Sepang's backdrop summed `sin(a * lumps * 2.3)`, which does not come back to
  its start at 2pi, so the last quad and the first stood at different heights
  and the cover shot had a white streak of sky through the hills. Index the
  profile `k % N`. Paint the suspect red to tell a slit from something showing.
- **The ground plate's edge is the height field's grid, not `bbox` plus a guess.**
  A rectangle rebuilt from `bbox` and `CELL` came out larger than the one drawn;
  read `terrain.x0`, `terrain.nx * terrain.CELL` instead.
- **Two straights side by side with a grandstand between can leave no room for
  armco.** Sepang's are 48 apart centre to centre, so the kit cuts the barrier
  there and the stand's own front wall has to be the collider - measure the gap
  before assuming furniture fits between two legs.

- **Water that reads from a distance can read as planks up close.** Marina Bay's
  bay was opaque bands with gaps over a mirrored city - a good broken reflection
  from across the water, and from beside the bay straight a deck of boards with
  the mirror showing as dark blocks between them. Keep the surface whole within
  reach of the car and let it break up with distance. Found by Chinmay driving it.
- **A shoreline taken off a grid is a staircase.** Wet-or-dry per cell drew the
  river's edge as eight-unit steps, each with a wall on its riser; halving the
  cell only made the steps smaller. Draw the quay along the water polygon's own
  edges and push the grid's sawtooth under a strip of paving behind it.
- **A translucent sheet over a mirrored scene shows almost none of it.** `soft`
  is fixed at 0.82 opacity, so a reflection under it is a fifth of itself and
  invisible from a chase camera.
- **Night water authored from the idea of night water comes out black.** Four
  passes at Marina Bay (black, glints, a translucent sheet, dark bands) were all
  rejected. Game water at night is a saturated deep teal with a visible pattern
  of lit crests and dark troughs, sparkles, and foam at the edges - Mario Kart
  8's Singapore Speedway is the reference. Look at a game, not at a photograph.
- **Mist as flat `soft` boxes on the water reads as rafts.** Harbor's low fog banks
  were thin translucent slabs a metre over the sea; from the road they were grey
  planks floating, and from the cover camera concrete pontoons. Lambert-shaded
  boxes cannot be mist - leave it to `fogNear`/`fogFar`.
- **Posts placed off the centreline come up through the road on banked corners.**
  Harbor's pilings stood under the planking at `hw - 0.8` with tops at the
  *centreline's* height, and a bank drops the inner edge `hw * sin(bank)` below
  that, so they poked through on the inside of every banked turn. Stand them
  outside the edge, top them off the edge's own height, and assert it.
- **A ramp boarding a structure meets that structure's wall across the road.**
  Harbor's gangplank ran onto the galleon through the stern's bulwark band, which
  spanned the full beam above the deck - drawn, not collided, so the car went
  through a wall. Cut an entry port the full height with no lintel; same for a
  bow you fly off.

- **An interior lit by the same sun as the desert outside it is not an interior.**
  Sahara's first hall was mid-tone stone under the midday key light and
  read as a covered car park; "should feel darker". There is no per-region
  lighting, so darkness indoors is albedo: near-black walls and floor, a dark
  road overlay in `scenery.js`, and `lamps` plus `bright` torches for the light.
- **The set piece a track is named after has to be most of the lap.** The
  pyramid was 25% of Sahara and the desert loop the rest; "much more
  driving in the pyramid". Budget the length before laying the outside.
- **Four checkpoints on a 3100-unit lap is too far apart to feel.** Chinmay
  wants roughly one every 250 units; the pool's median is 5.5 on a lap two
  thirds the length.
- **A crest the track test passes can still throw the car.**
  `test_hills_are_eased_but_kickers_are_not` judges every crest at 40 u/s; a
  car on a straight does 50, and 65 off a pad. Sahara's ramps passed and kicked
  Chinmay off them in four places. An eased rise crests at a radius of
  `length^2 / (6 rise)` and the car stays down while `v^2 / radius < 30` - about
  85 flat out, 140 boosted. A gate in the middle of a climb splits it into two
  short hills, and a pad in front of a crest is the worst case.
  `tools/kick_check.py <slug>` drives the real physics round the lap and lists
  every hop the ribbon did not ask for; run it before handing a track over.
- **The engine's trestle cross-beam stood out of steep diagonal ramps** - a
  wedge in the middle of the road, on every daily with a diagonal climb. It was
  a world-axis box sized from the two leg tops, so on a road at 45 degrees it was
  as long along the road as across it. Fixed in `trackmesh.js` (built across the
  road now); written down because anything else "level" under a ramp - a slab,
  a beam, a cap - pokes out of the slope the same way.
- **Scenery inside a building has to be capped by the building.** Sahara's
  tunnels ran their roofs up 17 units beside a face that leans in, and came out
  through the south face of the pyramid in full view of the grid. Cap a roof by
  the headroom at its own kerbs.
- **A door is cut to what passes through it, and framed.** Knocking whole wall
  blocks out round a much narrower tunnel left a ragged hole with the dark
  showing round it ("looks terrible"); so did a raw gap in a tunnel wall for a
  side lane. Cut exactly, and put a portal or a lintel on it.
- **Moving obstacles in a tunnel read as a gimmick** - Sahara's sliding stones
  were rejected outright in favour of a tighter, more technical road.
- **Decoration less than about 0.1 off the surface behind it flickers in
  motion.** Sahara's tunnel friezes stood 0.06 off the wall and its glyphs were
  coplanar with the band behind them; the whole frieze shimmered. Layer each
  thing 0.15 off the one behind - wall, band, glyph.
- **A raised road between walls needs a floor to the walls.** Sahara's tunnels
  stood their walls 1.4 off the kerb, and up to 8 on the outside of a bend for
  the camera, with nothing in between; running wide on a ramp dropped the car
  through the slot. Probe the collider for ground between kerb and wall.
- **A flat one-colour ground plate reads as untextured, however good the
  scenery on it.** Sahara's sand was "untextured ugglo". There are no image
  textures in scenery, so put the texture in the vertices: a sheet of `quadV`
  cells coloured by smooth noise and long streaks. Colour only: drawn ripple
  lines and sharp pale crests were rejected ("the lines look ass") while the
  varying colour was liked.
- **Raised road on a ground track wants an embankment, not a wall.** Kerb
  parapets on Sahara's dunes read as brown walls; sand berms at about 1 in 3.5,
  coloured like the ground, read as the road sitting in the desert. Steeper
  than that and the slope facing away from the sun goes dark.
- **Flat sand reads as bland however it is coloured; sand is shape.** Mario
  Kart 8's desert (the reference Chinmay named) rolls right up to the track and
  its contrast is lit slope against shaded slope. Sahara's sand became a dune
  field built in `scenery.js` - flat within reach of the road and under
  anything standing on it, rising away from it, collided as off-road - with the
  sun lowered so one face of each dune is lit and one is not.
- **A yellow authored to look right in the file lands as khaki.** Vertex colour
  is lifted on the way out, which takes saturation with it. Sahara's sand came
  right at 0xffb432 / 0xc8701c - orange in the file, sand on the screen.
- **A collider quad faces one way, and the ground query only counts the up
  side.** Sahara's sand berms were added with one winding; on the right-hand
  side of the road that made them face down, so they were drawn and not there -
  every wheel off the right kerb fell 1.2 to the plate and kicked back up onto
  the road edge. Add ground quads in both windings when the side flips them.
- **Anything solid under a road that climbs is a launcher.** Sahara's support
  piers were collided, flat-topped 0.9 under their own station - and on a ramp
  the road on the downhill side of a pier is lower than that, so a car sagging
  on its suspension touched a wall face pointing straight up, off-centre only,
  every few stations. Nothing could reach the piers from below; they did not
  need colliding at all.
- **"Kicks" have to be driven off the racing line to be found.** The bot drives
  one line and passed clean while Chinmay was being thrown about; driving the
  whole lap at offsets across the road (0, +-0.25, +-0.55, +-0.85, +-0.95 of the
  half-width) found both of the above. `tools/kick_check.py` drives the line;
  do the sweep as well before calling a track smooth.
- **Anything placed by "is there road under it" forgets a lane that is not
  ribbon.** Sahara's ramp piers skipped any road below them but came straight
  down through the crack, so the shortcut was a slot with a pier in it and the
  camera inside a glyph band. Every scatter on that track checks `laneD` now;
  look down a lane with the car parked in it, not just from the fork.
- **An open slope shows its underside where it stops.** Sahara's berms ended
  dead at each side of the jump out of the pyramid, so from the air you looked
  into them - brown undersides and the dark under the road, read as holes in
  the dunes. Close a berm's ends with its cross-section, and do not collide the
  cap: its top edge is the road's, and a wall face there kicks every car over it.
- **A road leaving a round wall on its tangent cuts a gash, not a door.** Lighthouse
  Point's spiral first ran straight out of the tower and the exit hole spanned a
  quarter of its circumference. A short outward arc either side of the helix puts
  the crossing near square-on. And a doorway test with any slack in it opens every
  panel the helix runs beside, so the wall silently vanishes.
- **Floating Bed Wars islands, tiled grass squares and a stubby striped drum were
  "garbage".** Chinmay wants a themed track to look like a place that could exist:
  a real coastline (a height field off the road), a lighthouse with a real
  silhouette (taper, gallery, lantern, dome), and nothing decorative that is just a
  flat coloured square.
- **A launch that lands back near the land it left reads as not having gone into
  the water.** Point the take-off at open sea, with the land behind you.
- **Boost pads on an open area should be small patches, with obstacles to steer
  round**, not full-width strips across an empty floor.
- **Solid scenery on the racing line stalls every bot forever.** The bots drive
  `laptime`'s line, which knows nothing of `scenery.js`, so a crate in Lighthouse
  Point's wreck had the bot respawn into it 25 times. `kick_check.py` reports it
  as DID NOT FINISH. Keep a clear channel where the line runs; put obstacles
  either side of it.
- **Under water, two kickers close together are one jump.** At under half gravity
  the car cleared both of Lighthouse Point's trenches in a single hop; space them
  much further apart than on land, or make it one bigger jump.
- Underwater jumps and sand humps read as bad, not floaty-fun: Lighthouse Point's trench jump and dune field were both rejected. Underwater interest comes from corners between walls (a reef canyon from the height field), not air.
- A door cut through a window band merges into one huge opening. Leave a pier of wall either side of a doorway so it reads as a door between two windows.
- A checkpoint straight after a big landing gets flown over or missed; put it at the exit of the next turn.
- A wall dropped straight down from a high deck passes through anything that flares out below it: Lighthouse Point's pier walls hung down through the tower's tapered base and showed inside the shaft as a "boulder". Stop such walls where they meet the structure.
- A sloped height-field wall is a ramp under water, where gravity is low: the car floats up and over it. Give a canyon a real rock face at the road edge with the WALL collider on that face; a collider set back from a coarse sloped height field lets the car sink half into the rock first.
- Hairpin legs side by side with only a grassy bank between them: the bank is a shortcut. Wall it with a closed block (inner face, outer face, top), never a single sheet: a sheet is cardboard seen from the field behind it, and a lean-out face is only solid where it is collided.
- Underwater, every rock and coral head the road passes is something a car can float into: draw none without a collider (Lighthouse Point's seabed scatter and arch tops were see-through).
- Walls placed from a smoothed height (bilinear) miss the drawn terrain, which is flat triangles: on a steep cell they differ by metres and the rock pokes out past the wall. Sample the triangles themselves.
- Steep height-field ground collided as OFFROAD is passed straight through nose-first (the ground search prefers surfaces aligned with the car). Collided as WALL, its sloped normal pushes the car up it, and a wall triangle under the road edge launches it. What works: a vertical WALL along the contour where each steep drawn triangle rises past road height + 0.5 (Ashore).
