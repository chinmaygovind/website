# Drive: the HUD, the phone and the type

Read this before changing the in-game HUD, the settings/help sheets, the keys,
the touch controls, `sound.js`, or the type.

The site's own pages — the home page, `/solo`'s track switcher, `/account` and
`/leaderboard` — are in `pages-and-boards.md`.

- **The HUD is arranged the way Polytrack's is**, because it is the arrangement that
  keeps the middle of the screen empty: the clock is bottom centre, the split delta
  flashes directly above it at each checkpoint and fades, your personal best sits to
  its lower left and the speed to its lower right, with a speed bar under the lot.
  The corners are therefore free, which is the whole reason the touch controls fit.
- **Top left is where you are** - the track name, then what kind of session this is.
  Solo that is `Solo time trial`; in a room it is the room's *phase*, `Multiplayer -
  Free practice` / `Race about to start` / `Race in progress` / `Race finished`, which
  is the only place the phase is written down and is driven from one `PHASE_LABEL`
  table rather than a `setMode` call at each transition. **Top right is everything you
  can open**: the room drawer (rooms only), the track switcher, help, settings. Icon
  buttons and nothing else - plus, solo only, the medal times. In a room those are
  gone: a table of lap times floating over a race you are driving against other people
  relates to nothing on the screen. **The race buttons lead that row** (`.race-btns`):
  the host's red Start race pill, then End race (a stop square) and Resign (a door)
  as icons that open out into their question on the first press and act on the
  second. They were top centre until Sep 2026 - three full-size text buttons over the
  road, which on a phone ran into the track card and the FPS/ping card beside it. In
  the right-aligned row a button appearing only grows it leftwards into sky. Start
  race still must never be in the room drawer, which closes itself: it is the one
  thing everybody is waiting on.
- **On a phone the FPS/ping card sits beside the track card, not under it**
  (`body.touch #meters`, absolutely placed against `.hud-l`). In the column it was one
  more card above the map, and on touch the map follows the cards rather than sitting
  on the floor, so switching a meter on pushed the map down onto the item button and
  the steering pad. The top centre being empty (above) is what makes room for it.
- **Across the line in a race the car is not yours** (`autopilot`, driven while
  `raceIsRun()`): it follows the centreline and brakes gently to a stop, the same on
  every track because twenty-one of them end in no more road. Items and the R/T keys
  are refused for the same reason. `#finishBanner` flashes FINISH! and the time, then
  leaves "Waiting for others to finish" up until the results; `hud` takes it down
  on any frame `raceIsRun()` is false, so no way out of a race can strand it.
  **While anybody else is still racing, a viewer pill sits under it**
  (`updateSpec`, `S.spec`): the camera **stays on your own car** and the viewer
  names whoever it is on with their place and lap. Its arrows or left/right
  (free, since the autopilot has the car) step from you through everybody still
  racing in running order and back to you. A watched car crossing the line is
  held for `SPEC_HOLD_MS` so you see it finish, then the next one still racing
  is picked, or you; with nobody left the viewer goes. A remote car carries `grounded: true` only so `Renderer.follow` can
  take it.
- **Bottom left is the minimap with restart and last-checkpoint above it.** Those two
  used to head the settings sheet, which meant a menu you had to open to restart a run
  - which is the most common thing you do. They are hidden on touch, where the real
  buttons are under a thumb already.
- **The whole left-hand side is one flex column (`.hud-l`), and where the map goes
  is a `margin-top`.** `.hud-tl` and `.hud-bl` used to be two separately anchored
  boxes sharing that edge, so neither could know how tall the other was - and
  every layout that brings the map up out of the steering thumb's corner (touch,
  and `@media (max-height: 460px)`) had to clear the cards above it with a
  hardcoded `top`. **84px cleared the track card, and the Position card
  underneath it did not exist when that number was written**, so the map sat
  squarely on top of your race position on every phone, in every race. It
  survived because the position card is only shown once there are rivals on the
  road, so every screenshot anybody could take of the phone HUD was of a solo
  session and looked perfect. Now the map is simply the last item in the column:
  `margin-top: auto` puts it on the floor for a desktop and `margin-top: 0` lets
  it follow the last card everywhere else, both magic numbers are gone, and the
  overlap has stopped being a thing that can be expressed. Two things to know.
  **`.hud-bl` has to sit next to `.hud-tl` in the template**, not where it reads
  naturally in top-left/top-right/bottom-left order - `.hud-tr` was between them,
  and a wrapper spanning both makes `.hud-l` the containing block for its
  `right: 14px`, which puts the top-right stack 14px from the right of a 200px
  column. And `.hud > *` is what turns pointer events back on, so the wrapper is
  now that child rather than the cards: without `pointer-events: none` on it and
  `auto` on its children, a full-height column swallows every click down the left
  of the screen.
- **Settings is only settings.** Title, an X, and the things you set. The
  session controls moved to the HUD. It is **Splits and the ghost car, then
  Sound and Music, then the two ways out** - a white *View Leaderboard* beside
  the red *Exit Solo* / *Exit Multiplayer*, the red one last because it is the
  only control on the sheet that pressing again does not undo (and it names what
  it is leaving for the same reason - see below). Every label on it is **Title Case**, down
  to the state a switch is in (*Ghost: On*). It is also the one sheet wider
  than `.sheet.wide` (`.sheet.wide.settings`, 720px): its top row is four
  choices *and* a switch beside them, and in a room the four include
  *Provisional Pole*, which cannot be said in fewer words - at 620 they wrapped
  and left a hole under the switch.
- **Settings, the board and the track switcher are one `.panel`**: white,
  outlined, the middle 75% of the window (full screen on a phone), styled once
  at the foot of `style.css`. Moving straight from one to another
  (`body.panel-swap`, set in `closeOtherPanels`) crossfades instead of
  re-opening, which is what makes *View Others* smooth. The height is fixed and
  settings fills it with **more settings, not bigger ones**: four grouped lists
  on a 2x2 grid (Ghost | Audio over HUD | Display) where each group stretches
  to its row partner's height, so the four line up. White sheet and 2px-outlined
  groups like the other two panels - the warm grey was tried and did not match.
  Row height grows with the window past 800px tall, and the sheet fits without
  scrolling down to 1366x768. Splits has no *View Others* any more; in solo the
  sheet's *View Leaderboard* opens the in-game board (`#menuBoardLink`) rather
  than leaving the page. Tiles that stretched to fill were tried and
  rejected. Switches are `.pill` - not `.switch`, which is the room drawer's -
  and choices are `.seg`. The track switcher fits as many 210px-wide cards per
  row as the panel allows. Opening is 0.12-0.16s; slower felt sluggish.
- **The machine-local settings** (never sent to the account, like sound):
  Graphics (`drive.quality`), Field of View (`drive.fov`, 58/66/76 into
  `renderer.baseFov`), Camera Shake (`drive.shake`, `renderer.noShake` checked
  in `kick`), Tire Smoke (`drive.smoke`, checked in `tyreSmoke()` - crash dust
  and sparks still show), Speed Units (`drive.units`), Minimap
  (`drive.minimap`, hides the minimap's own `.card` - **not** `.maprow`, which on
  touch also holds the race position; hiding the row hid the position) and Volume (`drive.volume`, 0-1 over the
  master gain, so it covers music too). `render.js` and `sound.js` carry no
  cache token, so every new method call on them is guarded.
- **Graphics: Low / Medium / High** (`drive.quality`, local only - it is about
  the machine). `QUALITY` in `render.js` sets pixel ratio (0.7 / 1 / up to 2),
  antialiasing (off on Low) and rain density (25% / 50% / 100%). High is how the
  game always looked. Pixel ratio is live; antialiasing is fixed when the WebGL
  context is made, so it lands on the next load, and rain on the next track.
  `game.js` guards `S.renderer.setQuality` because `render.js` carries no cache
  token (see `tests/test_untokened_modules.py`).
- **Which lap you drive against and whether it is drawn are two switches.** They
  were one - the "Ghost" row, where picking a lap turned the car on and `Off`
  turned both off together - so the only way to stop a translucent car driving
  the line in front of you was to give up the split deltas as well, and the
  deltas are the half of a reference lap you actually read at 200km/h. Now the
  row is **Splits** (off / my best / world record / view others, and
  *provisional pole* in a room), named for what it is for, with a **Ghost:
  on/off** button to the right of it. `S.ghostMode` is the lap and
  `S.showGhost` is the car; `setGhostMode` no longer touches the second one and
  a test asserts it (`test_picking_a_lap_does_not_turn_the_ghost_car_back_on`).
  Both are remembered, under `drive.ghost` and `drive.ghostcar`. In a room `my
  best` still means your best lap of *this* practice session, and `ghostOn()`
  still hides every ghost for the whole of a race.
- **Two switches, two keys: `K` is which lap, `G` is whether it is drawn.** They
  shared `G`, which stepped through the laps and left the car reachable only from
  the settings sheet. `K` steps through `GHOST_CYCLE` (off, my best, world record;
  plus provisional pole in a room) rather than toggling the last one back on, and
  a lap chased off the board is deliberately not in the cycle, so pressing it
  leaves that lap. `G` is a plain toggle, because with two states landing on the
  one you meant should not depend on where you started. **`K` and not `P`** - `P`
  has always changed track, which is the more common thing to do and the harder
  muscle memory to move; `K` is admitted to have no mnemonic, and every letter
  with a claim on "splits" or "lap" is a driving key or already taken.
- **The defaults are your own best lap and no car**, for somebody who has never
  opened the sheet: `storedGhostMode()` falls back to `me` and `drive.ghostcar`
  to `false`. **The car used to default on.** A first lap of a track is one you
  are reading, and a translucent car driving the racing line through it is in
  front of the road rather than beside it - while the deltas, which are the half
  of a reference lap you can read at 200km/h, cost nothing to leave on. So the
  two halves of the old single switch now default differently, which is most of
  why splitting them was worth doing.
