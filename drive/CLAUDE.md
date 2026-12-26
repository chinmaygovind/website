# Drive (`drive/`)

**Live at `https://drive.cgovind.com`.** The fourth game, same shape as ERS/KoT:
Flask + Flask-SocketIO, its own eventlet gunicorn `-w 1` on `127.0.0.1:5005`, its own
venv (`drive/venv`) and `.env` (both gitignored, hand-made on the box), sharing TTR's
`users` table for accounts. A PolyTrack-style low-poly driving game: twenty-six
tracks, medal times, ghosts, and multiplayer rooms. Twenty-one are point-to-point;
**Spa-Francorchamps, Silverstone, Monaco, Monza and Suzuka are the five closed
circuits** and start and finish on the same line. **Costco Wholesale, Monaco,
Railway Raceway and Suzuka are the four that go under something** - the Costco's
warehouse roof, Monaco's tunnel, Rickety Rails' cave roof and Suzuka's crossover
bridge are the only solid geometry over the road anywhere in the pool, and the
cave roof is over *all* of it. **Suzuka is the only track that goes under
itself**: it is a figure-eight, so the road overhead is the same lap, 480 units
further on.

## Read the one doc your change is about

**This file is the whole of what every Drive change needs. Everything else is in
`drive/docs/`, and you should read exactly the ones your task touches — not all of
them.** They come to ~360KB together, which is more context than the whole of the
rest of the repo; any one of them is 11-28KB.

| doc | read it before touching |
|---|---|
| `docs/track-defects.md` | **any track work at all.** The running list of what goes wrong in a track and what is already checked for you. Deliberately short - it is meant to be read every time, unlike the rest of this table |
| `docs/tracks-and-geometry.md` | `tracks/`, `trackmesh.js`, `course.js`, the collider, boost pads, a track's palette or sky |
| `docs/runs-and-scoring.md` | `/api/run`, `/api/start`, `/api/activity`, `runcheck.py`, `verify.py`, `laptime.py`, `pending.js`, medals, ghost recording, the anti-cheat |
| `docs/racing-physics.md` | car-to-car contact, the slipstream, catch-up, remote-car interpolation, rival sound |
| `docs/rooms-and-races.md` | the room phase machine, qualifying, the grid, items, ELO, socket handlers, `racecheck.py`, the race recorder, `/race/<id>` |
| `docs/bots.md` | `bot.js`, `botworld.js`, `botsim.py`, `bots.py`, the hot laps in each track folder, adding a bot to a room |
| `docs/garage.md` | `garage.py`, `garage.js`, `CarView`, the car model, liveries, decals |
| `docs/badges.md` | adding, changing or recolouring a badge |
| `docs/hud-and-controls.md` | the in-game HUD, the settings/help sheets, the keys, touch controls, `sound.js`, `music.js`, `menumusic.js`, the music and its now-playing card, the type |
| `docs/pages-and-boards.md` | the home page, `/solo` and its track switcher, the track cards, `/account`, `/leaderboard` |
| `docs/portal.md` | `portal.py`, `static/js/portal.js`, `/api/portal/auth`, the sitelock, `login.html`, who a player is inside a frame |
| `docs/track-maker.md` | `/make`, `tracks/moves.py`, `tracks/starters.py`, `scenery_kit.js`, the scenery sandbox, the AI panel, saving and publishing a player's track, `tools/adopt_track.py` |
| `docs/driver.md` | `driver/`: the lap search, its C++ copy of the physics, `official.py`, the Claude laps. Also after changing `physics.js`, `course.js` or the collider, which that copy mirrors |
| `docs/testing.md` | adding or removing a test, a surprising test failure, shipping a rendering change |

If a change spans two of them, read two. If you are only reading code to answer a
question, you may well need none.

## The track pool

**Difficulty is a label, not a measurement**, and it is not length: the pool's
ratings were re-cut across all twenty tracks in Aug 2026 to run 1 to 5 roughly
in pool order, so the first three tracks are 1s and the hard ones are late.
Nothing derives from the number - it is five pips on a card, coloured green
through to red by `--diff-1`..`--diff-5` in `style.css` - so changing one is a
one-line edit in its `track.py`. It is deliberately *not* in the
`test_tracks_did_not_move` snapshot for that reason; see the note there.

Three of the pool are the long ones, all roughly twice The Gauntlet: **Sandy
Cove** (`cove`, difficulty 4, a ground track - a coast road down
onto the beach and out along a pier over open water), **Cloudbreak** (`pillars`,
difficulty 5, threaded between rock spires above an overcast) and **Rainbow
Road** (`rainbow`, difficulty 4,
half-pipes in deep space with almost no barriers). Cloudbreak, Rainbow Road
and Big Red are all in `tracks.EXPOSED`.

**Big Red** (`bigred`, difficulty 5, 3335 units - the longest track in the pool
until Playground) is the descent: about 220 units of near-monotone fall through a red
sunset, over a city drowned a long way below it, with the one loop as the only
climb. Four full-size jumps and one small one break the fall up. A pad-fed
kicker off a hairpin sends the car over a gap it clears the better part of two
seconds later, well below where it left, and the back third of the lap is a
closing run of hairpin-into-jump repeated twice more - a hairpin resets the
speed, a pad feeds the next jump - so the last stretch is hairpin, jump,
hairpin, jump, flag. Every jump is kept short of what looks dramatic on paper -
`AIR_PITCH` noses the car down at a constant rate for as long as the throttle
is held in the air, so a longer flight just means landing further past level,
not further downrange; a shallow kicker buys drop and distance back without
spending more of that budget. It is in `tracks.EXPOSED` and keeps barriers in
only five places - the loop and each big jump's landing straight, where a car
arrives with no steering - everywhere else, including every closing hairpin,
the edge is just the edge. It has six **boost pads** on it, and it was the only
track in the pool with any until the Costco's two travelators.

**Spa-Francorchamps** (`spa`, difficulty 3, 3167 units, ~71s - second only to
Big Red) is a compressed recreation of the real circuit, and it is the odd one
out in the pool in four ways that all cost something to get right. Read
`docs/tracks-and-geometry.md` before touching any of them.

- **It is a closed lap** (Silverstone and Monaco are the others). The ribbon is a ring: the last station lands
  back on station 0 and the finish gate *is* the start gate
  (`Builder.finish_at_start`). That works only because `course.js` refuses to
  credit the finish until every checkpoint is behind you, so the car crossing
  the line at t=0 is ignored. `closed = True` in its `track.py` is what says so,
  and `self_proximity`/`crossings` measure station gaps **circularly** for such a
  track - a linear gap reads the join as the worst car trap on the track.
