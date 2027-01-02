# The track maker

`/make`. Anybody can build a track in a browser, drive it, and publish it; a
published one is a track in every sense the rest of this game means the word.

**The whole feature is one line.**

```python
tracks_mod.set_resolver(_resolve_user_track)          # maker.py
```

`tracks.get` is the single chokepoint `/solo`, `/api/track`, `/api/run`,
`/api/start`, `/api/ghost`, rooms, replays, share cards, `robots.txt`,
`sitemap.xml` and the switcher all go through. Teaching it to fall through to a
database row is what makes every one of those work on somebody's track without
being edited. Everything else in this document exists to make sure what comes
back out of that resolver is a real track.

So: **a user track is not a second kind of track.** A row holds the authored
*document*; `tracks.from_document` replays it through the same `Builder` that
builds Spa; and the same `_one()` derives the medals, the pole side, the gate
ceiling and the ideal lap. There is no parallel implementation of a track
anywhere in here — only a different way of storing one.

## What is where

| you are changing | read |
|---|---|
| the editor's UI, the camera, the live preview | `static/js/make.js`, `templates/make.html` |
| the move vocabulary | `tracks/moves.py` — `SPEC`, `HELP`, `Recorder`, `replay` |
| the palette editor and its warnings | `tracks/look.py` — `check` raises, `advise` speaks |
| the scenery library | `static/js/scenery_kit.js` |
| the code sandbox | `static/js/scenery_{host,worker}.js` |
| saving, the gate, the queue | `maker.py` |
| promoting one into the pool | `tools/adopt_track.py` |
| generating the dailies | `tracks/generate.py`, `tools/gen_daily.py` |

Tests: `test_moves.py`, `test_make.py`, `test_user_tracks.py`,
`test_scenery_code.py`, `test_scenery_kit.py`, `test_publish.py`,
`test_no_js_name_clashes.py`.

## The document

A track is a **list of moves** — a turtle walking a road into existence. Sixteen
move types, in `moves.SPEC`, each described in one line in `moves.HELP` (the two
are asserted to cover the same set, because `HELP` is handed to somebody's AI and
a vocabulary described in a file somewhere else is one that will be described
wrongly).

`Builder.sections` is **not** the document format and never was. `width()`,
`rail()` and `bank()` append nothing to it; `crest()` records itself as an
ordinary `straight`, so a jump and a hill are indistinguishable; and checkpoints
live in `gates`, never in `sections`. It is a lossy positional index built for
the closure solver. The editor has its own complete schema and `sections` stays
exactly what it is.

**One deliberate difference from the turtle.** Every road-laying move carries its
own `w`, `rail` and `bank` rather than inheriting sticky state. In a text file
`b.width(13.0)` reads fine; in a list you can *reorder*, and sticky state means
deleting one move silently rewidens nine others. `replay` converts back, calling
`b.width()` only where the value changes — and `tools/adopt_track.py` does the
same thing when it writes a folder, which is why an adopted track reads like the
hand-written ones.

All nineteen pool tracks round-trip **byte-identically** through
`record → JSON → replay`, closed laps included: the `FREE` marks survive and the
solver picks the same legs with the same adjustments. That is
`test_user_tracks.py`, and it is the evidence that the schema is complete rather
than merely plausible.

## The editor

One screen: moves down the left, the world in the middle, the selected move's
numbers on the right, the height of the lap along the bottom. Four tabs on the
right — Move, Look, Scenery, AI.

**It does not build roads.** There is no second `Builder` in JavaScript, for the
same reason there is no second copy of `ACCEL` in a `.js` file. `/api/make/build`
replays the real one, throttled. Measured: a ribbon is ~4ms, `laptime.ideal_lap`
is ~550ms, so the editor asks for the road on every change and the lap time only
after you stop.

Three things in here were bugs first and are worth not reintroducing:

* **The camera holds its angle.** `aim(why)` takes a reason — `first`, `select`,
  `edit`, `frame` — and only a *deliberate* re-frame touches yaw or pitch. The
  first version re-framed on every rebuild, which makes a slider drag unusable:
  you lose the view you were judging the change against, which is the only
  reason to have a live preview. Distance expands but never contracts. `View all`
  and `F` are the way back out; removing auto-framing without them was a
  regression.