- **Nothing but you may write your splits choice, and four things used to.** All
  of them were the same shape - the *setting* said one thing and the road did
  another, with the setting telling the truth about what you had chosen and a lie
  about what you were chasing:
  - **A new PB.** `/api/run`'s handler called `loadGhost('me')` unconditionally, so
    setting a personal best swapped the ghost to your own lap while the row still
    read *World Record*. It never touched `S.ghostMode`, which is why it looked
    like a lost setting rather than a bug. Now it reloads only when the mode is
    `me`, plus the one genuine case: taking the record makes a `wr` ghost stale.
  - **Opening a lap off the leaderboard.** `run` is not a standing choice and
    `storedGhostMode` cannot restore it, so it was filed as `me` - which meant
    chasing one lap from the board permanently rewrote a `wr` preference. `run` is
    no longer written at all.
  - **Switching track.** It hid the ghost car with `remember: false`, so the stored
    preference still said *on* while the road had no car. That was defended as
    "somewhere new is somewhere you are looking at rather than attacking", which is
    a fair thing to want and the wrong way to get it: a setting that turns itself
    off when you go somewhere is not a setting. Gone.
  - **Arriving anywhere at all**, which is the one the account store found.
    `loadTrack` re-applies the mode it already has, and both landing on a page
    and switching track go through it, so the write there was your own setting
    being handed back to itself - harmless while it was a `localStorage` line and
    three wrong things once it was a request: a POST to `/api/prefs` on every
    page load, the `me` that a chased lap falls back to filed as a standing
    choice, and a `pole` picked in a room rewritten to `me` the next time you
    opened a time trial, since `storedGhostMode` filters `pole` out there. It is
    `remember: false` now, like the ghost car beside it.

  Five tests pin this group, and one of them is worth knowing about: the first
  version of the `run` test asserted `"mode !== 'run'" in body`, which **passed
  with the fix reverted**, because that comparison also appears three lines up
  clearing `S.ghostRun`. It now parses the guard on the `rememberPref` call
  itself. A source-reading test that cannot fail is worse than no test, and that
  one proved it by not failing.
- **Storage is `localStorage` for everybody, and `drive_prefs` as well for an
  account.** The local copy is still the primary one and is written on every
  change, because Drive is playable with no account at all and a per-user table
  alone would leave every guest without a memory. What the table adds is the half
  `localStorage` cannot do: the settings follow the *person* rather than the
  browser, so they survive moving between machines and are the same on both sides
  of a login. The two stored that way are the splits mode and the ghost car -
  the two that change what the road looks like - and the allow-list saying so
  exists twice on purpose, as `ACCOUNT_PREFS` in `game.js` and `PREF_SPEC` in
  `app.py`, because the client decides what to send and the server decides what
  it will keep. Four things about it:
  - **The account answers first.** `accountPref()` is consulted ahead of
    `localStorage` in both `storedGhostMode` and `storedFlag`, so a machine you
    have never driven on - or one somebody else set up - is not the answer.
  - **`CFG.prefs` is `null` when the account has never chosen**, and that is a
    different thing from `{}`. It is the one case where the settings sitting in
    this browser are adopted as the account's (`adoptLocalPrefs`, once, at boot),
    which is what stops this landing as "everybody who was already playing lost
    their settings". An account with a row is never overwritten by the machine.
  - **`/api/prefs` is POST-only and merges.** The page embeds what it needs in
    `DRIVE_CFG.prefs`, so the settings are right on the first frame rather than a
    request later - the same reason the livery comes down with the page - and
    every one of the three play modes has to pass `prefs_json`, because a mode
    that forgot would render a Jinja blank into the config block and the game
    would not boot at all. A guest gets a 401, which is what stops the client
    posting into the void rather than a refusal to let them choose.
  - **Sound, music, FPS and ping stay local**, and that is a judgement rather
    than an oversight: muting a game is about the room you are sitting in, not
    about you. Adding one is a line in each allow-list.
- **A car nobody is driving goes quiet, and the curve is the design.** The
  engine is a loop, so a stationary car hummed for as long as the tab was open:
  park on the line, go and read something in the next window, and it was still
  humming an hour later. The moment `isDriving` in `sound.js` reads false -
  no throttle, no movement above a crawl, not in the air - the engine starts
  going away, and any of the three brings it back inside two frames (`WAKE_TC`),
  because a fade-in is a key press being answered late. **Rivals get the same
  rule from the same function**, since a room where nobody has pressed anything
  is seven of these, not one.
  - **It is an exponential decay, which is a straight line in dB.**
    `setTargetAtTime` loses 8.7dB per time constant whatever it started at, and
    hearing is logarithmic, so constant dB per second is what a fade has to be
    to sound like one steady movement rather than an event. The alternative
    everybody tries first, a straight line in *amplitude*, is the one that
    audibly does not work: -6dB at its own halfway point and -20dB at nine
    tenths, so it holds near full level and then falls off a cliff. At
    `IDLE_TC` = 2 the engine is -6dB by a second and a half, half gone by three
    seconds and inaudible around nine.
  - **There is no hold in front of it, because the head of the curve is one.**
    It used to wait five seconds at full volume and then drop in under three -
    the same total time arranged the worst way round, where nothing happens and
    then something obviously happens. Stopping for half a second costs 2dB and
    comes straight back, so a wall, a spin or the top of a hairpin never needed
    protecting by a timer.
  - **And it darkens as it goes, rather than only getting smaller.** Distance
    eats high frequencies first and an engine coming off the load loses its top
    end for real, so the lowpass closes to `IDLE_HZ` on the way down and the
    load whine - the highest thing in the car - is given half the time constant
    and leaves first. What is left at the end is the bottom of the engine going
    away. Gain on its own reads as somebody turning a knob.
- **Your own engine is 25% quieter than the rest of the field's, and that is
  the music's doing.** `engGain` is `0.15 + throttle * 0.10` (0.08 airborne) and
  the load whine scales with it; both were a quarter higher until the songs were
  normalised, and a song that now holds a steady level everywhere had nothing to
  hold it against. **The cut is the engine and the whine and nothing else** -
  tyre squeal, wind, the slipstream, the clanks and `RIVAL_BUS` all keep their
  level, because those are information (you are sliding, you were hit, somebody
  is alongside) and the engine is texture. The consequence to know is that a
  rival at full throttle right beside you is now marginally louder than your own
  car, which is the intended reading of a mirror and not a bug to tune out.
- **The other half is a hidden tab, and the idle fade cannot reach it.** Every
  gain in `sound.js` is moved by `engine`, `draft` and `rivals`, all three of
  which are called from the frame loop - and rAF stops in a background tab while
  the audio clock does not, so alt-tabbing at full speed froze every one of them
  exactly where the last frame left it and the car you were no longer driving
  roared on behind whatever you had gone to look at. `visibilitychange` calls
  `Sound.sleep`, which fades them from the audio clock **at `SLEEP_TC`, quicker than a
  resting car** - the two are not the same event, and a couple of seconds of a
  race somebody walked out of is enough - and `Sound.wake` puts
  the rival bus back while the next frame restores the rest - to what the car is
  doing *now*, rather than to what it was doing when you left. It is
  deliberately **not** `blur`: another window on top of this one is still a
  game being played and still worth hearing. **`sleep` does not touch the sfx
  bus**, which belongs to the mute switch; two things writing one gain is how a
  mute ends up stuck on.
- **A replay sounds like the lap it is playing.** Nothing steps a car during a
  replay, so watching used to be silent about the thing on the screen and loud
  about the thing that was not - your own parked car held whatever note it had
  when you pressed Watch. Both halves are the same fact, and the replay itself
  is what knows: a ghost frame carries the pose *and* the flag byte the lap was
  recorded with (`Run._recordGhost`), the same byte the live cars put on the
  wire. So `updateWatch` drives the engine off the speed it already measures
  for the camera and off `f[7]`: braking is off the power, `DRIFT` is tyre
  noise, `AIR` lifts it. **Through your own engine rather than a rival voice**,
  because the camera is riding that car and a panner would put it somewhere out
  in the world. There is no throttle recorded and none is needed - not braking
  and not crawling is on the power, the rule the live cars already use - and a
  seven-wide lap from before the flag byte reads every state false, which is a
  car that is driving, which is what it was. The subject only: the rest of a
  race replay's field is still silent, and the live room stays silent too
  (`rivals(null)`), because a camera on somebody else's lap is not where any of
  that is happening. `tests/test_watch_sound.py` drives the real `updateWatch`
  through QuickJS for the mapping.
- **Sound and Music are two switches because they are two buses.** `Sound.sfx`
  carries the car and the world, `MusicPlayer`'s own bus sits beside it under the
  master, and `mute` is the sfx gain rather than the master's - so muting the
  game leaves the music playing and vice versa, which is the only reading of
  two switches that is not a lie about one of them. Both are remembered
  (`drive.sound`, `drive.music`), which the mute never used to be. **Sound
  defaults on and music defaults off**: the engine is what the game sounds
  like, and a song over the top of it is something you ask for. `start` now
  declines to build a context only when *both* are off, since somebody driving
  muted with the music on still needs one.