- **It closes itself.** `tracks/solver.py` adjusts a leg or two at import until
  the ribbon meets itself in position, heading *and* height, and reports what it
  changed. It costs 16-32ms and only closed tracks pay it. Spa nominates which
  legs with `FREE()`, because every corner on it is a real place and a solver free
  to choose would sooner lengthen the pit straight by 12% - which closes the lap
  and stops it being Spa. **This used to be `tools/close_spa.py`**, run by hand
  with its two answers pasted into the builder and a docstring warning that
  changing any *other* length silently invalidated them. That tool is gone.
- **It is the only track with `pal.terrain`.** Every other ground track sits on one
  flat collidable quad at `track.ground`; Spa falls 63 units, which would put
  that quad through the road as an opaque ceiling. `pal.terrain` swaps it for a
  height field sampled off the ribbon itself (`buildTerrain`), and the same
  sampler places the trees, the gravel, the armco and the grandstands.
- **Its barriers are not `rail`.** A rail sits on the kerb; Spa's armco is a
  *backstop* set 26 units out, past the gravel, so running wide costs time
  rather than the lap. It is drawn off the ribbon in `addArmco` and skips itself
  wherever the circuit doubles back and there is no room.

Its grandstands, pit building, start gantry and sponsor boards are the pool's
only trackside furniture, configured in the `spa` palette by **fraction of the
lap** so they survive the ribbon being re-solved. The boards are also the only
textured geometry in the whole game: nine sponsors, each drawing its own canvas
in `SPONSORS`, two in three of them this site's own games and the rest what a
circuit actually carries. **Every mark on them is a file** in
`static/img/sponsors/` - three from inside this repo, four the brands' own off
Wikipedia - and none is drawn in code any more. Only one board needs type for
its name (`GO BIRDS`, which is a fan phrase and so exists as no artwork
anywhere); the other three outside brands ship their own lettering inside the
artwork, which is the only correct version of it, since all of them use
commissioned faces no font will give you. They need four fonts nothing else here
is set in, and both the fonts and the logos land *after* the track is built -
see `docs/tracks-and-geometry.md` before touching any of it, because every way
of getting this wrong is silent, and three of them have been.

**Suzuka** (`suzuka`, difficulty 4, 3422 units, ~70s gold) is the figure-eight,
and it is the only track in the pool that **crosses over itself** - the back
straight passes twelve units above the run down from Degner, so the road
overhead is the same lap, 480 units further on. Read
`docs/tracks-and-geometry.md` before touching it.

- **It is traced, not remembered, and that is the point of it.** The centreline
  was lifted out of the published circuit diagram, resampled at four units and
  cut into constant-curvature runs by measuring the turning of the real line;
  every angle and radius in `track.py` is what came out of that, scaled by 0.88.
  The other real circuits here were authored from a mental picture and do not
  survive being held next to a map. `track.py`'s docstring is the whole method.
- **Its corner angles sum to exactly zero, not to 360.** A figure-eight is an
  immersed curve of rotation number 0 - one lobe is walked clockwise, the other
  anticlockwise, and they cancel. Spa closes its heading by summing to a full
  turn; this closes by summing to none. `tracks/solver.py` moves lengths and can
  never fix a heading that does not already close, on either track.
- **Almost none of its "straights" are straight**, and transcribing them as
  straights is wrong by 108 units - the run out of the hairpin bends, the run to
  Spoon bends, and the back straight is a 1172-radius left for its whole length.
  That last one is why `pool_stats` flags its max radius as far outside the pool.
- **A checkpoint here costs no road.** Every gate lays 34 units of its own
  straight, and nine of those is 306 units the circuit does not have. Letting
  the lap grow and re-closing it squeezed the shape until the Degner and 130R
  runs passed 8 units apart where the real gap is 36, which `self_proximity`
  correctly called a car trap. So a straight hosting a gate gives up 34 units of
  length, and an **arc** gives up 34 units by shrinking its radius while keeping
  its angle - which leaves the turning and the total length exactly where they
  were. Any new gate on this track has to be paid for the same way.
- **The closure was solved as a minimum-norm correction spread over every
  straight at once**, not dumped on one or two: the worst leg moves 12%, where
  closing on a single pair needed 55% - past the solver's own 15% guard.
- **It needs `pal.terrain` for Spa's reason** (the road falls 27 units from
  Dunlop to the hairpin, and a flat plate at `track.ground` would be a
  collidable ceiling over the middle of the lap), and **its barriers are not
  `rail`** for Spa's other reason - a ground track must carry zero walled
  stations, so the bridge parapet and the wall across the Casio Triangle are
  collider geometry in `scenery.js`.
- **`scenery.js` is the bridge, the Casio wall and the Ferris wheel**; the
  grandstands, pit building, gantry, hoardings, armco and flags are all Spa's
  `furniture` kit configured in `palette.py`. Only the parapet is collided - the
  bents and the wheel stand where no car can reach them.
- **`jp` was added to `FLAGS` in `trackmesh.js`** for its Hinomaru, derived by
  `tools/mkflags.py` like the other three rather than drawn by hand. It is the
  one change this track needed outside its own folder.

**Costco Wholesale** (`costco`, difficulty 3, 2106 units, ~50s) is the one that
goes indoors, and it is the only track in the pool with solid geometry *over* the
road. You start in the car park, drive in through the front doors, run four
warehouse aisles with pallet racking either side, take a travelator up onto the
rooftop car park, cross back over the aisles on the deck, come down, and go out
through the checkouts past the food court. Read `docs/tracks-and-geometry.md`
before touching it.

- **The shell is authored, not derived, and it is now authored once.**
  `SHELL_X`/`SHELL_Z`/`SHELL_CEIL` live in `tracks/costco/track.py` and
  `tracks/costco/palette.py` imports them. Deriving them from the road would be
  circular - the wall position would depend on which stations you used to decide
  where the wall goes. **They used to exist twice**, once in Python and once in a
  JavaScript palette, pinned by a test that scraped trackmesh.js with a regular
  expression; the palettes are Python now and both that test and Sandy Cove's
  equivalent are deleted. Everything else - the doorways, the holes the
  travelators punch in the roof, where the racking stands - **is** derived, and
  `test_the_warehouse_fits_inside_its_own_walls` is what fails when a leg grows
  past a wall.