* **A throttle, not a debounce.** A debounce is cleared by every event, so a
  drag emitting a change per frame never reaches its own trailing edge and the
  road only moves once the pointer stops. That was the bug.
* **A slider drag must not rebuild the inspector.** `drawInspector()` replaces
  the range input under the cursor and ends the drag one frame in — measured as
  exactly *one* preview across a twelve-step drag. Hence the `live` flag
  threaded through `setField`. And a pointer drag must not end on `change`:
  Chromium fires it the instant the pointer lands, because clicking the track
  *is* a commit.

The pending indicator is shown after 130ms and held for 320ms. Raised instantly
it strobes once per frame against a fast server; dropped instantly it flashes for
two frames and reads as a glitch.

## The look

Every palette key gets a control, for everyone — `look.check` already makes the
two silent failures impossible (a missing required key cannot ship, a misspelled
optional one is refused rather than ignored), so what is left is taste, and taste
gets warnings and not walls. `test_make.py` asserts every non-scenery key in
`look.KNOWN` has a control, so adding a key is a decision about the editor too.

`look.advise(pal)` is the eight taste warnings from `docs/track-defects.md`, and
every threshold is the **pool's own measured range**. Calibration matters in both
directions: a threshold nothing can reach is one nobody will believe, and a
threshold a shipped track trips is one nobody will believe *twice*. It currently
returns **0 warns and 7 notes** across the nineteen, all accurate — Chicane Park
and Skyline genuinely have no graded sky, Tokyo Drift's road and ground genuinely
are the same value from above.

A palette edit never goes to the server for its picture. The palette is read by
`buildTrack` and the renderer and by nothing else, so the world recolours locally
in about a millisecond. The server is asked for the *words*.

**`Ride it` (V)** flies the ribbon from the driver's seat using `render.js`'s own
chase geometry — same set-back, lift and look-ahead, all speed-dependent the same
way, pinned on both sides by a test. A palette is judged in motion or it is not
judged: a night palette can be beautiful in a still and unreadable at speed.

## Scenery

Two paths, one interpreter.

**The library** (`scenery_kit.js`) is 45 models you drop in by name and adjust by
number: `{o: 'stand', at: 0.1, side: -1, tiers: 9}`. `placeAll` runs inside
`buildTrack`, so the placement list rides the track dict exactly as the palette
does and reaches the editor's preview, the play page, the switcher **and the
QuickJS anti-cheat** with no new plumbing. Measured in the verifier's own
runtime: a placed barrier takes Spa's collider from 43,566 to 43,674 triangles.

Six entries in `docs/track-defects.md` stop being *reachable* rather than merely
warned about — there is no way to write a world coordinate, nothing is a
single-winding quad (`obox` is built from `face`), everything stands on
`ground(i, off)`, offsets are clamped, data cannot throw, and there is one
interpreter rather than a copy per path.

Models are built from an **oriented** box, so they line up with the road:
`solid.box` is axis-aligned, and a hangar sitting at whatever angle the world
happens to be at reads as a mistake because it is one. Colours come off the
palette through `shade`, and buildings key off `pal.rail` and **not** `pal.prop2`
— `prop2` is the *second structural* colour and a track whose second structure is
trees sets it to dark foliage green, which is how the first factory came out
olive.

Exactly two models collide: `wall` and `tecpro`. That is an allowlist in two
places — `collides: true` in the JS and `moves.COLLIDING_MODELS` in Python — held
in step by a test, because a model in one and not the other is either a wall that
never wiped a board or a board wiped by a tree.

**Code** is for when the library does not cover it. One sentence is the whole
security model: *code runs while you author, geometry ships.* Untrusted
JavaScript executes in a Worker inside an iframe created with
`sandbox="allow-scripts"` and deliberately **without** `allow-same-origin` — that
omission is the isolation, because a Worker started from the main page inherits
the page's origin and could fetch our own API with the reader's cookies. What
leaves the sandbox is numbers.

Three things make that hold:

1. **The kinds are whitelisted, on the output.** Scenery may emit `KIND.WALL` and
   `KIND.OFFROAD` and nothing else. `verify.py` re-drives submitted laps against
   this exact collider, so a user-emitted `BOOST` quad would be a speed hack that
   arrives with a certificate of authenticity. `ROAD` is worse in a quieter way:
   fake surface the ground probe picks up.