- **The music is a file per track, and it is the one thing here that is not
  synthesised.** It used to be: four bars of A minor under a sixteenth arpeggio,
  the same four bars on all twenty-two tracks, played on the oscillators the
  clanks are. Now a track has a song, and the engine for it is `music.js` -
  `sound.js` sees only a bus and two calls (`setSong`, `musicTick`).
  Five things about it are load-bearing.
  - **The song follows the track from `loadTrack`, not from page load.** The
    switcher swaps worlds without a navigation, so that function is the one
    place that sees both arriving and switching. A slug with no manifest entry
    - a draft out of the editor, anything user-made - stops the music rather
    than leaving the last track's song playing over a different one, which is
    the failure actually worth preventing. **`music.json` is fetched with
    `cache: 'no-cache'`** because nginx gives `/static/` an hour's `max-age`
    and the manifest carries no `?v=`: without it, a song added for a track
    stayed silent for anyone who had loaded Drive in the hour before, which
    looks exactly like the file missing. Every track in the pool has an entry,
    so that case is a player's own track and not one of ours.
  - **Two `<audio>` decks, ping-ponged, rather than one with `loop = true`.**
    A looping element restarts at a hard cut, and a song trimmed to an
    `in`/`out` pair has a ringing tail at one end and a cold start at the
    other, so butting them together clicks. The loop is a crossfade between the
    two decks instead. **Both are cued with the file up front**: a deck handed
    its `src` at the crossfade has no metadata yet, so its seek to `in` is
    deferred to `loadedmetadata` while `play()` has already started it at 0:00
    - every song with an `in` came round the first time at the top of the file.
  - **Streamed, not decoded.** `decodeAudioData` on a five-minute song is fifty
    megabytes of float32 and several seconds of main thread; a
    `MediaElementAudioSourceNode` is neither. The cost is that nothing can see
    the samples, which is exactly why the loop points are hand-written in the
    manifest rather than found by analysis. An element may be attached to a
    media-element source **once, ever**, so the decks are built once and keep
    their nodes for the life of the page.
  - **The service worker must never cache `/static/audio/`.** An `<audio>`
    element fetches with `Range` and gets a 206 back; putting one of those in
    the Cache API throws, and a cached slice that did land would be served back
    as if it were the whole song. `sw.js` returns early on that prefix.
  - **The songs are normalised to -17 LUFS in the file, and the loudness you
    actually hear is made up at the bus.** They arrived as twenty different
    masters measuring -6.8 to -19.8 LUFS - DK Summit was four times the
    perceived loudness of Wario's Gold Mine, so any Music setting that suited
    one track was wrong on the next. They are now within 0.33 LU of each other.
    **-17 rather than something louder because the normalisation is a plain
    gain and nothing else**: these are loudness-war masters with no headroom
    left - fifteen of the twenty peaked *above* 0 dBFS - and the tightest of
    them, Slider at -0.10 dBFS, can take only 0.9 dB before it clips. -17 is
    the loudest a linear gain can make the whole pool without touching one
    song's dynamics, so nothing is limited or compressed and no song's
    character moved. The level given up in the file comes back as `LEVEL` in
    `music.js`, which is **1.35, deliberately above 1**: a gain node in a float
    graph has headroom a 16-bit file does not, and -1 dBTP x 1.35 x the
    master's 0.55 is 0.66 of full scale. Wario's Gold Mine is the one song that
    lands at -17.31 rather than -17.00, because its peak reached the ceiling
    before its loudness reached the target; 0.3 LU is inaudible and clipping is
    not.
- **A daily plays its look's music, not its own slug's.** `from_document`
  copies `generated.look` onto the track as `music`, and `loadTrack` asks for
  `track.music || track.slug` - so a daily in Frost's colours plays the frost
  playlist. The four daily-only looks (`autumn`, `blossom`, `savanna`, `neon`)
  have entries of their own; `test_every_daily_look_has_music` fails if a new
  look is added without one.