- **The building lives in `tracks/costco/scenery.js`**, not in trackmesh.js. It is
  a sibling of `addScenery` rather than a use of Spa's furniture: `addFurniture`
  is only reachable from inside the terrain branch, and a flat track has no height
  field for it.
- **The rooftop deck is the only crossing**, and it clears the floor by the whole
  of `DECK` (19), which is why `gate_ceil` comes out at 15 (19 less the 4-unit margin). Both
  travelators climb along the one row of the building with no aisle under it, so
  nothing is ever over anything else part-way up.
- **`SHELL_CEIL` and `DECK` move together.** The roof-hole test needs a real gap
  between them, so the roof cannot be raised without raising the deck over it, and
  raising the deck lengthens both travelators (`length >= sqrt(330 * rise)`) - which
  moves where the ramp ends, which is what the containment test is watching.
- **The deck's parapet is collider geometry, not a ribbon `rail`**, because a
  ground track has to carry zero walled stations.
- Two things about the camera set numbers here. It rides ~4.3 units over the car,
  so the 15-unit ceiling clears it easily; and it trails ~11.6 units *behind*, so
  it goes through a doorway a beat after the car does - which is why every wall is
  crossed square on a straight, the openings are full height with no lintel, and
  the entrance header's underside is held at 9.5.

**Monaco** (`monaco`, difficulty 5, 2436 units, ~58s) is the third closed
circuit, and the only one in the pool with **no run-off anywhere**: a ribbon
`rail` sits on the kerb for the whole lap, so 216 of the chords that would pay as
a shortcut are all blocked and none is open. Read
`docs/tracks-and-geometry.md` before touching it.

- **It is the only track with no ground at all that is not floating in the void.**
  `ground = None`, and the hillside, quays, harbour and city are built in
  `tracks/monaco/scenery.js`. That is forced rather than chosen: **the circuit
  crosses over itself** - Beau Rivage climbs directly above the harbour front,
  the two roads' tarmac overlapping in plan with nine units of air between them -
  and a `pal.terrain` height field is single-valued, so it drew the upper road as
  a solid slab over the lower one. It is Mount Joy's pattern (a lower envelope of
  upward cones, which arithmetically cannot come up through a road), built as a
  chamfer sweep so it has no reach cutoff.
- **`rails = True` is the point rather than a concession.** Walls on both kerbs
  for a whole lap is exactly what Monaco is. It is the only circuit in the pool
  where that is correct.
- **The tunnel is found, not authored.** The stations the hill closes over are the
  longest run with another part of the circuit above them, so the bore moves if
  the ribbon is re-solved. Those stations are excluded from the height field -
  include them and the envelope is pulled down to the tunnel floor and the hill
  above it vanishes, leaving an open cutting.
- **The harbour is a flood fill, and the obvious rule does not work here.**
  Point-in-polygon on the ribbon fails because a self-crossing ribbon flips
  even-odd parity, so half the port reads as outside. Port Hercule is instead the
  low ground inside the circuit, seeded at the centroid of the lowest quarter of
  the lap and bounded by the road corridor and by land rising out of it.
- **Every road edge is carried down to the field on a retaining wall.** Two roads
  nine units apart in height cannot both have ground snug under them, so the
  lower one wins the gap and the upper is left with a drop - which is what a
  hillside city is, but it has to be built or the road floats and the engine's
  trestles (a flat 15.7 units under every station of a groundless track) hang in
  the open air under it.
- The geometry is off OSM relation 148194 and a DEM, the same method as
  Silverstone; the docstring in `track.py` is the whole account, including the
  three things it got wrong first.

**Dino Park** (`dino`, difficulty 4, 2797 units, ~59s ideal) is the jungle, and
it is the only track in the pool with anything on it that **moves**. Read
`docs/tracks-and-geometry.md` before touching it.

- **It has the pool's only moving obstacles, and their clock is an integer.** A
  herd of eight hadrosaurs walks across the road - three on the opening flicks,
  five on the wide floor before the canyon - and they are solid: `Movers` in
  `trackmesh.js` poses each one as a pure function of the **physics step index**,
  which the browser takes from `Run.stepIndex()` and `verify.py` names `i * S +
  k`. Two names for one number, so a re-driven lap meets the herd in exactly the
  same place; a wall-clock mover would drift, and a missed contact is binary.
  They are `walls()` only, never ground, so the racing line, `laptime.py` and
  every medal are untouched by them.
- **The canyon crossing has no road on it.** The stations are flagged by
  `Builder.skin`, which makes `trackmesh.js` draw no surface, no kerb and no slab
  - only the collider quad - and `scenery.js` builds a sauropod's back *through*
  those same station points, with the upper flank added to the collider as
  `KIND.ROAD`. So the drivable surface is three times the width of the road it
  replaced, it is what you can see, and running wide is a slide down a shoulder.
  No barriers, for the same reason.
- **The three set pieces are found, not told.** The falls hang on the lap's
  highest stations, the herd walks the widest, the animal is the `skin` run and
  the creek is under the ribbon's own `air`. There is no pair of fractions in two
  languages to drift apart, and `track.py` states the rule the layout has to keep.
- **`ground = None` with the world in `scenery.js`**, Mount Joy's pattern for
  Monaco's reason: a `pal.terrain` field is single-valued and would fill the
  gorge in under the animal. The floor is a lower envelope of upward cones as a
  chamfer sweep, collided as `KIND.OFFROAD` within 120 units - which is why the
  track is `exposed` with rails in one place only.

**Rickety Rails** (`railway`, difficulty 5, 3006 units, ~70s ideal) is the
mine, and it is the pool's first track with a
roof over the whole lap. The road is a mine-cart trestle over a ravine:
`ground = None`, with the bents drawn in `scenery.js` because the engine's own
legs are a flat `p[1] - 16` and the floor is forty units down. Read
`docs/tracks-and-geometry.md` before touching it.

- **It is `exposed`, and the barrier is the timbering.** The first version was
  `rails = True` - the pool default for a floating track - which walled 96% of
  the lap and was boring to drive for the reason Cloudbreak's note gives: the
  rail answers the only question a corner asks, and here it also hides the drop
  that is the whole subject. Instead every portal-frame upright and lamp post is
  `KIND.WALL` collider geometry at `hw + 1.7`, so a wide moment hits timber and
  the racing line never touches one. Same pattern as the Costco's racking and Silverstone's
  anti-cut barriers, and it is pinned in `test_scenery.py` - if that `wall` count
  falls, the posts have stopped being solid.