2. **It is bounded.** 20,000 mesh triangles, 2,500 collider, a two-second
   deadline in the worker and a 2.5s kill in the host.
3. **`/make` declares `connect-src`.** With no `connect-src` and no `default-src`
   a browser permits every destination there is, so this is the backstop under
   the sandbox — verified by the browser reporting
   `connect-src -> https://evil.example/steal` blocked, with zero requests
   leaving.

`sceneryContext`, `shade` and `mulberry` are **injected into the sandbox as
source** off the live `trackmesh.js` exports, via
`Function.prototype.toString()`. Not fastidiousness: the first hand-written
`shade` in the worker had it as a multiplier instead of an amount, which is a
function that looks right and darkens everything it touches.

## Bring your own AI

The failure mode without this is easy to picture: somebody pastes *make me a
city* into a chat window and gets back `THREE.Mesh`, `document`, world
coordinates and single-winding quads, none of which exist here. So the deliverable
is not a button, it is **making the API legible to whatever model the player
already has**.

The key lives in `localStorage` and the request goes from the browser straight to
the provider. **This box never sees a prompt, a token or a bill.** Worth saying in
exactly those words, because the tempting shortcut is a proxy here that "just
adds the key" - an open model endpoint on this box's account, holding a sync
worker for the length of every call. `test_scenery_code.py` asserts no route and
no key handling exists in `app.py` or `maker.py`.

Two halves, one assistant: the **layout** (generated from `moves.SPEC` +
`moves.HELP` + `checks`, because no model can guess `{"t": "arc", "deg": -150}`)
and the **scenery** API. The prompt is two blocks and the split is the whole
optimisation — all three providers cache on a *prefix*, so:

* `stat` — the vocabulary and the API. ~11.4KB, byte-identical every turn, with
  an explicit `cache_control: ephemeral` breakpoint after it.
* `live` — the track. Changes on every edit, so it can never be cached, and it
  sits *after* the breakpoint.

The document is sent as a **compact listing**, not JSON: `1 arc deg=-55 rad=42`,
defaults omitted. On a 190-move track that is 13.8KB → 4.4KB. Older turns have
their code blocks replaced with `[an earlier version, superseded]` — an old code
block is not history, it is a wrong answer, because the live block already says
what the code *is*.

Replies come back as an **edit script**, not a document: `{"ops": [{"op": "set",
"at": 6, "fields": {"rad": 24}}]}`, applied highest-index-first so an insert at 9
cannot shift a delete at 4. It says what was *meant* — "tighter turn three" is one
`set` — and it cannot rewrite four other corners on the way past. Nothing is
applied unseen: a layout is shown as a real LCS diff with an Apply button.

No `temperature`, `top_p` or `top_k`. On `claude-opus-5` and `claude-sonnet-5`
they are rejected with a 400 — gone, not deprecated — so a sampling knob here is
not a tuning choice, it is a panel that cannot send a message. `max_tokens` is
16000 because thinking is on by default and the cap covers thinking and reply
together.

## The gate

Structural checks block; taste warns. **And you cannot submit a track you have
not driven, start line to flag.**

That is the best of the four options considered, for a reason worth naming: it
proves finishability by *demonstration* rather than by inference, and it pays for
itself three times over — that lap is the track's first record, its first ghost,
and the line `tools/hotlap.py` needs, so a brand-new user track has bots that
drive it properly instead of following the relaxed line.

The proof is keyed on the **geometry fingerprint**, not the slug: driving it and
then moving a corner does not count, because what was proved was that *that road*
can be finished.

None of the checks are new logic. They are the battery `tracks/checks.py` and
`drive/tests/` already apply to the nineteen, run per document on demand instead
of at import, with the output written for a person. `checks.pole_side` and
`gate_ceiling` are *measurements* and not verdicts — the judging that used to live
only in `test_tracks.py` is now in `_run_checks`, and the drivability floors
(`MIN_RADIUS`, `MIN_LOOP_RADIUS`, `RADII_DISTINCT`, `RADII_SPREAD`) moved into
`checks.py` so the editor can say them.