- **A track can have a playlist instead of a song** (`{"playlist": "f1"}`,
  songs under the manifest's top-level `playlists`). The first song is a
  weighted random pick (`weight`, default 1), and each crossfade goes to a
  different song rather than looping, so the idle deck is cued with the *next*
  song, not the same one. A song change crossfades over `SWITCH_FADE` (4s) on
  a linear ramp; the loop seam's short exponential ramp sounded like a cut
  between two different songs. **`setSong` with the same playlist name is a no-op**,
  which is what keeps the real circuits on one song as you drive between
  them (two pools, `street` and `f1`); that replaced the three circuits sharing `f1.mp3`. A deck that hits the
  end in a background tab advances too. The now-playing card shows each new
  song through `onsong`.
- **The now-playing card is a credit before it is a feature.** The music is
  other people's work, so `#nowPlaying` names the artist and title from the
  manifest and the whole card is an anchor back to the video, `target=_blank`
  because leaving mid-lap is not what a credit should do to you. It shows on
  entering a track with the music already on and on turning the music on - the
  two moments the answer to "what is this?" changes - then goes away on a
  timer. It never shows with the music off, and `pointer-events` follows the
  visible state so a faded card is not an invisible link over the road.
- **The menu song arrives four times more slowly than a track's**, at a time
  constant of 1.2 against `ENABLE_TC`'s 0.3, so it is most of the way up after
  about three and a half seconds rather than one. The short fade is right on the
  play page and only there: you turned the music on from a settings sheet with a
  car in front of you, and a song that takes four seconds to appear reads as the
  switch not having worked. A menu has nothing else happening, so the song is
  free to be an entrance. **Only the arrival is slowed** - `enable(false)` keeps
  `ENABLE_TC` whichever player it is, because a button you press should answer
  you, and a four-second fade-out on a mute button reads as a broken one.
- **The menu pages get the menu song, and it carries across navigations.**
  `menumusic.js` is on every page via `base.html` and **self-gates like
  `portal.js`**: the play page defines `window.DRIVE_TRACK` and owns its own
  music, and two AudioContexts on one page is two songs at once. **`/lobbies`
  plays `lobbies` instead** (MKWii's Competition Menu), with its own resume key
  so walking between it and the other menus does not carry one song's position
  into the other. These are separate page loads rather than an SPA, so "carries on" is reconstructed -
  each page writes where the song had got to and when into `sessionStorage`,
  and the next resumes at that point plus the wall-clock gap, wrapped back into
  the song's own `in`..`out` window. Nothing starts until the page is clicked,
  because no browser will build an AudioContext before that.
- **The world-record ghost has to be a lap that can be shown.** `?who=wr` took
  the fastest row and served whatever replay was on it, but a row keeps its
  time whether or not a ghost was stored beside it, so one old replay-less row
  made "world record" report that *nobody had set a time here* on a track with
  a full board. It now filters on `DriveTime.ghost`. Every other way in already
  only offered laps with a replay - the board sends `has_ghost` and hands back
  an id - which is exactly why "view others" worked where this did not. The
  message distinguishes the two facts now: no record at all, or a record with
  no replay. **There were two bugs wearing the same message**, and the second
  outlived the first: `loadGhost` clears the ghost and then *awaits* the
  request, while `setGhostMode` writes the line under the buttons
  synchronously - so the line was always written during the half second when
  there was reliably no ghost, and said so however good the answer turned out
  to be. It is written again when the request settles, guarded on the mode and
  the track still being the ones that asked (click two ghosts quickly and the
  slower reply must not land on the newer choice). `?ghost=off|me|wr` picks a
  standing choice by name - ids are digits, so the two cannot collide - which
  makes a ghost setting linkable and, with `--dump-dom`, checkable without a
  browser to click in.
- **There is one panel in front of you, and opening another replaces it.**
  Settings, the controls sheet, the board and the track switcher are four
  overlays over the same road, and no arrangement of two of them reads as
  anything but a mistake. They used to know about each other **in pairs**, and
  only in the pairs somebody had happened to hit: settings closed controls,
  controls closed settings, the board closed settings. Nothing closed the
  switcher and the switcher closed nothing - so `P` over the board, or `L` over
  the controls sheet, put two sheets up and left the one underneath to reappear
  when the top one was dismissed. `closeOtherPanels` is now the single answer and
  it lives **inside the four toggles**, which is what makes it true for every way
  in: the keys, the four buttons in the corner, `?panel=`, and the *View Others*
  chip inside settings, which opens the board from a sheet that then has to get
  out of the way. It only ever runs on the way *open*, or closing one would
  re-enter it. `tests/test_panels.py` drives the real functions through QuickJS
  over all sixteen ordered pairs, so a fifth panel added without a line in
  `closeOtherPanels` fails eight times rather than passing quietly.
- **The way out says what it is a way out of.** The red button at the foot of
  settings is *Exit Solo*, *Exit Multiplayer* or *Back to Room*, never a bare
  "Leave". It was the one label on that sheet that did not say where the press
  lands, and the three destinations are genuinely different places - the lobby
  list, the Drive home page, or back into a seat that was never given up.
  Somebody who opened settings mid-race to turn the music down was one ambiguous
  red button away from ending it.
- **Escape closes what is in front of you before it opens anything.** It works
  innermost first - a replay, then a panel opened from another panel, then the
  panel itself - and *then* means "open settings". The controls sheet was
  missing from that list, so pressing Escape while reading it opened the
  settings sheet on top: the one key everybody presses to get out of something
  put something else in the way.
- **`O` is Escape's second key, because in fullscreen Escape is not ours.** The
  browser takes it to leave fullscreen and the keydown never reaches the game, so
  the one key that gets you out of a panel goes missing exactly when the game
  fills the screen. `O` for Options, and it sits in the same right-hand cluster
  as every other panel key - H, K, L, O, P. It is a full alias rather than a
  "just open settings" key: it runs the same `onEscape` chain, so somebody who
  never presses Escape still closes the board and the switcher with it. The
  controls sheet says `Esc / O` and so do the tooltips on the gear and on the
  settings sheet's X.
- **Save states are `C`, `R`, `Shift+R`, `1`-`9` and `J`, plus two HUD buttons.**
  `C` freezes the car, the run and the ghost into a slot and `R` puts you back
  there at the same speed with the clock reading what it read; the digits pick a
  slot, and `J` is the panel. Solo only, drafts included - in a room you would be
  teleporting past cars that are really there.
  - **`R` means two things and which one depends on whether a slot is active.**
    With none active it is the restart it has always been; the moment you press
    `C` it becomes the restore. That is the right way round because the restore
    is what you want twenty times a minute while drilling a corner and the
    restart is what you want twice an hour.
  - **`Shift+R` deactivates rather than restarting, and that is the way out.**
    It clears the *selection* and resets the run; the slot stays in the panel.
    Without it there is no way back to a plain `R` that does not involve deleting
    work you spent the session placing - and somebody who just wants to go for a
    time should not have to. A digit or another `C` makes a slot active again, so
    nothing is lost either way. The controls sheet lists `R` on two rows for that
    reason: it genuinely is two keys.
  - **The two buttons sit with restart and last-checkpoint, on both clusters.**
    A bookmark-with-a-plus makes a state and a list opens the panel, beside the
    other two because they are the same kind of thing - the ways of not driving
    the whole lap again. They are in the touch cluster as well as the desktop
    one, and that is not a nicety: a phone has no `C` and no `J`, and drilling
    one corner is exactly what somebody on a phone wants, since they are not
    going to drive Big Red end to end with their thumbs. All four doors go
    through `saveState`/`toggleSaves` rather than repeating the rules, so the
    phone cannot grow its own idea of when a save is allowed.
  - **`M` was briefly taken for the panel and was given back.** It mutes in solo
    and opens the chat in a room, as it always has.
  - **The `PRACTICE` badge sits on the clock, and it is not decoration.** A
    restored run reaches no board, wins no medal, sets no personal best and
    becomes no ghost, so a fast time with nothing over it would read as the game
    losing your lap. Amber rather than red: the run is not an error, it is just
    not a lap. It is lit exactly while `Run.tainted`, which has three
    transitions - a restore sets it, and `Run.reset` and `Run.start` clear it.
  - **It is under the one-panel rule like everything else.** `closeOtherPanels`
    and `syncPaused` both know about it, so opening it closes the board and the
    switcher, `Escape` closes it, and the car does not drive on underneath it.
    Missing from either list is the bug this shape exists to prevent - the
    controls sheet was once missing from the `Escape` chain, and pressing Escape
    while reading it opened settings on top.
  - **The panel lists every track's states, not just this one's.** A slot
    outlives the session that made it and follows the account to another
    machine, so there has to be one place that shows what you are carrying
    around; otherwise the only way to find a state on a track you have not
    driven for a week is to go and drive it. Rename, use and delete are per row;
    **Clear all** is the one destructive button and it is the only thing in the
    foot.
  - The rules about what a state contains, what refuses to restore, and why a
    practice lap counts for minutes and kilometres but not for the board are in
    `docs/runs-and-scoring.md`.
- **The `?` sheet is Controls, and it is the controls and nothing else.** It
  used to open on a one-line description of the track and close on two
  paragraphs about grass and crests, which is reading matter in front of
  somebody who pressed it to find
  out which key drifts. **The table follows the device, the session and whether you have a car** -
  three pairs of classes and one mechanism: `.keys-only`/`.touch-only`,
  `.solo-only`/`.room-only`, and `.drive-only`/`.watch-only`, so it never
  describes controls you do not have. A replay gets its own two tables (the
  transport, and the four buttons on a phone) in place of the driving ones, and
  the save-state rows are in them only outside `/race/<id>` - a save state is
  solo's, and there is no car of yours on that page to put anywhere.
  **The save-state buttons themselves are `{% if mode == 'solo' %}` now** rather
  than `!= 'room'`, which was never the same question and let them onto the
  replay page as four controls that could not work. It is `savesEnabled()`'s own
  test, so the template and the rule agree by construction.
- **Watching is not driving, but it is not nothing either, and the line between
  the two is what the HUD keeps.** `body.watching` hides what is about *your run*
  - the clock, the delta, your personal best, the speed - and keeps what is about
  the track and the recording: the minimap, the four session buttons over it, and
  the panels in the top right, which are as openable while watching as while
  driving. The camera reads its speed and orientation back off the ghost's own
  motion, since a replay carries neither. It refuses to start mid-race: it parks
  your car and stops your pose going out, which in a race would leave a
  stationary obstacle with your name on it.
  - **It used to hide all of it**, which was right while a replay was a clock
    that ran and looped, and stopped being right the moment there was anything to
    operate. The four buttons over the map are the same four, doing the same four
    things in the only currency a replay has - restart the lap you are watching,
    go back to the checkpoint the *driver* went through, save where they are,
    open the panel - so `restartRun` and `backToCheckpoint` answer for a replay
    at the top rather than each of the four doors (the key, the HUD button, the
    phone's button and Retry) growing its own idea of what those words mean.
- **A replay is a transport now: play, a scrubber and a speed.** The corner you
  are trying to see goes past in a fifth of a second at racing speed, and the
  only way back to it was to sit through the rest of the lap. It is three pieces
  of state - `playing`, `t` and `rate` - and everything on the bar reads those
  three through one `syncWatchUi`, for `syncPaused`'s reason: six things move the
  clock, and a play button that is a lie because one of them forgot is the
  failure this shape cannot have. **Nothing writes `w.t` except `watchSeek` and
  the one line in `updateWatch` that advances it**, because a seek that forgets
  to clear the per-car `prev` reads the distance jumped as speed - a scrub to the
  far end heard as an engine at several thousand km/h.
  - **It stops at the flag rather than looping.** A bar that never stops moving
    cannot be read, and a replay that starts itself again is one you have to
    catch. Play, or R, puts it back on the line - and pressing play *at* the flag
    starts it again rather than doing nothing, since that is what the button
    looks like it should do.
  - **A seek pauses and does not un-pause.** You moved the film to look at
    something, and running on from where you stopped is the picture being taken
    away again.
  - **The playback rate is one multiplication, in `updateWatch` and nowhere
    else**, and the speed the camera and the engine are handed is **divided back
    out by it**. That is the difference between a speed and a distance per frame:
    at 0.25x the car covers a quarter of the ground in the same second, so
    without it every number downstream would say the car had slowed down. What
    slowed down is the film. Slow motion sounds like the lap it is.
  - **The seven speeds are a list, not a range** (`REPLAY_RATES`), because a
    speed you scrubbed to is a speed nobody chose and 1.37x reads as a fault.
    Behind one chip rather than as a row of seven: a row is most of the width of
    a phone and six of them are wrong at any moment.
  - **The ticks on the bar are the checkpoints**, off whichever car the camera is
    on. They are what makes a scrubber readable - an undifferentiated bar of lap
    is something you hunt along - and they are most of why T is worth having
    here. They come from the **stored splits** wherever there are any, since
    those are the clock the game stamped at the moment of the crossing; a race
    replay has none (`/api/race` carries poses and finishing times and nothing
    else) and `replayGates` finds them instead by walking the recording along the
    ribbon. **Along the ribbon rather than through the gate planes**: `Run`'s
    gate test needs the car inside a gate's mouth on two consecutive samples,
    which is true 120 times a second and not true at 15Hz - a car doing 200
    covers most of four units between frames and would step straight over one.
  - **Two laps off the board play side by side.** *Compare* on the bar opens
    the board with `S.picking` set, where a press on a row is the whole choice
    (`pickCompare`), and the board row's own *Watch Replay* reads *Compare*
    while a lap is playing. Either puts that lap on the road beside the one the
    camera is on (`watchLaps`); a third replaces the one the camera is not on.
    **The bar's second row does not change shape for any of it**: a lap's chips
    sit where the caption used to be, fixed width with the name ellipsed, and
    Compare, Share and Exit are one width at the right. A race keeps its
    caption and gets its field as a third row; a phone keeps the old wrap
    (`.watch-head` is `display: contents` there). Everything
    after that is the race replay's own - the chips, the camera switch, the
    place readout - because two laps on one clock is a two-car race. The link
    is `?watch=<id>&vs=<id>`, and Share writes it.
  - **Share is a copy and says so.** A copy mark and the word, next to the
    driver's name because the name is what it is a link *to* - a lap off the
    board is `/solo/<slug>?watch=<id>`, and a race replay is the page you are
    already on. It is **the clipboard rather than `navigator.share`**, which is
    where it parts company with the results screen's `shareLap`: a button
    wearing a copy glyph that opens a sheet full of apps has lied about what it
    does. That also means there is always a toast - an OS sheet is its own
    feedback and a copy has none, so a silent copy is a dead button. A replay
    with no address (a ghost handed over by a room) is not offered one.
  - **The bar is sized off what is left of the floor**, not off the viewport:
    900px centred on a 1280px screen runs through the minimap on one side and
    the input pad on the other. On a phone it is inset by the thumb pads' own
    width, written the same way the pads write it, because the play button was
    otherwise underneath the left steering arrow.
  - **And on a phone it is a wrapping row, not a stack.** A landscape phone is
    about 390px tall with the car in the middle of it, so every row this bar
    keeps is a row over the thing being watched: at desktop sizing it was 94px in
    a time trial and **133px - a third of the screen - in a race replay**, whose
    top edge landed exactly on the car. The transport and the two buttons beside
    it are each about a third of the width between the thumb pads, so they share
    one line and the chips take a line of their own (`flex-basis: 100%`);
    somewhere narrower than all three fit, it wraps back into the stack it used
    to be. With everything drawn smaller that is **40px in a time trial and 67px
    in a race replay**, 10% and 17%.
    - Three things go rather than shrink, each because the screen says them
      twice: the *total* time (the position is the number that moves), the word
      on the Share button (the mark is a control everybody knows), and - in a
      race replay only - **the "Watching X" caption**, because the chips
      underneath name everybody with the camera's own chip lit. That last one is
      `body.watch-many`, set by `renderWatchBar`, which is the one place that
      already knows whether there is a list of names.
- **The input display is what the driver was pressing, and it is a ninth value on
  a ghost frame rather than a guess.** Four keys in an inverted T with a space
  bar under them, bottom right, mirroring the map bottom left - the shape the
  keys make on the desk, so it is read without a legend. On a phone there is no
  second pad: the pedals and arrows already there light up instead, which is the
  same byte in the shape that phone's own hands use, and `bindInput` refuses to
  write `touchDown` while `S.watch` is up so they are a readout rather than
  controls.
  - **The flag byte could not answer this and it is worth knowing why.**
    `FLAG.DRIFT` is the car *sliding*, whether or not anybody asked for it, and
    there is nothing in that byte about steering or the throttle at all. So a
    ghost frame is nine wide now: the ninth is `inputByte`, the same five bits
    the verifier's input stream is written in, so there is one definition of what
    a driver's hands are and `test_verify.py` already holds it against
    `runcheck.input_byte`. `docs/runs-and-scoring.md`.
  - **Every lap already on the board is older than that, and so is every race
    replay** - a race is built from the live pose stream, which has never carried
    inputs. Those are *inferred* from the motion instead: brake off the flag
    byte, throttle from not-braking-and-moving (the rule the engine note already
    uses), and steering from how fast the car is turning about its own vertical,
    with a deadband so a straight does not flicker. **The pad says which of the
    two it is drawing** - a small *Estimated* under it, and only there - because
    a pad that never explains itself is a pad you can believe.
  - **The inferred handbrake is gated on `FLAG.BRAKE`, and that gate is a proof
    rather than a guess.** `Car.braking` is `(brake && moving forwards) ||
    handbrake`, so the handbrake sets that bit *unconditionally* - which means
    the bit being clear says the handbrake was **not** down, whatever the car is
    doing. It is also the one input the flag byte has ever carried, which is why
    it is what the tail lamps are wired to.

    So: braking and sideways is the handbrake, braking and straight is the brake,
    and not braking is neither. The two inputs share the one bit and cannot be
    told apart directly, but a car slowing on the driver's say-so that is also
    out of shape is the shape of a handbrake pull.

    **`FLAG.DRIFT` on its own is worthless here and it took two goes to stop
    using it.** It is `slip > 0.35`, which any hard corner produces. Drawing the
    whole slide gave 5.8 seconds of held space bar on BotTyler's Big Red lap,
    one stretch of it 1.2s; pulsing at each slide *onset* instead gave 21 taps,
    and the driver's hands are provably off the key for **19 of them**. The gate
    gives 3 pulls - 0.60s, 0.13s and 0.47s - which is a driver using it at three
    corners. Both wrong versions were caught the same way and it is the check
    worth keeping: the bar and the lamps read the same bit now, so a pad that
    disagrees with the car beside it is a bug you can see without instrumenting
    anything.
  - **The pad's speed comes from the recording, not from the camera.** They are
    the same number while the replay is running and nothing like it when it is
    not: paused, the car does not move between frames, so the camera's measure is
    an honest zero about a still picture - and the pad read it as a driver who
    had stopped, dropping the throttle on exactly the frame somebody paused to
    look at. `recordedSpeed` asks the frames instead. The camera keeps its own
    measure and only falls back to this on the frame after a seek, where there is
    no previous frame to measure against.
  - **The amber is the phone's, and the desktop pad has none.** They are one
    byte drawn for two readers. On a phone it is on a *control*, under a thumb
    that asked for one thing and got another, so it has to be obvious a different
    thing was asked for or the slide reads as the car misbehaving - the rule the
    driving buttons have always been under. The desktop pad is a picture of a
    keyboard, where a held key is a held key: a second colour for one of the five
    is a distinction to learn for nothing, and it made the one key that is purely
    a readout look like a warning. The phone's three go amber only while *also*
    being held, or one handbrake lights both arrows and the pad says the driver
    is turning two ways.
- **Escape works top of the screen down, and the replay is at the bottom of that
  list rather than the top.** It used to be first, which was right while watching
  took the whole HUD away: there was nothing that *could* be over a replay, so
  "innermost" and "only" were the same sentence. Now the corner buttons are back
  and C, J, L and P all work while watching - so Escape over the save-state panel
  did not close the panel, it **ended the lap you were watching**, which is the
  one thing in that chain a keypress cannot undo. Order: the speed menu, the four
  panels, the replay, then "open settings".
- **`S.paused` is derived in one place** (`syncPaused`), from whether any panel is
  open, and only solo. Four panels each assigning it meant closing any one of them
  unpaused a game with another still open, and the car rolled away behind the sheet you
  were reading.
- **The start hint is shown once per session.** It tells a new player the one thing
  they cannot guess; by the second run it is a label floating over the road on every
  restart. Remembered in `sessionStorage`, so a reload does not restart the lecture,
  and the touch and keyboard wordings are two spans switched by `body.touch`.
- **The first visit gets two more things, and they are once-*ever* rather than once
  per session.** The start hint above says which key drives; neither of these is
  about the keys. `#firstBanner` is a pill at the top centre on the first visit to
  Sunrise - which `_last_track` makes the track a first visit lands on - saying
  what the clock is for, and it fades itself after nine seconds. **It had a third
  line naming the keys and that line is gone**, which is what this paragraph
  always claimed and briefly stopped being true of: the start hint says the same
  thing a few pixels lower and is timed to the moment it is wanted, on a touch
  device the two wordings were nearly the same sentence, and the key caps were
  what wrapped the pill to four lines on a phone. Keys have one home on the play
  page and it is the hint. `#tour` is four
  labels with elbow arrows over the first results sheet, pointing at the
  leaderboard, the switcher, the controls and settings: four 38px icons that carry
  most of the game and that nothing had ever pointed at. `localStorage`
  (`drive.seen.goal`, `drive.seen.tour`) and not `sessionStorage`, because a reload
  is a fresh pair of hands on the keys and worth telling twice, while being told
  what a leaderboard is twice is being talked down to. A browser that throws on
  storage is shown **neither**, which is the right side to be wrong on. Five things
  about them are load-bearing:
  - **`.hud` is what lifts over the results sheet, not `.hud-tr`.** The parent is
    `position: fixed`, so it is a stacking context and caps every z-index inside
    it - the obvious one-line fix does nothing at all. The same trap the framed
    door fell into, and why `#tour` itself is outside `.hud`, at the foot of
    the page rather than a child of the HUD.
  - **Lifting the HUD means fading the rest of it and turning its clicks off.**
    `.hud-bc` is 340px across the bottom centre and `.hud-tr` is a tall
    transparent column: at `opacity: 0` both are still hit-testable, and once they
    are above the sheet they are what the click aimed at Retry lands on. Only
    `.btnbar` keeps `pointer-events`.
  - **The tips are one right-aligned column and the order is left button to top
    label.** Each arrow runs along its own line then turns up, so arrow *k* passes
    under every upright to its left; that ordering makes each of those uprights
    end above the line it would have crossed. Reverse `TOUR_TIPS` and the four
    tangle. Each one is measured off its own button's `getBoundingClientRect`,
    because the bar moves with the safe area, with the mode and with the drawer.
  - **The results sheet steps aside below 900px.** A phone in landscape is 812px
    against a 460px sheet, so the column lands on the player's own lap time.
  - **Both stay out of every photograph.** `?shot=` makes the switcher's previews
    and the share cards through the real page and `?panel=finish` reaches the
    results sheet without driving; `beingPhotographed()` is what keeps the marks
    out of files that are committed and that nothing can notice are spoiled.
    **`?tour=1` is the way to look at either** - it forces both on *without*
    writing the seen flag, so a look does not spend a real first visit, and
    `?panel=finish&tour=1` is the sheet with the marks over it.
- **`?panel=settings|help|tracks|board|qual|racing` (plus `&row=N`) opens a panel
  on load**, for the same reason `?touch=1` exists: there is no browser in CI and a
  screenshot cannot click, so it is the only way to look at a panel's layout.
  `qual` and `racing` also *pin* the phase and fake a session, since neither is a
  panel you can open and getting a room into either takes two browsers and a
  stopwatch. **`?draft=charge|boost`** is the same idea for the slipstream: it
  pins the tow so the air round the car can be photographed without a rival.
- **The room drawer's button is three people, not a hamburger and not one
  person.** Three stacked bars sat next to the settings icon, which is three
  stacked sliders, and at a glance they were the same button. A single figure
  replaced it and was wrong in the other direction: one head is the icon every
  site on the internet uses for *your own account*, so on the one screen where
  the button means "everybody else who is here" it was saying the opposite of
  what it opens. It is a head and shoulders with two smaller ones behind, run
  off the edges of the 24-unit box so it reads as a crowd rather than as three
  buttons. The drawer reads top to bottom as who is here, what the next
  race will be, and the way out. **There is no chat in it any more**: the room's
  talking is its lobby channel in the site-wide chat dock (`chat/CLAUDE.md`,
  **Channels**), pinned at the top of the dock's Chats tab while you are seated,
  next to a Drive-wide channel. Its messages toast over the game like any DM.
- **Race settings are in the drawer, drawn for everybody and pressable by the
  host.** One switch so far (Qualifying), not a host-only panel: what the next
  race will be is something everyone is about to drive, so it cannot be a rule
  only one person can read. `renderSettings` is called from `applyPhase`, so it
  follows both the phase (a live session locks it) and the host changing
  mid-room, rather than being assigned at either event.
- **The room panel is a drawer at every screen size**, opened by that button. It
  used to be pinned open - a 274px column on a desktop, a 46vh slab across the bottom
  of a phone - so the multiplayer furniture sat on top of the road and the driving
  controls the entire time you were racing. It opens on arrival and closes itself when
  a race starts.
- **The two finish screens are deliberately different screens.** A time trial ends in
  a number, so `#results` is that number - big, centred, medal beside it, its rank
  under it - then `PB:` and `WR:` with their ranks, and Retry / Leaderboard / Exit.
  There are no sentences on it: "New personal best", "Ranked #3" and "That is the
  fastest time on this track" were all restating the numbers next to them. Only a
  *problem* gets a sentence (not logged in, offline). A race ends in an **order**, so
  `#raceOver` is the finishing order and the three things there are to do next -
  Practice, Quit, and Rematch for the host. Note that `/api/run`'s `medal`, `rank` and
  `is_record` all describe your stored PB row, not the lap you just drove: the lap's
  own medal is computed client-side and its own placing is the separate `run_rank`.
- **The touch buttons are sized off the height of the screen**, not off a
  breakpoint: `clamp(76px, 19.5vh, 124px)` (and the two small ones above the
  pedals `clamp(46px, 11.5vh, 72px)`), with the glyph a percentage of the
  button so it needs no sizes of its own. A phone in landscape is about 390px
  tall and a tablet nearly 800, and both land in "not a desktop", so one fixed
  76px was a thumb-sized button on the phone and a postage stamp held at arm's
  length on the iPad. The bottom-left corner belongs to the steering thumb
  whenever there is one - `body.touch`, not a width, since a tablet is 1180px
  wide and still drives with its thumbs - so the minimap moves up under the
  track card there. That used to have to hide the track's one-line description as
  well, to make the room; the card is the name and the session type now, so there
  is nothing left up there to drop.
- **The item slots are two icons above the minimap, and they are deliberately
  not the same size.** The front one is 54px and is what `X` spends; the one
  behind it is 34px and dimmer, because it is only "and then this". Rooms only,
  and only while items are live - the same gate `contactOn` answers, so they
  are simply not there during qualifying. What is *in* them is the server's
  word (`docs/rooms-and-races.md`); this half only draws it.
  - **The slot's picture is the item's own 3D model, photographed**
    (`shootItem`): each kind is rendered once into a 96px canvas on a
    throwaway WebGL context and kept as a data URL. It went words -> hand-drawn
    SVG -> this, and each step was the same lesson: **the item on the road is
    the one people learn**, so a second drawing of it in the HUD is a second
    thing to keep in step and the one that will drift. A context that will not
    come back is not an error - the slot is a plain coloured box and the game
    is unaffected.
  - **Every item is modelled, not only the ones that fly** (`buildShot`): a
    squat dome with a pale underside for the shells (the same underside on all
    three, because they are one object in three colours), a fat crescent with a
    brown tip for the banana, and extruded outlines for the star, the shield
    and the boost's two chevrons. Low-poly on purpose - they are seen at
    140km/h from twenty units away *and* at 44px in a slot, and the silhouette
    is the whole job at both.
  - **The keys are named once, to somebody holding their first item**, and then
    never again: `maybeHint` shows a pill beside the slots - `X to use`, or
    `Hold X to boost` - behind `firstTime(SEEN_ITEM)`/`SEEN_BOOST`, the same
    one-shot flags the goal line and the saves panel use. A permanent key cap
    on the HUD is a thing you stop seeing by the second lap and keep paying for
    on every one after it.
  - **The boost is spammed, not pressed once**, and the slot says how long you
    have left to spam it: the first `X` opens a seven-second window at the
    server, every tap inside it is another 1.1s burst (`ITEM_TIME.itemBoost`),
    and the item stays in the slot until the window closes. `updateItemRing`
    draws what is left as a white line round the slot's own outline, shrinking
    - the thing running out is the thing in the box, and a bar somewhere else
    is a second place to look at exactly the moment there is no looking away
    from the road. Its length comes from `getTotalLength()` on the path rather
    than from arithmetic about corner radii. Hold-to-boost was tried first and
    is not this: holding spends the item on a timer you cannot spend early,
    where tapping is a decision per corner.
  - **The boost's icon is two chevrons and deliberately not a lightning bolt**,
    which is a different item in the game everybody has played.
  - **A shield is a bubble on the car** (`CarView.setShield`), made on the
    first one rather than in the constructor because most cars in most races
    never hold one. It is drawn for every car, not just yours, off `FLAG.SHIELD`
    in the pose byte through `lampsOf` - the point of a visible shield is the
    driver behind deciding not to waste a shell on it.
  - **On a phone the slots are over the steering thumb and the button is on
    the other side**, which is the one arrangement where you read one and press
    the other without either hand covering anything: the slots sit above the
    arrows, and the use button is up with the flag and the restart on the pedal
    side. It says `X` rather than wearing a glyph, because X is what the key is
    called everywhere else and a phone should not need a second name for it -
    and it is bigger than the two beside it and amber rather than white, since
    those two are what you press having already gone off and this one is part
    of the race.

- **The boxes pop rather than blink.** `animateItemBoxes` has three states and
  one number: gone, coming back, or there. Taken, a box bursts out over
  `BOX_POP_MS`; returning, it springs past its own size and settles, because a
  box that reappears at exactly full size reads as a rendering glitch and one
  that springs reads as being given back. The box itself is three pieces - a
  glassy shell, a bright wireframe edge and a spinning core - because one
  translucent cube is a smudge at 140km/h against half the skies in the pool.
  **`grabItemBoxes` hides it the moment you touch it**, without waiting for the
  server: the claim is still the server's, but the one thing every driver does
  next is aim at what is in front of them, and a box that is still standing for
  another 80ms gets aimed at twice. Its reach is deliberately shorter than the
  server's `BOX_REACH`, so a claim this browser thinks it has made is one the
  server agrees with; the slack is the pose that was in flight.

- **Every item has its own voice, and two of them share one.** `ITEM_SOUND`
  maps the item to a method on `Sound`: the boost borrows the boost pad's,
  which is what it is; the green and the red share `itemShell`, because they
  *are* one object thrown two ways and the difference is who it goes after,
  which a sound cannot say; the blue gets its own and is the one sound the
  **whole room** hears, since it is already on its way to the leader and
  nobody can do anything about it. An item you cannot tell apart by ear is one
  you have to read the HUD to know you fired.
  - **The rear view is on `Q` and on `/`, and the second one is about hardware.**
  Looking behind while driving forward and holding an item is three keys at
  once, and three keys in the same corner of a keyboard matrix is more than a
  lot of keyboards will report - so `W` + `X` + `Q` arrived as `W` + `X` and
  the camera never moved. Nothing in the code was blocking it and nothing in
  the code could have fixed it. `/` sits beside the arrow keys, so a driver
  holding the item with their left hand looks behind with their right.

- **A banana, green or red trails behind the car on its own** (`_tick_hold`
    in `app.py`) as soon as it is the front slot and its roulette has stopped,
    and `X` throws it - forwards, or backwards while holding back. It used to
    need the button *held*, which a phone with one thumb on the X could not
    do while steering. What is being trailed is drawn from the server's word
    (`setHeld`, `moveHeld`), so what protects you and what everybody can see
    are the same object.
  - **The star sings for as long as it lasts** (`STAR_BAR_MS` in
    `expireItems`): one fanfare at the start is a fanfare you have forgotten by
    the second corner, and the point of the item is knowing - and everybody
    else knowing - that right now you cannot be stopped. It is also *shorter*
    than it was, six seconds rather than ten, because the jingle is what makes
    the six feel like plenty.
  - **Both bubbles shimmer** (`CarView.update`): opacity and size breathe
    together and slightly out of phase, so it reads as a surface with something
    moving over it rather than a light being turned up and down. The star's is
    faster and brighter than the shield's - it is the louder item and should
    look it.
  - **Being hit is one function** (`hitByItem`), because from the seat a shell,
    a bomb, a banana on the road and a starred car are the same thing
    happening: the car is thrown and its tyres let go, the camera is knocked,
    sparks come off it, and `Sound.itemHit` plays three layers - a low thump
    for the impact, a bright metallic crack over it so it reads as being hit by
    a *thing* rather than driving into scenery, and a note sliding away
    underneath that says the next two seconds are not yours. A wall gets a
    shorter, duller version of the first two, because one of them is your own
    fault and the other is somebody's shell.
  - **A bomb has two sounds and they are different jobs**: `itemBomb` is the
    underarm thunk of throwing one, heard by the thrower, and `bombBlast` is
    it going off, heard by everybody - with a camera kick that falls away with
    distance, since a bomb ten units off is news whether it caught you or not.
    `addBlast` draws the sphere at the size the server actually resolved, so
    what caught you is a thing you saw.
  - **`shellWarning` is the thing behind you getting louder**: the nearest shot
    of any kind within `SHELL_EARSHOT` pings, and the *gap* between pings
    closes as it comes. Deliberately not told who owns it - your own shell is
    out of earshot within a tick, and a banana lying on the road ahead is worth
    exactly as much warning as a shell is. It is measured in the time you have
    to do something about it rather than in distance.

- **The first car still driving under a finisher shows its time to the flag.**
  The interval is measured to the nearest car above that is still racing, so
  once somebody is home the new leader on the road had an empty cell. It now
  reads `-` the time to the finish line instead (`_finS` and `laps` off
  `S.run`, divided by that car's pace like any other gap).

- **The standings gap is a time, not a distance** (`gapLabel`). It read
  `-500m`, which is a number you have to convert before it means anything:
  five hundred metres is nothing down Big Red's descent and half a race on
  Shroom Street. Seconds mean the same thing on every track, they are what
  every timing screen in motorsport shows, and they are what you are actually
  asking - how long it would take to get there. Divided by the pace of the car
  it is *about*, so the number does not swing because *you* braked, and floored
  at `GAP_FLOOR` so a car stopped on the grass is a big gap rather than an
  infinite one. Hundredths under ten seconds, tenths above: at nine seconds the
  hundredths are the difference between catching somebody and not, and at forty
  they are noise on a number that already means "another lap".

- **The minimap says which dot is you, and what is loose on the track.** Your
  own has a white ring round it - in a field of eight coloured dots the
  question the map is asked is *which one is me*, and colour alone does not
  answer it at a glance on a 190px canvas. Bombs and blue shells are drawn
  too, and deliberately nothing else: a bomb is a place you have to go round
  and a blue shell is the one item whose whole interest is where it currently
  is, while eight shells and a dozen bananas would turn the map into a list of
  things rather than a picture of the race.

- **The room drawer closes itself when you start driving.** You arrive in a
  room with it open, which is right - the roster and the chat are what a lobby
  is - but a third of the screen is a strange thing to be looking through once
  the car is moving. It closes on the first movement of a run and on the green
  light, and not on any later one, so a drawer opened deliberately mid-lap
  stays open.

- **Nothing on the phone HUD may move once a race starts, and two things
  did.** The left column is the track card, then whatever appears, then the
  map - so the standings arriving at the green light pushed the map down the
  screen mid-countdown, and the item slots did it again the first time a box
  was taken. On a desktop that is a card settling; on a phone it is the one
  thing you glance at moving while you are trying to glance at it. On touch the
  two that come and go are pinned out of the column - the slots above the
  steering thumb, the standings in the right-hand column that grows downward -
  and what is left in the column is the track name and the map, which are there
  from the first frame to the last. Pinned as a *measurement* in the phone
  screenshot: the map's box is identical before the countdown, during it, and
  at speed.

- **The race position is an ordinal beside the minimap, on every device.** It
  was a card in the top-left column reading `3/4` over the word *Position* - a
  fraction, in the corner that already holds the track name and the standings,
  so answering "where am I" meant reading three things. It is `2nd` now, big
  (3rem, 1.9rem on touch), with the podium in medal colours. It then spent a
  while bottom right on a desktop, opposite the clock, while a phone had it
  beside the map because its bottom right is the throttle - and **the phone's
  was the one that read better**, so in Sep 2026 the desktop followed it. It
  is simply the second child of `.maprow`, a row in the template holding the
  map card and this, so there is no JS moving it (`movePlaceByMap` is gone)
  and nothing positioned against the screen. That freed the desktop's bottom
  right corner for the chat tab (`body:not(.touch) #cgv-chat` in `style.css`;
  see `chat/CLAUDE.md`).
  - **`LAP 2/3` sits directly under it**, small and quiet, and only when the
    race has more than one lap - see `_race_laps` in `docs/rooms-and-races.md`.
    They are the two halves of one question, where am I and how much is left,
    so they are read in one glance; anywhere else would make that two. It is a
    child of the position card rather than positioned of its own accord, so it
    goes wherever the number does. Hidden at one lap and on the twenty-one point-to-point tracks,
    where `LAP 1/1` is a line that never changes, and tabular so `9/10` does
    not shift under `1/10` on the last lap. Crossing the line mid-race gets the
    checkpoint chime and a toast rather than the finish fanfare: nothing has
    finished.
  - **Up during the race and at no other time.** It is driven off `Run.laps`,
    which `applyPhase` sets to the race's count while `S.raceMode &&
    S.racePhase === 'racing'` and to **one** everywhere else - so it is not up
    over the five seconds of lights, in free practice, in qualifying or on the
    results sheet, and it is not up for somebody who walked in after the lights,
    who is practising on the same road. At one lap it is simply not there, which
    is the HUD every point-to-point track has always had.

- **`#netLost` is the one pill for "you are not in the room everybody else is
  in", and both things that say so also *do* something.** A socket that is
  still down after `DEAD_MS` reloads the page: Socket.IO retries for ever, but
  a session the server has forgotten - it restarted, or the box killed it -
  comes back as a connection with no room behind it, and from the seat that is
  a car driving alone on a track everybody else has left. And a `track_change`
  that will not apply retries once and then reloads (`applyTrackChange`):
  `switchTrack` toasts and returns false when the payload or the scenery does
  not arrive, and the page then sits on the old track while the room races on
  the new one - poses measured against a ribbon this car is not on, other cars
  drawn where they are not. `S.switching` holds the poses back meanwhile,
  because a pose from the old track is worse than no pose at all: the server
  believes it. Both are pinned in `tests/test_rules_js.py`.
- **`#netLost` says when the socket has gone, because nothing else does.** The
  car is simulated locally, so a dropped connection changes nothing about
  driving it: the lap goes on, the clock runs, and the only symptom is that
  every other car stops where it was - which is the same picture as everybody
  else being slow. The pill stays up for as long as it is true and comes down
  on `connect`, which is also where `join_room_` puts the car back in the room.
  It is worth having for a reason outside this repo: the box is small enough
  that Drive gets OOM-killed, and a service that comes back three seconds later
  looks exactly like a bad connection. See the deploy notes in `drive/CLAUDE.md`.

- **Touch controls: four driving buttons and no handbrake button.** Steering left,
  throttle and brake right, checkpoint and restart small above the steering. There
  is deliberately no fifth button, because there is nowhere a thumb can reach one:
  the right thumb is on a pedal essentially the whole lap and the left is on an
  arrow. The handbrake is **two gestures, one per thumb**, both handled in
  `bindInput`/`syncTouch` - so they are touch-input mappings and the physics and
  the keyboard are untouched, and either just adds `drift` to `touchKeys`.
  **Drag the throttle down** (`dragDrift`, threshold `DRAG_DRIFT`) and it comes
  on *without the thumb leaving the pedal*. That is the whole reason this thumb
  can carry a gesture after all: the objection was never the thumb but that every
  earlier candidate charged it a **release**, and coming off the power mid-corner
  is the one thing it must never do. A drag costs nothing, so the slide arrives
  under throttle, which is how the turn is actually driven. `DRAG_KEEP` is a
  second, lower threshold for letting off, so a thumb parked on the boundary
  cannot chatter the handbrake under itself. **Or double-tap and hold the arrow
  you are turning with**, so tap-tap-hold left is a handbrake turn to the left;
  the steering thumb arrives at a corner having just let go of the last arrow, so
  the second tap is the press it was going to make anyway. Letting go of either
  drops the handbrake, which is also how you catch the slide.
  **The two arrows share one double-tap timer, and a press on either voids the
  other's window**, so left-right-left is a correction rather than a double-tap of
  left. That sequence is fast and common, and it is exactly the moment - mid-corner,
  already saving it - when an unasked-for handbrake does the most damage.
  **`DOUBLE_TAP` is 50ms, which is far tighter than a normal double tap and is
  meant to be.** The other correction is coming off *the same* arrow and putting
  it straight back on, which is the exact shape of the gesture and cannot be told
  apart by anything except speed - at 320ms it fired on half of them. A gap this
  short is not something a thumb does while driving unless it means to.
  `test_touch.py` expresses its waits as fractions of `DOUBLE_TAP` rather than in
  milliseconds, so retuning the window retunes the tests instead of quietly
  invalidating them, and one test pins the intent directly: a 150ms re-grab is
  never a drift.
  The button that is drifting goes **amber** (`.tbtn.drifting`, `#ffd96b`) so it
  is obvious you asked for something different - that is the drift indicator,
  and it is on the on-screen button, *not* on the car. **The car's tail lamps
  are two-state red** (`BRAKE_ON`/`BRAKE_OFF`), and an amber drift state was
  tried and taken out again: `Car.braking` is `braking || handbrake`, so a
  slide does not *light* the lamps, it changes the colour of lamps that are
  already lit - and a car that goes yellow every time it steps out reads as a
  fault rather than as a driver. `FLAG.DRIFT` is still computed and still
  packed into the pose and the ghost; nothing draws it. What `lampsOf` answers
  is braking and only braking, for your car, every rival, a ghost and a
  replay.
  Three earlier attempts are worth not repeating: a DRIFT button beside the pedals,
  which was literally unpressable; **brake-while-steering, which is unusable** -
  braking into a corner *is* steering, so it fired on essentially every corner and
  the car spent the lap sideways; and the same double-tap on the *brake*, which
  worked but charged the busy thumb a release mid-corner and could not be reached
  from the throttle at all. A handbrake has to be something you ask for, it cannot
  be a combination you were going to make anyway, and it should cost you nothing
  you were already holding.
  **The thumb can also slide between the two buttons of a pad without leaving the
  glass**, which is `dragDrift`'s objection one step further on: every way of
  getting from the throttle to the brake, or from one arrow to the other, charged
  a *release* - lift, find the other button, land on it - and for the half second
  that takes the car is doing neither. Going from power to brakes at the end of a
  straight is the most common transition there is and it was the one the phone
  made hardest. Five things about it:
  - **The boundary is measured, on X, at the midpoint between the two.** A touch
    is delivered for its whole life to the element it went down on, so nothing in
    the browser will say which button a finger is over now. X only, because a
    thumb sliding sideways also wanders down the glass; past the outer edge of
    either button the answer stays that button, which is what overshooting the
    brake means. `SLIDE_HYST` is `DRAG_KEEP`'s answer to `DRAG_KEEP`'s problem: a
    thumb resting on the line would otherwise alternate full throttle and full
    brakes several times a second.
  - **The two gestures are orthogonal and neither can fire the other**: sideways
    hands the pedal over, downwards pulls the handbrake.
  - **It releases the button it left**, drift included, because the drift
    belonged to that button. `tb`'s own release only knows about the button the
    thumb went *down* on, so without this a thumb that slid to the brake and
    lifted would leave the brake held for the rest of the lap - the worst way for
    this to fail, and silent.
  - **It rebases the drag origin of whatever it lands on, and clears its drift.**
    A thumb that goes to the brake and back has travelled a long way down the
    glass; handed back its original origin it arrives already drifting. The clear
    is not belt-and-braces: `dragDrift` is bound first, so on the very move that
    hands the pedal over it has *already* run against the old origin.
  - **It is not a release for the arrows' double-tap window.** Sliding off left
    and back is a correction, not a request for the handbrake.

  Touch state lives in its own `touchDown`/`touchKeys` sets rather than being poked
  into `keys`, since it is not a one-button-one-control mapping. Laid out with
  flexbox off the safe-area insets. `?touch=1` on a play URL forces the touch HUD on
  a desktop browser, which is the only way to look at the phone layout without one.
  **Checkpoint and restart sit above the pedals, not above the steering** - flag left,
  restart right, mirroring the pedals under them. You reach for them having just gone
  off, which is the moment the right thumb has stopped driving and the left one is
  still holding a corner.
- **Upright, a phone is driven with one thumb on a joystick** (`#thumb`,
  `UPRIGHT` and `thumb*` in `game.js`; portrait and at most 620px wide, the same
  query in `style.css`). It replaced the "Turn your phone sideways" notice. The
  first touch opens the throttle and it stays open, thumb or no thumb, until a
  brake, a restart, an opened panel or a blur. The ring's edge is full lock, past
  the edge is the handbrake, the foot of it brakes. Four things about it:
  - **The ring never moves, and everything is measured from its centre.** The
    first version put the ring wherever the thumb landed and dragged it along;
    players could not find the middle of it.
  - **The steering is proportional and the input byte is not.** `thumbSteer`
    turns 40% into on-off frames averaging 40%, which `STEER_SMOOTH` levels out.
    `verify.py` sees ordinary left and right. The cost is that a replay's arrows
    flicker for a lap driven this way.
  - **Half a slide is under a third of the lock** (`THUMB_CURVE`). Linear over
    58px was tried and was undrivable.
  - `Renderer.follow` widens the FOV below a 1:1 frame. `fov` is vertical, so
    without it the next corner is off the side of the screen.
- **Every icon is inline SVG, never a Unicode glyph.** A gear, a flag or a triangle
  from the symbol blocks renders as a full-colour emoji on some platforms and a
  hairline outline on others, so it can be neither styled nor trusted. The touch
  buttons are dark-fill/light-stroke for the same reason a white wash did not work:
  it vanishes against a bright sky or a sunlit kerb, and half of every track is one.
  Two things bite at the size these are actually drawn (`.btn.toggle .icn` is
  17px). **A dot is a zero-length stroke with a round cap** (`M12 18.4h.01`), not
  a tiny arc back to its own start: `a2 2 0 1 0 0 -.1` puts the point you gave it
  on the *circle* and the centre a radius away, which is how the ping icon's dot
  spent its life 2 units to the left of the arcs it was supposed to be the middle
  of. And **nothing may touch anything it is not part of**: the FPS gauge's needle
  drawn out to the dial welded to it and the pair read as one filled triangle, so
  the needle stops short and the dial carries past horizontal at both ends -
  a clean semicircle with a line under it is a hump, not a gauge. It replaced a
  zigzag-over-a-baseline, which was the generic analytics mark and named nothing.
- `R` restarts the run; `T` goes back to the last checkpoint **with the clock
  still running** - the difference between "that lap is gone" and "I fell off".
  **Neither does anything until the clock is running**, and silently: before you
  have set off there is no run to throw away and no checkpoint to go back to, so
  refusing costs nothing - and it closes a hole that was worth real time. On a
  grid, a respawn puts the car on the *start gate*, which is in front of every
  slot on it, so pressing either during the countdown walked you up the road; a
  world record was set that way. A message would turn a non-event into an event,
  so there is none. `P` opens the track switcher, which is the most common thing
  there is to do that is not driving. **Enter is the host's start button** in a
  room, which is why it is no longer a third way to press T, along with
  Backspace.
- **A replay takes the driving keys, because nothing is being driven.** Space is
  play/pause, left/right seek five seconds, up/down step through the speeds,
  comma and full stop step **one ghost frame** (1/15s - the recording has no state
  between its own samples, so a smaller step would be the same picture twice), and
  R, T, C, J and the digits mean what they always did. WASD reaches all of it too:
  somebody who steers with those has their hand nowhere near the arrows, and a
  transport half of them cannot reach is a transport half of them do not have.
  `replayKey` **returns what it took**, so R, T, C, J and the digits are not also
  answered by the handlers forty lines further down - and everything it does not
  claim falls through untouched, so watching a lap is not a mode with its own
  keyboard.
- **`Q` looks behind you and `F` puts you in the driver's seat, and both are held
  rather than pressed.** A glance is a glance: it ends when you let go, so there is
  no camera state to arrive at a corner still in. They are entries in `KEYMAP`
  beside the throttle rather than tests beside `R` and `T`, because that is the set
  that gets emptied on blur and on opening the chat box - a keyup swallowed by a
  message box would otherwise leave you driving the rest of the lap backwards.
  `readInput` takes the five names it wants out of that set, so the physics never
  sees these two. **There are no touch rows to match**: four buttons is everything
  the thumbs reach, and a view a phone could not let go of would be a fault rather
  than a feature. They work on a replay as well - somebody else's lap is exactly
  where seeing what the driver could see is worth something.
- **Two questions, not three cameras.** `F` is where the eye sits and `Q` is which
  way it looks, so holding both is a glance over your shoulder from the seat, which
  is the only thing both at once could sensibly mean - and `Renderer.follow` takes
  them as two booleans rather than as the name of a view. All of them orbit in the
  *car's* frame, exactly as the chase camera does, so a view can be taken up
  mid-loop without the horizon doing anything. Three things are deliberately not
  the chase camera's, though. **Looking back moves the camera to the far side of
  the car** rather than turning it where it stands: reversed in place it would be
  pointing away from your own car, which is the thing everything back there is
  closing on. **A change of view is a cut**, because the views are metres apart and
  easing between them drags the camera through the car and out through the road,
  for a glance that is over before it arrives. And **the driver's seat is not
  smoothed at all**: the eye is a fixed point in the car, and the position
  smoothing that absorbs kerbs for the chase camera sits a couple of metres behind
  its target at speed, which from in there is a couple of metres behind the driver.
  The eye is *inside* the cabin, which is what keeps that view clear for nothing: a
  box is invisible from within, so the roof, the glass and the pillars are simply
  not there. It sits at the windscreen rather than at the cabin's middle because a
  bonnet 1.9 wide seen from 0.4 above it takes a third of the screen from back
  there, and the view you asked for would be mostly of the car you are sitting in.
  **The ears ride the camera**, so a look back also swaps the side a rival arrives
  from - correctly, since you are looking at them when it happens.
- **`M` is the one key that means two things, and it is the right two.** Solo it
  mutes; in a room it opens the room's lobby in the chat dock
  (`cgvChat.channel`), and Escape closes the dock again. A guest has no dock,
  so for a guest it does nothing. Muting is still in
  settings with every other preference, and the Controls sheet lists whichever M
  you have (`.room-only` / `.solo-only`, the same mechanism as `.touch-only`).
  Opening it clears `keys`: the keyup for anything you were holding is delivered
  to the input and swallowed, so without that the car drives itself into the
  barrier at full throttle for as long as the sentence takes. Escape is bound on
  the input itself, because the window handler ignores keystrokes aimed at an
  input - which is exactly what stops WASD steering while you type.
- **The type is Titillium Web**, self-hosted in `static/fonts/` at four weights
  (~46KB total, no CDN). It replaced xkcd Script, which is a good joke on the landing
  page and the wrong voice entirely for a timing screen. Titillium is the closest
  freely licensable thing to Formula 1's own display face, which is proprietary.
  `--display` is headings and buttons, `--sans` is body text, both the same family.
  **This is Drive only** - the landing page and the other three games still use xkcd
  Script. Changing the font means changing `sw.js`'s precache list too. **600 and 900 are inlined in `style.css`** and so are not in that list - see
  `pages-and-boards.md` on the home page for why.

## Phones on their side

`fov` is vertical, so a 19.5:9 phone in landscape saw 109 degrees across and looked fisheye.
`follow` in `render.js` narrows it to what 16:9 sees across, on a canvas under 500px tall only
(`shortScreen`), so an ultrawide monitor is untouched.

## The loading screen

`#veil` in `play.html`: the track's cover, blurred and dark, with its name on it. It is first in
the body so it is in the first paint; before it, every page load showed the HUD on near-white paper
until the world was built. `veil(card)` in `game.js` puts it up for a switch and `liftWhenSmooth`
takes it down after 20 frames in a row under 40ms, or 3s, whichever is first (a race: 3 frames or
0.5s). Solo input is ignored until then, so a held key cannot start the clock unseen. It goes **up with
no fade**: the build locks the main thread, and a fade froze halfway with the picker showing through.
The picture shows only once it has all arrived. The line along the bottom is `veilBar`: real stages,
moved by a CSS transform so it glides on while the build has the main thread. While files are coming
down it goes by the connection's own speed: on a page load the inline script in `play.html` adds up the
scripts that have landed (`_game_files` in `app.py` has their sizes) and guesses the rest from the rate
so far; on a switch `veilLoading` goes by how long the last track took.

**It also hides the first draw of everything.** `Renderer.precompile` builds shaders only; triangles
and pictures go to the GPU the first time they are on camera, which made the first look
behind you a hitch on a big track. `arrive()` waits up to 4s for the world's pictures
(`buildTrack.artReady`), `Renderer.warm()` draws the lot once with culling off, and then the veil lifts.