- **The loop needed both shortcut fixes, and they fail differently.** `loop`
  slides its exit sideways so the descent misses the climb, and that is a chord
  you can drive: `tools/cut_check.py` found a 31-unit line skipping 161 units of
  road. A rail down the inside closes every version of it on the ground and none
  through the air - a car that falls off the climb still lands past the exit - so
  there is *also* a checkpoint on the loop's exit, which kills any span at any
  height. 384 open chords to 24.

- **The cave is two height fields and they are the same trick twice.** The floor
  is Mount Joy's lower envelope of upward cones (at most `y - DROP` at every
  station, so it cannot come up through the trestle for any layout); the roof is
  an **upper** envelope of downward cones, at least `y + head` over every
  station, so it cannot come down through the road either. Where the two cross,
  the cave is sealed - **the cavern wall is not geometry, it is the meeting
  line**, about 30 units out in the drifts and 36 in the vault. Both are chamfer
  sweeps, so they cost O(cells) and have no reach cutoff.
- **The gap stations are in the roof field and not the floor one**, and that is
  the whole of the winze: excluded from the floor, so the ground under the jump
  falls away into a pit; included in the roof, so there is headroom over the
  flight. Including them in the floor is Shroom Street's mistake with the sign
  flipped.
- **How much headroom the roof keeps is authored as fractions of the lap**, the
  way Spa places its grandstands and for Monaco's tunnel's reason: which stretch
  is a tight timbered drift and which is an open cavern is a fact about the
  place, not something the ribbon implies. It is also what tells the two kinds of
  place apart at speed, since the timbering only goes in where the roof is low.
- **None of it is in the collider**, because the track is 96% walled and the only
  way off is over the winze - which is a pit with no way out, so falling in
  should be a respawn. The cost is that `test_scenery.py` pins collider triangles
  and this file adds none, so a throw in it leaves the suite green:
  `tools/validate_track.py` is what actually checks it ran.
- **Two things about it fail silently and both already have.** Anything placed
  off the ribbon has to be checked against where the cave *closes*, not against
  how far away it looks - the daylight shaft at 52 units out was built five units
  below the road inside solid rock and simply never appeared. And an unlit colour
  is lifted linear→sRGB on the way out, hard, at the dark end: the roof at
  `0x201d22` measured `#605c62` on screen and read as an overcast sky. Both are
  in `docs/track-defects.md`.
- **It has no plan view**, since `plan.png` looks down and sees the roof. The
  corridor silhouette is what layout mistakes show in instead.
- Its cover needs a hand-picked `FRAMES` entry in `tools/_hero.py` for Costco's
  reason, doubled: from any establishing height every side of this track is roof.
  The camera has to be *inside* the corridor, which is what `span` 0.055 and
  `pad` 0.30 are for.
- **`hemi.ground` is load bearing here in a way it is nowhere else.** The key
  light points down and there are no shadow maps, so it is the only thing lighting
  a downward face - and this track has a loop, a trestle deck and a hundred bents
  whose undersides you look at from the ravine. At the first pass's 0x241c18 all
  of them were pure black and the loop read as a hole.

**Playground** (`playground`, difficulty 5, 3903 units, ~88s ideal - the longest
lap in the pool) is the stunt track: three walls of death, a hole in the road you
jump on the way in and fall through on the way out, and nothing under any of it.
It is `ground = None` with `below: {kind: void, haze}`, so what you fall into is
cloud and then nothing. Read `docs/tracks-and-geometry.md` before touching it.

- **`Builder.wall` is new and it is the whole track.** A corner banked past the
  tilt where gravity could hold the car on, with the roll laid *on the corner*
  rather than on a straight before it. That is not a stylistic choice: on a
  straight there is nothing opposing gravity down the tilt, so the car slides off
  every time, at every length and every speed. On a corner the bank is doing what
  banking has always done. Three numbers govern one, and all three were measured
  rather than guessed - see the constants in `track.py`.
- **A wall is a helix, and which way it climbs decides whether it can be
  skipped.** One that descends puts its own exit under the wrap, so dropping off
  the top lands on it and the whole three hundred degrees is optional.
  `tools/cut_check.py` cannot see that class at all - it ignores any chord with
  more than six units of height between its ends - so it was found by driving.
- **The ramp's roll-up needs about eighty units of arc.** Under that, the surface
  rotates out from under the car before it is tilted far enough for
  `STICK_FORCE`, and it leaves the road at about 24 degrees of bank. It feels
  *clippy* rather than hard, which is the tell.
- **Every wall station carries a flat nine-sample `pf`.** It changes the road's
  shape by nothing and subdivides it across its width, which cuts the collider's
  facet sag by eight - 0.42 units down to 0.000, against a `SNAP` of 0.12. That
  is what stopped the walls being bumpy, and it costs triangles instead of
  costing the racing line and the ghost sampling.
- **The Climb is an alignment, and it is arithmetic.** You jump a hole, climb a
  pad-fed ramp to 68 degrees, hairpin at the top and come back down the line you
  arrived on to fall through the same hole. `OUT_RUN` adds up every horizontal
  length between the two, and an S offsets the ramp by exactly the turn's own
  `2R`, with an assert - because a turtle cannot be asked where it is (`Recorder`
  has no `pos`, so a `build` that read its own position could not be recorded as
  a document).
- **`legs: 0` in the palette.** `buildTrack` puts a trestle pair under a
  groundless road every 26 units so it reads as built rather than floating, which
  is wrong for a road that is *supposed* to be floating. The key is new and is an
  opt-out, so no existing track moves.
- **The barrier is an edge beam, not rails.** A low bar at each kerb rather than a rank of posts: posts read as a picket
  fence down a track whose subject is the road's orientation.

## Adding a track

**A track is one folder and nothing outside it needs editing.** Drop
`tracks/<slug>/track.py` in and it is in the game - home page, switcher,
leaderboard, rooms - with its medal times, pole side and checkpoint ceiling all
derived from the ribbon.

```
tracks/dockyard/
    track.py      required: slug, name, difficulty, build(b)
    palette.py    optional: PALETTE = {...}. Without one it gets a neutral default
                  that renders correctly on the first run.
    scenery.js    optional: mesh code only this track needs. Costco's is the
                  worked example. It reaches the game three ways and all three
                  matter: inlined by the play page for the track you arrive on,
                  fetched from `/scenery/<slug>.js` by the switcher (a switch
                  builds a new world without navigating), and bundled into
                  QuickJS for the anti-cheat. Miss any one and that path builds
                  the track without its collider, silently.
    hotlap.json   generated, not authored: the fast line the quick bots drive,
                  taken off a real lap on the board by `tools/hotlap.py`. Run it
                  once a record has been set here; without one the quick bots
                  drive the relaxed line and are slower. See `docs/bots.md`.
```