## Lifecycle

`/make` lists the signed-in author's own rows above the starting shapes, and
`/make/track/<slug>` reopens one with its slug in the document, which is what
makes the next Save overwrite that row instead of minting a new one. It 404s
for anybody `_may_edit` refuses.

**Delete is a tombstone**, `status = "deleted"`, never a real row delete: every
time, start, save and race is keyed on the slug, so freeing one would hand a dead
track's board to the next track with that name. `_may_edit` refuses a deleted
row outright, which is the single guard that stops reopening, saving, submitting
and forking it. Rename changes the name and never the slug.

**Unsaved work lives in the browser**, in one `localStorage` slot
(`drive.make.unsaved`), written by a 2s poll only when the doc differs from what
was opened or last saved, and cleared on a successful save. The picker offers it
back through `/api/make/draft`, the same token route the drive round trip uses.

Four states — `draft`, `queued`, `live`, `hidden` — and one rule that keeps a
leaderboard meaning something: **what you approved is what is live.**

Two hashes, because the board rule and the review rule are not the same rule:

| what changed | board | status |
|---|---|---|
| a colour, the name, the difficulty | kept | stays live |
| the scenery (mesh only) — `look_hash` | **kept** | back to `queued` |
| the road, or a collidable placement — `geom_hash` | **wiped** | back to `queued` |

A mesh-only edit re-queues but keeps the board: lap times do not depend on a
tree, but what was approved was a *particular* scene and an edit could replace it
with one that would not have been. `geom_hash` is taken over the **built ribbon**
and not the document, so a no-op edit — drag a slider and drag it back — costs
nobody their record, and a change that looks cosmetic but moves the road is caught
anyway.

The trade to accept out loud: a live track's author cannot fix a bad corner
without losing the board. That is correct — the alternative is somebody's record
silently becoming a time on a different road.

Review is a lap, not a form. `/admin/tracks` is a list with a Drive button,
because the only question worth asking about somebody's track is whether it is
any good and nothing on a page answers that. It 404s for anybody who is not in
`ADMIN_USERNAMES`, logged in or not, because a 403 would confirm it exists.

**That Drive button is `/admin/tracks/<slug>/drive`, not `/solo/<slug>`, and the
difference is the whole reason the route exists.** `_resolve_user_track` is
live-only on purpose - a queued track resolving there would be an unlisted track
with a real leaderboard, reachable by anybody who guessed the slug - so `/solo`
bounced the reviewer to whatever they last drove, silently, which reads as a
mis-click rather than an error. The fix is not to widen the resolver: the route
stashes the row's document and hands it to `make_drive`, so a review lap runs
under `DRAFT_SLUG` on the same `play.html`, `tracks.get` does not move, and
`/api/run`, `/api/start`, rooms, the switcher and the sitemap still cannot see
the track. It drops the document's address for the reason `api_make_fork` does:
the way back out of a draft is the editor, and an editor holding somebody else's
slug is one Save from overwriting their track. Hidden rows get the same button,
since hiding one is not deleting it.

## Covers

Every track has a picture from the moment it is saved: `tracks/plan.py` draws the
shape of the lap from the ribbon, stored on the row in `plan_path` because a
gallery of sixty cards must not replay sixty documents to draw itself. It is
arguably the *better* picture — what tells one track from another is its shape,
not a three-quarter view of some tarmac.

A real render is `tools/shoot_user_tracks.py`, which is nearly empty: a published
track is resolved by `tracks.get` exactly as Spa is, so `_hero.shoot` can
photograph `/solo/<slug>` without knowing user tracks exist. Run by hand and not
by the approve button — approving happens on the one eventlet worker that is also
relaying live race poses at 30Hz, and starting a headless Chromium in there would
be a strange way to drop everybody's race.

## Adopting one into the pool

`tools/adopt_track.py <slug>` turns a live row into a `tracks/<slug>/` folder.
Not to make it *work* — it already works — but for the things only a folder gets:
it is in the repository, it can have hand-cut medal times, it gets a place in the
difficulty ramp, and it can be edited by hand afterwards.

Emitting `build(b)` source is a second implementation of what `replay` does, so
the tool does not trust itself: it writes the folder, imports it as the pool
would, builds the ribbon and compares `moves.fingerprint` against the row's.
Different road and the folder is **deleted** and the tool says so. A drift in the
generator is caught on the very track it would have broken, every time.

Placements survive adoption because a track module may declare `placed = [...]`,
read by `tracks._one` and drawn by the same `placeAll` — nothing is rewritten as
code. The row is left alone; the pool wins once the folder ships, because
`tracks.get` checks `BY_SLUG` before it asks the resolver.

## The dailies

`tools/gen_daily.py N` puts N generated tracks into the ordinary review queue,
owned by Chinmay's account (so the cards say "by Chinmay"). `tracks/generate.py` lays a seeded random walk over
`moves.SPEC`, and the tool keeps a candidate only if it passes the same
`from_document` build and checks battery as the editor, with a `laptime` of
30-40s, **no shortcut** (`checks.shortcuts`) and **a bot lap at max and easy
pace** (`botsim.solo_lap`, the calibrator's harness - the only proof a stunt
track nobody has driven can be finished). About a quarter survive. Rejecting
rather than steering is deliberate: a new check lowers the accept rate instead
of drifting from a second copy.

**Two kinds, and the look decides.** Every pool track's look is on offer: a
grounded one makes a *circuit* on a ground plane (corners, hills, jumps, crests,
banked sweepers, walled chicanes, the odd half-pipe), and one with a
`below` (void, lava, desert, downtown, pillars) makes an open-edged
(`exposed`) *stunt track* from Playground's vocabulary - walls of death,
gaps, drops, half-pipes. **Neither has barriers by default**: they go
through chicanes, and wherever a shortcut is closed, and nowhere else -
a daily walled end to end was no fun to drive.
**No loops, on either kind** (Oct 2026): every one was a free skip - drop
off and land past it - and the checkpoint after it never stopped that.
**Each daily is its own menu** (`generate._flavour`): one signature set piece
weighted four times over, and two others drawn beside it - nothing else. The
whole vocabulary is a circuit's jumps, crests, humps, rollers, pads, sweepers,
esses, chicanes, wall-rides, a narrow section, caps and half-pipes, and a
stunt track's walls of death, a climbing helix, gaps, drop staircases,
bowed leaps, dives, caps, half-pipes and wall-rides. With everything on offer
at base weight every daily was the same mix in a different order and "they all
feel the same" was the note. The signature is in `generated.signature`, and
`propose` never puts the same one on neighbouring days.
`look_order` hands the looks out so every one is used before any repeats,
neighbours in the queue differ, and the first few avoid `--avoid` (the looks of
the dailies already scheduled - "same theme as daily #1" was a review note).

**No weekly difficulty curve.** Nov 2026 tried one (Monday easy, Sunday a long
stunt "boss", a finale set piece, one kept shortcut a week) and Dec 2026 he
dropped it: every daily is the same 30-40s band again. Approving always takes
the **next free day** and numbers by date (`maker._number_daily`), so the order
he approves in is the calendar. Dailies approved before then still carry
`generated.tier`/`cut`; nothing reads them. A cover over `COVER_MAX_BYTES`
(open water does it) is shot again smaller by `snapCover`.
**`--dive` makes a batch of nothing but dives** (Dec 2026, he wanted more): it alternates `generate.DIVE_LOOKS` and forces the dive, and skips the different-signature-from-yesterday rule, since every dive's signature is `plunge`.
**Four looks are dailies-only** (`tracks/daily_looks.py`: autumn, blossom,
savanna, neon), dealt alongside the pool's.