Optional declarations in `track.py`: `ground` (None floats in the void), `order`
(place in the pool), `width`, `rails`, `origin`, `closed`, `exposed`, `scenery`.
`tracks/__init__.py` documents each one and names the folder in every error.

**Use `/track`.** The skill runs the whole loop - write it, run the track tests,
measure it against the pool, render a plan view and five from the road, *look at
them* against `docs/track-defects.md`, fix what shows, check the medal times,
take the switcher preview, then serve it on `localhost:5005/solo/<slug>` for you
to drive. Authoring blind is what made a track cost four or five rounds; the
pictures are what removes them.

**The two things that make a round cheaper than looking.** `docs/track-defects.md`
is the running list of failure modes, so the render step looks *for* known
problems rather than at a picture; append to it whenever something new turns up,
one line, no need to work out the rule. And `tools/pool_stats.py <slug>` profiles
a track on 26 numbers against the other nineteen - the pool is a labelled set of
good tracks and this is the only thing that reads it back. It says *unlike the
pool*, never *wrong*: Big Red's 223-unit drop flags every run and is the point of
the track. What it catches is the mistake with no visual signature - a scatter
density ten times anything else, a `fogFar` a tenth of anything else - which is
the class you would otherwise find by rendering a bad picture.

**A folder that does not load is left out of the pool rather than being fatal**,
with a warning naming it. Raising would mean one bad contributor track stops the
server booting and stops pytest collecting *any* test - so the person fixing it
could not run anything, including the test that says what is wrong. All three
moments are guarded: importing `track.py`, reading its declarations, building the
ribbon.

**The pull-request gate is `test_every_track_folder_loads`**, which fails and
names every folder that did not make it into the game, with the loader's own
reason for each. Two tests stand behind it: `test_no_track_folder_is_silently_
ignored` catches the one failure with no symptom (a folder whose file is called
`tracks.py`, so it is skipped rather than reported), and
`tests/test_track_folders.py` writes deliberately broken folders and proves each
kind is contained rather than fatal - otherwise the gate could be green over a
pool that never loads anything.

**CI runs on pull requests now**, which it did not: `deploy.yml` triggered only on
push to `main`, so a PR ran nothing and the suite first fired *after* the merge.
The `deploy` job is guarded with `github.event_name != 'pull_request'` so a PR can
never ship - checked on the event and not the branch, because a PR's `github.ref`
is `refs/pull/<n>/merge` and would slip past a branch test.

**A closed lap closes itself** (`closed = True`); see Spa above. Two things the
solver cannot do for you: do not end the lap mid-corner, or the seam is a kink,
and get within about 10% of closing, because it will not stretch a straight more
than 15% or move a corner more than 8 degrees before refusing.

## Layout

- **Layout:** `tuning.py` (every physics constant, in one place), `tracks/` (one
  folder per track - `track.py`, optional `palette.py`, optional `scenery.js` -
  plus `builder.py` for the turtle, `checks.py` for what must be true of any
  ribbon, `solver.py` for closing a lap and `look.py` for the palette contract),
  `laptime.py` (racing-line
  relaxation + speed profile → medal times), `runcheck.py` (ghost packing, time
  validation), `verify.py` + `jsrt.py` + `three_stub.js` (the anti-cheat: a lap
  near the top of a board is re-driven through the game's own `Car.step` in
  QuickJS before it goes up), `racecheck.py` (the *room's* anti-cheat, which is
  a different question - see below), `models.py`, `app.py`, `maker.py` (the
  track maker and publishing, split out of `app.py`), `static/js/` (`trackmesh.js`, `physics.js`,
  `course.js`, `render.js`, `sound.js`, `game.js`, `pending.js`, vendored
  `three.module.js`), `tools/_hero.py` (the cover composition every picture of a
  track is), `tools/shoot_tracks.py` (each track's cover art, and its share card
  via `tools/shoot_og_cards.py`), `tools/shoot_covers.py` (the same shot at
  portal sizes, wordmarked),
  `tools/track_views.py` (a plan view and several from the road, for authoring),
  `tools/validate_track.py` (one track, every check, one report),
  `tools/snapshot_tracks.py` (proof that a refactor moved no geometry). The play
  page has three modes - `solo`, `room` and `replay` - and they are one template
  and one `game.js`, because a replay is a track, some cars and a clock and that
  is what the game already draws. **A replay is a transport now** - play, a
  scrubber with the checkpoints ticked on it, seven playback speeds, the map and
  its four buttons, and a pad showing what the driver was pressing - so watching
  hides what is about *your run* and keeps what is about the track and the
  recording. **A boost pad the driver went over is drawn and heard**, which
  nothing recorded says: `padUnder` asks the collider what is under the pose,
  the way `Car.step` does, so a lap from before any of this lights up on the
  Costco's travelators - and a flag bit would only ever have answered for laps
  driven after it. `docs/hud-and-controls.md`.

## The rules that hold everywhere in Drive

- **`tuning.py` is the single source of truth for the simulation.** It is embedded in
  the play page as `window.DRIVE_TUNING` and read by the JS physics, and `laptime.py`
  uses the same numbers to derive medal times. There is deliberately no second copy of
  `ACCEL` in a .js file. Retuning the car retunes the medals.
- **The leaderboard is for laps driven alone against the clock**, so nothing set in
  a room reaches it - no time, no medal, no ghost, no distance, no attempt.
  `countsForTheBoard()` in `game.js` is the single answer and both `/api/run` and
  `/api/start` read it. Details in `docs/runs-and-scoring.md`.
- **A lap restored from a practice save state is not a lap either**, and that is
  a *second* gate rather than part of the one above: `countsForTheBoard()` stays
  a pure function of the session, and `Run.tainted` is a fact about the run. `C`
  saves where you are, `R` puts you back, `Shift+R` deactivates the slot and
  hands `R` back its old meaning, and a tainted run reaches no board, medal, PB
  or ghost - but its minutes and kilometres still count, the same split a room
  lap gets. Solo only. **`C` works from inside a replay too**, and makes an
  ordinary slot: watch a corner, press `C`, stop watching, press `R`, and you are
  on the road there at the speed that driver was carrying.
  `docs/runs-and-scoring.md`.
- **A lap that would place in the top 3 is re-driven on the server before it goes
  on the board**, through the real `Car.step` in QuickJS, against the input stream
  and the anchors the client recorded (`verify.py`). It waits in
  `drive_run_checks` rather than in `drive_times` while that happens, so nothing
  public shows a lap nobody has checked. Anything that changes the physics, the
  recording or `/api/run` has to keep that working: read
  `docs/runs-and-scoring.md` first, and note that `tests/test_verify.py` drives
  real laps and will tell you if the honest floor has moved.
- **A room is checked too, but for a different thing and with a different
  temper.** `racecheck.py` bounds the live pose stream and scans the recorded
  race at the flag: it catches teleports, speed hacks and a win claimed without
  driving, and it deliberately cannot see a slightly richer engine, which needs
  the input stream a race does not carry. A failed pose is **dropped, not
  punished**, and the only consequence a car can suffer is going unrated,
  silently. Read `docs/rooms-and-races.md` before touching `on_pose`,
  `on_finish`, `on_qual_time` or `_rate_race`.
- **There are two builds of Drive and the server decides which one you get.**
  A portal (CrazyGames) frames the game rather than hosting it, and its rules
  forbid a game offering any login of its own - so `?portal=crazygames` on the
  entry URL sticks in the session, `app.portal_mode()` is the one thing that
  reads it, and in that build `/login`, `/register` and `/logout` **404** while
  the CrazyGames SDK signs people in against the shared `users` table. Every
  response also carries a `frame-ancestors` sitelock. Anything touching login,
  the nav, `/privacy` or who a player is has to work in both. Read
  `docs/portal.md`.
- **The announcement banner is one dict at the top of `_nav.html`.** The red
  strip above the nav ("New Track: Playground", with only the name underlined
  and clickable) is `{% set banner = {...} %}` with `before`, `after` and
  `links`, a list of `[name, href]` pairs (several are joined with commas and
  an ampersand) - change those to announce the next thing, set
  `banner` to `none` to take it down, and there is nothing else to touch.
  Deliberately not a config file or a database row: it changes when a track
  ships, which is a deploy anyway. It rides *above* `.nav` and is not sticky, so
  it scrolls away; and it is not on the play page, because `_nav.html` is not
  included there. Styling is `.newsbar` in `style.css`.
  **Putting it inside the nav was tried and looks worse**, both as a pill beside
  the wordmark and as a square band across the middle of the row. In the bar it
  is competing with the wordmark, the invite and five links for the same line,
  and it has to be small enough not to win - at which point it is another
  button. Full width above them it is the only thing on its line and needs no
  size at all to be read first. Ask before moving it back in.
- **A guest is not signed in, and `/login` must stay reachable for one.** It
  used to redirect anybody with a `guest_name` on to `next` or the lobbies,
  which made the nav's own link a loop: the one control offering an account was
  the one that did nothing. `login_page` now sends away only
  `get_current_user()`. The nav reads `is_guest` (a context-processor flag, not
  `effective_name != 'Guest'`, which a guest who types "Guest" defeats) and
  offers **Sign up** → `/login?signup=1`, which opens the register form instead
  of the login one. **Outside a portal only** - in a portal there is no
  account of ours to make, so that link stays "Sign in" and the register form
  is not in the page at all. `tests/test_app.py` pins both.
  **And signing up does not leave you a guest in the room you are sitting in.**
  A login keeps `session_key`, which is what saves the seat - but the seat's
  row went on saying guest, so the new account got no ELO, no win or podium
  tally and its garage car back for the whole session. `_refresh_seat` is the
  fix; `docs/rooms-and-races.md` has the whole of it.
- **A ghost frame is nine values: a pose, the car's flag byte, and the driver's
  input byte.** The last two are different facts and neither implies the other -
  `FLAG.DRIFT` is a car that is *sliding*, and there is nothing in that byte
  about steering or the throttle at all. The input byte is `inputByte`, the same
  five bits the anti-cheat's own 120Hz input stream uses, so there is one
  definition of a driver's hands. `pack_ghost` writes the stride, so every lap
  already on the board (seven or eight wide) still unpacks and a replay of it
  says so rather than showing a driver holding nothing.
  `docs/runs-and-scoring.md`.
- **Nothing cosmetic may touch the simulation** - not ride height, not `CAR_RADIUS`,
  not the wheel radius, not a gram of mass. A cosmetic that changed how the car
  drives would make every time on the board mean something different.
- **There is no browser in CI, so check rendering by hand** before shipping a
  geometry, livery or HUD change. `?panel=`, `?touch=1`, `?shot=1`, `?view=`,
  `?draft=` and `?catchup=` exist so a screenshot can reach a state a click
  otherwise would. See `docs/testing.md`.
- **Every picture of a track is one composition, and it lives in
  `tools/_hero.py`.** A stretch of the lap from up high with a field of cars on
  it: `shoot_tracks.py` writes it to `static/img/tracks/<slug>.png` for the home
  page, the switcher and the share cards, and `shoot_covers.py` writes it at
  portal sizes with the wordmark over the foot. **The framing lives in one place
  on purpose** - it used to exist twice, and a cover and a card of the same track
  could disagree about where you stand to photograph it.
  - *Where* to stand is measured: `SCAN` walks the lap in windows and scores each
    on roll, climb and bend, so a track whose corners move keeps its framing.
    *Which way round* is not a thing a number knows, and every azimuth in
    `FRAMES` was picked by eye off a contact sheet - `python tools/_hero.py
    <slug>` prints one, `--sweep` looks along the lap instead. Five tracks needed
    the window pinned by hand, because "where is this track interesting" and
    "what is this track known for" are different questions: the scan will never
    find Sandy Cove's water, and the Costco's roof beats its own storefront.
  - **It needs Playwright**, and `shoot_tracks.py` now refuses rather than
    falling back to the Chrome CLI: composing the scene is a page evaluation, so
    a fallback would write the old empty-road framing under the right filename,
    which is the one failure nothing downstream can detect.
- **Re-run `tools/shoot_tracks.py` after changing a track's geometry or sky.** A
  test asserts the picture files exist; nothing can notice that one is stale.
  It also re-makes that track's **share card** (`static/img/og/<slug>.png`,
  1200x630), which is a layout over the cover and so goes stale with it -
  `tools/shoot_og_cards.py` is that step alone, for when the layout changed and
  the tracks did not. A card is what a pasted link to a track unfurls into, so a
  stale one is only ever seen in somebody else's feed.