**Small cuts stay in; big ones are closed or the seed is dropped** (Oct 2026).
Closing every cut made dailies with nothing to find. "Rickety is fun cuz
there's lots of cuts" was the note, and the board agrees: a pool record sits at
0.72-0.80 of the bot's ideal lap where there are lines to find, against
0.86-0.89 where there are none. So `judge` passes `gen_daily.CUT_CLOSE` (70
units) to `checks.shortcuts`, not its own 30. The same Oct note asked for
"cool jumps and tight turns": corners take the tighter of two radius draws, and
a jump comes out of the track's tightest hairpin onto a pad (Rickety's winze,
Tokyo's roof jump) and is bigger. `checks.shortcuts` finds road a
car can leave and rejoin further on with no checkpoint between: across the
grass on a circuit, or through the air off a higher stretch onto a lower one,
which is how every top Playground time skips the Climb. `gen_daily.repair`
walls both stretches of a grass cut, walls the take-off of a drop (or, if it is
already walled, puts a checkpoint between take-off and landing), then the
track is re-judged. Walls of death only ever climb,
and every wall is followed by a checkpoint, for the same reason.
**No pad at the top of a climb** (`gen_daily.pads_on_climbs`): a pad where the
road levels off is a pad on a crest, the car goes light over it and only an exact
line touches it - Daily #9's last pad, after a 30% climb out of a tight corner,
was the report. More than a 10% grade in the 14 units before a pad drops the seed.