- **`/robots.txt` and `/sitemap.xml` are routes, not files**, because the track
  pool is what says which pages exist and a file on disk would be a second list
  to keep in step. The sitemap is every track twice (the game and its board);
  the disallows are the pages that are gone tomorrow - a room code, a join link,
  a race replay - which are also `noindex` at the page via `NOINDEX_ENDPOINTS`,
  since the two catch different crawlers. **Every page carries
  `<link rel="canonical">` built from `request.path`**, which is what stops the
  share links (`/solo/<slug>?watch=<id>`) making one duplicate page per lap on
  the board.
- **`static/img/icon.svg` is the only drawing of the mark, and everything else
  in `static/img` that is a picture of it is output.** The seven rasters and the
  1200x630 share card are all rendered from it by `tools/shoot_icon.py`, so edit
  the SVG and re-run the tool - never touch a PNG. Same failure mode as the track
  previews: nothing detects a stale one. The split in that tool is deliberate -
  the SVG, the two small PNGs and the `.ico` are transparent so the mark can sit
  on the nav's paper untiled, while the app icons are painted over `--paper`
  because iOS mattes a transparent apple-touch-icon onto black and Android crops
  a maskable icon to a circle.
- Tests: `scripts/tests.sh drive` - 2,284 tests in about 23s, as **one pytest
  process per test file** rather than under xdist, which cannot work here at all
  (`eventlet.monkey_patch()` vs execnet's threads - see `docs/testing.md`). A
  third of that is the anti-cheat driving real laps and re-driving them, which is
  the price of the one test that matters: a lap somebody actually drove has to be
  accepted. Nothing in the suite may sleep; `tests/conftest.py` enforces it. The
  built track pool is cached under `tracks/__pycache__/pool`, keyed on the
  content of the folders and of the code that builds them, which is most of why
  `import tracks` is 0.04s instead of 4s.

## The music is not in the repo

**`drive/static/audio/` is gitignored except for `music.json`.** The manifest -
which track plays what, who made it, the YouTube link and the loop points - is
version controlled; the recordings are not, and are put on the box by hand.

They are other people's work, this repo is public and so is the site, so
committing them would publish them twice over. The manifest carries the credit
instead, and the now-playing card in-game is the credit being shown.

- **A slug with no file on disk plays nothing and is not an error.** That is
  deliberate and it is what makes a fresh clone run, and CI pass, with no audio
  at all. Every track in the pool has an entry now, Figure Eight included, so
  the empty case is a player's own track rather than one of ours.
- Adding a song is a line in `music.json` and a file beside it - no code
  change. `in`/`out` are seconds and optional; `fade` is the crossfade and
  defaults to the manifest's. **A new file must be normalised to -17 LUFS
  before it goes on the box**, because the whole pool is (see
  `docs/hud-and-controls.md`) and `LEVEL` in `music.js` is 1.35 on the strength
  of it: a stock master dropped in beside them will be somewhere between four
  times too loud and three times too quiet, and **nothing whatsoever checks
  this** - the loudness lives only in the untracked file, so it survives no
  review, no test and no diff. The measurement is
  `ffmpeg -i song.mp3 -af loudnorm=print_format=json -f null -`, and the fix is
  a plain `volume=NdB` re-encode, never a limiter: keeping the true peak at or
  under -1 dBTP matters more than hitting -17 exactly.
- **`rainbow.mp3` is trimmed a second in, and re-downloading it would undo
  that.** Its first 0.75s is a decaying artifact from whatever the upload was
  cut out of, then a beat of silence, then the song - and being the top of the
  file it was heard on every entry to the track *and* on every loop round. The
  cut is `ffmpeg -ss 1.0 -i rainbow.mp3 -c copy`, a **stream copy**, so it costs
  no third encode generation and leaves the loudness where it was. It was cut
  rather than given `"in": 1.0` because a cold deck has no metadata yet: `_seek`
  defers to `loadedmetadata` while `play()` has already started at 0:00, so an
  `in` is not reliably in force on the very first pass - which is the one pass
  that matters here. The real circuits deliberately share two playlists - `street` for Monaco,
  Baku and Singapore, `f1` for the other five - which is what stops driving
  between two of a kind restarting it; crossing between the groups does.
  Any track can have a playlist instead of a song - see `docs/hud-and-controls.md`.
- Getting them onto the box is **`python tools/sync_music.py`**, which rsyncs
  them and then checks the manifest against what actually landed.
  **The deploy does `git reset --hard`, which leaves untracked files alone** -
  the same reason every service's `.env` survives it. And
  the same warning applies: never `git clean` there.
- **Nothing at runtime tells you a file is missing.** The game just plays no
  music on that track, which looks exactly like the music being switched off -
  nothing logs, nothing 500s, the Action is green. That is what the verify half
  of `sync_music.py` is for, and why it is not just an `rsync` one-liner:
  `--check` reports what the manifest wants against what the box has, naming
  the slugs that would go quiet, and is worth running after any deploy that
  touched the music. If a track went silent, run it before reading any code.

## Deploy

**Disconnections have had three causes and each one needed different
evidence.** They are worth listing because none of them looks like itself from
the seat - all three are "I was playing and then I was alone".
1. **The OOM killer**, which took the whole unit down; fixed with
   `OOMPolicy=continue` below. `journalctl -u drive | grep "OOM killer"`.
2. **The deploy**, which restarts this service whenever anything under
   `drive/` moves - a track edit included - and ends every live race. There is
   nothing automatic about this: **`/api/live` says how many races are running
   right now**, and it is worth a `curl` before pushing something that only
   needed to go out eventually. Making the workflow wait on it was written and
   then dropped on purpose - a deploy that can be held open by somebody
   driving is a deploy that never lands, so the choice belongs to the person
   pushing rather than to a loop in a shell script.
3. **The event loop stalling**, which is the quiet one. Two players on
   different networks lost their sockets within a second of each other, three
   times in ten minutes, with the service up, nothing in the journal and no
   verifier running - because a stall leaves no trace, it is the absence of
   everything. `_hub_watchdog` asks for one second a second and logs when it
   gets more (`grep "event loop stalled"`), and the ping settings on
   `SocketIO(...)` (20s interval, 60s timeout) mean a stall has to last over a
   minute before it costs anybody their seat. A backgrounded phone gets the
   same grace, which is the other half of why they were set.

**The box is 951MB across five services, and the OOM killer is Drive's most
common cause of "everybody got disconnected".** Two things have to stay true or
it comes back. `drive.service` carries **`OOMPolicy=continue`** (hand-set on the
box, not in this repo): systemd's default is `stop`, which takes the *whole
unit* down when the kernel kills any process in it - so a lap verifier being
killed ended every live race, and `Restart=always` brought the service back
three seconds later, which is why it read as a flaky connection rather than an
outage. Nine times in two days before it was changed; the evidence is
`journalctl -u drive | grep "OOM killer"`, and `systemctl show drive -p
OOMPolicy` is the check. And **`MAX_VERIFIERS` is 1**, because the kernel's own
report puts one verifier child at 206MB against about 170MB free - the old cap
of two allowed a spike twice the size of the headroom. The child also sets its
own `oom_score_adj` to 800 (`_prefer_to_be_killed`), so if something must die
it is the lap check, which `_settle_checks` picks up again, rather than the
worker holding every race. **A restart is not enough to notice any of this** -
it looks like a network problem from every seat.

**Drive deploy:** the usual Action also (when `drive/.env` exists) builds/updates
`drive/venv` and `sudo systemctl restart drive`. **`quickjs` is in
`requirements.txt` now, not `requirements-test.txt`** - the anti-cheat runs the
real `static/js` files in production, so the box needs a JS engine and the first
deploy after that change compiles one. Nothing else is new on the box: the
verifier is a subprocess `app.py` starts, so there is no service to install and
nothing to restart. If it ever needs turning off, `DRIVE_VERIFY=0` in the box
`.env` puts `/api/run` back to storing laps directly. nginx has a `drive.cgovind.com` vhost
proxying `:5005` with WebSocket upgrade, its own Let's Encrypt cert, and a Route 53 A
record. `/drive` on the main site 302-redirects there (`DRIVE_URL`). As with the others,
nginx/TLS/DNS/`.env` are hand-managed on the box.

**nginx serves `static/` off disk now, and that lives only on the box.** Three
things there are load-bearing and nothing in this repo would recreate them, so
they are written down here: a `location /static/ { alias …/drive/static/; expires
$static_expires; }` block in the drive vhost, the `$static_expires` **map** and a
real `gzip_types` list in `/etc/nginx/nginx.conf`, and `/home/ubuntu` being `o+x`
so www-data can traverse to the files (without it every asset 403s). It is worth
the drift: the worker that serves `static/` is the same single eventlet worker
that relays every live race pose at 30Hz, and it was spending ~26ms of that box's
CPU and 1.9MB per cold page load on files nginx can hand out for nothing.
Measured after: **1.90MB → 0.47MB** on the wire.

**The cache lifetime is short on purpose, and `immutable` is wrong here.** Only
`style.css`, `game.js`, `garage.js` and `pending.js` are requested with a `?v=`
token; `three.module.js`, `trackmesh.js`, `physics.js`, `render.js`, `course.js`
and `sound.js` are reached by bare `import` from inside `game.js` and carry no
token, so nothing can bust them. The map gives a tokened URL 30 days and an
un-tokened one an hour. Version those imports before raising the second number.

**So never add a new `export` to one of those six.** This is the sharpest edge
on the whole deploy and it took the site down on 2026-09-09. `game.js` busts on
its token and arrives new; `course.js` does not and arrives from the cache; a
`import { IN } from './course.js'` for a name the cached copy has never heard of
is a **module graph that does not load**, so the game does not boot at all -
blank canvas, HTTP 200, nothing in any log, and the Action green. The window is
nginx's hour, not the service worker's lifetime: `sw.js` is network-first, so it
always tries the wire and only falls back to its copy offline. An hour is
plenty - it is every player who has driven that day.
- **Import only names the deployed copy already has.** The fix for that one was
  to stop exporting the constants and derive them in `game.js` from `inputByte`,
  which has been exported since the verifier landed - a question every cached
  copy can already answer. `git show HEAD:drive/static/js/course.js | grep
  '^export'` against the same grep on the working tree is the whole check, and
  it takes five seconds.
- **Changing what an existing export *returns* is fine and degrades**, which is
  the shape to aim for: `Ghost.at` grew a ninth value in the same commit, and a
  cached `course.js` simply hands back eight - so the pad says *Estimated*
  instead of lying, rather than the page dying.
- **Bump `CACHE` in `sw.js` in the same commit** whenever any of those six
  changes at all. It is not what saves you here - the cache is network-first -
  but it is the only thing that drops a stale copy for somebody who is offline
  or on a flaky connection when the deploy lands.
- **Reproduce it before you push**, because a fresh browser cannot see it:
  `git show HEAD:drive/static/js/course.js > static/js/course.js`, load the
  page, and read the console. Put it back afterwards.
The token itself is derived from the newest mtime under `static/`
(`_derive_asset_version`) rather than the old hand-bumped `ASSET_VERSION`, which
is commented out in the box `.env`.

**`certbot --nginx` rewrites the drive vhost in place, so check the `/static/`
block survived a cert renewal** - a lost block is not an error, just Python
quietly serving 1.9MB again. `curl -sI https://drive.cgovind.com/static/js/game.js`
and look for `Cache-Control: max-age=` and *no* `Set-Cookie`: Flask sets a cookie
on everything it serves and nginx sets none, so that header is the tell for which
one answered. Backups of every file touched are on the box as
`*.bak-<timestamp>`, and the stamp is in `/etc/nginx/.stage0-stamp`.

### The install prompt

**`/install` and the bottom-sheet nudge that points at it are one pattern copied
into all four PWA games** (drive, ers, kot, ttr), each in its own colours. The
prompt is a `{% block install_prompt %}` in `base.html`, so the in-game
templates (`play.html`) blank it - a fixed bar over a
game in progress is a way of losing the game, and the block is the same gate
`_nav.html`'s absence already is on those pages.

It shows only on `(pointer: coarse)` and only when the page is not already the
installed app. **All three display modes are tested**, not just `standalone`:
a manifest's `display` decides which one an installed copy matches, and
Drive's manifest is `display: fullscreen`, so an installed Drive
matches `fullscreen` and never `standalone`. `navigator.standalone` covers iOS, which
matches no display-mode query at all. A dismissal goes in `localStorage` behind
a try/catch, because private mode throws on access rather than returning null.

`/install` ships **both** sets of steps and picks between them in JS rather than
off the User-Agent, so a link pasted into a group chat is right for whoever
opens it. iOS step 1 is **Open in Safari** (`x-safari-` + the current URL) -
only Safari can add to the home screen, and an in-app webview is where that link
matters. On Android the page also captures `beforeinstallprompt` **in `<head>`**,
because Chrome fires it once, early, and never replays it; the manual steps stay
visible, so a browser that never fires it loses nothing.