**Generate on a laptop, queue on the box**: the bot laps are QuickJS and the box
is memory-tight, so `--save dailies.json` locally, copy it up, and
`--load dailies.json` there (with `--replace-queue` to tombstone every generated
track still queued or sent back). Loading only builds each document once to
store its plan; nothing is judged again. Approving a generated row in `/admin/tracks` claims the next
free `daily_on` (`maker._next_free_daily`) and renames it `Daily #N` at
`daily-N` (`maker._number_daily`, one past the highest `daily-N` slug ever, so a
deleted daily's number is never reused). A queued one has no name of its own: it is
stored as "Daily (in review)" at `daily-draft-<seed>` (`gen_daily.QUEUE_NAME`).
An approved daily does not resolve before its day (`_resolve_user_track`), so
`/solo/daily-N` cannot be driven early. `/daily` serves today's. **Reviewing is a loop on the play page**: `/admin/review` opens the next
queued generated track (oldest first, `?after=<id>` to move on, wrapping) with
a review card in the HUD - Approve, Send back (needs a note) or Skip - and every
press lands on the next track. Send back sets `status = "needs_fix"` with the
note in `review_note`. **Reworking is `tools/daily_fixes.py` on the box**:
`list` the notes, `show` a document, then `put` a reworked one or `regen` a
fresh track in its place; both go through `gen_daily.judge` and back into the
queue. The server never calls a model to do this (see the root CLAUDE.md on
model APIs) - Claude does it in a session when asked. `/admin` itself is the
dashboard (`dashboard.py`); the full queue is `/admin/tracks`. Generated
tracks are kept out of the author's own Builder list. A day runs midnight to
midnight **Eastern** (`app.daily_date`), not UTC. Nobody has driven
these before review, which is why the review is a lap and not a glance.
**A daily's picture is taken by the reviewer's browser**, since the box that
generates dailies has no browser to photograph them in and could not afford one:
`snapCover` in game.js renders the whole lap from straight above (`coverCamera`:
long side across, sky off, background set to the ground's own colour so the
slab's edge vanishes) with no cars, at the share card's 1200x630, and it rides
on the Approve press (the
`cover` field; saved under the `daily-N` slug approval gives it). That PNG data URL is
over 1MB on a busy track, so the drive vhost needs `client_max_body_size 20m`
(set by hand Oct 2026, after Approve 413'd at nginx's 1MB default). A live daily
with none gets one the first time an admin opens it in solo (`maybeSnapCover` →
`/api/cover/<slug>`, which never overwrites). They are written to
`static/img/tracks/` beside the pool's covers, untracked and gitignored, so a
deploy's `reset --hard` keeps them and **a `git clean` would delete them**; to
retake one, delete the file and open the daily again. The switcher and the home
page show the plan view until one exists.
**A daily's world is grown to that photograph**: `trackmesh.coverFrame` widens
the ground and the tree scatter of any `daily-*` slug to the card's frame, or
the trees stop in a rectangle around the road. The extra trees come from a
second random stream, so none of the original ones move.
**Its share cards are drawn on the box**, by `ogcard.py` (Pillow) at
`/og/<slug>.jpg` - the name and the day - since a daily arrives after any deploy
and `shoot_og_cards.py` never sees it. A `?watch=` link on *any* track unfurls
into `/og/lap/<id>-<ms>.jpg`, the driver's flag, name and time over the track's
cover; the flags are PNG copies of the site's made by `tools/raster_flags.py`.
Tests: `test_generate.py`, `test_daily_board.py`.

### A daily made by hand

`tracks/special_dailies.py` holds documents written for one date, and
`maker.schedule_specials` puts them there at boot: it moves every daily from
that day on back by one, and the special takes the number of the one it pushed
out, so numbers and dates still run in step. Once per special (the row's doc
carries `special: <key>`), never on a day somebody has already raced, and never
after the day is over. Until its day starts, a deploy with a changed document
updates the stored one. Tests: `test_special_daily.py`.

**A special can have mesh code of its own**: `"special": "<key>"` in the document
reads `tracks/special_<key>.js`, a `scenery.js` registered under the key, since
the slug is a number it only gets when it is scheduled. `scenery_source` adds a
line aliasing it to the slug, for a browser holding an older `trackmesh.js`. New
Year 2027 is one: its road spells the year, and the drum it bounces off is a
`skin` cap drawn and collided by that file.

**An open-terrain daily is ground instead of road** (Redrock, the six in
`tracks/open_dailies.py`, and one `tracks/place_<name>.py` each after those). Every station is `skin` and the document says `free`,
so `buildTrack` collides none of the ribbon, and `DRIVE_LEDGE` in
`tracks/free.js` builds the ground from `pal.lie` (how far it is level each side,
then a bank or an edge) and `pal.slab` (arches and walls). The theme file is
colors, landmarks and the horizon. Its picture ships as
`static/img/tracks/special-<key>.png` and follows the row when it is numbered.
One runs every fourth day, with generated dailies between. **A day nothing special
holds is not moved by `SPECIALS`**, so to spread them out put the rows on their new
days first and ship the matching list after; then the boot finds nothing to do.
To swap two of them, reorder `SPECIALS`: until a day starts, its row keeps
its number and takes the track and picture the list now gives it.
Three checkpoints on a lap, as the generated dailies have: nearly every record
there cuts somewhere, and each checkpoint more forbids it. `_mark` is a
checkpoint's road without the checkpoint. Scenery placed by checkpoint number
(`F.S(k)`, `F.gates[k]`) moves when one goes, so place it by distance or remap it.
Water that moves goes in `ctx.flow`, whose corner colors are not colors: see
`flowing` in `trackmesh.js`. Nothing in it collides.
`tools/check_open.py` drives one every way before anybody else does.
An arch needs its crossing 40 units clear of both ends, or the upper ground leaks
onto the road below. `test_an_open_daily_can_be_driven_and_its_lap_stands` drives
each one and puts the lap past the anti-cheat.

Only an admin's save keeps the key, and a fork drops it along with `skin`.

## Traps

* **`track["scenery"]` is a boolean** — does this track have a `scenery.js`. The
  placement list is `track["placed"]`. Putting it on `scenery` reads as
  `true.length` in JavaScript, which is `undefined`, which is falsy: the scenery
  is never drawn and nothing says so.
* **`tracks.slug_is_available` returns `(ok, why)`**, not a bool. Reading it as
  one is a truthy tuple, which let every reserved and pool slug through —
  including `draft`, which is the slug every draft is driven under, so a row
  holding it would put draft laps on a real board.
* **Every top-level name in a bundled `.js` shares one scope.** `jsrt.py`
  concatenates `trackmesh.js`, `physics.js`, `course.js`, `scenery_kit.js`, every
  `scenery.js` and whatever a caller appends, with module syntax stripped. A
  `const clamp` in two files is `SyntaxError: invalid redefinition of lexical
  identifier`, and it does not name either file — it took out seventeen bot tests.
  `test_no_js_name_clashes.py` guards the whole bundle now. `var` would be worse:
  it redefines silently.
* **`moves.fingerprint` takes scenery in two shapes** — a placement *list* from
  the library or a baked-geometry *dict* from code. Reading one as the other is a
  500 on save.
* **A CSS `display` rule outranks the `hidden` attribute.** `#tabai { display:
  flex }` rendered the chat underneath whichever tab was open. Any tab with a
  `display` of its own needs `[hidden] { display: none }`.
* **`/make` and everything under it 404s in the portal build.** CrazyGames forbid
  a game offering its own login, and authorship without identity is not a thing.
