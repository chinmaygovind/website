// Main loop, input, HUD, and the netcode that makes other cars real.
//
// Layout of the frame: accumulate real time, step the car at a fixed 120Hz,
// resolve car-to-car contact, then render once with whatever time is left over
// interpolated. Fixed-step physics is not optional here - variable-dt arcade
// handling changes how the car feels depending on frame rate, which would make
// every time on the leaderboard depend on the machine that set it.
//
// Multiplayer is client-authoritative: your browser decides where your car is
// and says so thirty times a second, and the server fans out the merged
// snapshot. Nobody's position is ever corrected by anyone else, which is what
// keeps contact smooth (see Car.resolveCars for the bumping rules).

import * as THREE from './vendor/three.module.js';
import { buildTrack, KIND } from './trackmesh.js';
import { Car, Stepper, FLAG } from './physics.js';
import { Course, Run, Ghost, GHOST_RATE, inputByte } from './course.js';

/**
 * The five bits of an input byte, asked of the encoder rather than restated.
 *
 * The replay's pad reads a ghost frame's ninth value, so it needs to know which
 * bit is which - and there are already two copies of that table (`course.js` and
 * `runcheck.input_byte`, held together by `test_verify.py`). This is not a
 * third: it is those bits derived from the function that writes them, so a
 * renumbering cannot leave the pad drawing the brake when the driver steered.
 *
 * **Derived rather than imported, and that is not a style choice.** `course.js`
 * is reached by a bare `import` from this file and so carries no `?v=` token,
 * which means nothing can bust it - `sw.js` precaches it and browsers hold it
 * for an hour. A *new* named export is therefore a module that fails to load
 * for everybody with the old file cached, and a failed import takes the whole
 * graph with it: the game does not boot at all. `inputByte` has been exported
 * since the verifier landed, so asking it is a question every cached copy of
 * this file can already answer. See `drive/CLAUDE.md`.
 */
const IN = {
  THROTTLE: inputByte({ throttle: 1, brake: 0, steer: 0, handbrake: false }),
  BRAKE: inputByte({ throttle: 0, brake: 1, steer: 0, handbrake: false }),
  HANDBRAKE: inputByte({ throttle: 0, brake: 0, steer: 0, handbrake: true }),
  RIGHT: inputByte({ throttle: 0, brake: 0, steer: 1, handbrake: false }),
  LEFT: inputByte({ throttle: 0, brake: 0, steer: -1, handbrake: false }),
};
import { Renderer, CarView } from './render.js';
import { Sound } from './sound.js';

const T = window.DRIVE_TUNING;
const CFG = window.DRIVE_CFG;

const $ = (id) => document.getElementById(id);
const fmt = (ms) => {
  if (ms == null) return '--:--.---';
  const neg = ms < 0;
  ms = Math.abs(Math.round(ms));
  const m = Math.floor(ms / 60000), s = Math.floor((ms % 60000) / 1000);
  return (neg ? '-' : '') + m + ':' + String(s).padStart(2, '0') + '.' +
         String(ms % 1000).padStart(3, '0');
};
const fmtDelta = (ms) => (ms >= 0 ? '+' : '') + (ms / 1000).toFixed(3);

// ---------------------------------------------------------------------------
// Settings that follow you, and settings that stay on the machine
// ---------------------------------------------------------------------------
// Every switch in the sheet is remembered in `localStorage`, which is the right
// store for a game playable with no account at all. **Two of them are also
// remembered against the account**, because they are the two that decide what
// the road looks like and having them reset by walking from a time trial into a
// room - or by opening the game on a different machine - is a setting that does
// not feel like one.
//
// The map is storage key -> the name the server knows it by (`PREF_SPEC` in
// `app.py`), and it is the whole of what is account-shaped: adding the sound
// switch here would be one line, and is deliberately not done, because muting a
// game is a thing about the room you are sitting in rather than about you.
const ACCOUNT_PREFS = { 'drive.ghost': 'ghost', 'drive.ghost.daily': 'dailyghost',
                        'drive.ghostcar': 'ghostcar' };

/** What the account has chosen for a setting, or `undefined` for nothing yet. */
function accountPref(storageKey) {
  const name = ACCOUNT_PREFS[storageKey];
  const p = CFG.prefs;
  return (name && p && Object.prototype.hasOwnProperty.call(p, name))
    ? p[name] : undefined;
}

function lsGet(key) {
  try { return localStorage.getItem(key); } catch (e) { return null; }
}

/**
 * Write a setting down: on this machine always, and against the account when
 * there is one.
 *
 * `localStorage` is written either way rather than only for a guest, so that
 * logging out does not read as every setting being forgotten, and so the value
 * is there on the next load before any request comes back.
 */
function rememberPref(storageKey, value) {
  try { localStorage.setItem(storageKey, value === true ? '1'
                                       : value === false ? '0' : value); } catch (e) {}
  const name = ACCOUNT_PREFS[storageKey];
  if (!name || !CFG.loggedIn || typeof fetch !== 'function') return;
  if (!CFG.prefs) CFG.prefs = {};
  CFG.prefs[name] = value;
  postPrefs({ [name]: value });
}

/** Fire and forget: a settings write nobody is waiting on. */
function postPrefs(body) {
  fetch('/api/prefs', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => {});
}

/**
 * The first load after logging in, for somebody whose settings are in a browser.
 *
 * `CFG.prefs` is `null` for an account with no row, which is different from an
 * empty one: it means nothing has ever been chosen *for the account*, and the
 * choices this browser is already holding are almost certainly that person's.
 * So they are carried up once, and from then on the account is the answer.
 * Nothing to carry means nothing is sent and no row is made, which is what
 * leaves a fresh account on the defaults.
 */
function adoptLocalPrefs() {
  if (!CFG.loggedIn || CFG.prefs || typeof fetch !== 'function') return;
  const body = {};
  const mode = lsGet('drive.ghost');
  if (['off', 'me', 'wr', 'pole'].includes(mode)) body.ghost = mode;
  const car = lsGet('drive.ghostcar');
  if (car != null) body.ghostcar = car === '1';
  if (!Object.keys(body).length) return;
  CFG.prefs = body;
  postPrefs(body);
}

/**
 * The lap you picked last time is the lap you probably still want.
 *
 * Provisional pole is only a thing in a room, so it is only remembered into
 * one: arriving alone on a time trial with the splits set against a session
 * that is not happening would be a setting that cannot come true.
 */
function storedGhostMode(slug) {
  const ok = CFG.mode === 'room' ? ['off', 'me', 'pole', 'wr'] : ['off', 'me', 'wr'];
  const key = ghostKey(slug);
  const acct = accountPref(key);
  const v = acct === undefined ? lsGet(key) : acct;
  return ok.includes(v) ? v : 'me';
}

/**
 * Today's daily keeps its own ghost setting. Everybody's ghost but yours is
 * sealed on it until the day ends, so a `wr` chosen everywhere else is no
 * ghost at all there - and choosing `me` there must not rewrite the `wr`
 * you drive every other track with.
 */
function ghostKey(slug) {
  const card = CFG.mode !== 'room' && slug && trackCard(slug);
  return card && card.today ? 'drive.ghost.daily' : 'drive.ghost';
}

/** A remembered on/off, for the three switches in settings. */
function storedFlag(key, dflt) {
  const acct = accountPref(key);
  if (typeof acct === 'boolean') return acct;
  const v = lsGet(key);
  return v == null ? dflt : v === '1';
}

function storedVolume(key) {
  const v = parseFloat(lsGet(key));
  return isNaN(v) ? 1 : Math.min(1, Math.max(0, v));
}

function rememberFlag(key, on) {
  rememberPref(key, on === true);
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const S = {
  track: window.DRIVE_TRACK,
  built: null, course: null, run: null, car: null,
  renderer: null, sound: new Sound(), stepper: new Stepper(T),
  view: null, ghostView: null, ghost: null, ghostTimes: null,
  // Whose lap the ghost is, and what colour the car drawing it currently is.
  // Two fields because the view is rebuilt only when the answer changes.
  ghostColor: null, ghostViewColor: null, ghostLivery: null,
  // The chased ghost's air: its own `Draft`, the boosts in its recording, and
  // the car-shaped thing `Draft` reads. Built on demand off `S.ghost`, since a
  // ghost is swapped by half a dozen places and none of them should have to
  // know the effect exists.
  ghostFx: null, ghostTl: null, ghostTlFor: null, ghostAir: null,
  // Which lap you are driving against: off | me | wr | run (one picked off the
  // board) | pole. It is what the split deltas are measured against, and it is
  // the lap the ghost car drives if the ghost car is on - two questions, and
  // the second one is the line below.
  ghostMode: storedGhostMode(),
  ghostRun: null,          // {id, who, time_ms} while chasing somebody's lap
  // Practice save states for the track being driven, the one R goes back to,
  // and every track's, cached for the panel. See `saveState`.
  saves: [], saveActive: -1, savesAll: null,
  // Whether that lap is *drawn* as a car. Nothing to do with which lap it is:
  // wanting the splits off a lap you do not want a translucent car driving in
  // front of you is an ordinary thing to want, and it used to be unaskable.
  //
  // **It defaults off**, which it did not. A first lap of a track is one you are
  // reading, and a translucent car driving the racing line through it is in
  // front of the road rather than beside it. The splits still default to your
  // own best, so somebody who never opens the sheet gets the deltas - the half
  // of a reference lap you actually read at speed - without the car.
  showGhost: storedFlag('drive.ghostcar', false),
  // Both readouts default off: a number over the road is asked for, not given.
  showFps: storedFlag('drive.fps', false),
  showPing: storedFlag('drive.ping', false),
  quality: ['low', 'medium', 'high'].includes(lsGet('drive.quality')) ? lsGet('drive.quality') : 'high',
  // The rest of the machine-local settings: they are about the screen and the
  // room, not the person, so they never go to the account.
  fov: ['narrow', 'normal', 'wide'].includes(lsGet('drive.fov')) ? lsGet('drive.fov') : 'normal',
  units: lsGet('drive.units') === 'mph' ? 'mph' : 'kmh',
  showMap: storedFlag('drive.minimap', true),
  sfxVolume: storedVolume('drive.sfxvol'),
  musicVolume: storedVolume('drive.musicvol'),
  // The slug being loaded right now, or null. One at a time: a second click
  // during the (network + several hundred ms of building) that a switch costs
  // would race the first one into `loadTrack`. In a room it is also what holds
  // the poses back while this page is still on the track the room has left -
  // see `applyTrackChange`.
  switching: null,
  board: null,             // the last board fetched, for the detail pane
  mySplits: [],            // your PB's splits, to compare somebody else's with
  watch: null,             // a replay playing instead of a run
  shot: false,             // taking a preview picture, not playing
  shotMode: '1',           // which picture: `1` (the switcher's), `plan`, `at:<f>`
  shotAt: null,            // `?shot=at:<f>`: where round the lap to park the car
  previewPhase: null,      // `?panel=qual|racing` pins a phase to look at it
  // And `?panel=racing` pins a *field* to go with it, because pinning the phase
  // alone was not enough to photograph the one thing that phase puts on screen:
  // the position card and the standings are shown when there are rivals on the
  // road, not when the phase says `racing`, so a pinned race drew neither. The
  // mobile HUD then had the minimap sitting on top of the position card in every
  // real race and looking correct in every screenshot anybody could take.
  previewOrder: null,
  hintShown: false,
  // The first-visit coach marks: whether they are up, the four tips being
  // placed, and the clock that takes them down if nothing else does.
  tourOn: false, tourTips: [], tourTimer: null,
  sessionBest: null,       // rooms only: best practice lap since you arrived
  qualBest: null,          // your best lap of this qualifying session
  qualRef: null,           // and its distance/time table, for split deltas
  raceSplits: {},          // pid -> {checkpoint: ms} for the race being driven
  remotes: new Map(),
  paused: false, menuOpen: false, helpOpen: false,
  isHost: false,
  started: false,          // has the local run clock been started
  raceMode: false,         // are we in a synced race right now
  racePhase: 'free',
  pole: null,              // {pid,name,color,ms} of the provisional pole lap
  qualAgain: null,         // the "line up again" timer after a qualifying lap
  raceT0: null,            // local perf-clock ms of the green light
  cdT0: null,              // and what the lights on screen are counting down to
  raceDone: false,         // finished or retired: out of the race, still in the room
  catchupDemo: null,       // `?catchup=<s>` pins the gap, to look at the effect
  qualEnd: null,           // local perf-clock ms qualifying closes
  standings: [],
  order: [],               // the running order, off the last snapshot: see
                           // `orderFromSnapshot`. Derived and single-writer, so
                           // a stale one is a miss and never a disagreement.
  settings: { qualifying: false, powerups: true, laps: 3 },  // rooms only: what the next
                                    // race will be (the server's `room_settings`
                                    // is the truth; this matches ROOM_DEFAULTS so
                                    // the switch does not flash the wrong way)
  items: [],               // rooms only: the two item slots, server-owned
  boxes: [],               // where the room's item boxes are, from the server
  boxCooldown: 0,          // no second box for a moment after one: see `grabItemBoxes`
  itemBoxes: null,         // those boxes as meshes, one group
  shots: null,             // the shells and bananas off the pose snapshot
  shotById: null,          // id -> mesh, so one shell keeps one mesh
  held: null,              // pid -> the item that car is trailing
  blasts: null,            // the bombs going off right now
  mapBlasts: null,         // and their rings on the minimap
  itemUntil: {},           // when each held-item timer must be gone by: see
                           // `expireItems`
  hinted: null,            // the item the one-time key hint was last shown for
  shellPingAt: 0,          // when the last 'something is close' ping went out
  netTimer: null,          // the dead-socket reload, armed on `disconnect`
  netSay: null,            // and the wait before it is even mentioned
  boostUntil: 0,           // server ms: when the open boost window closes
  lastPose: 0,
  socket: null,
  clockOffset: 0, bestRtt: Infinity,
  finishedPayload: null,
  hudTick: 0,
  resumeAt: null,          // rooms only: the lap and checkpoint a reload came
                           // back on, until the race run has started to put
                           // them on - see `resumeRace` and `Run.resumeAt`
  bestTime: CFG.pbMs || null,
  touch: false,
};

// The one handle on the sound from outside this module, and it exists for one
// caller: the framed "Click to play" door in play.html. Everywhere else the
// audio context is built by the first keypress (`bindInput`), but inside a
// portal's iframe that click is the only user gesture we are promised, and the
// door is a classic inline script that runs long before this module does. Same
// shape as `window.DrivePending`, and deliberately just the sound - not `S`.
window.DriveSound = S.sound;
// TEMPORARY - cover art only. Revert before committing.
window.__cover = { S, CarView, THREE };

const input = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const keys = new Set();          // keyboard

// Touch is derived from which buttons are held rather than poked into `keys`,
// because it is not a one-button-one-control mapping: there are only four
// driving buttons on a phone and five things to do.
//
// The missing one is the handbrake, and there is nowhere to put it. The right
// thumb is on a pedal for essentially the whole lap, so a fifth button on that
// side cannot be pressed without lifting off; and a button on the left is a
// button the steering thumb has to leave.
//
// So it is a gesture on the arrow you are about to press anyway:
// **double-tap and hold the way you are turning**. Tap-tap-hold left is a
// handbrake turn to the left, for as long as you keep the thumb down.
//
// The steering thumb is the one that can afford it. It arrives at a corner
// having just let go of the last arrow, so the second tap of the gesture is the
// press it was going to make; the pedal thumb, by contrast, is holding
// something all lap, and any gesture there costs a release you did not want to
// make. That the drift ends when you let go of the arrow is the point too - you
// catch a slide by coming off the steering, and that is exactly when a real
// handbrake comes off.
//
// Two earlier attempts are worth not repeating. A DRIFT button beside the
// pedals was literally unpressable. Brake-while-steering was unusable, because
// braking into a corner *is* steering, so it fired on essentially every corner
// and the car spent the lap sideways. This replaced a third, the same
// double-tap on the *brake*, which worked but charged the busy thumb a release
// mid-corner and could not be reached from the throttle at all.
// Deliberately tiny. At 320ms almost any mid-corner correction - come off the
// arrow, put it straight back on - landed inside the window and started a slide
// nobody asked for. A gap this short is not something your thumb does by
// accident while driving; it only happens when you mean it.
const DOUBLE_TAP = 50;           // ms from letting go to the second tap
// Two deliberate taps on the restart button, which is a far slower gesture
// than the one above: `DOUBLE_TAP` catches a thumb re-grabbing a steering
// arrow mid-corner, and this is somebody deciding to press a button twice.
// Beside it rather than with `ARM_MS`, because it is an input constant and
// because the touch tests lift this slice of the file to run the bindings.
const RESTART_DOUBLE_TAP = 320;
//
// The second way in is **drag the throttle downwards**, which is the one gesture
// the pedal thumb can afford after all. The objection to putting anything on
// that thumb was never that it is the wrong thumb - it is the one already at the
// controls - but that every candidate charged it a *release*: a tap costs a lift,
// and lifting off mid-corner is the one thing the throttle thumb must never do.
// A drag costs nothing. The thumb stays down, the throttle stays open, and the
// slide comes on under power, which is how a handbrake turn is actually driven.
// Pulling down is the direction a real lever comes up, and there is nothing
// below the pedal to hit by accident.
//
// So there are two, and they are for different hands rather than alternatives:
// the arrow gesture is for a corner you are already turning into, the throttle
// drag for one you want to provoke. Either sets `drift`; both let go the moment
// the thumb does.
const DRAG_DRIFT = 26;           // px down the throttle before the handbrake bites
const DRAG_KEEP = 14;            // px it must come back above to let it off again
const touchDown = new Set();     // ids of touch buttons currently held
const touchKeys = new Set();
const TOUCH_KEYS = {
  tGas: ['up'], tBrake: ['down'], tLeft: ['left'], tRight: ['right'],
  tRear: ['rear'],
};
const SLIDE_HYST = 8;            // px past the midpoint before a pad hands over
const dragOrigin = new Map();    // button id -> where its drag-to-drift is measured from
const drifting = new Set();      // buttons currently asking for the handbrake
// The buttons a replay borrows. During one they are lit by the recording rather
// than by a thumb, so every gesture bound to them is turned off at the door -
// see `tb`. The four small ones above them stay live, because restarting and
// jumping to a checkpoint are things you do to a replay too.
const REPLAY_INERT = new Set(['tGas', 'tBrake', 'tLeft', 'tRight']);
function syncTouch() {
  touchKeys.clear();
  for (const id of touchDown) for (const k of TOUCH_KEYS[id] || []) touchKeys.add(k);
  if (drifting.size) touchKeys.add('drift');
}

// **A phone held upright is driven with one thumb on a joystick that never
// moves.** The throttle holds itself from the first touch. Left and right of the
// ring's centre steers, its edge is full lock and past the edge is the
// handbrake; the foot of it brakes. Everything is measured from the ring and not
// from where the thumb landed: that version's ring followed the thumb about, and
// a stick with no fixed middle is one you cannot learn.
//
// The steering is proportional without the simulation knowing: `steer` is
// still only ever -1, 0 or 1, handed over as a run of on and off frames that
// `Car.step`'s own smoothing averages. So the input byte, the ghosts and the
// anti-cheat are exactly what they were.
const UPRIGHT = window.matchMedia
  ? window.matchMedia('(orientation: portrait) and (max-width: 620px)') : null;
const THUMB_DEAD = 8, THUMB_LOCK = 88;    // px sideways: nothing, and full lock
const THUMB_CURVE = 1.8;                  // over 1 is gentler near the middle
const THUMB_DRIFT = 116, THUMB_GRIP = 100; // px sideways: handbrake on, and off
const THUMB_BRAKE = 56, THUMB_KEEP = 42;  // px down: brake on, and off again
const thumb = { id: null, x: 0, y: 0, steer: 0, carry: 0 };
const upright = () => !!(S.touch && UPRIGHT && UPRIGHT.matches);

function thumbDown(e) {
  if (thumb.id !== null || S.watch) return;
  const r = $('thumbRing').getBoundingClientRect();
  Object.assign(thumb, { id: e.pointerId, x: (r.left + r.right) / 2,
                         y: (r.top + r.bottom) / 2 });
  S.thumbGo = true;
  thumbMove(e);
}

function thumbMove(e) {
  if (e.pointerId !== thumb.id) return;
  const dx = e.clientX - thumb.x, dy = e.clientY - thumb.y, side = Math.abs(dx);
  const far = Math.max(0, side - THUMB_DEAD) / (THUMB_LOCK - THUMB_DEAD);
  thumb.steer = Math.sign(dx) * Math.min(1, far) ** THUMB_CURVE;
  if (side >= THUMB_DRIFT) drifting.add('tThumb');
  else if (side < THUMB_GRIP) drifting.delete('tThumb');
  if (dy >= THUMB_BRAKE) touchDown.add('tBrake');
  else if (dy < THUMB_KEEP) touchDown.delete('tBrake');
  syncTouch();
}

function thumbUp(e) {
  if (e && e.pointerId !== thumb.id) return;
  thumb.id = null; thumb.steer = 0;
  touchDown.delete('tBrake'); drifting.delete('tThumb');
  syncTouch();
}

/** This frame's -1, 0 or 1, so that a run of them averages `thumb.steer`. */
function thumbSteer() {
  thumb.carry += thumb.steer;
  const out = Math.max(-1, Math.min(1, Math.round(thumb.carry))) || 0;
  thumb.carry = thumb.steer ? thumb.carry - out : 0;
  return out;
}

function bindThumb() {
  const el = $('thumb');
  if (!el) return;
  const ring = $('thumbRing'), knob = $('thumbKnob');
  const paint = (e) => {
    const on = thumb.id !== null;
    ring.classList.toggle('down', on);
    ring.classList.toggle('braking', touchDown.has('tBrake'));
    ring.classList.toggle('drifting', drifting.has('tThumb'));
    // The knob stops at the rim, however far past it the thumb has gone.
    const dx = on ? e.clientX - thumb.x : 0, dy = on ? e.clientY - thumb.y : 0;
    const k = Math.min(1, THUMB_LOCK / (Math.hypot(dx, dy) || 1));
    knob.style.transform = on ? `translate(${dx * k}px, ${dy * k}px)` : '';
  };
  const on = (type, fn) => el.addEventListener(type, (e) => {
    // Up as well as down: a finger only counts as the gesture that unlocks
    // audio once it lifts.
    if (type !== 'pointermove') S.sound.start();
    fn(e); paint(e);
  });
  on('pointerdown', (e) => {
    if (el.setPointerCapture) el.setPointerCapture(e.pointerId);
    thumbDown(e);
  });
  on('pointermove', thumbMove);
  on('pointerup', thumbUp);
  on('pointercancel', thumbUp);
  // Turning the phone, or leaving it, lets go of everything.
  const drop = () => { S.thumbGo = false; thumbUp(); paint(); };
  if (UPRIGHT && UPRIGHT.addEventListener) UPRIGHT.addEventListener('change', () => {
    touchDown.clear(); drifting.clear(); drop();
  });
  window.addEventListener('blur', drop);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
function boot() {
  if (beingPhotographed()) $('veil')?.remove();       // the shooters want the road
  // Before anything draws, and after `S` has read them: an account playing here
  // for the first time keeps the settings this browser was already holding.
  adoptLocalPrefs();
  S.renderer = new Renderer($('gl'), S.quality);
  // The one hook a track's own effects have back into the mix, and it is only
  // ever sound: the fright at BOO!'s gable is one of that track's own ghosts,
  // flown at the camera by the renderer (`Storm._lunge`), and this is the
  // shriek that lands with it. `Storm` fires the light itself and calls this a
  // beat later, because the flash arrives before the crack does and a track
  // about being frightened should get that the right way round. Set before
  // `loadTrack`, since that is what builds the storm out of the palette.
  S.renderer.onThunder = (kind) =>
    (kind === 'scare' ? S.sound.scare() : S.sound.thunder());
  // The other two are the same arrangement and the same reason: the renderer
  // knows *when* - a candle catching as the pool reaches it, a ghost coming
  // inside thirteen units - and has no `Sound` and should not get one. Both are
  // on `sfx`, so the mute switch covers them, and both are quiet enough that a
  // track without them sounds like this one with the volume down rather than
  // like a different track.
  S.renderer.onFirework = (d, long) => S.sound.firework?.(d, long);
  S.renderer.onCandle = () => S.sound.candle();
  S.renderer.onGhostNear = () => S.sound.ghost();
  // `?.` because sound.js is cached without a token: an hour-old copy has no
  // `splash`, and a throw here would be every frame of the lap.
  S.renderer.onSplash = (k, into) => S.sound.splash?.(k, into);
  loadTrack(S.track);
  bindInput();
  wireGarage();
  checkUnlocks();
  wireSaves();
  const review = document.querySelector('.review-card');
  if (review) review.addEventListener('submit', e => {
    if (!e.defaultPrevented && e.submitter && e.submitter.value === 'approve') {
      try { review.elements.cover.value = snapCover(); } catch (_) {}
    }
  });
  if (CFG.tv) {
    // Big Drive: this screen watches the room and drives nothing.
    document.body.classList.add('tv');
    S.car.frozen = true;
    S.view.setVisible(false);
  }
  if (CFG.pad && CFG.me) {
    // The phone is the controller: no picture, just who you are and where.
    document.body.classList.add('pad');
    S.poseHz = 2 * POSE_HZ;
    document.body.style.setProperty('--me', CFG.me.color);
    $('padName').textContent = CFG.me.name;
  }
  if (CFG.mode === 'room') connect();
  if (CFG.mode === 'replay') {
    // Straight away, not when the cars arrive: the HUD is about a run of yours
    // that does not exist here, so it should never be on the screen at all.
    document.body.classList.add('watching');
    S.car.frozen = true;
    S.view.setVisible(false);
    openRaceReplay();
  }
  openRequestedLap();
  openPanelParam();
  // What the heartbeat in base.html should say about this page. A function and
  // not a value, because this is the one page that changes what it is without
  // navigating anywhere: the switcher swaps the world in place, and a track
  // name captured at boot would be the track you arrived on for the rest of
  // the session. Only the slug leaves the browser - the server looks the name
  // up, so nothing typed here can reach a public profile.
  window.driveWhere = () => ({
    where: CFG.mode === 'replay' ? 'replay' : (CFG.mode === 'room' ? 'room' : 'solo'),
    track: S.track.slug,
  });
  // The world is built and the first frame is about to be drawn: this is the
  // moment the player could press W, which is exactly what a portal means by
  // gameplay starting. It is measured from the start of loading, so it must not
  // be announced any earlier - a `gameplayStart` at the top of `init` would
  // report a download time with the track build left out of it.
  //
  // `syncPaused` says it again on every panel toggle and the call is idempotent,
  // so this is the first word rather than the only one. It is here and not in
  // `syncPaused` because arriving with a panel open (`?panel=`, or the room
  // drawer, which opens itself) would otherwise mean the game never reported
  // starting at all.
  if (window.DrivePortal && !S.menuOpen && !S.helpOpen) {
    window.DrivePortal.gameplayStart();
  }
  showFirstGoal();
  window.DRIVE_BOOTED = true;
  arrive();
  requestAnimationFrame(frame);
}

/**
 * `?panel=settings|help|tracks|board|finish|qual|racing` opens a panel on load.
 *
 * There is no browser in CI and a screenshot cannot click, so this is the only
 * way to look at a panel's layout without a person driving the mouse - the same
 * reason `?touch=1` exists.
 *
 * `qcount`, `qual`, `racing` and `result` are the odd ones out: none of them is
 * a panel you can open, they appear because the room said so, and getting a
 * room into any of them needs two browsers, a stopwatch and somebody willing to
 * lose a race. So they pin the phase and fake a session, which is enough to
 * look at - and looking at it is the whole point here. Pinned rather than
 * assigned, because the room reports "free practice" the moment the socket
 * connects and a phase merely set here would be gone before the shutter.
 */
async function openPanelParam() {
  const q = new URLSearchParams(location.search);
  const p = q.get('panel');
  if (p === 'settings') toggleMenu(true);
  else if (p === 'help') toggleHelp(true);
  else if (p === 'tracks') toggleTracks(true);
  else if (p === 'finish' && CFG.mode !== 'room') {
    // The solo finish sheet, which otherwise costs a clean lap to look at - and
    // a *good* one, since the interesting version of this layout is the one with
    // a medal, a rank and a record on it. `share` is set because the Share
    // button spends nearly all its life armed, and an unarmed one is the state
    // that needs no checking.
    showResults({ time: 71234, medal: 'gold', rank: 3, pb: 71234, pbRank: 3,
                  wr: 68950, share: 1 });
  }
  else if (p === 'result' && CFG.mode === 'room') {
    // The sheet at the end of a race, which otherwise takes a race to look at.
    S.isHost = true;
    showSide(false);
    onRaceResult({
      standings: [
        { pid: 'a', name: 'Chinmay', color: '#e8453c', ms: 41208 },
        { pid: CFG.me ? CFG.me.pid : 'b', name: 'You', color: '#ffd96b', ms: 42980 },
        { pid: 'c', name: 'Someone else', color: '#55e08a', ms: 44117 },
        { pid: 'd', name: 'Gave up', color: '#8fd6ff', ms: null }],
      elo: CFG.me ? { [CFG.me.pid]: { before: 1000, after: 1012, delta: 12 } } : {},
      points: {
        a: { got: 4, total: 11 },
        [CFG.me ? CFG.me.pid : 'b']: { got: 3, total: 7 },
        c: { got: 2, total: 9 },
        d: { got: 0, total: 2 },
      },
      why: 'all in', race: 1,
    });
  } else if ((p === 'qual' || p === 'racing' || p === 'qcount') && CFG.mode === 'room') {
    S.previewPhase = p === 'qual' ? 'qualifying'
                   : (p === 'qcount' ? 'qual_countdown' : 'racing');
    S.isHost = true;
    // A session closes the room drawer on the way in, so a preview of one has
    // to as well or it photographs a screen that never happens.
    showSide(false);
    applyPhase();
    // A race with nobody in it puts nothing on screen, so the pinned one gets a
    // field - the same trick `qual` uses one line down. Six cars, because the
    // question a phone layout asks of this card is how wide the numbers get.
    if (p === 'racing') S.previewOrder = [
      { name: 'Chinmay', color: '#e8453c', s: 980, self: false, pid: 'a', ms: null },
      { name: 'Someone else', color: '#55e08a', s: 902, self: false, pid: 'c', ms: null },
      { name: CFG.name, color: myColor(), s: 861, self: true, ms: null },
      { name: 'Fourth', color: '#8fd6ff', s: 774, self: false, pid: 'd', ms: null },
      { name: 'Fifth', color: '#bb6bd9', s: 640, self: false, pid: 'e', ms: null },
      { name: 'Sixth', color: '#f2994a', s: 512, self: false, pid: 'f', ms: null },
    ];
    if (p === 'qual') renderQual({
      ends: serverNow() + 72000,
      rows: [{ pid: 'a', name: 'Chinmay', color: '#e8453c', ms: 42108 },
             { pid: CFG.me ? CFG.me.pid : 'b', name: 'You', color: '#ffd96b', ms: 44812 },
             { pid: 'c', name: 'Someone else', color: '#55e08a', ms: 45330 },
             { pid: 'd', name: 'Not out yet', color: '#8fd6ff', ms: null }],
    });
  } else if (p === 'board') {
    await openBoard();
    if (q.has('row')) showBoardRow(parseInt(q.get('row'), 10) || 0);
  }
}

/**
 * Arriving from the leaderboard with a lap already chosen.
 *
 * `?ghost=<id>` means race it, `?watch=<id>` means watch it. Both are how the
 * public board hands a lap to the game - it can list times but it cannot play
 * them, so it links here and the game does the rest.
 */
async function openRequestedLap() {
  const q = new URLSearchParams(location.search);
  if (q.get('swarm')) { openSwarm(); return; }
  const race = q.get('ghost'), watch = q.get('watch');
  const id = race || watch;
  if (!id) return;
  // `?ghost=` names a lap by id, but the three standing choices are worth
  // being able to link to as well - "open this track chasing the record" is a
  // sentence, and ids are digits so the two cannot be confused. It is also the
  // only way to look at a ghost setting without a browser to click in.
  if (race && ['off', 'me', 'wr'].includes(race)) { setGhostMode(race); return; }
  const d = await fetchGhost(id).catch(() => null);
  if (!d) { toast('That lap is no longer there'); return; }
  if (watch) {
    const vs = q.get('vs') && await fetchGhost(q.get('vs')).catch(() => null);
    watchLaps(vs ? [d, vs] : [d]);
    return;
  }
  useGhost(d.ghost, d.hz || GHOST_RATE, d.color, d.livery);
  S.ghostRun = { id: d.id, who: d.who, time_ms: d.time_ms };
  setGhostMode('run', { quiet: true });
  toast('Chasing ' + d.who + '  ' + fmt(d.time_ms));
}

/**
 * Every lap driven on this daily on its day, all at once - the swarm reel.
 * `/api/swarm` keeps them, guests included; the camera is `swarmCam`.
 */
async function openSwarm() {
  const d = await fetch('/api/swarm/' + S.track.slug).then(r => r.json()).catch(() => null);
  if (!d || !d.cars || !d.cars.length) { toast('No laps kept for this daily'); return; }
  startReplay(d.cars, { swarm: true, title: d.cars.length + ' laps' });
  if (!S.watch) return;
  if (d.unfinished && d.unfinished.length) S.watch.left = new Unfinished(d.unfinished);
  // The leaders: the best lap of each of the three fastest accounts. The laps
  // arrive fastest first, so the first of a name is that driver's best.
  const names = new Set();
  S.watch.leaders = S.watch.cars.filter(c => c.name !== 'Guest' && names.size < 3
                                             && !names.has(c.name) && names.add(c.name));
  // Where they are on screen, 0..1 from the top left, for the reel to tag in the
  // edit (`~/Scripts/Drive/swarm_reel.py`) rather than in the picture.
  window.__swarm = () => S.watch.leaders.map(c => {
    const p = c.view.group.position.clone();
    p.y += 1.6;
    p.project(S.renderer.camera);
    return { name: c.name, ms: c.ms, x: (p.x + 1) / 2, y: (1 - p.y) / 2, on: p.z < 1 };
  });
}

// The swarm camera: up and behind the front of the pack, on the road rather
// than on any one car, so it swings with the corners the way the pack does.
// SWARM_LEAD is how far from the middle of the pack (0) to the leaders (1).
const SWARM_BACK = 34, SWARM_UP = 24, SWARM_LEAD = 0.7;
// Where the road passes over itself the camera comes down under the upper deck,
// which would otherwise be between it and the cars.
const SWARM_UNDER = 14;
// At least this far above the leaders, and how far behind them it ends up over
// the last SWARM_CLOSE of road.
const SWARM_OVER = 20, SWARM_END_BACK = 10, SWARM_CLOSE = 90;
// How far up the road it looks for a climb to be over already.
const SWARM_AHEAD = 90;

/** Is there road overhead anywhere from the camera to just past the cars? */
function roadOver(s) {
  for (let d = -SWARM_BACK; d <= 60; d += 8) {
    const a = linePoint(s + d);
    // Not the stretch it is on: a steep climb is above itself within a few units.
    if (S.built.line.some((e, i) => Math.abs(S.course.s[i] - s - d) > 50
                               && e.p[1] > a.y + 6 && e.p[1] < a.y + 40
                               && Math.hypot(e.p[0] - a.x, e.p[2] - a.z) < 14)) return true;
  }
  return false;
}

/**
 * Distance along the ribbon for every frame of a recording, never going back.
 * A cut can fly past a later bit of road on its way to an earlier one; only the
 * distance it never comes back from counts, or the camera waits there for it.
 */
function progressOf(g) {
  const hint = S.course.hint;
  S.course.resetHint(0);
  const pos = new THREE.Vector3();
  // ponytail: one pass along the ribbon, so a closed lap stops at the line;
  // dailies are point-to-point. Unwrap the way `replayGates` does if that changes.
  const out = g.frames.map(f => {
    pos.set(f[0], f[1], f[2]);
    return S.course.locate(pos).s;
  });
  for (let i = out.length - 2; i >= 0; i--) out[i] = Math.min(out[i], out[i + 1]);
  S.course.resetHint(hint);
  return out;
}

/** The centreline point `s` along the ribbon. */
function linePoint(s) {
  const sArr = S.course.s, line = S.built.line;
  s = Math.max(0, Math.min(sArr[sArr.length - 1], s));
  let lo = 0, hi = sArr.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (sArr[m] <= s) lo = m; else hi = m; }
  const k = (s - sArr[lo]) / ((sArr[hi] - sArr[lo]) || 1), a = line[lo].p, b = line[hi].p;
  return new THREE.Vector3(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k,
                           a[2] + (b[2] - a[2]) * k);
}

/**
 * The runs that never finished: a couple of thousand of them, each in its
 * driver's real car. One `CarView` per livery, every mesh of it instanced over
 * that driver's runs, so it is draw calls per driver rather than per run. Each
 * shrinks away where its run ended.
 */
class Unfinished {
  constructor(runs) {
    const by = new Map();
    for (const r of runs) {
      if (!r.frames || r.frames.length < 2) continue;
      const look = r.livery || r.color, key = JSON.stringify(look);
      if (!by.has(key)) by.set(key, { look, g: [] });
      by.get(key).g.push(new Ghost(r.frames, r.hz));
    }
    this.sets = [...by.values()].map(({ look, g }) => {
      // Never drawn itself: it is the pattern, and what blinks its lights.
      const view = new CarView(new THREE.Scene(), look);
      view.group.updateMatrixWorld(true);
      const at = new THREE.InstancedBufferAttribute(new Float32Array(g.length * 16), 16);
      const meshes = [];
      // ponytail: baked in place, so the wheels do not turn or steer. A matrix
      // per wheel if a swarm is ever filmed from close enough to tell.
      view.group.traverse(o => {
        if (!o.isMesh) return;
        const m = new THREE.InstancedMesh(o.geometry.clone().applyMatrix4(o.matrixWorld),
                                          o.material, g.length);
        m.instanceMatrix = at;
        m.frustumCulled = false;
        S.renderer.scene.add(m);
        meshes.push(m);
      });
      return { view, g, at, meshes };
    });
  }
  update(t) {
    const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(),
          k = new THREE.Vector3();
    for (const { view, g, at } of this.sets) {
      g.forEach((run, i) => {
        const f = run.at(t);
        const s = Math.max(0, Math.min(1, 1 - (t - run.duration) / 0.4));
        m.compose(p.set(f[0], f[1], f[2]), q.set(f[3], f[4], f[5], f[6]).normalize(), k.setScalar(s));
        m.toArray(at.array, i * 16);
      });
      at.needsUpdate = true;
      view.update(p, q);
    }
  }
  dispose() {
    for (const { meshes } of this.sets) for (const m of meshes) {
      S.renderer.scene.remove(m); m.geometry.dispose(); m.material.dispose(); m.dispose();
    }
  }
}

function swarmCam(dt) {
  const w = S.watch, R = S.renderer;
  if (w.left) w.left.update(w.t);
  const at = c => c.sAt[Math.min(c.sAt.length - 1, Math.floor(w.t * c.g.hz))];
  const ss = w.cars.map(at).sort((a, b) => a - b);
  const mid = ss[Math.floor(ss.length / 2)], front = w.leaders || [];
  const lead = front.length ? front.reduce((t, c) => t + at(c), 0) / front.length : mid;
  const want = mid + (lead - mid) * SWARM_LEAD;
  w.camS = w.camS == null ? want : w.camS + (want - w.camS) * (1 - Math.exp(-4 * dt));
  // Into the line it closes up, or the pack parks far off down an empty road.
  const end = S.course.s[S.course.s.length - 1];
  const near = Math.max(0, Math.min(1, 1 - (end - lead) / SWARM_CLOSE));
  const back = SWARM_BACK + (SWARM_END_BACK - SWARM_BACK) * near;
  const under = roadOver(w.camS);
  const pos = linePoint(w.camS - back).add(new THREE.Vector3(0, under ? SWARM_UNDER : SWARM_UP, 0));
  // Aimed at the leaders, or a hairpin puts them out of a tall frame.
  const look = linePoint(lead);
  // Over the cars and not only over the road: on a climb or off a jump they are
  // well above the road behind them, and it would look up at their floors.
  const fly = front.length
    ? front.reduce((t, c) => t + c.view.group.position.y, 0) / front.length : look.y;
  look.y = Math.max(look.y, fly);
  // The road ahead counts too, so it is already up there when they climb.
  let top = look.y;
  if (!under) for (let d = 10; d <= SWARM_AHEAD; d += 10) top = Math.max(top, linePoint(lead + d).y);
  if (!under) pos.y = Math.max(pos.y, top + SWARM_OVER);
  if (!w.camPos) { w.camPos = pos; w.camLook = look; }
  // Quicker up than along, so a climb does not leave it behind.
  const y = w.camPos.y + (pos.y - w.camPos.y) * (1 - Math.exp(-(pos.y > w.camPos.y ? 5 : 2) * dt));
  w.camPos.lerp(pos, 1 - Math.exp(-(2 + 2 * near) * dt));
  w.camPos.y = y;
  w.camLook.lerp(look, 1 - Math.exp(-5 * dt));
  R.camera.position.copy(w.camPos);
  R.camera.up.set(0, 1, 0);
  R.camera.lookAt(w.camLook);
  if (R.sky) R.sky.position.copy(R.camera.position);
  R.sun.position.copy(w.camLook).add(R.lightDir);
  R.sun.target.position.copy(w.camLook);
  R.sun.target.updateMatrixWorld();
}

function loadTrack(track, opts = {}) {
  // Driving away mid-run: report it while `S.track` and `S.run` are still the ones
  // it happened on, because a few lines down `S.run` is replaced wholesale and the
  // time and distance go with it. Only on a *switch* - arriving is not abandoning.
  if (opts.switched) reportActivity('switched track');
  S.track = track;
  if (S.view) S.view.dispose();
  if (S.ghostView) { S.ghostView.dispose(); S.ghostView = null; S.ghostViewColor = null; }
  // Its air goes with it, and so does what the last track's pads were: a
  // timeline is a set of times on *this* collider, and the ghost is reloaded
  // for the new track anyway.
  if (S.ghostFx) { S.ghostFx.dispose(); S.ghostFx = null; }
  S.ghostTl = null; S.ghostTlFor = null;
  for (const r of S.remotes.values()) dropRemote(r);
  S.remotes.clear();

  // The song follows the track, here rather than at page load: the switcher
  // swaps worlds without a navigation, so this is the only place that sees
  // both arriving and switching. Announced only if the music is actually on -
  // a card naming a song nobody can hear is a card about nothing.
  S.sound.setSong(track.music || track.slug);
  if (S.sound.musicOn) showNowPlaying();

  S.built = buildTrack(track, T);
  // Which of this track's movers, if any, are things that make a noise. Off
  // the palette rather than off the slug, so a second haunted track needs one
  // line in its own folder and nothing here. See `Renderer._ghostsNear`.
  S.renderer.setMoverVoice((track.pal || {}).moverVoice === 'ghost');
  S.renderer.setTrack(S.built);
  S.course = new Course(S.built);
  if (S.itemBoxes) S.renderer.scene.remove(S.itemBoxes);
  if (S.shots) { S.renderer.scene.remove(S.shots); S.shots = null; S.shotById = null; }
  if (S.blasts) { for (const m of S.blasts) S.renderer.scene.remove(m); S.blasts = null; }
  S.itemBoxes = makeItemBoxes(S.boxes);
  S.renderer.scene.add(S.itemBoxes);
  S.run = new Run(S.course, track);
  // A lap id belongs to the track it was set on - `?watch=` is scoped to the
  // track at the server, so a stale one survives the switch only to fail.
  S.shareId = null;
  S.car = new Car(T, S.built);
  S.car.id = CFG.me ? CFG.me.pid : 'me';
  // The car you built, from the garage. A room's seat carries its own copy so
  // that walking into one does not have to wait for a request, and everywhere
  // else it comes down with the page. The colour behind it is the fallback for
  // a guest, who has no garage row and drives whatever their name hashes to.
  S.view = new CarView(S.renderer.scene, myLivery());
  S.sound.setModel(S.view.model);
  wireCarEvents();
  resetToStart();

  $('trackName').textContent = track.name;
  // Everything else on the page that names the track. All of it was rendered by
  // the template for the track you *arrived* on, and the switcher changes the
  // world underneath it - so a leaderboard link left alone quietly sends you to
  // the board for a track you stopped driving several switches ago.
  document.title = track.name + ' | Drive';
  // A one-line description of the track used to be repointed here too, on the
  // corner card and before that in the help sheet. There is no such field any
  // more: the name and the difficulty pips are what tell tracks apart, and a
  // sentence you read once and never again was only ever in the way.
  document.querySelectorAll('.board-link').forEach((a) => {
    a.href = '/track/' + track.slug;
  });
  // Practice states belong to the track, so the switcher changes which set is
  // in front of you. Not awaited: the world is already built and drivable, and
  // pressing R before they arrive gets the restart it would have got anyway.
  loadSaves();
  // A guest has no server-side PB, but the one in localStorage is still theirs.
  // `CFG.pbs` only knows the track the page opened on, and the switcher's card
  // knows the rest - without it a signed-in PB read blank after a switch.
  const card = trackCard(track.slug);
  S.bestTime = (CFG.pbs && CFG.pbs[track.slug]) || (card && card.pb_ms)
    || storedBest() || null;
  renderMedalTable();
  showPb();
  drawMinimapBase();
  // A new track is a new set of laps, so whoever you were chasing on the last
  // one is gone. Every reference lap belongs to the track it was driven on, so
  // switching throws all of them away rather than reading this track's splits
  // against the last one's.
  S.ghost = null; S.ghostTimes = null; S.ghostColor = null; S.sessionBest = null;
  S.qualBest = null; S.qualRef = null; S.raceSplits = {};
  // Pole belongs to a session on the track it was set on, so it does not follow
  // the room somewhere else.
  S.pole = null;
  S.ghostRun = null;
  S.mySplits = (CFG.pbSplits && CFG.pbSplits[track.slug]) || [];
  // **Arriving somewhere new means no ghost car.** A track you have just
  // switched to is one you are looking at rather than attacking, and a car you
  // have never driven against appearing on your first lap of it is in the way.
  // **Switching track no longer hides the ghost car.** It used to, on the
  // reasoning that somewhere new is somewhere you are looking at rather than
  // attacking - which is a fair thing to want and the wrong way to get it. The
  // car is a setting now, with its own key (G) and its own remembered value, and
  // a setting that turns itself off when you go somewhere is not a setting. It
  // was also invisible: the stored preference still said *on*, so the switch in
  // the sheet disagreed with the road, which is the same disagreement the PB bug
  // caused at the other end.
  //
  // A lap chased off the board does not survive the trip, though: `run` names a
  // specific lap on a specific track, so it cannot mean anything here.
  S.ghostMode = storedGhostMode(track.slug);
  // **`remember: false`, because this is the game re-applying what you already
  // chose.** Arriving and switching track both land here, so a write would mean
  // three wrong things: a request to `/api/prefs` on every page load, the `me`
  // two lines up being filed as your standing choice when it is only what a
  // chased lap falls back to, and - in a room - a `pole` you picked being
  // rewritten to `me` the next time you opened a time trial, since
  // `storedGhostMode` filters it out there. Same rule as the ghost car below.
  setGhostMode(S.ghostMode, { quiet: true, remember: false });
  applyPhase();
  markActiveTrack();
  maybeSnapCover();
}

function wireCarEvents() {
  const car = S.car;
  car.onBump = (mag) => {
    S.sound.bump(mag);
    // Harder than it was (`mag / 18`), because contact is now something that
    // moves you - see BUMP_SLIP_GRIP in tuning.py - and a shove you can feel in
    // the steering with a camera that barely notices reads as a fault.
    S.renderer.kick(Math.min(1.4, mag / 12));
    if (car.lastBump) {
      S.renderer.smoke(new THREE.Vector3(car.lastBump.x, car.lastBump.y, car.lastBump.z),
                       new THREE.Vector3(0, 1, 0), 'spark');
    }
  };
  car.onWall = (mag, pos) => {
    S.sound.wall(mag);
    S.renderer.kick(Math.min(1.0, mag / 26));
    S.renderer.smoke(pos.clone(), new THREE.Vector3(0, 2, 0), 'spark');
  };
  car.onBoostPad = () => {
    S.sound.boostPad();
    // A small kick, well under a wall or a hard landing. The pad is a good
    // thing happening to you, and a camera that lurches for it reads as an
    // impact - the FOV punch and the air round the car carry the rest.
    S.renderer.kick(0.35);
  };
  car.onBounce = (mag) => {
    S.sound.bounce(mag);
    // Deliberately smaller than a landing of the same violence. `Car.step`
    // suppresses `onLand` for a contact that bounced, so this is the *only*
    // camera event a hop gets - and a cap is a good thing happening to you, so
    // it gets a pad's kick rather than a landing's.
    S.renderer.kick(0.3);
  };
  car.onLand = (airTime) => {
    S.sound.land(airTime);
    if (airTime > 0.5) S.renderer.kick(Math.min(0.8, airTime * 0.5));
  };
  car.onFall = () => { S.sound.fall(); toast('Off the track'); };
  car.onRespawned = () => S.sound.respawn();
  // The tow pays out on its own, with no button pressed, so it has to announce
  // itself - and it does that in the world rather than in words: the air round
  // the car goes amber and flat out (see Draft in render.js), the camera takes
  // a punch, and there is a whoosh. A toast said "Slipstream!" over the top of
  // all three, in the middle of the one moment you are looking at the road.
  car.onSlipstream = () => {
    S.sound.slipstream();
    S.renderer.kick(0.35);
  };
}

function resetToStart() {
  // Any reset cancels the automatic one queued after a qualifying lap. That was
  // "line up again in a moment", and this *is* lining up again - leaving it
  // armed threw away the lap you had already started: finish, press R, drive,
  // and a second later the session restarted you for no visible reason.
  if (S.qualAgain) { clearTimeout(S.qualAgain); S.qualAgain = null; }
  // **Before `reset()`**, which zeroes the time and distance being reported. This
  // is the common abandon: R, or the automatic line-up after a qualifying lap.
  // `T` is deliberately not here - the clock keeps running, so it is still the
  // same run and reporting it would count it twice.
  reportActivity('restart');
  const sp = S.track.spawn;
  S.car.placeAt(sp.p, sp.fwd);
  S.run.reset();
  S.started = false;
  S.thumbGo = false;       // upright, the throttle waits for a touch again
  S.finishedPayload = null;
  hideResults();
  if (S.ghost) S.ghost.t = 0;
  showStartHint();
  clearDelta();
  // Optional call: render.js is untokened and may be an older cached copy.
  S.renderer.wipeLens?.();
  // `Run.reset` lifted the taint, so the badge goes with it. Shift+R is how you
  // get back to a lap that counts, and it has to *look* like it worked.
  updatePracticeTag();
}

/**
 * The "press up to go" line, once per session.
 *
 * It tells a new player the one thing they cannot guess. By the second run they
 * have already done it, and it becomes a label floating over the road on every
 * restart for the rest of the evening - so it is shown once and then never
 * again, remembered per tab so a reload does not start the lecture over.
 */
function showStartHint() {
  const el = $('startHint');
  let seen = S.hintShown;
  try { seen = seen || sessionStorage.getItem('drive.hint') === '1'; } catch (e) {}
  el.style.display = seen || S.spectating ? 'none' : '';
}

function markHintSeen() {
  S.hintShown = true;
  try { sessionStorage.setItem('drive.hint', '1'); } catch (e) {}
  $('startHint').style.display = 'none';
}

// ---------------------------------------------------------------------------
// The first visit
// ---------------------------------------------------------------------------
/**
 * Two things a first-time player is never told, said once each and then never
 * again.
 *
 * The start hint above is a different question and it answers it well: it says
 * which key makes the car move. What it cannot say is *why* - a stranger who
 * arrives on a road with a clock on it does not necessarily know the clock is
 * the game - or where the rest of the game is, which is four 38px icons in a
 * corner that nothing has ever pointed at.
 *
 * `localStorage` and not `sessionStorage`, unlike the start hint, and the
 * difference is deliberate: the start hint is worth repeating tomorrow because
 * a reload is a fresh pair of hands on the keys, while being told what a
 * leaderboard is twice is being talked down to. The cost is the same as every
 * other preference here - it is per browser, so clearing site data makes you
 * new again. That is the right side to be wrong on.
 */
const SEEN_GOAL = 'drive.seen.goal';
const SEEN_TOUR = 'drive.seen.tour';
// The save states panel explains itself once. See `showSavesIntro`.
const SEEN_SAVES = 'drive.seen.saves';
// The items name their key once each: one for the five you throw and one for
// the boost, which is held rather than pressed. See `maybeHint`.
const SEEN_ITEM = 'drive.seen.item';
const SEEN_BOOST = 'drive.seen.boost';

function firstTime(key) {
  try {
    if (localStorage.getItem(key) === '1') return false;
    localStorage.setItem(key, '1');
    return true;
  } catch (e) {
    // Private browsing, or storage turned off. Nothing here is worth showing
    // on every single load, so a browser that cannot remember gets neither.
    return false;
  }
}

/**
 * True when this page is a camera rather than a player.
 *
 * `?shot=` takes the switcher's preview pictures and the share cards, and
 * `?panel=` opens a sheet so a screenshot can reach a state a click otherwise
 * would - including `?panel=finish`, which puts the results sheet up without
 * anybody having driven. All of them would come back with the onboarding
 * painted over the picture, and the previews are checked in.
 */
function beingPhotographed() {
  return S.shot || /[?&](shot|panel)=/.test(location.search);
}

/**
 * `?tour=1` shows both of these to somebody who has seen them before.
 *
 * There is no browser in CI and the whole point of this pair is that they
 * happen exactly once, so without it the only way to look at either is to clear
 * site data and drive a lap - which is a thing you have to remember to do, and
 * so is a thing that stops being done. It forces them on **and does not write
 * the seen flag**, so a look does not spend a real player's first visit.
 * `?panel=finish&tour=1` is the results sheet with the marks over it.
 */
function tourForced() { return /[?&]tour=1\b/.test(location.search); }

/** The goal line, on the first visit to the track a first visit lands on. */
function showFirstGoal() {
  if (CFG.mode !== 'solo') return;
  const forced = tourForced();
  if (!forced && beingPhotographed()) return;
  if (!forced && S.track.slug !== 'sunrise') return;
  const el = $('firstBanner');
  whenPlayable(() => {
    // Not over somebody else's lap. `?watch=` is a link somebody was handed, so
    // it lands on this track as easily as an ordinary visit does - and the one
    // thing this line is for is saying what the clock in front of you is for,
    // which during a replay is not your clock.
    //
    // **Both halves, and the URL is the load-bearing one.** The replay starts
    // from a request, so it is a race: the door can open before `/api/ghost`
    // answers, and on a quick connection it does not. `S.watch` alone was right
    // about half the time, which is the worst kind of right.
    if (S.watch || /[?&]watch=/.test(location.search)) return;
    // The flag is spent here and not at boot. Inside a frame the door holds
    // this back for as much as eight seconds, and somebody who closes the tab
    // while it is still up would otherwise have paid their one first visit for
    // a banner that was never on the screen.
    if (!forced && !firstTime(SEEN_GOAL)) return;
    el.style.display = '';
    // Two frames, not one: the element has to be laid out at `opacity: 0`
    // before the class that transitions it to 1 can have anything to animate
    // from, and a single rAF after `display` still lands in the same style
    // recalculation on some builds.
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('in')));
    setTimeout(() => {
      el.classList.remove('in');
      setTimeout(() => { el.style.display = 'none'; }, 500);
    }, 13000);   // three lines to read, not one
  });
}

/**
 * Wait for the framed door, if there is one.
 *
 * Inside a portal's frame the game opens behind an opaque click-to-play card
 * that stays up until the renderer is warm, which can be eight seconds - so a
 * banner shown at boot spends its whole life behind it and is gone by the time
 * anybody can see the road. The door removes itself on the click that opens it.
 */
function whenPlayable(fn) {
  // `needs-door` and not `framed`: a second page in the same framed tab is not
  // shown the door at all, and waiting for an element that is never going to be
  // removed would mean the banner never appears there.
  if (!document.documentElement.classList.contains('needs-door') || !$('frameStart')) {
    fn();
    return;
  }
  const t = setInterval(() => {
    if (document.getElementById('frameStart')) return;
    clearInterval(t);
    fn();
  }, 200);
}

// Left to right, and the order is load-bearing rather than cosmetic. The labels
// are one right-aligned column and the buttons are a row, so each arrow runs
// along its own line and then turns up - which means arrow *k* passes under
// every upright standing to its left. Ordering left button to top label makes
// every one of those uprights end above the line it would have crossed, so the
// four arrows nest instead of tangling. Reverse this list and it is a thicket.
const TOUR_TIPS = [
  ['btnBoard', "View this track's best times"],
  ['btnTracks', 'Check out the other tracks'],
  ['btnHelp', 'View the Controls'],
  ['btnSettings', 'Settings'],
];

// The other corner, and the ordering rule is the same one mirrored in both
// axes. These labels sit *above* the buttons and run off to the *right*, so a
// run passes over the uprights of every button to its **right** - which makes
// the rightmost button the one that needs the shortest arrow. Hence this list
// is right to left where the one above is left to right. Read down, the labels
// still come out in the same order as the buttons they point at.
//
// Only reachable in solo: the two save buttons do not exist in a room, and
// `.mapbtns` is `display: none` on touch, where the same four live under your
// thumb instead. Both cases are handled by measuring the button rather than by
// asking - see `tourTip`.
const TOUR_TIPS_BL = [
  ['btnSaves', 'Manage your save states'],
  ['btnSaveNew', 'Save where you are'],
  ['btnRestart', 'Start the lap again'],
  ['btnCheckpoint', 'Back to the last checkpoint'],
];

/**
 * Point at the four buttons in the corner, once, over the first results sheet.
 *
 * The moment is chosen and not incidental. A lap has just been driven, so the
 * player now has a time and a reason to care where it ranks; and the results
 * sheet is the one screen in the game where nothing is moving and there is
 * nothing to crash into, so it is the only place a paragraph of pointing is not
 * taking something away from somebody.
 *
 * Every tip is measured off its own button. The bar moves with the safe area,
 * with the mode and with the room drawer sliding it sideways, so a hardcoded
 * corner offset would be wrong on a phone, in a room and mid-animation.
 */
function startTour() {
  if (S.tourOn || CFG.mode !== 'solo') return;
  const forced = tourForced();
  if (!forced && beingPhotographed()) return;
  if (!forced && !firstTime(SEEN_TOUR)) return;
  const layer = $('tour');
  if (!layer) return;
  layer.innerHTML = '';
  S.tourTips = [];
  addTourTips(layer, TOUR_TIPS, 'tr');
  addTourTips(layer, TOUR_TIPS_BL, 'bl');
  if (!S.tourTips.length) return;
  // The stagger is over the whole set rather than per corner, so the two
  // groups read as one sweep across the screen instead of two things starting
  // at once. Assigned after both are built because it counts the total.
  S.tourTips.forEach((t, i) => { t.el.style.transitionDelay = (i * 90) + 'ms'; });

  S.tourOn = true;
  document.body.classList.add('tour');
  // Two classes and two lifetimes. The arrows go on the first click; the line
  // under the buttons is a sentence about what to do next and stays as long as
  // the sheet it is written on - `hideResults` is what takes it off.
  document.body.classList.add('first-result');
  layer.style.display = '';
  placeTour();
  requestAnimationFrame(() => requestAnimationFrame(() => layer.classList.add('in')));

  // Armed late on purpose. The sheet appears the instant the car crosses the
  // line, and a finger already on its way down to Retry would otherwise dismiss
  // four labels nobody had a chance to read.
  setTimeout(() => {
    if (!S.tourOn) return;
    document.addEventListener('click', endTour, true);
    document.addEventListener('keydown', endTour, true);
  }, 800);
  // Long enough to read all of them. It was 16s for four labels; there are
  // eight now across two corners, and the last one does not finish arriving
  // until the stagger has run - so the budget doubles rather than being split
  // between twice as many things to read.
  S.tourTimer = setTimeout(endTour, 32000);
  window.addEventListener('resize', placeTour);
}

/**
 * Build one corner's worth of tips, skipping any button that is not there.
 *
 * **Measured rather than asked**, and that covers three separate absences with
 * one line: the save buttons do not exist in a room, `.mapbtns` is
 * `display: none` on touch, and a future build might drop one. A button that is
 * not on the screen has no rectangle, and an arrow pointing at nothing is worse
 * than no arrow - it points at the road.
 */
function addTourTips(layer, list, group) {
  for (const [id, say] of list) {
    const btn = document.getElementById(id);
    if (!btn || !btn.getBoundingClientRect().width) continue;
    const el = document.createElement('div');
    el.className = 'tour-tip' + (group === 'bl' ? ' bl' : '');
    const text = document.createElement('span');
    text.className = 'tour-say';
    text.textContent = say;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'tour-arrow');
    // The arrow is on the side the button is on, so the elbow always turns
    // *away* from the label and into the button rather than back across it.
    if (group === 'bl') el.append(svg, text);
    else el.append(text, svg);
    layer.appendChild(el);
    const rank = S.tourTips.filter(t => t.group === group).length;
    S.tourTips.push({ el, svg, btn, rank, group });
  }
}

/**
 * An elbow: out along the label's own line, a rounded corner, then straight up
 * into the button with a head on it.
 *
 * Drawn in real pixels rather than in a fixed viewBox scaled to fit. The box is
 * a different size for every tip - anything from 37x26 to 170x116 - and a
 * stretched viewBox would give the four arrowheads four different shapes and
 * the four strokes four different weights.
 */
function arrowPath(w, h) {
  const x = w - 12;                        // the upright, under the button's centre
  const y = h - 4;                         // the run, level with the label
  const r = Math.max(2, Math.min(12, (x - 4) / 2, (y - 10) / 2));
  return `<path d="M 2 ${y} H ${x - r} Q ${x} ${y} ${x} ${y - r} V 6"/>` +
         `<path d="M ${x - 4.5} 11.5 L ${x} 6 L ${x + 4.5} 11.5"/>`;
}

/**
 * The same elbow mirrored in both axes: in along the top from the right, a
 * rounded corner, then straight **down** into the button.
 *
 * A second function rather than a signed parameter on the first, because every
 * one of the six numbers changes and a version taking `dir` would be two
 * functions wearing one name.
 */
function arrowPathBL(w, h) {
  const x = 12;                            // the upright, over the button's centre
  const y = 4;                             // the run, level with the label
  const r = Math.max(2, Math.min(12, (w - x - 4) / 2, (h - y - 10) / 2));
  return `<path d="M ${w - 2} ${y} H ${x + r} Q ${x} ${y} ${x} ${y + r} V ${h - 6}"/>` +
         `<path d="M ${x - 4.5} ${h - 11.5} L ${x} ${h - 6} L ${x + 4.5} ${h - 11.5}"/>`;
}

/**
 * Put every tip where its button currently is.
 *
 * The labels are one right-aligned column clear of the whole button bar, rather
 * than each one tucked under its own button: four sentences staggered under
 * four 38px icons would have each one crossing the uprights of the tips below
 * it, which is what this looked like the first time.
 */
function placeTour() {
  if (!(S.tourTips || []).length) return;
  const trBar = document.querySelector('.hud-tr .btnbar');
  const blBar = document.querySelector('.hud-bl .mapbtns');
  // Where every label in that corner ends: clear of the whole bar, so the
  // column is straight however wide the individual buttons are.
  const trCol = trBar ? trBar.getBoundingClientRect().left - 6 : 0;
  const blCol = blBar ? blBar.getBoundingClientRect().right + 6 : 0;
  for (const t of S.tourTips) {
    const r = t.btn.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const h = 26 + t.rank * 34;
    if (t.group === 'bl') {
      // Mirrored: the upright sits 12 in from the svg's *left* edge, the label
      // column is to the right, and the whole tip hangs off the bottom so it
      // grows upward as the ranks climb.
      const w = Math.max(24, Math.round(blCol - (cx - 12)));
      t.el.style.bottom = Math.round(window.innerHeight - r.top + 4) + 'px';
      t.el.style.left = Math.max(4, Math.round(cx - 12)) + 'px';
      t.svg.setAttribute('width', w);
      t.svg.setAttribute('height', h);
      t.svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      t.svg.innerHTML = arrowPathBL(w, h);
      continue;
    }
    // The upright sits 12 in from the svg's right edge, so anchoring that edge
    // 12 past the button's centre lands it on the centre; the width is then
    // whatever it takes to reach back to the column.
    const w = Math.max(24, Math.round(cx + 12 - trCol));
    t.el.style.top = (r.bottom + 4) + 'px';
    t.el.style.right = Math.max(4, Math.round(window.innerWidth - (cx + 12))) + 'px';
    t.svg.setAttribute('width', w);
    t.svg.setAttribute('height', h);
    t.svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    t.svg.innerHTML = arrowPath(w, h);
  }
}

/**
 * Take it all down. Safe to call from anywhere and however many times: the
 * three ways out (a click, a key, the clock) all arrive at this.
 */
function endTour() {
  if (!S.tourOn) return;
  S.tourOn = false;
  clearTimeout(S.tourTimer);
  document.removeEventListener('click', endTour, true);
  document.removeEventListener('keydown', endTour, true);
  window.removeEventListener('resize', placeTour);
  // The class goes first, so the click that ends the tour has the HUD back at
  // its ordinary height before the button under it opens a panel - otherwise
  // the bar would float over the sheet it just opened.
  document.body.classList.remove('tour');
  const layer = $('tour');
  layer.classList.remove('in');
  setTimeout(() => {
    if (S.tourOn) return;              // started again while it was fading out
    layer.style.display = 'none';
    layer.innerHTML = '';
    S.tourTips = [];
  }, 450);
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
// Everything you hold rather than press: five actions for the car, and two for
// the camera. Q and F are in here rather than beside R and T because a held key
// has to be *let go of*, and this is the set that already knows how: it is
// emptied on blur and on opening the chat box, which is the difference between
// looking behind you and driving the rest of the lap backwards because the
// keyup went to a message. `readInput` reads the five it wants by name, so the
// physics never sees these two.
const DRIVE_KEYS = new Set(['up', 'down', 'left', 'right']);
const KEYMAP = {
  ArrowUp: 'up', KeyW: 'up',
  ArrowDown: 'down', KeyS: 'down',
  ArrowLeft: 'left', KeyA: 'left',
  ArrowRight: 'right', KeyD: 'right',
  Space: 'drift', ShiftLeft: 'drift',
  KeyQ: 'rear', KeyF: 'first',
  // **`/` is Q for the other hand, and it is here because of a keyboard.**
  // Looking behind while driving forward *and* holding an item is three keys
  // at once, and on plenty of keyboards three keys in the same corner of the
  // matrix is more than the controller will report - so W + X + Q came back as
  // W + X, and the rear view simply did not happen. Nothing in the code was
  // blocking it and nothing in the code could fix it; a second key far from
  // the first one can. `/` sits beside the arrows, so an arrow-driver holding
  // X with the left hand looks behind with the right.
  Slash: 'rear',
};

function bindInput() {
  window.addEventListener('keydown', (e) => {
    // A volume slider is an <input> but nobody is typing in it: Escape there
    // still closes the sheet, rather than being swallowed until you click away.
    if (e.target.type === 'range' && (e.code === 'Escape' || e.code === 'KeyO')) {
      e.target.blur(); onEscape(); return;
    }
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    S.sound.start(); S.sound.resume();
    // A replay takes the driving keys, because nothing is driving: the arrows
    // and Space are the transport, and R, T, C, J and the digits mean the same
    // thing they always did in the only currency the replay has. Everything it
    // does not claim falls through to the ordinary handlers below - the panels,
    // the two camera holds, Escape - so watching a lap is not a mode with its
    // own keyboard, it is the same keyboard pointed at somebody else's lap.
    if (S.watch && replayKey(e)) return;
    // Across the line the car is the autopilot's, so left and right are free
    // to pick whose race you are watching.
    if (raceIsRun() && (e.code === 'ArrowLeft' || e.code === 'KeyA' ||
                   e.code === 'ArrowRight' || e.code === 'KeyD')) {
      e.preventDefault();
      if (!e.repeat) cycleSpec(e.code === 'ArrowLeft' || e.code === 'KeyA' ? -1 : 1);
      return;
    }
    const k = KEYMAP[e.code];
    if (k) { keys.add(k); e.preventDefault(); }
    // Driving puts the room drawer away: the key that closes it is the one
    // you were going to press anyway. Focus goes too, or an arrow would still
    // be changing the bot level under your thumb.
    if (DRIVE_KEYS.has(k) && document.body.classList.contains('side-open')) {
      showSide(false);
      if (document.activeElement && document.activeElement !== document.body) {
        document.activeElement.blur();
      }
    }
    // R starts the whole run again; T only puts you back on the road at the last
    // checkpoint and leaves the clock running, which is the difference between
    // "that lap is gone" and "I just fell off". Both do nothing until you have
    // actually set off - see restartRun.
    // **R is two keys now, and which one it is depends on whether you have
    // saved anything.** With no practice states on this track it is the restart
    // it has always been. The moment you press C it becomes "back to the save
    // state", which is the thing you want twenty times a minute while drilling
    // a corner - and Shift+R is the full restart, which you want twice an hour.
    // Giving the common action the bare key is worth the split; giving practice
    // its own sixth key and leaving R alone would have been the wrong way round.
    if (e.code === 'KeyR') restartOrRestore(e.shiftKey);
    // C saves; the digits pick. A digit is `code` rather than `key` so that it
    // still works on a layout where the unshifted character is not a number.
    if (e.code === 'KeyC') { e.preventDefault(); saveState(); }
    if (/^Digit[1-9]$/.test(e.code) && savesEnabled()) {
      e.preventDefault();
      restoreState(+e.code.slice(5) - 1);
    }

    // T and only T. Enter and Backspace used to do this as well, and Enter is
    // worth more as the host's key than as a third way to press T: starting the
    // session is the one thing a room waits on, and it was a button in the top
    // corner and nothing else.
    if (e.code === 'KeyT') { e.preventDefault(); backToCheckpoint(); }
    if (e.code === 'Enter') { e.preventDefault(); hostStart(); }
    // O does everything Escape does, because in fullscreen Escape is not ours:
    // the browser takes it to leave fullscreen and the game never sees it, so
    // the one key that gets you out of a panel is the one key that is missing
    // exactly when the game fills the screen. O for Options, and it lands in the
    // same right-hand cluster as the other panel keys - H, K, L, O, P.
    if (e.code === 'Escape' || e.code === 'KeyO') onEscape();
    if (e.code === 'KeyH') toggleHelp();
    // The track switcher, from the road. Changing track is the most common
    // thing there is to do that is not driving, and reaching for it should not
    // mean finding a small icon in the corner first.
    if (e.code === 'KeyP') toggleTracks();
    // The board, from the road, and solo only for the same reason the button is:
    // in a room the people whose times you would be reading are on the track
    // with you. Pressing it again closes it, like every other panel key.
    if (e.code === 'KeyL' && CFG.mode !== 'room' && !CFG.draft) {
      if ($('boardOv').style.display === 'none') openBoard(); else toggleBoard(false);
    }
    // M is the one key that means two things, and it is the right two. Alone
    // there is nobody to talk to and the sound is worth a key; in a room the
    // chat is the thing you want without taking a hand off the wheel to find,
    // and muting is still in settings with every other preference.
    // preventDefault or the keypress that opened the box types an "m" into it.
    if (e.code === 'KeyM') {
      if (CFG.mode === 'room') { e.preventDefault(); openChat(); }
      else setSound(!S.sound.enabled);
    }
    // **K is which lap, G is whether it is drawn.** Two switches, two keys, and
    // the split is the whole point: they used to share G, which stepped through
    // the laps, and the car could only be turned off from the settings sheet.
    //
    // K rather than P because P has always changed track, which is the more
    // common thing to do and the harder muscle memory to move. K has no
    // mnemonic - every letter with a claim on "splits" or "lap" is either a
    // driving key or already spoken for.
    //
    // It steps through the laps there are to drive against rather than toggling
    // the last one back on: picking between your own lap and the record is the
    // choice worth having on a key. A lap chased off the board is not in the
    // cycle - it is not a mode you can arrive at by pressing a key, so pressing
    // one leaves it.
    // The save states. J has no mnemonic worth defending - every letter that
    // does is either a driving key or already opens something - but it sits with
    // K, L, O and P, which is where the panel keys live.
    if (e.code === 'KeyJ' && savesEnabled()) { e.preventDefault(); toggleSaves(); }
    if (e.code === 'KeyX' && !e.repeat) { e.preventDefault(); useItem(); }
    if (e.code === 'KeyK') setGhostMode(nextGhostMode());
    // G is the car. A toggle rather than a cycle, because there are two states
    // and landing on the one you wanted should not depend on where you started.
    if (e.code === 'KeyG') setGhostCar(!S.showGhost);
  });
  window.addEventListener('keyup', (e) => {
    const k = KEYMAP[e.code];
    if (k) keys.delete(k);
  });
  window.addEventListener('blur', () => {
    keys.clear();
    touchDown.clear(); drifting.clear(); syncTouch();
    document.querySelectorAll('.tbtn').forEach(el =>
      el.classList.remove('down', 'drifting'));
  });

  // A hidden tab stops getting frames and goes on getting audio, which is a
  // car that is heard and not driven: the engine's gains are written from the
  // frame loop, so with no frames they hold whatever the last one set for as
  // long as the tab is open. `visibilitychange` is the only event that means
  // *the frames have stopped* - `blur` is another window on top of this one,
  // where the game is still running and still worth hearing.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) S.sound.sleep(); else S.sound.wake();
  });

  // The tab going away is the most common way a run ends, and the one that used to
  // be worth nothing.
  //
  // **`pagehide` only, and neither `visibilitychange` nor `blur`.** This looks
  // over-cautious and is not: reporting a run banks its time, but a *finished* lap
  // is banked again by `/api/run`, which sends the whole lap and knows nothing about
  // a partial report. So anything that fires on a run that might still be running
  // double-counts it. `visibilitychange` fires on an ordinary alt-tab and `blur` on
  // clicking another window, both of which people do mid-lap and come back from.
  // `pagehide` means the document is actually being torn down.
  window.addEventListener('pagehide', () => reportActivity('page hidden', { beacon: true }));
  // Except when it is not: a page restored from the back/forward cache fires
  // `pageshow` with the same `Run` object, already banked. Continuing it would let
  // the finish bank it a second time, so the run is over - which is honest, since
  // you left.
  window.addEventListener('pageshow', () => {
    if (S.started && S.run && S.run.counted) resetToStart();
  });

  // touch: hold-to-act buttons, and a drag anywhere on the left half to steer
  const tb = (id, on, off) => {
    const el = $(id);
    if (!el) return;
    // The four driving buttons are a *readout* during a replay - they light up
    // with somebody else's hands - so a press has to do nothing at all.
    // Answered once, here, rather than at each of the six bindings below: the
    // pedals, the arrows, the drag to drift and the slide between them all end
    // up writing `touchDown` or `drifting`, and a control that went on working
    // would be steering a parked car while its own button says the driver in
    // the replay is turning the other way.
    const dead = () => !!S.watch && REPLAY_INERT.has(id);
    const down = (e) => {
      e.preventDefault(); S.sound.start();
      if (dead()) return;
      on(); el.classList.add('down');
    };
    const up = (e) => {
      e.preventDefault();
      if (dead()) return;
      off(); el.classList.remove('down');
    };
    el.addEventListener('touchstart', down, { passive: false });
    el.addEventListener('touchend', up, { passive: false });
    el.addEventListener('touchcancel', up, { passive: false });
    el.addEventListener('mousedown', down);
    el.addEventListener('mouseup', up);
    el.addEventListener('mouseleave', up);
  };
  const hold = (id) => tb(id, () => { touchDown.add(id); syncTouch(); },
                              () => { touchDown.delete(id); syncTouch(); });
  tb('tItem', () => useItem(), () => {});
  // Held exactly like a pedal, because that is what it is: press to look, let
  // go to drive. `hold` is what writes `touchKeys`, which `viewKeys` reads.
  hold('tRear');
  for (const id of ['tGas', 'tBrake']) hold(id);
  // The throttle, dragged downwards, is the handbrake too - without ever coming
  // off the throttle, which is the whole reason this thumb can carry a gesture
  // at all (see DRAG_DRIFT). `hold` above keeps the pedal held throughout; this
  // only adds `drift` on top of it.
  //
  // Bound as its own listeners rather than folded into `tb`, because it is the
  // only control that cares *where* the thumb is rather than whether it is
  // down. A touch is delivered to the element it started on for its whole life,
  // so the drag keeps working past the bottom of the button - which it has to,
  // since the pedal is already near the floor of the screen.
  const dragDrift = (id) => {
    const el = $(id);
    if (!el) return;
    const paint = () => el.classList.toggle('drifting', drifting.has(id));
    // The origin lives in a map rather than in this closure because the slide
    // below has to move it: a thumb that goes to the brake and comes back has
    // travelled a long way down the glass on the way, and handing it back its
    // old origin would start a slide it never asked for.
    const st = { originY: null, tid: null };
    dragOrigin.set(id, st);
    const mine = (e) => {
      const list = e.changedTouches || [];
      for (const t of list) if (t.identifier === st.tid) return t;
      return null;
    };
    el.addEventListener('touchstart', (e) => {
      // Bound outside `tb`, so it needs the same door: during a replay this
      // pedal is a light rather than a control.
      if (S.watch) return;
      const t = (e.changedTouches || [])[0];
      if (!t) return;
      st.tid = t.identifier;
      st.originY = t.clientY;
    }, { passive: false });
    el.addEventListener('touchmove', (e) => {
      const t = st.originY == null ? null : mine(e);
      if (!t || S.watch) return;
      e.preventDefault();
      const dy = t.clientY - st.originY;
      // Two thresholds, so a thumb resting on the boundary does not chatter the
      // handbrake on and off underneath it.
      if (dy >= DRAG_DRIFT) drifting.add(id);
      else if (dy < DRAG_KEEP) drifting.delete(id);
      syncTouch();
      paint();
    }, { passive: false });
    // Lifting the thumb drops the drift with the throttle, and so does a touch
    // the system takes away - the car must never be left held sideways by a
    // gesture there is no longer a finger for.
    const end = () => {
      st.originY = null; st.tid = null;
      drifting.delete(id);
      syncTouch();
      paint();
    };
    el.addEventListener('touchend', end, { passive: false });
    el.addEventListener('touchcancel', end, { passive: false });
  };
  dragDrift('tGas');
  // **Slide between the two buttons of a pad without picking your thumb up.**
  //
  // The objection this answers is the one `dragDrift` answers for the handbrake,
  // one step further on: every way of getting from the throttle to the brake, or
  // from one arrow to the other, charged the thumb a *release* - lift, find the
  // other button, land on it - and in the half second that takes, the car is
  // doing neither. Going from power to brakes at the end of a straight is the
  // most common transition in the game and it was the one the phone made
  // hardest.
  //
  // **The boundary is the midpoint between the two, on X only.** A touch is
  // delivered for its whole life to the element it started on, so this cannot be
  // done with `elementFromPoint` semantics or with the browser's own hit
  // testing - it is measured. X only because a thumb sliding sideways across the
  // glass also wanders down it, and a vertical test would drop the press
  // halfway; and past the outer edge of either button the answer simply stays
  // that button, which is what a thumb overshooting the brake means.
  //
  // `SLIDE_HYST` is what stops a thumb parked on the line chattering the two
  // under itself - the same problem `DRAG_KEEP` solves for the handbrake, and
  // the same shape of answer.
  //
  // Three things follow from a slide being a press rather than a gesture:
  // it releases the button it left (including its drift, which belonged to that
  // button), it does not count as a release for the arrows' double-tap window -
  // sliding off left and back is a correction, not a request for the handbrake -
  // and it rebases the drag origin of whatever it lands on, so arriving on the
  // throttle from below does not arrive already drifting.
  const slide = (pair) => {
    // touch identifier -> {from: the button it went down on, at: the one it
    // holds now}. Keyed by identifier because that is what a browser gives two
    // thumbs on one pad, and carrying `from` as well because that is the only
    // thing that says this entry is *this* element's business: a stray release
    // must never let go of a button a different finger is holding.
    const held = new Map();
    const take = (from, to, y, tid) => {
      touchDown.delete(from); drifting.delete(from);
      const a = $(from);
      if (a) a.classList.remove('down', 'drifting');
      touchDown.add(to);
      // Arriving is not drifting, and this has to be said rather than assumed:
      // `dragDrift` is bound before the slide is, so on the very move that hands
      // the pedal over it has already run - against the origin the thumb went
      // *down* with, half a screen further up. Without this, sliding back onto
      // the throttle from the brake arrives with the handbrake on.
      drifting.delete(to);
      const b = $(to);
      if (b) { b.classList.add('down'); b.classList.remove('drifting'); }
      // Handed the drag as well as the press, so the handbrake is still there
      // on the pedal the thumb has just arrived at - measured from where it
      // arrived, not from where it first went down.
      const st = dragOrigin.get(to);
      if (st) { st.originY = y; st.tid = tid; }
      syncTouch();
    };
    const at = (x, cur) => {
      const a = $(pair[0]), b = $(pair[1]);
      if (!a || !b) return cur;
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      const mid = (ra.right + rb.left) / 2;
      if (x < mid - SLIDE_HYST) return pair[0];
      if (x > mid + SLIDE_HYST) return pair[1];
      return cur;
    };
    for (const id of pair) {
      const el = $(id);
      if (!el) continue;
      el.addEventListener('touchstart', (e) => {
        if (S.watch) return;
        for (const t of (e.changedTouches || [])) held.set(t.identifier, { from: id, at: id });
      }, { passive: false });
      el.addEventListener('touchmove', (e) => {
        if (S.watch) return;
        for (const t of (e.changedTouches || [])) {
          const h = held.get(t.identifier);
          if (!h || h.from !== id) continue;
          const now = at(t.clientX, h.at);
          if (now === h.at) continue;
          e.preventDefault();
          take(h.at, now, t.clientY, t.identifier);
          h.at = now;
        }
      }, { passive: false });
      // The release has to be of whatever the thumb ended up on, not of the
      // button it started on: `tb`'s own handler only knows about the second,
      // so without this a thumb that slid to the brake and lifted would leave
      // the brake held for the rest of the lap.
      const end = (e) => {
        for (const t of (e.changedTouches || [])) {
          const h = held.get(t.identifier);
          if (!h || h.from !== id) continue;
          held.delete(t.identifier);
          if (h.at === id) continue;      // `tb`'s own handler has this one
          touchDown.delete(h.at); drifting.delete(h.at);
          const c = $(h.at);
          if (c) c.classList.remove('down', 'drifting');
          syncTouch();
        }
      };
      el.addEventListener('touchend', end, { passive: false });
      el.addEventListener('touchcancel', end, { passive: false });
    }
  };
  bindThumb();
  slide(['tBrake', 'tGas']);
  slide(['tLeft', 'tRight']);
  // An arrow is the one button with two meanings, so it is bound by hand: a
  // press is steering, and a press that lands within DOUBLE_TAP of that same
  // arrow's last release is the handbrake as well, for as long as you keep your
  // thumb down.
  //
  // The two arrows share the timer rather than keeping one each, because
  // **anything you touched in between ends the gesture**: left-right-left is a
  // correction, not a double-tap of left, and it is a fast one - exactly the
  // shape that would otherwise fire the handbrake in the middle of a corner
  // you were busy saving. So a press on either arrow voids the other's window,
  // and only left-nothing-left counts.
  const released = { tLeft: -1e9, tRight: -1e9 };
  const steer = (id) => {
    const el = $(id);
    if (!el) return;
    const other = id === 'tLeft' ? 'tRight' : 'tLeft';
    tb(id, () => {
      if (performance.now() - released[id] < DOUBLE_TAP) drifting.add(id);
      released[other] = -1e9;
      touchDown.add(id);
      syncTouch();
      el.classList.toggle('drifting', drifting.has(id));
    }, () => {
      released[id] = performance.now();
      drifting.delete(id);
      touchDown.delete(id);
      syncTouch();
      el.classList.remove('drifting');
    });
  };
  for (const id of ['tLeft', 'tRight']) steer(id);
  // These two fire on press and do nothing on release, so they are taps rather
  // than holds like the pedals are.
  tb('tCheck', () => backToCheckpoint(), () => {});
  // **A tap goes back to the save state; two quick taps go to the start.** The
  // same two things R and Shift+R do, because a phone has no Shift - and
  // without it the restart button was the one control that ignored practice
  // mode entirely, sending you to the line when you wanted the corner.
  //
  // The first tap of a double still restores, and that is deliberate: deferring
  // it by a third of a second to find out whether a second tap is coming would
  // put lag on the most-pressed button in the game to serve the rarer of its
  // two jobs. The second tap simply overrides where the first one put you.
  //
  // Its own window rather than `DOUBLE_TAP`, which is 50ms - that is a thumb
  // re-grabbing a steering arrow mid-corner, not somebody deciding to press a
  // button twice.
  // `-Infinity` and not 0: `performance.now()` starts at 0 too, so a zero
  // sentinel makes the very first tap look like the second half of a double
  // tap and quietly turns practice off instead of going back to the corner.
  let lastRestartTap = -Infinity;
  tb('tRestart', () => {
    const now = performance.now();
    const quick = now - lastRestartTap < RESTART_DOUBLE_TAP;
    lastRestartTap = now;
    restartOrRestore(quick);
  }, () => {});
  // **Through `tb`, and that is the whole fix.** These two were wired with
  // `onclick`, which needs a synthetic click - and the pedals' own `touchstart`
  // handlers call `preventDefault()`, which is exactly what suppresses those.
  // So with a thumb already down on the throttle, tapping either of these did
  // nothing at all, which is the only way anybody would ever use them: you
  // cannot save where you are without being somewhere, and being somewhere
  // means holding the accelerator. Bound on `touchstart` like every other
  // button on this pad, it fires on the finger going down and does not care how
  // many other fingers are already on the glass.
  tb('tSaveNew', () => saveState(), () => {});
  tb('tSaves', () => toggleSaves(), () => {});
  // `?touch=1` forces the touch HUD on a desktop browser, which is the only way
  // to look at the phone layout without a phone.
  // Preview-picture mode: no HUD, no car, no controls - just the track.
  //
  // `?shot=1` is the switcher's picture and its framing must not drift -
  // `tools/shoot_tracks.py` takes all fifteen with it and nothing downstream can
  // tell a re-framed preview from a stale one. The other two are for authoring,
  // where the question is not "does this look like somewhere" but "is this
  // right", and they are read by `tools/track_views.py`:
  //
  //   ?shot=plan        straight down, whole track in frame, north up. What
  //                     catches a leg that left the building, a hairpin that
  //                     bulged into the next aisle, a lap that is really two.
  //   ?shot=at:<0..1>   the car parked on the road that far round the lap, with
  //                     the ordinary chase camera behind it. Deliberately the
  //                     real camera and not a copy of it: on Costco the whole
  //                     question is whether the lens clears a 15-unit ceiling
  //                     and follows the car through a doorway 11.6 units later,
  //                     and a bespoke authoring camera would answer about
  //                     itself instead.
  const sh = /[?&]shot=([A-Za-z0-9.:]+)/.exec(location.search);
  if (sh) {
    S.shot = true;
    S.shotMode = sh[1];
    S.car.frozen = true;
    document.body.classList.add('shot');
    // The way in for a tool that wants to compose its own picture:
    // `tools/shoot_covers.py` puts a field of cars on the ribbon and flies a
    // camera round it, and neither is a thing the game itself ever does, so
    // there is no sensible query parameter for it - it needs the world.
    //
    // **Inside the `?shot=` branch on purpose.** An ordinary play page exposes
    // nothing; this one already has no HUD, a frozen car and no run, so there
    // is nothing here to cheat with that the page was going to do anyway. The
    // client is untrusted regardless - every lap near the top of a board is
    // re-driven server-side by `verify.py` - but a handle on the live game
    // hanging off every page would still be a thing to explain, and it does
    // not have to exist.
    window.DriveShot = { S, CarView, THREE, snapCover };
    const at = /^at:([0-9.]+)$/.exec(S.shotMode);
    if (at) {
      // The car stays visible here, and that is the point of this mode: it is
      // the only thing in frame with a known size, so it is what tells you
      // whether the road is as wide as it should be and whether the roof is as
      // low as it feels.
      S.shotAt = Math.max(0, Math.min(1, parseFloat(at[1])));
    } else {
      S.view.setVisible(false);
    }
  }
  // Read off `location.search` directly, like `shot=1` above and unlike the
  // panel params: this line is inside the slice `test_touch.py` lifts into a
  // stub DOM, which has a `location` and no `URLSearchParams`.
  const dm = /[?&]draft=(charge|boost)\b/.exec(location.search);
  S.draftDemo = dm ? dm[1] : null;
  // `?catchup=<seconds>` pins the gap to the leader, for the same reason: the
  // only thing catching up looks like is the speed bar, and photographing it
  // otherwise takes two browsers and somebody driving five seconds up the road.
  const cu = /[?&]catchup=([0-9.]+)\b/.exec(location.search);
  S.catchupDemo = cu ? parseFloat(cu[1]) : null;
  // Asked and answered in base.html's head, because the framed door needs the
  // same answer before this module exists. Two computations of it could drift;
  // one of them being in a template and the other here is exactly the kind of
  // drift nothing notices until a phone is holding it.
  if (window.DRIVE_TOUCH) {
    S.touch = true;
    document.body.classList.add('touch');
    // Here rather than in `boot`, because this is the line that decides there
    // *is* a pad to move them to - and a phone that learns it is a phone after
    // the slots have been placed is the whole class of bug this avoids.
    moveItemsToPad();
  }

  $('btnSettings').onclick = () => toggleMenu();
  $('btnHelp').onclick = () => toggleHelp();
  $('btnHelpClose').onclick = () => toggleHelp(false);
  $('btnResume').onclick = () => toggleMenu(false);
  // Both of these are on the HUD now, so they close nothing and cost no clicks.
  $('btnRestart').onclick = () => restartRun();
  $('btnCheckpoint').onclick = () => backToCheckpoint();
  $('btnRetry').onclick = () => resetToStart();
  // Wrapped rather than passed by name, like every other line here: this
  // function is lifted whole into QuickJS by `test_touch.py`, where `replayLap`
  // is outside the slice - so naming it binds a reference that does not resolve,
  // while calling it from an arrow is only ever reached by a real click.
  if ($('btnShare')) $('btnShare').onclick = () => replayLap();
  // The manifest is fetched once and can land after `loadTrack` has already
  // run, so the card is also driven from the song actually changing - which is
  // what covers a cold load and the three circuits sharing one file.
  S.sound.onsong = () => { if (S.sound.musicOn) showNowPlaying(); };
  $('btnSound').onclick = () => setSound(!S.sound.enabled);
  $('btnMusic').onclick = () => {
    setMusic(!S.sound.musicOn);
    // Pressing this is a user gesture, so it is allowed to be the thing that
    // builds the audio context - and it has to come after the flag is set,
    // since `start` declines to build one when there is nothing to hear.
    S.sound.start(); S.sound.resume();
  };
  // Quietly, both of them: the settings sheet is not open yet, so a toast
  // saying what the stored preference was would be an announcement of nothing
  // having happened.
  setSound(storedFlag('drive.sound', true), { remember: false });
  // Sound defaults on and music defaults off: the engine is what the game
  // sounds like, and a loop over the top of it is something you ask for.
  setMusic(storedFlag('drive.music', false), { remember: false });

  // Which lap you drive against, whether it is drawn as a car, the track
  // switcher and the in-game board.
  $('ghostOpts').querySelectorAll('[data-ghost]').forEach(b => {
    b.onclick = () => chooseGhost(b.dataset.ghost);
  });
  $('btnGhost').onclick = () => setGhostCar(!S.showGhost);
  setGhostCar(S.showGhost, { quiet: true, remember: false });
  // The two readouts, wired like the two audio switches above them.
  $('btnFps').onclick = () => setFpsOn(!S.showFps);
  $('btnPing').onclick = () => setPingOn(!S.showPing);
  setFpsOn(S.showFps, { remember: false });
  setPingOn(S.showPing, { remember: false });
  $('qualityOpts').querySelectorAll('[data-quality]').forEach(b => {
    b.onclick = () => setQuality(b.dataset.quality);
  });
  setQuality(S.quality, { quiet: true });
  wireChoice('fovOpts', 'fov', setFov);
  wireChoice('unitOpts', 'units', setUnits);
  setFov(S.fov, { quiet: true });
  setUnits(S.units, { quiet: true });
  $('btnMap').onclick = () => setSwitch('showMap', !S.showMap);
  for (const k of ['showMap']) setSwitch(k, S[k], { quiet: true });
  for (const [k, id] of [['sfxVolume', 'sfxVol'], ['musicVolume', 'musicVol']]) {
    $(id).value = Math.round(S[k] * 100);
    $(id).oninput = () => setVolume(k, $(id).value / 100);
    setVolume(k, S[k], { quiet: true });
  }

  if ($('btnTracks')) $('btnTracks').onclick = () => toggleTracks();
  $('btnTracksClose').onclick = () => toggleTracks(false);
  // Solo only - in a room this slot is the room button, and everybody in there
  // is on the road with you rather than on a board.
  if ($('btnBoard')) $('btnBoard').onclick = () => openBoard();
  // In solo the settings sheet's View Leaderboard opens the in-game board (L)
  // rather than leaving the page; the href stays for a middle-click.
  if (CFG.mode === 'solo') {
    $('menuBoardLink').onclick = (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
      e.preventDefault();
      openBoard();
    };
  }
  $('btnBoardClose').onclick = () => toggleBoard(false);
  $('btnWatchStop').onclick = () => stopWatching();
  $('btnWatchCompare').onclick = () => pickCompare();
  if ($('btnWatchShare')) $('btnWatchShare').onclick = () => shareReplay();
  wireTransport();
  renderTrackCards();          // loadTrack has already set the ghost up
  // Everything room-shaped lives behind the hamburger, at every screen size.
  if ($('side')) {
    $('btnRoom').onclick = () => showSide(!document.body.classList.contains('side-open'));
    $('btnRoomClose').onclick = () => showSide(false);
    const qual = $('optQual');
    qual.onclick = () => {
      if (!S.isHost || !S.socket) return;
      S.socket.emit('set_setting', { code: CFG.room, key: 'qualifying',
                                     value: !S.settings.qualifying });
    };
    $('optPowerups').onclick = () => {
      if (!S.isHost || !S.socket) return;
      S.socket.emit('set_setting', { code: CFG.room, key: 'powerups',
                                     value: !S.settings.powerups });
    };
    // Nothing is drawn from the press: the value shown is the server's, which
    // arrives a moment later as `room_settings`. Same rule as the switches, and
    // it is what stops two hosts' presses crossing and leaving one of them
    // looking at a number the room is not on.
    const stepLaps = (by) => {
      if (!S.isHost || !S.socket) return;
      const want = Math.max(1, Math.min(LAPS_MAX, raceLaps() + by));
      if (want === raceLaps()) return;
      S.socket.emit('set_setting', { code: CFG.room, key: 'laps', value: want });
    };
    $('btnLapsDown').onclick = () => stepLaps(-1);
    $('btnLapsUp').onclick = () => stepLaps(1);
    renderSettings();
    showSide(!CFG.tv);        // you arrive in a lobby, so start with it open
  }
}

function showSide(on) {
  document.body.classList.toggle('side-open', on);
  $('btnRoom').classList.toggle('on', on);
}

/**
 * M: the room's lobby chat, in the site-wide chat dock rather than a box in
 * the drawer. The dock's own shadow root keeps WASD typed into it from
 * reaching the car, and Escape closes it. Held keys are dropped first, for the
 * same reason they always were: the keyup for a key held when focus moved is
 * not the window's to see, and the car would drive on without you.
 */
function openChat() {
  if (!window.cgvChat || !window.cgvChat.ready) return;
  keys.clear();
  window.cgvChat.channel('lobby:drive:' + CFG.room);
}

/**
 * The room's race settings, as the server last described them.
 *
 * One switch so far. It is drawn for everybody and pressable only by the host,
 * rather than being the host's panel: what the next race will be is something
 * you are about to drive, so it cannot be a rule only one person can read.
 * Locked while a session is live for the same reason the track is - the server
 * refuses it there anyway, and a switch that moved under your finger without
 * changing anything would be worse than one that does not move.
 */
function renderSettings() {
  const b = $('optQual');
  if (!b) return;
  const on = !!S.settings.qualifying;
  b.classList.toggle('on', on);
  b.setAttribute('aria-checked', on ? 'true' : 'false');
  b.disabled = !S.isHost || livePhase();
  const powerups = $('optPowerups');
  const enabled = !!S.settings.powerups;
  powerups.classList.toggle('on', enabled);
  powerups.setAttribute('aria-checked', enabled ? 'true' : 'false');
  powerups.disabled = !S.isHost || livePhase();
  // **Only on a circuit.** Twenty-one of the twenty-six tracks start and finish
  // in different places, so there is no lap to do again and the control would
  // be one that did nothing - hidden rather than disabled, because a greyed-out
  // stepper is a thing to wonder about and this one has nothing to say.
  const laps = raceLaps(), circuit = !!(S.track && S.track.closed);
  $('optLaps').style.display = circuit ? '' : 'none';
  if (circuit) {
    $('lapsVal').textContent = laps;
    const locked = !S.isHost || livePhase();
    $('btnLapsDown').disabled = locked || laps <= 1;
    $('btnLapsUp').disabled = locked || laps >= LAPS_MAX;
  }
  renderItems();
}

const ITEM_LABEL = { boost: 'Boost', green: 'Green shell', red: 'Red shell',
  blue: 'Blue shell', banana: 'Banana', shield: 'Shield', star: 'Star',
  bomb: 'Bomb', grapple: 'Grapple' };

/**
 * What each item looks like in a slot.
 *
 * Drawn here rather than written into the template because the slot's contents
 * change every time one is taken or spent, and a picture is what a driver can
 * read without taking their eyes off the road - the word "banana" at 9px was
 * legible standing still and not at 140km/h. One path each, on a 24 box, in the
 * item's own colour: three shells that differ only in colour, which is exactly
 * how they differ in the game.
 */
/**
 * The slot's picture of an item: the item's own 3D model, photographed once.
 *
 * It used to be a hand-drawn SVG per item, which is two drawings of every
 * item to keep in step - and the one on the road is the one people actually
 * learn, so the slot should be a picture of *that*. Each kind is rendered
 * once into a 96px canvas on a throwaway WebGL context and kept as a data URL:
 * a second renderer costs one context for a few milliseconds at boot, against
 * a live one per slot for the whole race.
 *
 * A context that will not come (a locked-down browser, too many live ones) is
 * not an error: `itemIcon` returns nothing, the slot is a coloured box, and
 * the game is unaffected.
 */
const ITEM_ART = {};

/** How each item stands for its photograph. See `shootItem`. */
const ICON_POSE = {
  round: new THREE.Euler(-0.42, 0.72, 0.08),
  flat: new THREE.Euler(-0.16, 0.42, 0),
  star: new THREE.Euler(-0.16, 0.42, 0),
  shield: new THREE.Euler(-0.16, 0.42, 0),
  boost: new THREE.Euler(-0.16, 0.42, 0),
  banana: new THREE.Euler(-0.22, 0.5, 0),
  grapple: new THREE.Euler(-0.16, 0.42, 0.35),
};

function itemIcon(item) {
  if (!item) return '';
  if (!ITEM_ART[item]) {
    const url = shootItem(item);
    if (!url) return '';               // not cached: ask again next time
    ITEM_ART[item] = url;
  }
  return '<img src="' + ITEM_ART[item] + '" alt="" draggable="false">';
}

/**
 * Photograph one item with the *game's own* renderer, into a render target.
 *
 * A second `WebGLRenderer` was the obvious way and is the wrong one: a browser
 * caps live contexts, and the one that refuses is somebody's laptop rather
 * than this machine - which would leave the slots empty, on the one HUD
 * element whose whole job is saying what you are holding. A render target on
 * the context that is already drawing the game cannot fail without the game
 * failing too.
 *
 * Read back once, flipped into a 2D canvas (GL's origin is bottom-left), and
 * kept as a data URL. Nothing is cached until it has worked, so an item asked
 * for before the renderer exists is simply asked for again next time.
 */
function shootItem(kind) {
  const R = S.renderer && S.renderer.renderer;
  if (!R) return '';
  const size = 96;
  try {
    const scene = new THREE.Scene();
    const model = buildShot(kind);
    // **One camera for all of them, and the model turned to face it.** The
    // camera, the lights and the framing never change, so the eight pictures
    // sit together as a set; what changes is the pose, because the natural
    // angle is not the same for a round thing and a flat one. The shells, the
    // bomb and the peel get the game's own three-quarters-from-above, which is
    // how you see them on the road. The star, the shield and the chevrons are
    // *flat* - they are outlines with thickness - so they face the camera
    // square with just enough tilt to show that they have a side.
    model.rotation.copy(ICON_POSE[kind] || ICON_POSE.round);
    scene.add(model);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, 2.2));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(2, 4, 3);
    scene.add(key);
    const cam = new THREE.OrthographicCamera(-1.3, 1.3, 1.3, -1.3, 0.1, 20);
    cam.position.set(0, 0, 6);
    const rt = new THREE.WebGLRenderTarget(size, size);
    const was = R.getRenderTarget();
    R.setRenderTarget(rt);
    R.setClearColor(0x000000, 0);
    R.clear();
    R.render(scene, cam);
    const buf = new Uint8Array(size * size * 4);
    R.readRenderTargetPixels(rt, 0, 0, size, size, buf);
    R.setRenderTarget(was);
    rt.dispose();
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const g2 = cv.getContext('2d');
    const img = g2.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      const src = (size - 1 - y) * size * 4, dst = y * size * 4;
      img.data.set(buf.subarray(src, src + size * 4), dst);
    }
    g2.putImageData(img, 0, 0);
    return cv.toDataURL('image/png');
  } catch (e) {
    return '';
  }
}

/**
 * The room has just emptied everybody's slots, so empty ours to match.
 *
 * `_open_race` and `_reset_race` wipe the server's queues and boxes without
 * telling anybody, and a browser still showing last session's two items was a
 * car that would not pick up a box (both hands "full") and could not spend
 * what it showed (the server's queue was empty). Called on every phase that
 * begins one of those.
 */
function clearItems() {
  S.items = [];
  S.spin = null;
  S.boostUntil = 0;
  for (const f in ITEM_TIME) S.car[f] = 0;
  if (S.held) for (const pid of [...S.held.keys()]) setHeld(pid, null);
  if (S.itemBoxes) for (const b of S.itemBoxes.children) b.userData.until = 0;
  renderItems();
}

/**
 * The roulette: a slot that has just been filled cycles through every item,
 * slowing down, before it settles on what the server actually rolled. The roll
 * is already decided and already ours - this is only the reveal - so it is
 * the browser's alone, and the one rule it adds is that an item still spinning
 * in the front slot cannot be spent.
 */
const ROULETTE_MS = 1100;
const ROULETTE_ITEMS = Object.keys(ITEM_LABEL);

function spinItem(slot, now) {
  S.spin = { slot, until: now + ROULETTE_MS, next: 0, k: 0,
             icon: ROULETTE_ITEMS[0] };
}

function spinItems(now) {
  const sp = S.spin;
  if (!sp) return;
  if (now >= sp.until) {
    S.spin = null;
    S.sound.itemGot();
    renderItems();
    return;
  }
  if (now < sp.next) return;
  const t = 1 - (sp.until - now) / ROULETTE_MS;
  sp.next = now + 45 + 170 * t * t;            // slows down as it settles
  sp.icon = ROULETTE_ITEMS[++sp.k % ROULETTE_ITEMS.length];
  if (sp.icon === S.items[sp.slot]) sp.icon = ROULETTE_ITEMS[++sp.k % ROULETTE_ITEMS.length];
  if (S.sound.itemTick) S.sound.itemTick();    // a cached sound.js lacks it
  renderItems();
}

function renderItems() {
  const hud = $('itemHud');
  if (!hud) return;
  // **There for the whole session, not from the green light.** They used to
  // appear when items went live, which on a phone is a control arriving in the
  // middle of a countdown and shoving the button beside it sideways - and the
  // empty pair says something anyway: this room has items in it. Qualifying
  // shows them empty for the same reason, since it is the one phase that
  // deliberately hands none out.
  const on = CFG.mode === 'room' && !!S.settings.powerups;
  hud.style.display = on ? '' : 'none';
  for (let i = 0; i < 2; i++) {
    const spinning = S.spin && S.spin.slot === i;
    $('item' + i + 'art').innerHTML = itemIcon(spinning ? S.spin.icon : S.items[i]);
    $('item' + i).classList.toggle('spinning', !!spinning);
    $('item' + i).title = ITEM_LABEL[S.items[i]] || '';
  }
  for (let i = 0; i < 2; i++) $('item' + i).classList.toggle('empty', !S.items[i]);
  // The phone's use button lights when there is something to spend. It is the
  // one control whose whole state is "do I have one", and a thumb that has to
  // look away from the road to answer that is a thumb that does not press it.
  const x = $('tItem');
  if (x) x.classList.toggle('has', on && !!S.items.length);
  if (on) maybeHint(S.items[0]);
}

/**
 * The one time the keys are named, and it is named for the item you are
 * holding - because the two items that are held are used differently from the
 * five that are thrown, and "press X" would be wrong for one of them.
 */
function maybeHint(item) {
  if (!item || item === S.hinted) return;
  S.hinted = item;
  const boost = item === 'boost';
  if (!firstTime(boost ? SEEN_BOOST : SEEN_ITEM)) return;
  showHint(boost ? 'Tap X - keep tapping' : 'X to use');
}

function showHint(text) {
  const el = $('itemHint');
  if (!el) return;
  el.textContent = text;
  requestAnimationFrame(() => el.classList.add('show'));
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 4000);
}

/**
 * The room's item boxes, at the positions the *server* sent.
 *
 * Where they are is a fact about the room rather than about this browser: they
 * are everybody's boxes, one car takes one and it is gone from every screen at
 * once, so the list comes down the wire with the track (`room_hello`,
 * `track_change`) rather than being worked out here. See `_boxes_for` in
 * `app.py` for the rule - a row across the road every seventeen seconds of the
 * ideal lap, off the ribbon so it lies flat on a banked corner.
 */
function makeItemBoxes(boxes) {
  const group = new THREE.Group();
  const shell = new THREE.BoxGeometry(2.3, 2.3, 2.3);
  const mark = new THREE.BoxGeometry(2.34, 2.34, 2.34);
  const marks = questionTexture();
  for (const p of boxes || []) {
    const box = new THREE.Group();
    // Three pieces, because one translucent cube reads as a smudge at speed:
    // a glassy shell to catch the light, a bright wireframe to give it an edge
    // against any background, and a `?` on every face so it says what it is.
    // The `?` is a *second, slightly larger cube* wearing a texture that is
    // transparent everywhere else - one mesh per face would be six meshes and
    // a decision about which way each one points.
    const glass = new THREE.MeshBasicMaterial({
      color: 0x38c6f4, transparent: true, opacity: 0.32,
      side: THREE.DoubleSide, depthWrite: false });
    const edge = new THREE.LineBasicMaterial({
      color: 0xd8f6ff, transparent: true, opacity: 0.95 });
    const face = new THREE.MeshBasicMaterial({
      map: marks, transparent: true, opacity: 0.95, depthWrite: false });
    box.add(new THREE.Mesh(shell, glass));
    box.add(new THREE.LineSegments(new THREE.EdgesGeometry(shell), edge));
    box.add(new THREE.Mesh(mark, face));
    // Each remembers what it is worth at rest, because the burst fades all
    // three together and they do not start from the same place.
    for (const m of [glass, edge, face]) m.userData.base = m.opacity;
    box.userData = { mats: [glass, edge, face], phase: Math.random() * Math.PI * 2,
                     y: p[1], until: 0 };
    box.position.set(p[0], p[1], p[2]);
    group.add(box);
  }
  group.visible = false;
  return group;
}

/** The `?`, drawn once and worn by every box. */
let _qTex = null;
function questionTexture() {
  if (_qTex) return _qTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.font = 'bold 104px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 10;
  g.strokeStyle = 'rgba(10, 40, 60, .85)';
  g.strokeText('?', 64, 70);
  g.fillStyle = '#fff6c9';
  g.fillText('?', 64, 70);
  _qTex = new THREE.CanvasTexture(c);
  return _qTex;
}

/** The spring back in, and the burst on the way out. */
const BOX_POP_MS = 320;
const BOX_BURST_MS = 110;

/**
 * Take the room's box list and (re)build the meshes for it.
 *
 * Arrives with the track in `room_hello` and in `track_change`, and both can
 * land before or after `loadTrack` has built the world - so the list is kept
 * on `S` and the meshes are made from whichever of the two happens last.
 */
function setItemBoxes(boxes) {
  if (!boxes) return;
  S.boxes = boxes;
  if (!S.renderer) return;
  if (S.itemBoxes) S.renderer.scene.remove(S.itemBoxes);
  S.itemBoxes = makeItemBoxes(boxes);
  S.renderer.scene.add(S.itemBoxes);
}

/**
 * Taken: gone here and now, without waiting for the server to say so.
 *
 * The claim is still the server's - it decides who got it and refuses a car
 * that was never near it - but the box has to go on the frame you touched it
 * or the one thing every driver does next, which is aim at it, happens twice.
 * A refused claim costs a box that blinks; a late one costs a lap of doubt.
 */
function takeItemBox(i, until) {
  const box = S.itemBoxes && S.itemBoxes.children[i];
  if (!box) return;
  box.userData.until = until || (serverNow() + 1000);
  box.userData.gone = performance.now();
}

function animateItemBoxes(now) {
  if (!S.itemBoxes) return;
  S.itemBoxes.visible = CFG.mode === 'room' && !!S.settings.powerups && contactOn();
  if (!S.itemBoxes.visible) return;
  const server = serverNow();
  for (const box of S.itemBoxes.children) {
    const u = box.userData;
    box.rotation.y = now * 0.0012 + u.phase;
    box.position.y = u.y + Math.sin(now * 0.0028 + u.phase) * 0.18;
    const left = u.until - server;
    let k = 1, fade = 1;
    if (left > 0) {
      // **Taken: it bursts.** Out and gone in `BOX_BURST_MS`, growing while it
      // fades, because the box is not shrinking away from you - you drove
      // through it. A box that eased out over a third of a second read as a
      // box you had *missed*, still sitting there as you went past.
      const t = Math.min(1, (now - u.gone) / BOX_BURST_MS);
      k = 1 + t * 0.9;
      fade = 1 - t;
    } else if (left > -BOX_POP_MS) {
      // Coming back: a spring past its own size, because a box that returns at
      // exactly full size reads as a rendering glitch and one that springs
      // reads as being given back.
      const t = 1 + left / BOX_POP_MS;
      k = Math.max(0, t + Math.sin(t * Math.PI) * 0.35);
    }
    box.visible = fade > 0.02 && k > 0.02;
    box.scale.setScalar(k);
    for (const m of u.mats) m.opacity = m.userData.base * fade;
  }
}

/**
 * Ask for any box this car has just driven into.
 *
 * The reach here is deliberately shorter than the server's `BOX_REACH`, so a
 * claim this browser thinks it has made is one the server agrees with; the
 * slack between them is what absorbs the pose that was in flight at the time.
 */
const BOX_TOUCH = 3.2;

function grabItemBoxes(now) {
  if (!S.itemBoxes || !S.socket || !S.itemBoxes.visible) return;
  if (S.items.length >= 2) return;             // both hands full: leave it up
  if (now < S.boxCooldown) return;
  const p = S.car.pos;
  const kids = S.itemBoxes.children;
  // **The nearest one, and then nothing for a moment.** A row is three boxes a
  // few units apart and the reach has to be generous enough to catch a car at
  // 140km/h between two frames, so threading the gap between two of them was
  // taking both - one pass through a row is one box.
  let best = -1, bestD = BOX_TOUCH;
  for (let i = 0; i < kids.length; i++) {
    if (!kids[i].visible || now < (kids[i].userData.asked || 0)) continue;
    const d = kids[i].position.distanceTo(p);
    if (d < bestD) { bestD = d; best = i; }
  }
  if (best < 0) return;
  kids[best].userData.asked = now + 700;
  S.boxCooldown = now + BOX_COOLDOWN;
  S.socket.emit('item_box', { i: best });
  takeItemBox(best);
  S.sound.itemBox();
}

/** How long after taking one before this car can take another. */
const BOX_COOLDOWN = 600;

/** A flat outline, given thickness. Used by the three items that are shapes. */
function extruded(shape, depth, color) {
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false });
  g.center();
  return new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color, flatShading: true }));
}

function starShape(outer, inner) {
  const sh = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? inner : outer;
    const a = -Math.PI / 2 + i * Math.PI / 5;
    const x = Math.cos(a) * r, y = Math.sin(a) * r;
    i ? sh.lineTo(x, y) : sh.moveTo(x, y);
  }
  sh.closePath();
  return sh;
}

function chevronShape(w, h, t) {
  const sh = new THREE.Shape();
  sh.moveTo(-w, 0);
  sh.lineTo(0, h);
  sh.lineTo(w, 0);
  sh.lineTo(w - t, 0);
  sh.lineTo(0, h - t * 1.4);
  sh.lineTo(-w + t, 0);
  sh.closePath();
  return sh;
}

function shieldShape(w, h) {
  const sh = new THREE.Shape();
  sh.moveTo(0, h);
  sh.quadraticCurveTo(w, h * 0.8, w, h * 0.15);
  sh.quadraticCurveTo(w, -h * 0.75, 0, -h);
  sh.quadraticCurveTo(-w, -h * 0.75, -w, h * 0.15);
  sh.quadraticCurveTo(-w, h * 0.8, 0, h);
  return sh;
}

/**
 * The item itself, in three dimensions - one per kind.
 *
 * Every item has one, not only the ones that end up on the road, because the
 * slots in the HUD are photographs of these (`shootItem`): a drawn shell and a
 * thrown shell are then the same object seen twice rather than two drawings to
 * keep in step. Low-poly on purpose - a shell is seen at 140km/h from twenty
 * units away *and* at 44px in a slot, and the silhouette is the whole job at
 * both.
 */
function buildShot(kind) {
  const g = new THREE.Group();
  if (kind === 'star') {
    g.add(extruded(starShape(0.95, 0.42), 0.34, 0xffd33d));
    return g;
  }
  if (kind === 'shield') {
    g.add(extruded(shieldShape(0.72, 0.95), 0.28, 0x7fd4ff));
    return g;
  }
  if (kind === 'boost') {
    for (const [y, c] of [[-0.42, 0xff9c2a], [0.34, 0xffd23d]]) {
      const ch = extruded(chevronShape(0.85, 0.75, 0.3), 0.3, c);
      ch.position.y = y;
      g.add(ch);
    }
    return g;
  }
  if (kind === 'bomb') {
    const body = new THREE.Mesh(new THREE.IcosahedronGeometry(0.78, 1),
                                new THREE.MeshLambertMaterial({ color: 0x24262c, flatShading: true }));
    g.add(body);
    const fuse = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 0.42, 5),
                                new THREE.MeshLambertMaterial({ color: 0x9a7a45, flatShading: true }));
    fuse.position.set(0.2, 0.82, 0);
    fuse.rotation.z = -0.5;
    g.add(fuse);
    const spark = new THREE.Mesh(new THREE.IcosahedronGeometry(0.17, 0),
                                 new THREE.MeshBasicMaterial({ color: 0xffd23d }));
    spark.position.set(0.36, 1.02, 0);
    g.add(spark);
    return g;
  }
  if (kind === 'grapple') {
    // A shaft, a ring to tie the rope to, and a J of hook with a barb on it.
    const steel = new THREE.MeshLambertMaterial({ color: 0xb8c0cc, flatShading: true });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 1.3, 6), steel);
    shaft.position.y = 0.15;
    g.add(shaft);
    const eye = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.07, 5, 10),
                               new THREE.MeshLambertMaterial({ color: 0xff8a2a, flatShading: true }));
    eye.position.y = 0.95;
    g.add(eye);
    const hook = new THREE.Mesh(new THREE.TorusGeometry(0.38, 0.1, 5, 10, Math.PI), steel);
    hook.position.set(0.38, -0.5, 0);
    hook.rotation.z = Math.PI;
    g.add(hook);
    const barb = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.4, 4), steel);
    barb.position.set(0.76, -0.38, 0);
    g.add(barb);
    return g;
  }
  if (kind === 'banana') {
    // **A peel, not a fruit.** What is lying on the road is the thing you slip
    // on: a flattened crescent for the skin, three flaps splayed off one end,
    // and the stalk standing up out of the middle of them. The flaps are the
    // whole difference - a plain crescent reads as a banana you could eat.
    const skin = new THREE.MeshLambertMaterial({ color: 0xffdc4a, flatShading: true });
    const inner = new THREE.MeshLambertMaterial({ color: 0xfff0b8, flatShading: true });
    // **Standing up, not lying down.** Flat on the road it was a yellow smear
    // you could not read at any distance and could not tell from a boost pad;
    // stood on its end it has a silhouette, which is the only thing that
    // survives 140km/h and a 44px slot.
    const body = new THREE.Mesh(new THREE.TorusGeometry(0.58, 0.22, 4, 9, Math.PI * 1.1), skin);
    body.rotation.z = -Math.PI / 2.4;        // the curve of the peel, upright
    g.add(body);
    // **Split end down, stalk up.** A peel is standing on the parts that were
    // opened; hanging them off the top made it read as a flower. The cones
    // point down and outward from the base, which is also the shape that sits
    // flat on the road.
    for (const a of [-0.7, 0, 0.7]) {
      const flap = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.85, 4), a ? skin : inner);
      flap.position.set(Math.sin(a) * 0.3, -0.42, Math.cos(a) * 0.12 - 0.06);
      flap.rotation.set(Math.PI - 0.22, 0, -a * 0.6);
      g.add(flap);
    }
    const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 0.38, 4),
                                 new THREE.MeshLambertMaterial({ color: 0x8a6a24, flatShading: true }));
    stalk.position.set(0.16, 0.78, 0);
    stalk.rotation.z = -0.3;
    g.add(stalk);
    // Flat things read small: a peel lying on the road is seen nearly
    // edge-on, where a shell of the same size is a dome against the sky.
    g.scale.setScalar(1.3);
    return g;
  }
  const hue = { green: 0x2fbf52, red: 0xe8392a, blue: 0x2f7fe8 }[kind] || 0xffffff;
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.8, 9, 5, 0, Math.PI * 2, 0, Math.PI / 2),
                              new THREE.MeshLambertMaterial({ color: hue, flatShading: true }));
  dome.scale.y = 0.92;
  g.add(dome);
  // The pale underside is what tells a shell from a ball at any distance, and
  // it is also what makes the three colours read as the same object.
  const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.82, 0.74, 0.3, 9),
                             new THREE.MeshLambertMaterial({ color: 0xf6efd8, flatShading: true }));
  rim.position.y = -0.14;
  g.add(rim);
  return g;
}

/** One built model per kind, cloned for every shell of it in the air. */
const SHOT_BODY = {};

function shotMesh(kind) {
  if (!SHOT_BODY[kind]) SHOT_BODY[kind] = buildShot(kind);
  const m = SHOT_BODY[kind].clone();
  // A shell spins, a banana lies where it was dropped.
  m.userData.spin = (kind === 'banana' || kind === 'bomb') ? 0 : 7;
  m.userData.kind = kind;                 // the minimap asks what it is
  return m;
}

/**
 * Take the shot list off a pose snapshot. Drawing it is `moveShots`.
 *
 * **Keyed by the shot's id, not by its place in the list.** A shell is one
 * object flying down a road for several seconds, but the list it arrives in
 * changes order every time one is fired or hits something - so binding a mesh
 * to a list position made shells swap places with each other mid-flight.
 *
 * **Drawn where it is now, not chased to where it was.** A mesh easing toward
 * the last position sat five units behind the server's shell at 75 units a
 * second, so a hit landed with the shell visibly short of the car. Now each
 * one is extrapolated along its velocity from the snapshot's own time
 * (`shotTruth`), the same way a rival car is, and whatever a new snapshot
 * corrects is kept as an offset and eased out (`SHOT_SETTLE`) rather than
 * jumped. A new shot's offset starts it at the nose of the car that threw it
 * as *this* screen draws that car - which on the thrower's own screen is a
 * round trip ahead of where the server put it.
 */
function renderShots(shots, t) {
  const list = shots || [];
  if (!S.shots) { S.shots = new THREE.Group(); S.shotById = new Map(); }
  if (S.shots.parent !== S.renderer.scene) S.renderer.scene.add(S.shots);
  const seen = new Set();
  const now = serverNow();
  for (const sh of list) {
    const id = sh[4] || 0;
    seen.add(id);
    let m = S.shotById.get(id);
    const fresh = !m;
    if (fresh) {
      m = shotMesh(sh[0]);
      m.userData.off = new THREE.Vector3();
      S.shots.add(m);
      S.shotById.set(id, m);
    }
    const d = m.userData;
    d.p = [sh[1], sh[2], sh[3]];
    d.v = sh.length > 7 ? [sh[5], sh[6], sh[7]] : [0, 0, 0];
    d.t = t || now;
    d.owner = sh[8];
    d.path = sh[9] || null;
    const at = shotTruth(m, now);
    if (fresh) {
      m.position.copy(at);
      const car = drawnCar(d.owner);
      if (car && car.fwd && car.pos.distanceTo(at) < SHOT_NOSE_REACH) {
        const way = _shotTmp.copy(at).sub(car.pos).dot(car.fwd) >= 0 ? 1 : -1;
        m.position.copy(car.pos).addScaledVector(car.fwd, way * 2.6);
        if (car.up) m.position.addScaledVector(car.up, 0.5);
      }
    }
    d.off.copy(m.position).sub(at);
    if (d.off.lengthSq() > SHOT_SNAP * SHOT_SNAP) d.off.set(0, 0, 0);
  }
  for (const [id, m] of S.shotById) {
    if (seen.has(id)) continue;
    S.shots.remove(m);
    S.shotById.delete(id);
  }
}

// How fast a correction is eased out, per second. 10 is a new shell out of
// the thrower's nose onto its true line in about a quarter of a second.
const SHOT_SETTLE = 10;
// A correction bigger than this is a different place, not a wobble: snapped.
const SHOT_SNAP = 25;
// A shot first seen this close to its owner is one they have just thrown.
const SHOT_NOSE_REACH = 20;
// How far past its snapshot a shot is extrapolated, at most, in seconds.
const SHOT_AHEAD_S = 0.2;
// How many times a blue goes round its man, and how wide, while it circles.
const BLUE_TURNS = 2, BLUE_RADIUS = 3.2;
const _shotTmp = new THREE.Vector3(), _shotAt = new THREE.Vector3();

/** A car as this screen draws it: your own, or a rival's. */
function drawnCar(pid) {
  if (CFG.me && pid === CFG.me.pid) return S.car;
  return (pid && S.remotes.get(pid)) || null;
}

/**
 * Where a shot is at server time `now`, before its eased offset. Three cases,
 * and the two with a `path` are worked out whole rather than from samples:
 * a blue circling its man goes round the car *as drawn here*, which is the
 * only way the leader sees it round their own car rather than a car length
 * behind it; a banana's lob is the server's `_arc_point`, the same formula.
 */
function shotTruth(m, now) {
  const d = m.userData, path = d.path, out = _shotAt;
  if (path && path.o != null) {
    const car = drawnCar(path.o);
    if (car) {
      const k = Math.min(1, Math.max(0, (now - path.t) / path.T));
      const a = k * BLUE_TURNS * Math.PI * 2;
      const r = BLUE_RADIUS * (1 - 0.6 * k * k);
      // Down out of the sky over the circle and onto the roof at the end.
      return out.set(car.pos.x + Math.cos(a) * r,
                     car.pos.y + 1 + (path.h - 1) * (1 - k) * (1 - k) + 1.5 * (1 - k),
                     car.pos.z + Math.sin(a) * r);
    }
  }
  if (path && path.a) {
    const k = Math.min(1, Math.max(0, (now - path.t) / path.T));
    const h = 4 * path.h * k * (1 - k);
    return out.set(path.a[0] + (path.b[0] - path.a[0]) * k + path.n[0] * h,
                   path.a[1] + (path.b[1] - path.a[1]) * k + path.n[1] * h,
                   path.a[2] + (path.b[2] - path.a[2]) * k + path.n[2] * h);
  }
  const age = Math.min(SHOT_AHEAD_S, Math.max(0, (now - d.t) / 1000));
  return out.set(d.p[0] + d.v[0] * age, d.p[1] + d.v[1] * age, d.p[2] + d.v[2] * age);
}

/**
 * Being hit: the whole of it, in one place.
 *
 * It used to be four lines inline in the socket handler, which was fine while
 * a hit was a shove and a beep. It is a *moment* now - the car is thrown and
 * let go of, the camera is knocked, sparks come off it and the sound is three
 * layers - and every one of those is part of the same event rather than a
 * decoration on it. One function so a hit from a shell, a bomb, a banana on
 * the road and a star on legs all land identically, because from the seat they
 * are the same thing happening.
 */
function hitByItem() {
  S.sound.itemHit();
  // **A hop and a tumble, and then no speed at all.** The flip is what the hit
  // has always looked like here and it stays; what was wrong with it was the
  // scale - sixteen units of air is a launch, and the camera went with it. A
  // third of that is a car being knocked off its wheels rather than fired off
  // the track, and the speed goes with the hit instead of being carried
  // through it, so what it costs you is the thing it should cost you.
  //
  // (A flat spin about `up` was tried in between and is worse: the chase
  // camera lerps toward the car's own forward, so a car turning on the spot
  // takes the camera round with it and you cannot see the road at all.)
  S.car.vel.multiplyScalar(HIT_KEEP);
  S.car.vel.addScaledVector(S.car.up, HIT_AIR);
  S.car._spin(S.car.right, 2.2);
  S.car.bumpSlip = Math.max(S.car.bumpSlip, 1.1);
  S.renderer.kick(0.9);
  // And it goes on smoking while it gathers itself up, because the sparks are
  // over in a tenth of a second and the slowdown lasts three - without this
  // the car is simply crawling for no visible reason.
  S.hitSmoke = HIT_SMOKE_S;
  // The camera stops taking the car's word for which way is up until the
  // tumble is over - see `Renderer.follow`. Without it the lens goes through
  // the road with the car and the hit is a second of brown.
  S.hitHold = HIT_HOLD_S;
  // Sparks off the car itself, so there is something to *see* at the moment of
  // contact and not only afterwards in how the car is behaving. One call is a
  // burst - `Renderer.smoke` fans five out of every 'spark' - and two calls
  // with different throws make it look thrown rather than sprayed.
  for (const up of [6, 3]) {
    S.renderer.smoke(S.car.pos.clone().setY(S.car.pos.y + 0.5),
                     new THREE.Vector3((Math.random() - 0.5) * 8, up,
                                       (Math.random() - 0.5) * 8), 'spark');
  }
}

// A hit, in three numbers.
const HIT_KEEP = 0.15;        // of the speed you had: it stops you, not slows you
const HIT_AIR = 5.5;          // units/s upwards. It was 16, which is a launch.
const HIT_SMOKE_S = 1.6;      // how long the car smokes, and is held back
const HIT_SLOW = 0.7;         // of T.MAX_SPEED: the most it makes while smoking
const HIT_HOLD_S = 1.0;       // how long the camera keeps its own frame

/**
 * The smoke off a car that has just been hit, a frame at a time.
 *
 * `soot` rather than `smoke`, and the difference is the blend mode rather than
 * the colour - see `Renderer.smoke`. It comes off the back of the car and
 * drifts up, and it stops early if the car is put back on the road, because a
 * respawn is a clean car.
 */
function hitSmoke(dt) {
  if (S.hitHold) S.hitHold = S.car.respawnIn > 0 ? 0 : Math.max(0, S.hitHold - dt);
  // Everybody who has been hit smokes, not only you: a rival spun by your
  // shell is the other half of throwing it.
  for (const r of (S.remotes ? S.remotes.values() : [])) {
    if (!r.hitSmoke) continue;
    r.hitSmoke = Math.max(0, r.hitSmoke - dt);
    if (r.view.group.visible) soot(r);
  }
  if (!S.hitSmoke) return;
  if (S.car.respawnIn > 0) { S.hitSmoke = 0; return; }
  S.hitSmoke = Math.max(0, S.hitSmoke - dt);
  soot(S.car);
}

/** One puff off the back of a car, about every other frame: a thin trail. */
function soot(car) {
  if (Math.random() < 0.5) return;
  const back = car.pos.clone()
    .addScaledVector(car.fwd, -1.1).addScaledVector(car.up, 0.35);
  S.renderer.smoke(back, new THREE.Vector3((Math.random() - 0.5) * 2,
                                           2 + Math.random() * 2,
                                           (Math.random() - 0.5) * 2), 'soot');
}

/** How a hit reads when it was yours. The verb is the item's, not the car's. */
const HIT_SAID = { green: 'Green shell hit', red: 'Red shell hit',
                   blue: 'Blue shell hit', banana: 'Banana got',
                   bomb: 'Bomb caught', star: 'Starred into',
                   grapple: 'Grappled' };

/** A pid as a name, off the roster the room keeps. */
function nameOf(pid) {
  const p = (S.roster || []).find((e) => e.pid === pid);
  return (p && p.name) || 'them';
}

/** Which voice each item speaks with. The two shells share one; see `Sound`. */
const ITEM_SOUND = { boost: 'boostPad', green: 'itemShell', red: 'itemShell',
                     blue: 'itemBlue', banana: 'itemBanana', shield: 'itemShield',
                     star: 'itemStar', bomb: 'itemBomb' };

// How close a shell has to be before you hear it coming, and how often it
// pings at the two ends of that. A shell crosses 28 units in under half a
// second, so this is a warning measured in the time you have to do something
// about it rather than in distance.
const SHELL_EARSHOT = 28;
const SHELL_PING_FAR = 420, SHELL_PING_NEAR = 110;

/**
 * The thing behind you, getting louder.
 *
 * Deliberately not told who owns it: your own shell pulling away from you is
 * out of earshot within a tick, and a banana lying on the road ahead is worth
 * exactly as much of a warning as a shell is.
 */
function shellWarning(now) {
  if (!S.shotById || !S.shotById.size) return;
  let near = Infinity;
  for (const m of S.shotById.values()) {
    const d = m.position.distanceTo(S.car.pos);
    if (d < near) near = d;
  }
  if (near > SHELL_EARSHOT) return;
  const k = 1 - near / SHELL_EARSHOT;
  const gap = SHELL_PING_FAR + (SHELL_PING_NEAR - SHELL_PING_FAR) * k;
  if (now < (S.shellPingAt || 0) + gap) return;
  S.shellPingAt = now;
  S.sound.shellNear(k);
}

function moveShots(dt) {
  if (S.shotById) {
    const now = serverNow();
    const ease = Math.exp(-SHOT_SETTLE * dt);
    for (const m of S.shotById.values()) {
      const d = m.userData;
      d.off.multiplyScalar(ease);
      m.position.copy(shotTruth(m, now)).add(d.off);
      if (d.path && d.path.a && now < d.path.t + d.path.T) {
        m.rotateX(-11 * dt);                // end over end through the lob
        continue;
      }
      // **Stand on the road, not on the world.** A banana lying flat while the
      // road banks away under it - Playground's walls, Spa's Eau Rouge, any
      // loop - looks like a bug in a way a floating shell does not, because
      // the thing it is lying on is right there. The collider knows which way
      // is up here; ask it, and lean the mesh that way.
      layOnRoad(m, dt);
      m.rotateOnAxis(UP_LOCAL, (d.spin || 0) * dt);
    }
  }
  if (S.blasts) moveBlasts(dt);
  moveHeld();
}

/**
 * Draw what a car is trailing, or stop drawing it.
 *
 * The held item is the room's - see `_tick_hold` - so this only ever follows
 * what the server says. It rides behind the car it belongs to, which is the
 * position it will be hit in, so what protects you and what you can see are
 * the same object.
 */
function setHeld(pid, item) {
  S.held = S.held || new Map();
  const had = S.held.get(pid);
  if (had) { S.renderer.scene.remove(had); S.held.delete(pid); }
  if (!item) return;
  const m = shotMesh(item);
  m.userData.spin = 0;
  S.renderer.scene.add(m);
  S.held.set(pid, m);
}

/** A box the server would not give us: back on the road, now, not in a second. */
function putItemBoxBack(i) {
  const box = S.itemBoxes && S.itemBoxes.children[i];
  if (!box) return;
  box.userData.until = 0;
  box.userData.asked = 0;
  box.visible = true;
  box.scale.setScalar(1);
  for (const m of box.userData.mats) m.opacity = m.userData.base;
}

/** Keep each one tucked in behind its car. */
function moveHeld() {
  if (!S.held || !S.held.size) return;
  for (const [pid, m] of S.held) {
    const car = (CFG.me && pid === CFG.me.pid) ? S.car : (S.remotes.get(pid) || null);
    if (!car) { m.visible = false; continue; }
    const p = car.pos || car;
    const f = car.fwd || (car.rq ? new THREE.Vector3(0, 0, -1).applyQuaternion(car.rq) : null);
    if (!f) { m.visible = false; continue; }
    m.visible = true;
    // Tucked in behind, and **wearing the car's own angle**: on a banked
    // corner or upside down in a loop the car is not level, and an item that
    // stayed level was a thing floating near a car rather than a thing the car
    // was towing. The quaternion is the car's, so it leans, banks and inverts
    // with it for free.
    const rot = car.quat || car.rq;
    if (rot) m.quaternion.copy(rot);
    const up = car.up || UP_LOCAL;
    m.position.set(p.x - f.x * 3.4 + up.x * 0.3,
                   (p.y || 0) + up.y * 0.3,
                   p.z - f.z * 3.4 + up.z * 0.3);
  }
}

/** The local Y axis, for spinning a thing that has been tilted onto a bank. */
const UP_LOCAL = new THREE.Vector3(0, 1, 0);
const _lay = new THREE.Quaternion(), _layN = new THREE.Vector3();
const _layUp = new THREE.Vector3();

/**
 * Sit one mesh on the surface under it, leaning as the road leans.
 *
 * The ground query is the same one `Car.step` makes - one ray, straight down
 * the world - and its normal is the road's own. A miss (over a gap, off the
 * edge, mid-flight) leaves the mesh as it was, which is upright, and that is
 * the right answer for something in the air.
 */
function layOnRoad(m, dt) {
  const col = S.built && S.built.collider;
  if (!col) return;
  // Probed along the mesh's *own* up rather than the world's, which is the
  // same trick `Car.step` uses and the only reason this works at the top of a
  // loop or half way up a wall of death: there, "under" points sideways or at
  // the sky, and a query straight down the world finds the floor of the
  // canyon instead of the road the shell is on.
  const up = _layUp.set(0, 1, 0).applyQuaternion(m.quaternion);
  const q = col.ground(m.position.x + up.x * 1.2, m.position.y + up.y * 1.2,
                       m.position.z + up.z * 1.2, up.x, up.y, up.z, 4);
  if (!q.hit) return;
  _layN.set(q.nx, q.ny, q.nz);
  _lay.setFromUnitVectors(UP_LOCAL, _layN);
  // Eased rather than snapped: a shell crossing a ridge should roll onto it.
  m.quaternion.slerp(_lay, 1 - Math.exp(-9 * dt));
}

/** How long a bomb's ring stays on the minimap, in ms. */
const MAP_BLAST_MS = 1400;

/** How long a blast is on the screen for, in seconds. */
const BLAST_S = 0.65;

/**
 * The bomb going off, where it went off.
 *
 * A sphere the size of the blast the server just resolved, thrown open and
 * faded out - so what caught you is a thing you saw rather than a hit out of
 * nowhere, and standing next to one that catches somebody *else* is the other
 * half of what makes the item worth throwing.
 */
function addBlast(p, radius, blue) {
  if (!S.renderer) return;
  // Two shells: a white-hot core that goes first and an orange ball that
  // outlives it, which is what makes it read as heat rather than as a balloon.
  const g = new THREE.Group();
  const ball = new THREE.Mesh(new THREE.IcosahedronGeometry(radius || 16, 2),
                              new THREE.MeshBasicMaterial({ color: blue ? 0x2f7fe8 : 0xff7a18, transparent: true,
                                                            opacity: 0.6, depthWrite: false }));
  const core = new THREE.Mesh(new THREE.IcosahedronGeometry((radius || 16) * 0.55, 1),
                              new THREE.MeshBasicMaterial({ color: blue ? 0xd6ecff : 0xfff0b0, transparent: true,
                                                            opacity: 0.9, depthWrite: false }));
  g.add(ball, core);
  g.position.set(p[0], p[1], p[2]);
  g.scale.setScalar(0.2);
  g.userData = { t: 0, ball: ball.material, core: core.material };
  S.renderer.scene.add(g);
  (S.blasts = S.blasts || []).push(g);
}

/**
 * A grapple's rope: the hook flies out of the thrower's car for `ROPE_SHOOT_MS`
 * and latches onto the car it hooked, trailing a rope redrawn every frame
 * between the two as this screen draws them, until the pull is over. The pull
 * itself is each car's own, in `item_grapple`.
 */
const ROPE_SHOOT_MS = 180;

function addRope(owner, pid, ms) {
  if (!S.renderer) return;
  // A tube rather than a `Line`: WebGL draws every line one pixel wide, and a
  // near-black pixel is gone at any distance. Unit length along +Z, from the
  // car, so `lookAt` and `scale.z` are all a frame has to set.
  const rope = new THREE.Mesh(
    new THREE.CylinderGeometry(0.08, 0.08, 1, 5, 1, true).translate(0, 0.5, 0).rotateX(Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x1c1c1c }));
  rope.frustumCulled = false;
  const hook = shotMesh('grapple');
  hook.scale.setScalar(0.7);
  S.renderer.scene.add(rope, hook);
  const now = performance.now();
  (S.ropes = S.ropes || []).push({ owner, pid, from: now, until: now + ms, rope, hook });
}

const _ropeA = new THREE.Vector3(), _ropeB = new THREE.Vector3();

function moveRopes(now) {
  if (!S.ropes) return;
  for (let i = S.ropes.length - 1; i >= 0; i--) {
    const r = S.ropes[i], a = drawnCar(r.owner), b = drawnCar(r.pid);
    if (now >= r.until || !a || !b) {
      S.renderer.scene.remove(r.rope, r.hook);
      r.rope.geometry.dispose(); r.rope.material.dispose();
      S.ropes.splice(i, 1);
      continue;
    }
    _ropeA.set(a.pos.x, a.pos.y + 0.6, a.pos.z);
    _ropeB.set(b.pos.x, b.pos.y + 0.6, b.pos.z);
    _ropeB.lerpVectors(_ropeA, _ropeB, Math.min(1, (now - r.from) / ROPE_SHOOT_MS));
    r.hook.position.copy(_ropeB);
    r.hook.lookAt(_ropeA);
    r.rope.position.copy(_ropeA);
    r.rope.lookAt(_ropeB);
    r.rope.scale.z = Math.max(0.01, _ropeA.distanceTo(_ropeB));
  }
}

/** Of the speed a grappled car keeps: yanked back, not stopped like a hit. */
const GRAPPLE_KEEP = 0.45;

function moveBlasts(dt) {
  for (let i = S.blasts.length - 1; i >= 0; i--) {
    const m = S.blasts[i];
    const t = (m.userData.t += dt) / BLAST_S;
    if (t >= 1) {
      S.renderer.scene.remove(m);
      for (const child of m.children) { child.geometry.dispose(); child.material.dispose(); }
      S.blasts.splice(i, 1);
      continue;
    }
    // Out fast and then slowing, the way a real one does: `1 - (1-t)^2`.
    m.scale.setScalar(0.2 + (1 - (1 - t) * (1 - t)) * 1.0);
    m.userData.ball.opacity = 0.6 * (1 - t);
    m.userData.core.opacity = 0.9 * Math.max(0, 1 - t * 2.2);
  }
}

/**
 * How long each item that is *felt* rather than seen lasts, in seconds.
 *
 * **The boost is one short burst per press**, not one long one: the item is a
 * window (`BOOST_WINDOW_MS` at the server) that you spend by tapping X as fast
 * as you like until it closes. So this number is what *one tap* is worth, and
 * a tap while the last one is still running simply restarts it.
 *
 * The timers themselves live on the car and are counted down by `physics.js`,
 * which every browser reaches by a bare `import` with **no cache token on it**.
 * So for the hour after a deploy a page can be running a `physics.js` that has
 * never heard of `star` - it would set the field, nothing would ever decrement
 * it, and a ten-second star would last the rest of the session. The deadline
 * here is kept in `game.js`, which is tokened and therefore always fresh, and
 * clearing the field against it costs three lines and removes the whole class.
 * See the deploy notes in `drive/CLAUDE.md`.
 */
const ITEM_TIME = { itemBoost: 1.1, star: 6, shield: 10 };

function holdItem(field, now) {
  S.car[field] = ITEM_TIME[field];
  S.itemUntil[field] = now + ITEM_TIME[field] * 1000;
}

function expireItems(now) {
  for (const field in ITEM_TIME) {
    if (S.car[field] > 0 && now >= (S.itemUntil[field] || 0)) S.car[field] = 0;
  }
  // **The star sings for as long as it lasts.** One fanfare at the start is a
  // fanfare you have forgotten about by the second corner, and the whole point
  // of the item is knowing - and everybody else knowing - that right now you
  // cannot be stopped. The loop is here rather than in `Sound` because what it
  // is following is a number on the car.
  if (S.car.star > 0 && now >= (S.starSangAt || 0) + STAR_BAR_MS) {
    S.starSangAt = now;
    S.sound.itemStar();
  }
}

/** How often the star's jingle comes round again. */
const STAR_BAR_MS = 640;

/**
 * The white line round the front slot, shrinking as the boost window closes.
 *
 * Drawn on the slot's own outline because the thing running out *is* the thing
 * in the box - a bar somewhere else would be a second place to look at exactly
 * the moment there is no looking away from the road. The length comes from the
 * path itself rather than from arithmetic about corner radii.
 */
function updateItemRing() {
  const ring = $('itemRing');
  if (!ring) return;
  const left = S.boostUntil - serverNow();
  if (left <= 0) { ring.style.display = 'none'; return; }
  const path = ring.firstElementChild;
  if (!ring._len) ring._len = path.getTotalLength();
  ring.style.display = 'block';
  path.style.strokeDasharray = ring._len;
  path.style.strokeDashoffset = ring._len * (1 - Math.min(1, left / BOOST_WINDOW_MS));
}

// What the server's `BOOST_WINDOW_MS` is worth here. Only the ring reads it -
// the server owns the clock and says when the slot empties - so a disagreement
// costs a ring that is drawn slightly fast, not a boost that is not there.
const BOOST_WINDOW_MS = 7000;

/**
 * On a phone, the item slots belong in the row with the button that spends
 * them - so move them there.
 *
 * The alternative is what this replaced: two elements positioned against the
 * screen from opposite edges, with the sizes chosen so that they happen to
 * meet in the middle. They agree at exactly one screen size. The touch
 * buttons are sized off screen *height* and the slots are not, so a shorter
 * phone drew a narrower steering pad under slots that had not moved, and the
 * X ended up on top of them. In one flex row the question cannot be asked.
 *
 * Done once at boot, and only on touch: on a desktop the slots live in the
 * HUD's left column, where there is no pad to belong to.
 */
function moveItemsToPad() {
  const row = document.querySelector('.tpad.left .item-row');
  const hud = $('itemHud');
  if (!document.body.classList.contains('touch')) return;
  const map = document.querySelector('.maprow');
  if (map && $('place')) map.appendChild($('place'));
  if (row && hud) row.insertBefore(hud, row.firstChild);
}

function canUseItem() {
  return !!(S.socket && S.items.length && S.settings.powerups && contactOn() &&
            !(S.spin && S.spin.slot === 0) && !raceIsRun());
}

function useItem() {
  if (!canUseItem()) return;
  // Holding back throws it behind you; see `throwingBack`.
  S.socket.emit('use_item', { back: throwingBack() });
}

/**
 * Which way this throw goes: behind you while you hold back (S, down, the
 * brake pad) or the handbrake, the way every kart game does it. It was "off
 * the throttle", which nobody could find: letting go of a key is not a thing
 * you do on purpose, and holding back to throw back is what everybody tried.
 */
function throwingBack() {
  const on = (k) => keys.has(k) || touchKeys.has(k);
  return on('down') || on('drift');
}

// ---------------------------------------------------------------------------
// The ghost you are chasing
// ---------------------------------------------------------------------------
//
// Four states rather than a toggle, because "is there a ghost" and "whose lap is
// it" are different questions and only the second one is interesting: off, your
// own, the record, or a lap you picked off the board.
//
// In a room `me` keeps meaning what it has always meant there - your best lap of
// *this* practice session, not a PB from another day against nobody - so the
// same word means "the best I have driven here" in both places. The record and
// somebody else's lap are new, and they are still hidden for the whole of a
// race by ghostOn(), where a translucent extra car is just a fake rival.

const GHOST_LABEL = { off: 'Off', me: 'My Best', wr: 'World Record',
                      pole: 'Provisional Pole', run: 'Chasing' };

// What G steps through, and it is not the same list in the two places. `run` is
// deliberately in neither - it is not a mode you can arrive at by pressing a
// key, so pressing one leaves it (see the key handler).
//
// In a room the lap worth chasing is the one that is about to take pole, and
// picking somebody off the leaderboard is not: everybody in the room is on the
// road with you and the board is a list of people who are not.
const GHOST_CYCLE = ['off', 'me', 'wr'];
const GHOST_CYCLE_ROOM = ['off', 'me', 'pole', 'wr'];
// A draft has no board, so it has no stored lap of yours and no record. The key
// still works; there is just one thing it can be.
const GHOST_CYCLE_DRAFT = ['off'];

function nextGhostMode() {
  const cycle = CFG.draft ? GHOST_CYCLE_DRAFT
    : CFG.mode === 'room' ? GHOST_CYCLE_ROOM : GHOST_CYCLE;
  const i = cycle.indexOf(S.ghostMode);
  return cycle[(i + 1) % cycle.length];
}

function chooseGhost(mode) {
  if (mode === 'others') { openBoard(); return; }
  setGhostMode(mode);
}

function setGhostMode(mode, opts = {}) {
  S.ghostMode = mode;
  if (mode !== 'run') S.ghostRun = null;
  // `remember: false` is for a mode the game chose rather than you - arriving
  // on a new track turns the ghost off, and that must not overwrite the ghost
  // you actually picked.
  // `run` is deliberately **not** written. It is a lap you opened off the board,
  // not one of the standing choices, and `storedGhostMode` cannot restore it - so
  // it used to be filed as `me`, which meant chasing one lap from the leaderboard
  // quietly and permanently rewrote a `wr` preference to `me`. Your setting is
  // what you chose, and only you choose it.
  if (opts.remember !== false && mode !== 'run') {
    rememberPref(ghostKey(S.track && S.track.slug), mode);
  }
  $('ghostOpts').querySelectorAll('[data-ghost]').forEach(b => {
    // "View others" is a door, not a state - it lights up only while the lap you
    // are chasing is one you opened through it.
    const on = b.dataset.ghost === mode ||
               (b.dataset.ghost === 'others' && mode === 'run');
    b.classList.toggle('on', on);
  });
  if (mode === 'off') { S.ghost = null; S.ghostTimes = null; }
  else if (mode === 'me') { if (CFG.mode !== 'room') loadGhost('me'); }
  else if (mode === 'wr') loadGhost('wr');
  else if (mode === 'pole') loadPoleGhost();
  showGhostNow();
  if (!opts.quiet) toast('Splits: ' + ghostDescription());
}

/**
 * The ghost car, which is a different switch from which lap it is.
 *
 * It used to be the same one - picking a lap turned the car on and "Off"
 * turned both off together - so the only way to stop a translucent car
 * driving the line in front of you was to give up the split deltas as well,
 * and they are the half of a reference lap you read at racing speed.
 */
function setGhostCar(on, opts = {}) {
  S.showGhost = on;
  // `remember: false` is for a state the game chose rather than you - arriving
  // somewhere new hides the car without forgetting that you drive with one.
  if (opts.remember !== false) rememberFlag('drive.ghostcar', on);
  const b = $('btnGhost');
  if (b) {
    b.classList.toggle('on', on);
    $('btnGhostState').textContent = on ? 'On' : 'Off';
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  // Same shape as the splits toast ("Splits: World Record") so the two switches
  // read as a pair, and Title Case because every label on these sheets is.
  if (!opts.quiet) toast('Ghost Car: ' + (on ? 'On' : 'Off'));
}

function ghostDescription() {
  if (S.ghostMode === 'run' && S.ghostRun) {
    return S.ghostRun.who + '  ' + fmt(S.ghostRun.time_ms);
  }
  if (S.ghostMode === 'me' && CFG.mode === 'room') return 'your best lap here';
  if (S.ghostMode === 'pole' && S.pole) {
    return S.pole.name + '  ' + fmt(S.pole.ms);
  }
  return GHOST_LABEL[S.ghostMode] || 'Off';
}

/** The one line under the ghost buttons that says what is actually loaded. */
function showGhostNow() {
  const el = $('ghostNow');
  if (!el) return;
  if (S.ghostMode === 'off') { el.textContent = 'No lap to drive against.'; return; }
  if (S.ghostMode === 'run' && S.ghostRun) {
    el.innerHTML = 'Chasing <b>' + esc(S.ghostRun.who) + '</b> &middot; ' +
                   fmt(S.ghostRun.time_ms);
    return;
  }
  if (S.ghostMode === 'me') {
    el.textContent = CFG.mode === 'room'
      ? 'Your best lap of this practice session.'
      : (S.bestTime ? 'Your personal best, ' + fmt(S.bestTime) + '.'
                    : 'Drive a lap and it becomes the one to beat.');
    return;
  }
  if (S.ghostMode === 'pole') {
    // Three different facts, and only the last one is a shrug: somebody is on
    // pole and you have their lap, somebody is on pole and it is you, or the
    // session has not had a lap in it yet.
    if (S.pole && S.ghost) {
      el.innerHTML = 'The lap on provisional pole &middot; <b>' +
                     esc(S.pole.name) + '</b> ' + fmt(S.pole.ms);
    } else if (S.pole) {
      el.textContent = 'Provisional pole is yours - nobody to chase yet.';
    } else {
      el.textContent = 'Nobody has set a qualifying lap yet.';
    }
    return;
  }
  // "Nobody has set a time" was said whenever no ghost loaded, which on a
  // track with a full board was simply untrue - the record was there, its
  // replay was not. The two are different facts and only one of them is your
  // problem.
  el.textContent = S.ghost ? 'The fastest lap on this track.'
    : (S.track.record_ms != null ? 'The record here has no replay stored.'
                                 : 'Nobody has set a time here yet.');
}

/**
 * Should the ghost car be on the road right now?
 *
 * In a room it belongs to the two phases you drive alone in - free practice and
 * qualifying - and to neither of the others. A race is against the cars that
 * are actually there, and a translucent extra one drifting through the pack on
 * a line nobody drove is just something else to mistake for a rival, so the
 * ghost is off for the whole race no matter what the setting says.
 *
 * Qualifying is the opposite case and used to be lumped in with the race. It is
 * the session where you are alone against a clock, which is exactly what a
 * ghost is for - and the lap on provisional pole is only a ghost you can chase
 * if it is on the road while there is still time to beat it.
 */
function ghostOn() {
  if (!S.showGhost || !S.ghost) return false;
  if (CFG.mode !== 'room') return true;
  return !S.raceMode && (S.racePhase === 'free' || S.racePhase === 'qualifying');
}

/**
 * Fetch the lap currently on provisional pole.
 *
 * Who is on pole is pushed to the whole room the moment it changes, because it
 * is one line; the lap itself is tens of kilobytes and most of the room is not
 * chasing it, so it is asked for by the people who are.
 */
function loadPoleGhost() {
  S.ghost = null; S.ghostTimes = null;
  if (CFG.mode !== 'room' || !S.socket || !S.pole) return;
  // Chasing yourself is not chasing anybody. Your own best lap of the session
  // is already what `me` means here, and it is the same lap.
  if (CFG.me && S.pole.pid === CFG.me.pid) return;
  S.socket.emit('qual_pole_req', {});
}

/**
 * The two audio switches, which are two switches.
 *
 * Sound is the car and the world; music is the loop under it. They are
 * separate buses inside `Sound`, so one of them off leaves the other alone -
 * driving to your own music with the game muted, or with the engine and
 * nothing over the top of it, are both ordinary ways to play.
 *
 * Both are remembered. A preference you have to set again on every page is one
 * you stop setting, and muting a game is not a per-visit decision.
 */
function setSound(on, opts = {}) {
  S.sound.mute(!on);
  if (opts.remember !== false) rememberFlag('drive.sound', on);
  $('btnSoundState').textContent = on ? 'On' : 'Off';
  $('btnSound').classList.toggle('on', on);
  $('btnSound').setAttribute('aria-pressed', on ? 'true' : 'false');
}

function setMusic(on, opts = {}) {
  S.sound.setMusic(on);
  if (opts.remember !== false) rememberFlag('drive.music', on);
  $('btnMusicState').textContent = on ? 'On' : 'Off';
  $('btnMusic').classList.toggle('on', on);
  $('btnMusic').setAttribute('aria-pressed', on ? 'true' : 'false');
  // On announces the song; off takes the card with it rather than leaving a
  // panel naming music that has stopped.
  if (on) showNowPlaying(); else hideNowPlaying();
}

// ---------------------------------------------------------------------------
// Now playing
// ---------------------------------------------------------------------------
//
// A card on the right naming the song and who made it, which is a credit
// before it is a feature: this music is other people's work, linked back to the
// video it came from. So the whole card is an anchor, it opens in a new tab
// (leaving mid-lap would be a strange thing for a credit to do), and it says
// the artist and title exactly as the manifest does.
//
// It shows on entering a track with the music already on, and on turning the
// music on - the two moments the answer to "what is this?" changes - then goes
// away on its own. It never shows with the music off.

const NOW_PLAYING_MS = 6500;
let nowPlayingTimer = null;

function showNowPlaying() {
  const el = $('nowPlaying');
  if (!el) return;
  const song = S.sound.currentSong();
  // No song for this track (Figure Eight, a draft, a user-made track), or the
  // manifest has not landed yet. In the second case `onsong` calls us back.
  if (!song) { hideNowPlaying(); return; }
  $('npTitle').textContent = song.title || '';
  $('npArtist').textContent = song.artist || '';
  $('npArtist').style.display = song.artist ? '' : 'none';
  // A song with no link is still a credit; it just is not a link.
  if (song.url) { el.href = song.url; el.removeAttribute('aria-disabled'); }
  else { el.removeAttribute('href'); el.setAttribute('aria-disabled', 'true'); }
  el.classList.add('show');
  clearTimeout(nowPlayingTimer);
  nowPlayingTimer = setTimeout(hideNowPlaying, NOW_PLAYING_MS);
}

function hideNowPlaying() {
  const el = $('nowPlaying');
  if (!el) return;
  clearTimeout(nowPlayingTimer);
  el.classList.remove('show');
}

// ---------------------------------------------------------------------------
// Frame rate and ping
//
// Two readouts and two switches, because they answer two questions and only one
// of them is about the network. Both off unless asked for: a number over the road
// is something you go looking for, not something everybody should be given.
//
// The card is in the top-left column *above* the position card, which is the one
// placement nothing can push around - the position card appears when there are
// rivals on the road, so a readout under it would move at the green light.
// ---------------------------------------------------------------------------

/** Frames are counted over a window rather than taken from one gap.
 *
 *  `1 / dt` off a single frame is a number that flickers through a range of
 *  twenty even on a machine holding a steady rate, because it reports the jitter
 *  between two particular frames. Averaging over half a second reports what you
 *  would call the frame rate. */
const FPS_WINDOW_MS = 500;
let fpsFrames = 0;
let fpsSince = 0;

function fpsTick(now) {
  fpsFrames++;
  if (!fpsSince) { fpsSince = now; return; }
  const span = now - fpsSince;
  if (span < FPS_WINDOW_MS) return;
  const fps = Math.round(fpsFrames * 1000 / span);
  fpsFrames = 0;
  fpsSince = now;
  if (!S.showFps) return;
  // Amber under the 60 the car is stepped at twice over, red under 30 - the two
  // points where what you are seeing stops being what the physics is doing.
  setMeter('fps', fps, fps < 30 ? 'bad' : (fps < 55 ? 'warn' : ''));
}

/** How often the round trip is measured. Two seconds is often enough to watch a
 *  connection go bad and rare enough to be nothing: it is one request that does
 *  no work, and it only runs at all while the readout is switched on. */
const PING_EVERY_MS = 2000;
let pingTimer = null;

async function pingOnce() {
  const t0 = performance.now();
  try {
    // `cache: 'no-store'` matters more than it looks: a cached response is
    // answered by the browser in under a millisecond and the readout would
    // proudly report a 0ms connection to a server that is not there.
    const r = await fetch('/api/ping', { cache: 'no-store' });
    if (!r.ok) throw new Error('bad status');
  } catch (e) {
    setMeter('ping', null, 'bad');       // offline, or the server is gone
    return;
  }
  const ms = Math.round(performance.now() - t0);
  setMeter('ping', ms, ms > 250 ? 'bad' : (ms > 120 ? 'warn' : ''));
}

function startPinging() {
  if (pingTimer) return;
  pingOnce();
  pingTimer = setInterval(pingOnce, PING_EVERY_MS);
}

function stopPinging() {
  if (pingTimer) clearInterval(pingTimer);
  pingTimer = null;
}

/** One row of the card. `null` reads as `--`, which is what an unknown looks
 *  like - and it occupies the same width as a number, so nothing shifts. */
function setMeter(which, value, cls) {
  const el = $(which === 'fps' ? 'fpsVal' : 'pingVal');
  if (!el) return;
  el.textContent = value == null ? '--' : String(value);
  el.className = cls || '';
}

/** Whether the card is there at all, and which rows are in it.
 *
 *  The rows are hidden individually, so with one switch on it takes the top slot
 *  rather than leaving a gap where the other would have been. */
function syncMeters() {
  const card = $('meters');
  if (!card) return;
  $('meterFps').style.display = S.showFps ? '' : 'none';
  $('meterPing').style.display = S.showPing ? '' : 'none';
  card.style.display = (S.showFps || S.showPing) ? '' : 'none';
}

const FOV = { narrow: 58, normal: 66, wide: 76 };
// The three local switches added with the grouped settings sheet: state key,
// storage key, button, and what turning it applies to.
const SWITCHES = {
  showMap: { key: 'drive.minimap', btn: 'btnMap',
             // The map's own card and not `.maprow`: on touch the race position
             // lives in that row too (`moveItemsToPad`).
             apply: (on) => { $('minimap').closest('.card').style.display = on ? '' : 'none'; } },
};

function setSwitch(name, on, opts = {}) {
  const sw = SWITCHES[name];
  S[name] = on;
  if (!opts.quiet) rememberFlag(sw.key, on);
  sw.apply(on);
  $(sw.btn).classList.toggle('on', on);
  $(sw.btn).setAttribute('aria-pressed', on ? 'true' : 'false');
}

function wireChoice(id, attr, fn) {
  $(id).querySelectorAll('[data-' + attr + ']').forEach(b => {
    b.onclick = () => fn(b.dataset[attr]);
  });
}

function markChoice(id, attr, v) {
  $(id).querySelectorAll('[data-' + attr + ']').forEach(b => {
    b.classList.toggle('on', b.dataset[attr] === v);
  });
}

function setFov(v, opts = {}) {
  S.fov = v;
  S.renderer.baseFov = FOV[v];
  if (!opts.quiet) rememberPref('drive.fov', v);
  markChoice('fovOpts', 'fov', v);
}

function setUnits(v, opts = {}) {
  S.units = v;
  if (!opts.quiet) rememberPref('drive.units', v);
  $('speedUnit').textContent = v === 'mph' ? 'mph' : 'km/h';
  markChoice('unitOpts', 'units', v);
}

const VOLUMES = {
  sfxVolume: { key: 'drive.sfxvol', el: 'sfxVol', set: 'setSfxVolume' },
  musicVolume: { key: 'drive.musicvol', el: 'musicVol', set: 'setMusicVolume' },
};

function setVolume(k, v, opts = {}) {
  const vol = VOLUMES[k];
  S[k] = v;
  $(vol.el).style.setProperty('--v', Math.round(v * 100) + '%');
  // sound.js carries no cache token either; an hour-old copy has no sliders.
  if (S.sound[vol.set]) S.sound[vol.set](v);
  if (!opts.quiet) rememberPref(vol.key, String(v));
}

/** Graphics quality is about the machine, not the person, so it stays local. */
function setQuality(q, opts = {}) {
  const changed = q !== S.quality;
  S.quality = q;
  // render.js carries no cache token, so an hour-old copy may not have this.
  if (S.renderer.setQuality) S.renderer.setQuality(q);
  if (!opts.quiet) rememberPref('drive.quality', q);
  $('qualityOpts').querySelectorAll('[data-quality]').forEach(b => {
    b.classList.toggle('on', b.dataset.quality === q);
  });
  if (!opts.quiet && changed) toast('Graphics: ' + q[0].toUpperCase() + q.slice(1));
}

function setFpsOn(on, opts = {}) {
  S.showFps = on;
  if (opts.remember !== false) rememberFlag('drive.fps', on);
  $('btnFpsState').textContent = on ? 'On' : 'Off';
  $('btnFps').classList.toggle('on', on);
  $('btnFps').setAttribute('aria-pressed', on ? 'true' : 'false');
  if (!on) setMeter('fps', null, '');
  syncMeters();
}

function setPingOn(on, opts = {}) {
  S.showPing = on;
  if (opts.remember !== false) rememberFlag('drive.ping', on);
  $('btnPingState').textContent = on ? 'On' : 'Off';
  $('btnPing').classList.toggle('on', on);
  $('btnPing').setAttribute('aria-pressed', on ? 'true' : 'false');
  // Nothing is polled while nobody is reading it.
  if (on) startPinging(); else { stopPinging(); setMeter('ping', null, ''); }
  syncMeters();
}

// ---------------------------------------------------------------------------
// The board, in the game
// ---------------------------------------------------------------------------

/**
 * Stopped if anything is open on top of the track, and only when alone.
 *
 * Derived in one place from what is actually on screen rather than set by each
 * panel as it opens: with four panels each assigning it, closing any one of
 * them unpaused a game with another still open, and the car would start rolling
 * behind the sheet you were reading.
 *
 * In a room the world keeps turning whatever you have open - the other cars are
 * real people and they are not waiting for you.
 */
function syncPaused() {
  const anyOpen = S.menuOpen || S.helpOpen ||
                  $('boardOv').style.display !== 'none' ||
                  $('tracksOv').style.display !== 'none' ||
                  $('savesOv').style.display !== 'none' ||
                  S.garageOpen;
  S.paused = anyOpen && CFG.mode === 'solo';
  if (anyOpen) S.thumbGo = false;
  // A portal wants to know when the player is actually playing rather than
  // reading a sheet, and this is already the one place that question is
  // answered - deriving it a second time is how the two would come to disagree.
  // `anyOpen` and not `S.paused`: a panel open during a race does not pause the
  // game, but the player is still looking at a menu rather than at the road.
  // `DrivePortal` is a no-op everywhere except inside a portal's frame.
  if (window.DrivePortal) {
    if (anyOpen) window.DrivePortal.gameplayStop();
    else window.DrivePortal.gameplayStart();
  }
}

function toggleBoard(force) {
  const on = force != null ? force : $('boardOv').style.display === 'none';
  if (on) closeOtherPanels('board');
  $('boardOv').style.display = on ? '' : 'none';
  S.picking = false;
  syncPaused();
  if (!on) return;
  $('boardTitle').textContent = S.track.name;
  $('boardDetail').innerHTML = '';
}

async function openBoard() {
  // `toggleBoard(true)` closes settings itself now, along with the other two -
  // the hand-wired `toggleMenu(false)` that used to be here was the only pair
  // anybody had got round to.
  toggleBoard(true);
  const list = $('boardList');
  list.innerHTML = '<p class="muted empty">Loading…</p>';
  let rows = [];
  try {
    const r = await fetch('/api/board/' + S.track.slug);
    rows = (await r.json()).rows || [];
  } catch (e) {
    list.innerHTML = '<p class="muted empty">Could not load the board.</p>';
    return;
  }
  S.board = rows;
  if (!rows.length) {
    list.innerHTML = '<p class="muted empty">No times yet.</p>';
    return;
  }
  list.innerHTML = rows.map((row, i) => `
    <button class="brow${row.me ? ' me' : ''}" data-row="${i}">
      <span class="brow-pos">${i + 1}</span>
      <span class="medal ${row.medal || 'none'}"></span>
      <span class="brow-name">${esc(row.name)}</span>
      <span class="brow-ms">${fmt(row.time_ms)}</span>
    </button>`).join('');
  list.querySelectorAll('[data-row]').forEach(b => {
    b.onclick = () => showBoardRow(parseInt(b.dataset.row, 10));
  });
}

/**
 * One lap, opened.
 *
 * The splits are the reason to open it: a time on its own says somebody was
 * faster, and the splits say *where*. They are shown against your own PB's
 * splits when you have them, since the gap per sector is the only part of
 * somebody else's lap you can actually do something with.
 */
function showBoardRow(i) {
  const row = (S.board || [])[i];
  if (!row) return;
  if (S.picking && S.watch && row.has_ghost) { watchGhost(row); return; }
  $('boardList').querySelectorAll('.brow').forEach((el, n) =>
    el.classList.toggle('open', n === i));
  const mine = S.mySplits || [];
  const splits = row.splits || [];
  const rows = splits.map((ms, n) => {
    const ref = mine[n];
    const d = ref != null ? ms - ref : null;
    return `<div class="sp">
      <span>CP ${n + 1}</span><b>${fmt(ms)}</b>
      <i class="${d == null ? '' : (d <= 0 ? 'ahead' : 'behind')}">${
        d == null ? '' : fmtDelta(d)}</i></div>`;
  }).join('');
  $('boardDetail').innerHTML = `
    <div class="bd-head">
      <div class="bd-time">${fmt(row.time_ms)}</div>
      <div class="bd-who"><span class="medal ${row.medal || 'none'}"></span>${esc(row.name)}</div>
    </div>
    <div class="bd-splits">${rows || ''}</div>
    ${row.has_ghost ? `<div class="bd-actions">
      <button class="btn" data-race="${row.id}">Race this Ghost</button>
      <button class="btn dark" data-watch="${row.id}">${
        S.watch && S.watch.laps ? 'Compare' : 'Watch Replay'}</button>
      <button class="btn ghost bd-share" data-share="${row.id}">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="9" y="9" width="11" height="11" rx="2.2"/>
          <path d="M15 5.6A2.6 2.6 0 0 0 12.4 3H6.6A2.6 2.6 0 0 0 4 5.6v5.8A2.6 2.6 0 0 0 6.6 14"/>
        </svg>Share</button>
    </div>` : ''}`;
  const detail = $('boardDetail');
  const race = detail.querySelector('[data-race]');
  const watch = detail.querySelector('[data-watch]');
  const share = detail.querySelector('[data-share]');
  if (share) share.onclick = () => shareBoardRow(row);
  if (race) race.onclick = () => raceGhost(row);
  if (watch) watch.onclick = () => watchGhost(row);
}

async function fetchGhost(id) {
  const r = await fetch('/api/ghost/' + S.track.slug + '?who=' + id);
  const d = await r.json();
  return d && d.ghost ? d : null;
}

async function raceGhost(row) {
  const d = await fetchGhost(row.id).catch(() => null);
  if (!d) { toast('Could not load that ghost'); return; }
  useGhost(d.ghost, d.hz || GHOST_RATE, d.color, d.livery);
  S.ghostRun = { id: row.id, who: d.who, time_ms: d.time_ms };
  setGhostMode('run', { quiet: true });
  toggleBoard(false);
  toast('Chasing ' + d.who + '  ' + fmt(d.time_ms));
  resetToStart();
}

// ---------------------------------------------------------------------------
// Watching somebody's lap
// ---------------------------------------------------------------------------
//
// A replay is not a run: there is no car of yours in it, the clock is theirs and
// so is the speed. So watching takes the whole driving HUD away and gives the
// camera to the ghost, rather than trying to be both at once. It loops, because
// the interesting part of somebody's lap is rarely the first corner.

async function watchGhost(row) {
  // Watching parks your car and stops your pose going out, so in the middle of
  // a race it would leave a stationary obstacle on the track with your name on
  // it while everyone else is still driving.
  if (S.raceMode) { toast('Not while the race is on'); return; }
  const d = await fetchGhost(row.id).catch(() => null);
  if (!d) { toast('Could not load that lap'); return; }
  toggleBoard(false);
  // Already watching a lap: this one goes on the road beside it, and the lap
  // the camera is on is the one that stays.
  const w = S.watch;
  const base = w && w.laps && (w.laps[w.at] || w.laps[0]);
  watchLaps(base && base.id !== d.id ? [base, d] : [d]);
}

/**
 * One lap, watched: a replay of a single car.
 *
 * **The livery goes through, not just the colour.** It is somebody else's lap,
 * and `/api/ghost` answers with their whole car - so dropping it here put their
 * body colour on a car with stock wheels, no stripe and a matte finish, which is
 * nobody's car. The ghost you *chase* off the same endpoint never had this
 * problem, so the two ways of looking at one lap disagreed about whose car it
 * was.
 *
 * The splits come through with it and are used rather than re-derived: they are
 * the times the game stamped as that lap was driven, and `replayGates` only has
 * to guess when there are none.
 */
function startWatching(frames, hz, meta) {
  watchLaps([{ ...meta, ghost: frames, hz }]);
}

/**
 * One lap off the board, or two of them side by side. Each is what
 * `/api/ghost` answered with, and they are kept on the replay so a second lap
 * can be added to the one already playing.
 */
function watchLaps(ds) {
  const a = ds[0], b = ds[1];
  startReplay(ds.map(d => ({ frames: d.ghost, hz: d.hz || GHOST_RATE,
                             name: d.who || 'Replay', color: d.color,
                             livery: d.livery, ms: d.time_ms, splits: d.splits })),
              // What to hand somebody who wants to see this. The board's own
              // share link, which `openRequestedLap` is the other end of - a lap
              // is a row rather than a page, so this is the only address it has.
              { share: a.id != null ? lapLink(a.id, a.time_ms) +
                         (b && b.id != null ? '&vs=' + b.id : '') : null,
                laps: ds });
}

/**
 * Compare, on the bar: the board, with a row being the whole of the choice.
 * `S.picking` is what makes a press on a row add that lap rather than open it,
 * and closing the board is what takes it back.
 */
function pickCompare() {
  openBoard();
  S.picking = true;
  $('boardTitle').textContent = 'Compare with';
}

// The playback speeds, slowest first. 0.1 is for one corner's hands and 4 is for
// finding the corner. A list rather than a range, because a speed you scrubbed
// to is a speed nobody chose - and because these seven read as numbers.
const REPLAY_RATES = [0.1, 0.25, 0.5, 1, 1.5, 2, 4];

/**
 * Play these cars back together.
 *
 * One car is a lap off the leaderboard; several are a whole race, and they run
 * on one clock because that is what they were recorded on - frame *n* of every
 * car in a race is the same instant, so watching from inside the pack shows
 * the pack. The camera belongs to one of them at a time and you can move it,
 * which is the only thing "from all perspectives" needs to mean.
 */
function startReplay(cars, opts = {}) {
  stopWatching();
  const built = cars.filter(c => c.frames && c.frames.length > 1).map(c => {
    const color = c.color || '#ffd96b';
    // The livery is on the stored race, so a replay shows the cars as they were
    // that afternoon. A race recorded before the garage has none and falls back
    // to its colour, which is exactly the car it was driven in.
    const view = new CarView(S.renderer.scene, c.livery || color);
    view.setLabel(opts.swarm ? '' : c.name || 'Driver', view.plateColor);
    const g = new Ghost(c.frames, c.hz || GHOST_RATE);
    return { g, view, prev: null, name: c.name || 'Driver', color, ms: c.ms, pid: c.pid,
             // Its air, and the boosts to put in it. One `Draft` each, the way
             // every rival on a live track has one - the streaks have to fly
             // their own run out and cannot be shared between cars.
             fx: S.renderer.makeDraft(), air: null, tl: recordedTimeline(g),
             // When this car went through each checkpoint, in seconds: what T
             // goes back to, and where the ticks on the scrubber are.
             gates: replayGates(g, c.splits),
             // Whether its frames carry the ninth value. A lap driven since the
             // input byte existed knows what the driver pressed; anything older,
             // and every race replay - built from the live pose stream, which
             // has never carried inputs - does not, and the pad says which of
             // the two it is drawing rather than passing off a guess as a fact.
             //
             // **Asked of `Ghost.at`, not of the frames.** They are the same
             // answer whenever the two files agree, and they are not the same
             // answer while a browser is holding a cached `course.js` from
             // before `at` carried the ninth value through: the frames arrive
             // fresh from `/api/ghost` and say *recorded*, and every sample the
             // pad then reads is eight wide. Measuring the path that is
             // actually used means the label can be wrong about nothing.
             recorded: (g.at(0) || []).length > 8,
             sAt: opts.swarm ? progressOf(g) : null };
  });
  if (!built.length) { toast('That replay is empty'); return; }
  S.watch = {
    cars: built, at: 0, t: 0,
    dur: Math.max(...built.map(c => c.g.duration)),
    // The camera's car. The pose half is read off the recording every frame; the
    // two boosts are copied off that car's own air below, because
    // `Renderer.follow` reads them for the seven degrees of FOV a boost is worth
    // and a pose carries neither.
    subject: { pos: new THREE.Vector3(), fwd: new THREE.Vector3(0, 0, -1),
               up: new THREE.Vector3(0, 1, 0), speed: 0, grounded: true,
               padBoost: 0, slipBoost: 0 },
    title: opts.title || null,
    swarm: !!opts.swarm,
    share: opts.share || null,
    laps: opts.laps || null,
    items: opts.items || null,
    itemsHz: opts.hz || GHOST_RATE,
    shotMeshes: new Map(),
    playing: true,
    rate: 1,
    // The last byte the pad drew, so it is only touched when it changes: nine
    // elements and a class each, sixty times a second, for a byte that moves a
    // handful of times a corner.
    shown: -1,
  };
  S.car.frozen = true;
  S.view.setVisible(false);
  S.sound.setModel(built[0].view.model);
  document.body.classList.add('watching');
  renderWatchBar();
  renderRates();
  $('watchBar').style.display = '';
  // The map is the track rather than the run, so it belongs to a replay as much
  // as to a lap of your own - and it is what makes the four buttons above it
  // mean anything. The frame loop returns early for a replay, so the replay
  // branch draws it, and this is the first one.
  drawMinimap();
  syncWatchUi();
}

/**
 * When this car passed each checkpoint, in seconds.
 *
 * The stored splits are the answer wherever there are any: they are the clock
 * the game stamped at the moment of each crossing, and nothing derived can beat
 * that. A race replay has none - `/api/race` carries poses and finishing times
 * and nothing else - so they are found instead, by walking the recording along
 * the ribbon and asking where it first got past each gate.
 *
 * **Along the ribbon rather than through the gate planes.** `Run.update`'s gate
 * test needs the car inside a gate's mouth on two consecutive samples, which is
 * true 120 times a second and not true at 15Hz: a car doing 200 covers most of
 * four units between frames and would step straight over one. Arclength is
 * monotone and cannot be missed.
 */
function replayGates(ghost, splits) {
  if (splits && splits.length) return splits.map(ms => ms / 1000);
  if (!S.course || !S.built) return [];
  const gates = S.course.checkpoints();
  if (!gates.length) return [];
  // Each gate's own distance along the centreline, found once and globally: a
  // gate is a fixed point rather than a car that was somewhere a moment ago, so
  // `locate`'s forward-biased window has nothing to offer it.
  const line = S.built.line, sArr = S.course.s;
  const gateS = gates.map(g => {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < line.length; i++) {
      const p = line[i].p;
      const d = (p[0] - g.p[0]) ** 2 + (p[1] - g.p[1]) ** 2 + (p[2] - g.p[2]) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    return sArr[best];
  });
  // `locate` keeps its hint on the course, and the live car is about to want it
  // back where it was.
  const hint = S.course.hint;
  S.course.resetHint(0);
  const out = [];
  const pos = new THREE.Vector3();
  // **Every lap, on a circuit.** Distance along the ribbon starts again at the
  // line, so the furthest-reached of it stopped at the end of lap one and a
  // three-lap race had checkpoints on its first third only. Unwrapped here:
  // a drop of more than half a lap is the line, and the lap count goes up.
  const closed = !!(S.track && S.track.closed), total = S.course.total;
  let next = 0, bestS = 0, lap = 0, prevS = null;
  const laps = [];
  for (let i = 0; i < ghost.frames.length; i++) {
    const f = ghost.frames[i];
    pos.set(f[0], f[1], f[2]);
    const sNow = S.course.locate(pos).s;
    if (closed) {
      // On the grid behind the line reads as nearly a whole lap done.
      if (prevS === null && sNow > total / 2) lap = -1;
      else if (prevS !== null && prevS - sNow > total / 2) {
        lap++;
        if (lap > 0) laps.push(i / ghost.hz);
      } else if (prevS !== null && sNow - prevS > total / 2) lap--;
      prevS = sNow;
    }
    bestS = Math.max(bestS, lap * total + sNow);
    const lapOf = (k) => Math.floor(k / gateS.length);
    while (bestS >= gateS[next % gateS.length] + lapOf(next) * total) {
      out.push(i / ghost.hz);
      next++;
      if (!closed && next >= gateS.length) break;
    }
    if (!closed && next >= gateS.length) break;
  }
  S.course.resetHint(hint);
  out.laps = laps;
  return out;
}

/** Whose eyes you are watching through, and the buttons to change them. */
function renderWatchBar() {
  const w = S.watch;
  if (!w) return;
  const me = w.cars[w.at];
  $('watchWho').textContent = (w.title ? w.title + ' - ' : '') + me.name;
  // A second lap is a thing a lap off the board can have. A race already has
  // its field, and the swarm is everybody.
  $('btnWatchCompare').style.display = w.laps && CFG.mode !== 'replay' ? '' : 'none';
  $('watchTotal').textContent = fmt(w.dur * 1000);
  // A replay with no address is one nobody else can open - a ghost handed over
  // by a room, say - so it is not offered rather than offered and broken.
  const sh = $('btnWatchShare');
  if (sh) sh.style.display = w.share ? '' : 'none';
  // Said once, under the pad, and only where it is not the truth: a lap that
  // recorded its inputs needs no label, because a pad that never explains itself
  // is a pad you can believe.
  const est = $('padEst');
  if (est) est.style.display = me.recorded ? 'none' : '';
  drawScrubTicks();
  const bar = $('watchCars');
  if (!bar) return;
  // One car is not a choice of camera, so it is not offered as one.
  const many = w.cars.length > 1 && !w.swarm;
  // A lap off the board always has its chip, so a second one arriving fills a
  // place rather than adding a row.
  const chips = many || !!w.laps;
  bar.style.display = chips ? '' : 'none';
  document.body.classList.toggle('watch-laps', !!w.laps);
  // A phone drops the "Watching X" caption when the chips are up, because they
  // name everybody and light the one the camera is on - the same sentence twice,
  // on the screen with the least room for it. Said as a class rather than read
  // back off the chips' own `display`, so there is one place that knows.
  document.body.classList.toggle('watch-many', many);
  if (!chips) { bar.innerHTML = ''; return; }
  bar.innerHTML = w.cars.map((c, i) => `
    <button class="wcar${i === w.at ? ' on' : ''}" data-cam="${i}">
      <span class="st-dot" style="background:${esc(c.color)}"></span>
      <span class="wcar-name">${esc(c.name)}</span>
      <i>${c.ms != null ? fmt(c.ms) : 'DNF'}</i>
    </button>`).join('');
  bar.querySelectorAll('[data-cam]').forEach(b => {
    b.onclick = () => watchFrom(parseInt(b.dataset.cam, 10));
  });
}

/**
 * The checkpoints, on the bar.
 *
 * They are what makes a scrubber readable: an undifferentiated bar of lap is
 * something you hunt along, and four ticks turn it into sectors you can aim at.
 * Taken off the camera car, because in a race replay everybody went through at
 * a different time and the bar belongs to whoever you are watching.
 */
function drawScrubTicks() {
  const el = $('scrubTicks');
  const w = S.watch;
  if (!el || !w) return;
  const c = w.cars[w.at];
  const mark = (t, cls) =>
    `<i${cls} style="left:${(Math.min(t, w.dur) / w.dur * 100).toFixed(3)}%"></i>`;
  el.innerHTML = w.dur > 0
    ? c.gates.map(t => mark(t, '')).join('') + (c.gates.laps || []).map(t => mark(t, ' class="lap"')).join('')
    : '';
}

/** The seven speeds, as buttons. Built once; only the lit one moves after. */
function renderRates() {
  const el = $('rateList');
  if (!el) return;
  el.innerHTML = REPLAY_RATES.map(r =>
    `<button class="rate" data-rate="${r}">${r}x</button>`).join('');
  el.querySelectorAll('[data-rate]').forEach(b => {
    b.onclick = () => { setReplayRate(parseFloat(b.dataset.rate)); toggleRates(false); };
  });
}

/** Move the camera to another car, without moving the clock. */
function watchFrom(i) {
  const w = S.watch;
  if (!w || !w.cars[i]) return;
  w.at = i;
  w.cars[i].prev = null;      // its speed is measured between frames, so restart it
  w.shown = -1;
  S.sound.setModel(w.cars[i].view.model);
  renderWatchBar();
}

function stopWatching() {
  if (!S.watch) return;
  for (const c of S.watch.cars) { c.view.dispose(); c.fx.dispose(); }
  if (S.watch.left) S.watch.left.dispose();
  for (const m of S.watch.shotMeshes.values()) S.renderer.scene.remove(m);
  S.watch = null;
  S.car.frozen = false;
  S.view.setVisible(true);
  S.sound.setModel(S.view.model);
  document.body.classList.remove('watching', 'watch-many', 'watch-laps');
  $('watchBar').style.display = 'none';
  toggleRates(false);
  // The pad holds whatever the last frame lit, and nothing but the class on the
  // body hides it - so a key left glowing would be sitting there waiting for the
  // next replay to disagree with it.
  paintInputs(0);
  // On the replay page there is no run to go back to - the whole page is the
  // replay - so leaving it is leaving the page. Back to the room if the watcher
  // is still in one, which after watching a race from a room they are: leaving
  // for a replay is a soft disconnect and the seat outlives it (`_seated_room`).
  // If the room went while they watched, `/room/<code>` sends them on to the
  // lobby list by itself, so this needs no second opinion about whether it is
  // still there - which is just as well, since it would be out of date by the
  // time the page loaded anyway.
  if (CFG.mode === 'replay') {
    location.href = CFG.backRoom ? '/room/' + CFG.backRoom : '/lobbies';
    return;
  }
  resetToStart();
}

/**
 * The play button, the scrubber and the speed menu.
 *
 * **Pointer events and not mouse ones**, because this is the one new control
 * that has to work under a thumb as well as a cursor, and `setPointerCapture` is
 * what lets a drag carry on past the ends of a 200px bar - which every drag on
 * a bar that short does. Without it a scrub that leaves the track stops dead
 * where the pointer left, which reads as the bar being broken rather than as the
 * drag being over.
 *
 * A drag pauses on the way in and does **not** start playing again on the way
 * out. You stopped to look at something.
 */
function wireTransport() {
  const play = $('btnPlay');
  if (play) play.onclick = () => watchPlay(!(S.watch && S.watch.playing));
  const rate = $('btnRate');
  if (rate) rate.onclick = () => toggleRates();
  const bar = $('scrub');
  if (!bar) return;
  let dragging = false;
  const to = (e) => {
    const w = S.watch;
    if (!w) return;
    const r = bar.getBoundingClientRect();
    const u = r.width > 0 ? (e.clientX - r.left) / r.width : 0;
    watchSeek(Math.max(0, Math.min(1, u)) * w.dur);
  };
  bar.addEventListener('pointerdown', (e) => {
    if (!S.watch) return;
    e.preventDefault();
    dragging = true;
    S.watch.playing = false;
    bar.setPointerCapture(e.pointerId);
    to(e);
  });
  bar.addEventListener('pointermove', (e) => { if (dragging) to(e); });
  const end = (e) => {
    if (!dragging) return;
    dragging = false;
    try { bar.releasePointerCapture(e.pointerId); } catch (err) { /* already gone */ }
  };
  bar.addEventListener('pointerup', end);
  bar.addEventListener('pointercancel', end);
}

// ---------------------------------------------------------------------------
// Driving the replay
// ---------------------------------------------------------------------------
//
// A replay used to be a clock that ran and looped, which is all a ghost needs
// and much less than watching somebody's lap wants: the corner you are trying to
// see goes past in a fifth of a second, and the only way back to it was to sit
// through the rest of the lap. So it is a transport now - play, a scrubber and a
// speed - and those three are one piece of state (`playing`, `t`, `rate`) that
// everything else reads. Nothing writes `w.t` except `watchSeek` and the one
// line in `updateWatch` that advances it.

/** Move the clock. Every seek in the game goes through here. */
function watchSeek(t, opts = {}) {
  const w = S.watch;
  if (!w) return;
  w.t = Math.max(0, Math.min(w.dur, t));
  // A car's speed is measured from the frame before this one, and a jump has no
  // frame before it. Left alone it reads the distance jumped as speed, which is
  // a scrub to the far end heard as an engine at several thousand km/h.
  for (const c of w.cars) c.prev = null;
  w.shown = -1;
  // Landing exactly on the flag with the transport still running would play one
  // frame and stop again. Arriving at the end is the end.
  if (w.t >= w.dur && opts.play !== true) w.playing = false;
  if (opts.play === true) w.playing = true;
  syncWatchUi();
}

function watchPlay(on) {
  const w = S.watch;
  if (!w) return;
  // Play at the flag starts it again, which is what the button looks like it
  // should do. The alternative is a button that does nothing.
  if (on && w.t >= w.dur - 1e-6) { watchSeek(0, { play: true }); return; }
  w.playing = !!on;
  syncWatchUi();
}

function setReplayRate(r) {
  const w = S.watch;
  if (!w) return;
  w.rate = r;
  syncWatchUi();
}

/** Up and down the seven, rather than to the nearest round number. */
function stepReplayRate(dir) {
  const w = S.watch;
  if (!w) return;
  const i = REPLAY_RATES.indexOf(w.rate);
  const j = Math.max(0, Math.min(REPLAY_RATES.length - 1, (i < 0 ? 3 : i) + dir));
  setReplayRate(REPLAY_RATES[j]);
  toast(REPLAY_RATES[j] + 'x');
}

function toggleRates(force) {
  const el = $('rateList');
  if (!el) return;
  const on = force != null ? force : el.style.display === 'none';
  el.style.display = on ? '' : 'none';
  const b = $('btnRate');
  if (b) b.classList.toggle('on', on);
}

/**
 * The bar, brought up to date with the state above it.
 *
 * One function rather than each caller touching whatever it happens to have
 * changed, for `syncPaused`'s reason: the transport is three pieces of state
 * with six ways in, and a play button that is a lie because one of them forgot
 * is the failure this shape cannot have.
 */
function syncWatchUi() {
  const w = S.watch;
  if (!w) return;
  const at = Math.min(w.t, w.dur);
  $('watchClock').textContent = fmt(at * 1000);
  const pct = (w.dur > 0 ? at / w.dur * 100 : 0).toFixed(3) + '%';
  const fill = $('scrubFill');
  if (fill) fill.style.width = pct;
  const sc = $('scrub');
  if (sc) {
    // The knob rides a custom property rather than its own `left`, so the fill
    // and the thing on the end of it are one number and cannot come apart.
    sc.style.setProperty('--at', pct);
    sc.setAttribute('aria-valuenow', at.toFixed(2));
    sc.setAttribute('aria-valuetext', fmt(at * 1000));
  }
  const play = $('btnPlay');
  if (play) {
    play.classList.toggle('paused', !w.playing);
    play.title = w.playing ? 'Pause (Space)' : 'Play (Space)';
  }
  const rate = $('rateNow');
  if (rate) rate.textContent = w.rate + 'x';
  const list = $('rateList');
  if (list) list.querySelectorAll('[data-rate]').forEach(b =>
    b.classList.toggle('on', parseFloat(b.dataset.rate) === w.rate));
}

/**
 * Copy a link, and say so.
 *
 * **The clipboard and not `navigator.share`**, which is the one place this
 * deliberately parts company with `replayLap`. That one is a lap of *yours* on a
 * results screen, where the OS sheet is what somebody on a phone means; these
 * two doors are marked with a copy glyph and the word Share, and a button that
 * shows a copy mark and then opens a sheet full of apps is a button that lied
 * about what it does. It also means there is always a toast: the OS sheet is its
 * own feedback and a copy has none, so a silent copy is indistinguishable from a
 * dead button.
 *
 * The fallback is the URL in the toast. A clipboard write can be refused - an
 * insecure origin, a permission, a browser that wants a user gesture it thinks
 * this was not - and a link you can read and select beats a shrug.
 */
async function copyLink(url) {
  try {
    await navigator.clipboard.writeText(url);
    toast('Link copied!');
  } catch (e) {
    toast(url);
  }
}

/** The Share button on the replay bar. */
function shareReplay() {
  const w = S.watch;
  if (w && w.share) copyLink(w.share);
}

/**
 * A link to one lap on the board, which is where `?watch=` is answered.
 *
 * `&t=` is read by nothing. A row's id survives a PB (the row is overwritten),
 * so without it the link to a better lap is the same URL and every chat app
 * shows the unfurl it cached for the old time.
 */
function lapLink(id, ms) {
  return location.origin + '/solo/' + S.track.slug + '?watch=' + id + (ms ? '&t=' + ms : '');
}

function shareBoardRow(row) {
  copyLink(lapLink(row.id, row.time_ms));
}

/** T, on a replay: back to the last checkpoint the driver has been through. */
function watchLastCheckpoint() {
  const w = S.watch;
  if (!w) return;
  const gates = w.cars[w.at].gates;
  // A moment before now, or pressing it while going through a checkpoint would
  // land on the one you are standing on and travel nowhere.
  let to = 0;
  for (const g of gates) if (g < w.t - 0.25) to = g;
  watchSeek(to);
}

/**
 * How fast this car was going at `t`, out of the recording itself.
 *
 * The camera measures speed between the frame it drew last and this one, which
 * is right while the replay is running and has no answer at all the moment it is
 * not: a seek clears `prev` on purpose (a jump measured that way is the distance
 * jumped, which is an engine at several thousand km/h), and a *paused* replay
 * never draws a second frame to measure against. So a scrub landed on a car
 * reading zero - the engine went quiet and the pad dropped the throttle, on a
 * frame where the driver was flat out.
 *
 * The recording knows. One ghost frame ahead over one ghost frame of time, which
 * is the same quantity the camera is estimating and is not an estimate.
 */
function recordedSpeed(g, t) {
  const h = 1 / (g.hz || GHOST_RATE);
  const a = g.at(t), b = g.at(t + h);
  if (!a || !b) return 0;
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / h;
}

/**
 * What the driver's hands were doing at this frame.
 *
 * A lap driven since the ninth value knows, and this is simply that byte. Any
 * older lap, and every race replay, has to be read off the car instead - which
 * is an inference rather than a record, and is why the pad says so underneath.
 *
 *  - **`FLAG.BRAKE` is an input, and it is the only one in the byte.**
 *    `Car.braking` is `(brake && moving forwards) || handbrake` - the driver's
 *    hands rather than what the car ended up doing, which is exactly why it is
 *    what the tail lamps are wired to. Everything below hangs off it.
 *  - **The handbrake is braking *and* sideways.** The two inputs share the one
 *    bit, so which of them it was cannot be read off directly - but a car
 *    slowing on the driver's say-so that is also out of shape is the shape of a
 *    handbrake pull, and one doing it in a straight line is the brake.
 *
 *    **The contrapositive is the valuable half, and it is a proof rather than a
 *    guess**: the handbrake sets `BRAKE` unconditionally, so `BRAKE` clear means
 *    the handbrake is not down. That is what makes this worth drawing at all.
 *    `FLAG.DRIFT` alone is `slip > 0.35`, which any hard corner produces - on
 *    BotTyler's Big Red lap it fires 21 times and the hands are provably off the
 *    key for 19 of them. Reading the slide on its own put a handbrake on nearly
 *    every corner of a lap that used it twice.
 *  - **Throttle** is not braking and moving, the same rule the engine note has
 *    used since a replay first made a noise: there is no third thing a car on
 *    the road can be doing, and a coast through a corner reads as a lift for
 *    exactly as long as it lasts.
 *  - **Steering** is how fast the car is turning about its own vertical, which
 *    is the only place it is written down at all. The deadband keeps a straight
 *    from flickering, and below walking pace it is left alone: a stationary car
 *    turning on its own axis is not a driver steering.
 */
function inputsOf(car, f, dt) {
  if (car.recorded) return f[8] | 0;
  const fl = f[7] | 0;
  let b = 0;
  const speed = car.spd || 0;
  const braking = !!(fl & FLAG.BRAKE);
  if (braking && (fl & FLAG.DRIFT)) b |= IN.HANDBRAKE;
  else if (braking) b |= IN.BRAKE;
  else if (speed > 3) b |= IN.THROTTLE;
  if (car.prevFwd && car.fwdNow && car.upNow && speed > 2 && dt > 1e-4) {
    // Signed yaw about the car's own up axis, so a corner taken upside down on
    // Rainbow Road reads the way the driver's hands did.
    const cross = new THREE.Vector3().crossVectors(car.prevFwd, car.fwdNow);
    const sin = Math.max(-1, Math.min(1, cross.length()));
    const rate = Math.asin(sin) * (cross.dot(car.upNow) < 0 ? -1 : 1) / dt;
    if (rate > 0.35) b |= IN.LEFT;
    else if (rate < -0.35) b |= IN.RIGHT;
  }
  return b;
}

/**
 * Light the keys.
 *
 * Both pads at once and unconditionally: the desktop pad and the phone's pedals
 * are two drawings of one byte, and which of them is on the screen is a media
 * query's business rather than this function's. Cheap, because the caller only
 * calls it when the byte moves.
 */
function paintInputs(b) {
  for (const [id, bit] of INPUT_KEYS) {
    const el = $(id);
    if (el) el.classList.toggle('on', !!(b & bit));
  }
  // Amber on the phone's three, and only there. It is on a *control* over
  // there - under a thumb that asked for one thing and got another - so it has
  // to be obvious a different thing was asked for, or the slide reads as the car
  // misbehaving. The desktop pad is a picture of a keyboard, where a held key is
  // a held key: `.key.on` already says so, and a second colour for one of the
  // five is a distinction to learn for nothing.
  //
  // Each of the three goes amber only while it is *also* being held, which is
  // what it looks like under a real thumb. Without that, one held handbrake
  // lights both arrows at once and the pad says the driver is turning two ways.
  const drift = !!(b & IN.HANDBRAKE);
  for (const [id, bit] of DRIFT_LIT) {
    const el = $(id);
    if (el) el.classList.toggle('drifting', drift && !!(b & bit));
  }
}

// Which element each bit lights. The phone's pedals and arrows are in the same
// list: during a replay they are a readout of somebody else's hands rather than
// controls, and `bindInput` refuses to write `touchDown` while `S.watch` is up,
// so what is left of them is exactly this class.
const INPUT_KEYS = [
  ['kUp', IN.THROTTLE], ['kDown', IN.BRAKE], ['kLeft', IN.LEFT], ['kRight', IN.RIGHT],
  ['kSpace', IN.HANDBRAKE],
  ['tGas', IN.THROTTLE], ['tBrake', IN.BRAKE], ['tLeft', IN.LEFT], ['tRight', IN.RIGHT],
];
// The phone's three, with the bit each has to be holding to go amber. The
// desktop pad's space bar is deliberately not in here - see `paintInputs`.
const DRIFT_LIT = [['tGas', IN.THROTTLE], ['tLeft', IN.LEFT], ['tRight', IN.RIGHT]];

/**
 * What the car was standing on here: a `KIND`, or -1 for nothing within reach.
 *
 * Neither the pad under a car nor the grass under it is in the recording, and
 * neither needs to be: both are places on the track, and the replay knows the
 * track and where the car was. So this is `Car.step`'s own test - the same
 * ground probe, the same "close enough to be standing on it" rule - asked of a
 * pose instead of a simulation, which is why a lap recorded years before any of
 * this existed still lights up on the Costco's travelators and still trails
 * dust through the grass at Spa.
 *
 * **Not flag byte bits.** Adding them would only ever answer for laps driven
 * after the bits, and every race replay - built from the live pose stream -
 * would still have nothing in it.
 */
function surfaceUnder(pos, up) {
  const col = S.built && S.built.collider;
  if (!col) return -1;
  const q = col.ground(pos.x, pos.y, pos.z, up.x, up.y, up.z, T.PROBE);
  return q.hit && q.dist <= T.RIDE_HEIGHT + T.SNAP ? q.kind : -1;
}

/**
 * Everything a recording does not say, worked out once and then read by time:
 * the boosts in it, and what the car was standing on.
 *
 * **A timeline rather than a state machine, and that is the whole design.** A
 * replay is not a simulation: it can be scrubbed, sent back to a checkpoint,
 * paused inside a boost and handed to another car. Anything carried frame to
 * frame is wrong the moment somebody drags the bar - the air missing from a
 * frame that was flat out, and hanging over one that was not. Both of these are
 * a pure function of `t`, so every one of those is right for nothing.
 *
 * It also *has* to be one for the tow: a charge is a wind-up, and the only thing
 * in the recording that says it happened is the payout at the far end of it.
 * Nothing playing forwards can see that coming.
 *
 * **Two questions, from two different places.**
 *
 *  - **The pads and the grass are asked of the track** (`surfaceUnder`), and
 *    the pads are sampled *between* frames as well as on them. The lap was
 *    driven at 120Hz and recorded at 15, and at speed that is three units a
 *    frame - short enough for a pad to sit wholly between two samples, and a
 *    pad missed is a boost that never happens. The grass needs no such care:
 *    it is a place a car *is* rather than a thing it touches, and a car that
 *    was on it for less than a frame was not on it.
 *  - **The tow is read off `FLAG.SLIP`**, which is in every recording and is set
 *    for exactly as long as `slipBoost` is paying (`Car.flags`). A run of the
 *    bit *is* the payout, start and end, with nothing derived at all.
 */
function recordedTimeline(g) {
  const hz = g.hz || GHOST_RATE;
  const fr = (g && g.frames) || [];
  // When the car was over a pad, in the recording's seconds; and which of those
  // are the ones you hear, by `Car.step`'s own rule - a pad re-arms while you
  // stay on it and only fires again once the boost it gave has run out.
  const pads = [], edges = [], slips = [];
  // And what it was standing on at each frame, which is the other thing the
  // track knows and the recording does not: the grass either side of the road
  // is why a car that has run wide is trailing dust. `-1` is a car in the air
  // or off the world entirely, which is standing on nothing.
  const surf = [];
  const q = new THREE.Quaternion(), up = new THREE.Vector3();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), at = new THREE.Vector3();
  let run = null;
  for (let i = 0; i < fr.length; i++) {
    const f = fr[i], t = i / hz, fl = f[7] | 0;
    if (fl & FLAG.SLIP) {
      // Half-open, and the end is where the bit goes out rather than the last
      // frame it was on: the boost is still paying across that frame.
      if (!run) slips.push(run = [t, t]);
      run[1] = t + 1 / hz;
    } else {
      run = null;
    }
    // Airborne is not touching, the same rule the simulation uses: a pad is
    // driven over, not flown over - and a car in the air is not on the grass
    // either, however far below it the grass is.
    if (fl & FLAG.AIR) { surf.push(-1); continue; }
    q.set(f[3], f[4], f[5], f[6]).normalize();
    up.set(0, 1, 0).applyQuaternion(q);
    b.set(f[0], f[1], f[2]);
    surf.push(surfaceUnder(b, up));
    const prev = fr[i - 1];
    if (prev) a.set(prev[0], prev[1], prev[2]); else a.copy(b);
    // One probe per two units covered, which is inside the shortest pad in the
    // pool, so nothing that was driven over can hide between two of them. The
    // frame's own place is the last of them, and already asked above.
    const n = Math.max(1, Math.min(8, Math.ceil(a.distanceTo(b) / 2)));
    for (let k = 1; k <= n; k++) {
      at.lerpVectors(a, b, k / n);
      if (surfaceUnder(at, up) !== KIND.BOOST) continue;
      const tt = t - (1 - k / n) / hz;
      const last = pads.length ? pads[pads.length - 1] : -Infinity;
      if (tt - last > T.PAD_BOOST) edges.push(tt);
      pads.push(tt);
      break;
    }
  }
  return { pads, edges, slips, surf, hz };
}

/**
 * The same car with nothing round it, so the streaks in the air fly their run
 * out instead of freezing where a car that stopped existing left them.
 */
function zeroDraft(st) {
  if (st) { st.padBoost = 0; st.slipBoost = 0; st.slipCharge = 0; }
  return st;
}

/** How much pad boost is left at this moment of a recording, in seconds. */
function padBoostAt(tl, t) {
  const p = tl.pads;
  // The latest touch at or before `t`, which is what `padBoost` counts down
  // from - and re-arming while still on a long pad is simply the next touch.
  // Binary, because the Costco is a few hundred of these and this is asked
  // once a car a frame.
  let lo = 0, hi = p.length - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (p[mid] <= t) { best = p[mid]; lo = mid + 1; } else { hi = mid - 1; }
  }
  return best < 0 ? 0 : Math.max(0, T.PAD_BOOST - (t - best));
}

/** Whether a pad is hit in `(from, to]` - the whoosh, and only while playing. */
function padHeardIn(tl, from, to) {
  for (const e of tl.edges) if (e > from && e <= to) return true;
  return false;
}

/** Whether a tow pays out in `(from, to]` - the same whoosh a pad gets. */
function slipStartedIn(tl, from, to) {
  for (const r of tl.slips) if (r[0] > from && r[0] <= to) return true;
  return false;
}

/**
 * The tow at this moment: what is left of a boost, and how full the charge is.
 *
 * The payout is a fact - it is the bit. **The charge is a reconstruction**, and
 * the honest version of one: a tow pays only by filling for `SLIP_CHARGE`
 * unbroken seconds, so a boost at `s` means the driver was in somebody's air at
 * `s - SLIP_CHARGE` and stayed there. What it cannot know is a *stutter* - a
 * charge that half filled, bled and filled again took longer than `SLIP_CHARGE`
 * altogether, so the ramp drawn here is the shortest one that could have
 * produced the boost. It errs late rather than early, which is the right way
 * round: the air never says somebody was in a tow they had not found yet.
 *
 * Drawn at all because it is the half worth watching. The boost is a thing that
 * has already happened; the fill is the second and a half somebody spent
 * deciding to make a move, and a replay is the only place it can be seen at all
 * - the driver winding it up is the one person on the track who cannot.
 */
function slipAt(tl, t) {
  let next = null;
  for (const r of tl.slips) {
    if (t >= r[0] && t < r[1]) return { boost: r[1] - t, charge: 0 };
    if (r[0] > t) { next = r[0]; break; }
  }
  if (next == null) return { boost: 0, charge: 0 };
  return { boost: 0, charge: Math.max(0, Math.min(1, 1 - (next - t) / T.SLIP_CHARGE)) };
}

/**
 * A recorded car, as far as the things that happen around one are concerned.
 *
 * `Draft` wants a car - a place, three axes, a speed and the two tow numbers -
 * and so does `smokeFor`, which wants three more. A recording is not a car, so
 * this is where a frame becomes one. What comes out is the same handful of
 * fields a remote carries over the wire, which is why neither of them needed any
 * idea that one of their cars is a recording.
 */
function recordedCar(into, tl, g, t, p, q) {
  const st = into || { pos: new THREE.Vector3(), fwd: new THREE.Vector3(0, 0, -1),
                       up: new THREE.Vector3(0, 1, 0), right: new THREE.Vector3(1, 0, 0),
                       speed: 0, T, slipBoost: 0, slipCharge: 0, padBoost: 0, respawnIn: 0,
                       grounded: true, offroad: false, slip: 0 };
  st.pos.copy(p);
  st.fwd.set(0, 0, -1).applyQuaternion(q);
  st.up.set(0, 1, 0).applyQuaternion(q);
  st.right.set(1, 0, 0).applyQuaternion(q);
  st.speed = recordedSpeed(g, t);
  const slip = slipAt(tl, t);
  st.slipBoost = slip.boost;
  st.slipCharge = slip.charge;
  st.padBoost = padBoostAt(tl, t);
  const f = g.at(t);
  const fl = f ? (f[7] | 0) : 0;
  // A car off the road and being put back is not a car with air round it, which
  // the effect already knows - it just has to be told, and the byte says so.
  st.respawnIn = (fl & FLAG.RESPAWN) ? 1 : 0;
  st.grounded = !(fl & FLAG.AIR);
  st.offroad = st.grounded && surfaceAt(tl, g, t) === KIND.OFFROAD;
  /*
   * How sideways it was, to the only precision a recording has. `FLAG.DRIFT` is
   * `slip > 0.35` and the smoke wants `slip > 0.3`, so the bit is a shade
   * stricter than the tyres are - a recorded lap smokes on all the slides a
   * driven one does and not on the last sliver of one. Reading it back as a
   * number rather than special-casing the byte is what lets `smokeFor` be the
   * one rule for both.
   */
  st.slip = (fl & FLAG.DRIFT) ? 0.4 : 0;
  return st;
}

/** What the car was standing on at this moment, off the timeline's own pass. */
function surfaceAt(tl, g, t) {
  const i = Math.floor(t * (tl.hz || g.hz || GHOST_RATE));
  return i >= 0 && i < tl.surf.length ? tl.surf[i] : -1;
}

/** Advance the replay and point the camera at whoever it is following. */
function updateWatch(dt) {
  const w = S.watch;
  // The playback rate lives here and nowhere else: everything downstream - the
  // camera, the engine, the clock on the bar - reads `w.t`, so slowing the
  // replay down is one multiplication rather than a rate that every one of them
  // has to remember to divide by.
  const step = w.playing ? dt * w.rate : 0;
  if (step) {
    w.t += step;
    // It stops at the flag rather than looping. A bar that never stops moving
    // cannot be read, and a replay that starts itself again is one you have to
    // catch. Play, or R, puts it back on the line.
    if (w.t >= w.dur) { w.t = w.dur; w.playing = false; }
  }
  for (let i = 0; i < w.cars.length; i++) {
    const c = w.cars[i];
    const f = c.g.at(w.t);
    if (!f) {
      c.view.group.visible = false;
      // A car whose lap is shorter than the replay stops existing partway
      // through, and the one you are watching has to stop being audible with
      // it - nothing else in here would ever move its engine again.
      if (i === w.at) {
        S.sound.engine(0, 0, 0, false);
        S.sound.draft(0, 0);
        // And the camera stops thinking it is on a boosting car, which is seven
        // degrees of FOV it would otherwise hold for the rest of the replay.
        w.subject.padBoost = 0;
        w.subject.slipBoost = 0;
      }
      // And the air it was in goes with it, rather than hanging over the piece
      // of track it stopped on for the rest of the replay. The streaks already
      // flying finish their run, which is what they do behind every car.
      if (c.air) S.renderer.draft(zeroDraft(c.air), dt, c.fx);
      continue;
    }
    const p = new THREE.Vector3(f[0], f[1], f[2]);
    const q = new THREE.Quaternion(f[3], f[4], f[5], f[6]).normalize();
    c.view.update(p, q, lampsOf(f[7]));
    c.view.group.visible = true;
    /*
     * Every car in the replay gets its air, not just the one the camera is on.
     * That is the same rule the live track runs on and it is here for the same
     * reason: a tow is the one move in this game its own driver cannot see, so
     * watching somebody else's air thicken behind your gearbox is the whole of
     * what makes it answerable - and a race replay is the only place the driver
     * who wound it up ever gets to see it.
     *
     * A pad's air is drawn on all of them too, which the live track does *not*
     * do for rivals - nothing on the wire says a remote is on one, deliberately,
     * because a pad is a lit strip of road everybody can already see. A replay
     * is the other case: nobody is racing, everybody is studying, and where in
     * the pack the boosts went is most of what there is to see.
     */
    c.air = recordedCar(c.air, c.tl, c.g, w.t, p, q);
    S.renderer.draft(c.air, dt, c.fx);
    if (i === w.at) {
      const s = w.subject;
      // The camera wants a speed and a frame to orbit in, which a replay does
      // not carry - so both are read back off the motion itself.
      //
      // **Divided by the rate**, which is the difference between a speed and a
      // distance per frame. At 0.25x the car covers a quarter of the ground in
      // the same second, so without this every number downstream - the camera's
      // pull-back and the engine note both - would say the car had slowed down.
      // What slowed down is the film.
      // How fast the car was, asked of the recording. The camera falls back to
      // it (below) and the pad reads nothing else.
      const real = recordedSpeed(c.g, w.t);
      // Off the recording and eased, not measured frame to frame: a distance
      // over one render frame is as noisy as the frames are, and the engine
      // note read it straight, which is what made it jump.
      c.smooth = c.prev && c.smooth != null
        ? c.smooth + (real - c.smooth) * (1 - Math.exp(-6 * dt)) : real;
      s.speed = c.smooth;
      s.pos.copy(p);
      s.fwd.set(0, 0, -1).applyQuaternion(q);
      s.up.set(0, 1, 0).applyQuaternion(q);
      // And it sounds like the car it is, off the same two things: the speed
      // just measured, and the flag byte the lap was recorded with. **Through
      // your own engine rather than a rival's voice**, because the camera is
      // riding this car - a panner would put it somewhere out in the world,
      // and the one place it is not is somewhere else. There is no throttle
      // recorded and there does not need to be one: not braking and not
      // crawling is on the power, which is the rule the live cars already use.
      // A lap recorded before the flag byte existed is seven wide, so `f[7]`
      // is undefined and every state in it reads false - which is a car that
      // is driving, and that is the right answer for a lap that was.
      const fl = f[7] | 0;
      S.sound.engine(Math.min(1, s.speed / T.MAX_SPEED),
                     !(fl & FLAG.BRAKE) && s.speed > 3 ? 1 : 0,
                     (fl & FLAG.DRIFT) ? 0.6 : 0,
                     !!(fl & FLAG.AIR));
      /*
       * A boost, the whole of it: the whoosh, the air going amber and hard round
       * the car, the FOV punch and a small kick, exactly as all four arrive from
       * the driver's seat. Nothing here is a special case for a replay -
       * `padBoost` and `slipBoost` are the numbers every one of them reads, and
       * this puts the recording's car on the same footing as a driven one by
       * having them.
       *
       * Both are already worked out on the car's own air above, off the
       * timeline, so the camera is handed the same two numbers the streaks are
       * rather than a second opinion about them.
       */
      s.padBoost = c.air.padBoost;
      s.slipBoost = c.air.slipBoost;
      // The whoosh, which is an *event* where everything above is a level - so
      // it is the one thing here that asks what the film just crossed rather
      // than where it is. Only while playing: a scrub moves `w.t` without a
      // step, and a pad you dragged the bar past is not a pad anybody drove
      // over. Both kinds of boost make it, the way both do from the seat.
      if (step && (padHeardIn(c.tl, w.t - step, w.t)
                   || slipStartedIn(c.tl, w.t - step, w.t))) {
        S.sound.boostPad();
        S.renderer.kick(0.35);
      }
      /*
       * And its tyres. The camera car and only the camera car, which is the
       * rule the live track already runs on - the one car making smoke there is
       * the one you are sitting in - and it is a budget as much as a rule: the
       * pool is ninety particles and a car sliding fills a third of it, so a
       * whole grid smoking would leave every trail a car's length long.
       *
       * Only while the film is running. A paused replay draws the same frame
       * over and over, and a puff a frame would bury a still picture in smoke.
       */
      if (step) {
        const kind = smokeFor(c.air);
        if (kind) tyreSmoke(c.air, kind);
      }
      // The rushing air, which is a level and so has to be written every frame -
      // including the frames with no boost in them, or the band stays open on
      // whatever the last one left it at. The charge fills it before the tow
      // pays, exactly as it does while driving.
      S.sound.draft(c.air.slipCharge,
                    Math.max(s.slipBoost / T.SLIP_BOOST, s.padBoost / T.PAD_BOOST));
      // What the pad needs and the pose does not carry, kept on the car so that
      // `inputsOf` is a pure reading of it.
      //
      // **The recording's speed and not the camera's**, which are the same
      // number while the replay is running and nothing like it when it is not.
      // Paused, the car does not move between frames, so the camera's measure is
      // an honest zero about a still picture - and the pad read it as a driver
      // who had stopped: no throttle, on a frame where they were flat out. That
      // is exactly the frame somebody paused to look at.
      c.spd = real;
      c.prevFwd = c.fwdNow || null;
      c.fwdNow = s.fwd.clone();
      c.upNow = s.up.clone();
      const b = inputsOf(c, f, dt * w.rate);
      if (b !== w.shown) { w.shown = b; paintInputs(b); }
    }
    c.prev = p.clone();
  }
  if (w.items) drawReplayItems(w, step, dt);
  syncWatchUi();
}

/**
 * The race's shells and bananas, and its blasts and hits, off the recording.
 * The shots are sampled on the cars' own clock, so they are drawn the same
 * way: two frames and the fraction between. Events fire as the film crosses
 * them, and not on a scrub, which is the rule the boost whoosh follows too.
 */
function drawReplayItems(w, step, dt) {
  if (S.blasts) moveBlasts(dt);
  const it = w.items;
  if (!it) return;
  const shots = it.shots || [];
  const f = w.t * w.itemsHz;
  const i = Math.max(0, Math.min(shots.length - 1, Math.floor(f))), u = Math.max(0, f - i);
  const next = new Map((shots[i + 1] || []).map(s => [s[0], s]));
  const live = new Set();
  for (const s of shots[i] || []) {
    live.add(s[0]);
    let m = w.shotMeshes.get(s[0]);
    if (!m) { m = shotMesh(s[1]); S.renderer.scene.add(m); w.shotMeshes.set(s[0], m); }
    const n = next.get(s[0]) || s;
    m.position.set(s[2] + (n[2] - s[2]) * u, s[3] + (n[3] - s[3]) * u, s[4] + (n[4] - s[4]) * u);
    m.rotateOnAxis(UP_LOCAL, (m.userData.spin || 0) * step);
  }
  for (const [id, m] of w.shotMeshes) {
    if (!live.has(id)) { S.renderer.scene.remove(m); w.shotMeshes.delete(id); }
  }
  if (!step) return;
  for (const e of it.events || []) {
    const t = e[0] / 1000;
    if (t <= w.t - step || t > w.t) continue;
    if (e[1] === 'blast') {
      addBlast(e[3], e[4], e[2] === 'blue');
      S.sound.bombBlast();
    } else if (e[1] === 'hit') {
      const car = w.cars.find(c => c.pid === e[3]);
      if (!car) continue;
      const at = car.view.group.position;
      for (const up of [6, 3]) {
        S.renderer.smoke(at.clone().setY(at.y + 0.5),
                         new THREE.Vector3((Math.random() - 0.5) * 8, up,
                                           (Math.random() - 0.5) * 8), 'spark');
      }
      if (car === w.cars[w.at]) S.sound.itemHit();
    }
  }
}

/**
 * Whether the car the replay is following was hit in the last `HIT_HOLD_S`,
 * so the camera keeps its own frame through the tumble as it does live (see
 * `hitByItem`). Read off the recording's events rather than counted down, so
 * a scrub into the middle of a hit holds too.
 */
function replayHitHold(w) {
  const pid = w.cars && w.cars[w.at] && w.cars[w.at].pid;
  if (pid == null || !w.items) return false;
  return (w.items.events || []).some(e => e[1] === 'hit' && e[3] === pid &&
                                         w.t - e[0] / 1000 >= 0 && w.t - e[0] / 1000 < HIT_HOLD_S);
}

/**
 * The replay page: a whole race, from any car in it.
 *
 * The cars are fetched rather than rendered into the page because eight
 * replays of a two-minute race is most of a megabyte of numbers.
 */
async function openRaceReplay() {
  const id = CFG.race;
  if (!id) return;
  let d = null;
  try {
    const r = await fetch('/api/race/' + id);
    d = await r.json();
  } catch (e) { d = null; }
  if (!d || !d.cars || !d.cars.length) { toast('That replay is not there'); return; }
  startReplay(d.cars.map(c => ({
    frames: c.frames, hz: d.hz, name: c.name, color: c.color, livery: c.livery,
    ms: c.ms, pid: c.pid,
  })), {
    title: 'Race replay',
    items: d.items, hz: d.hz,
    // A race *is* a page, so the address is the one already in the bar. Read off
    // `location` rather than rebuilt from `CFG.race`, which would drop the query
    // somebody arrived with.
    share: location.origin + location.pathname,
  });
}

// ---------------------------------------------------------------------------
// The track switcher
// ---------------------------------------------------------------------------

/** The tab with what you are driving in it. A track with no card (an old daily) leaves the last one. */
function showYourTab() {
  const card = (CFG.cards || []).find((c) => c.slug === S.track.slug);
  if (card) document.querySelector(`#tTabs [data-tab="${card.tab || 'sprint'}"]:not([hidden])`)?.click();
}

function toggleTracks(force) {
  // Never on a draft. Switching track navigates away, and a draft has no
  // address to come back to - so this would quietly discard the thing being
  // built. Here rather than at the key, so the one rule covers the key, the
  // button and anything that reaches it next.
  if (CFG.draft) return;
  const on = force != null ? force : $('tracksOv').style.display === 'none';
  if (on) closeOtherPanels('tracks');
  $('tracksOv').style.display = on ? '' : 'none';
  if ($('btnTracks')) $('btnTracks').classList.toggle('on', on);
  syncPaused();
  if (on) {
    // Only the host picks in a room, and saying so beats a grid of cards that
    // silently ignore you.
    const locked = CFG.mode === 'room' && !S.isHost;
    $('tracksNote').style.display = locked ? '' : 'none';
    $('tGrid').classList.toggle('locked', locked);
    showYourTab();
    markActiveTrack();
  }
}

// Which tab is open and how it is sorted, remembered between visits.
//
// `localStorage` and not the server, because this is a preference about a menu
// rather than a fact about a player: it is per browser, it never has to be read
// back by anything else, and losing it costs one click. Every read and write is
// wrapped, because the accessor *throws* rather than returning null in a private
// window and in a page with site data blocked - and a switcher that will not
// open is a worse bug than one that forgot which tab you were on.
const TPREF = {
  tab: 'sprint', sort: 'pool', desc: false,
  load() {
    try {
      const raw = localStorage.getItem('drive.tracks.view');
      if (raw) Object.assign(this, JSON.parse(raw));
    } catch (e) { /* no storage: the defaults above are a working menu */ }
    return this;
  },
  save() {
    try {
      localStorage.setItem('drive.tracks.view', JSON.stringify(
        { tab: this.tab, sort: this.sort, desc: this.desc }));
    } catch (e) { /* nothing to do, and nothing worth saying */ }
  },
};

// How each sort reads a card, as `[key, biggest-first?]`. A key returning null
// means "no answer for this card", and those sink to the bottom whichever way
// the sort runs - a track you have never driven has no place and no medal, and
// putting it above somebody's gold because `null` sorts low would be a lie.
const TSORTS = {
  pool:       [(c, i) => i, false],
  name:       [c => c.name.toLowerCase(), false],
  difficulty: [c => c.difficulty, false],
  // The ideal lap, which is the honest measure of a track's length: 3,000 units
  // of hairpins is a longer drive than 3,000 of straight.
  length:     [c => c.ideal || null, false],
  plays:      [c => c.plays || null, true],
  rank:       [c => c.pb_rank || null, false],
  medal:      [c => ({ gold: 1, silver: 2, bronze: 3 })[c.pb_medal] || null, false],
};

/** The cards for the open tab, in the chosen order. */
function visibleTrackCards(tab = TPREF.tab) {
  const all = CFG.cards || [];
  const rows = all
    .map((c, i) => [c, i])
    .filter(([c]) => (c.tab || 'sprint') === tab);
  const [key, bigFirst] = TSORTS[TPREF.sort] || TSORTS.pool;
  const dir = (TPREF.desc ? -1 : 1) * (bigFirst ? -1 : 1);
  rows.sort(([a, ai], [b, bi]) => {
    const ka = key(a, ai), kb = key(b, bi);
    // Unanswerable last, both ways round. See TSORTS.
    if (ka == null && kb == null) return ai - bi;
    if (ka == null) return 1;
    if (kb == null) return -1;
    if (ka < kb) return -dir;
    if (ka > kb) return dir;
    return ai - bi;                       // pool order breaks every tie
  });
  return rows.map(([c]) => c);
}

/** The first few pictures of every tab, fetched once you are driving, so the picker opens on them. */
function warmCovers() {
  if (S.covers) return;
  TPREF.load();
  S.covers = liveTabs().flatMap((t) => visibleTrackCards(t).slice(0, 6)).filter((c) => c.image).map((c) => {
    const i = new Image();
    i.fetchPriority = 'low';
    i.src = c.image;
    return i;
  });
}

/** The tab strip: which one is on, and how many cards each holds. */
/**
 * The tabs this build actually offers, in the order they are written.
 *
 * `hidden` in the template is the switch - Dailies and Community are shelves
 * nobody has filled yet, and an empty tab is a promise the game is not
 * keeping. Reading it here rather than keeping a second list means turning one
 * back on is deleting an attribute and nothing else.
 */
function liveTabs() {
  return [...document.querySelectorAll('#tTabs .ttab')]
    .filter(el => !el.hidden).map(el => el.dataset.tab);
}

function renderTrackTabs() {
  const all = CFG.cards || [];
  // A tab that is no longer offered can still be in somebody's saved view -
  // `TPREF` outlives any one build - and a remembered `daily` would show an
  // empty grid under a tab strip with nothing selected.
  const tabs = liveTabs();
  if (tabs.length && !tabs.includes(TPREF.tab)) {
    TPREF.tab = tabs[0];
    TPREF.save();
  }
  document.querySelectorAll('#tTabs .ttab').forEach(el => {
    const n = all.filter(c => (c.tab || 'sprint') === el.dataset.tab).length;
    el.classList.toggle('on', el.dataset.tab === TPREF.tab);
    // A tab with nothing in it is shown and disabled rather than hidden: a
    // Community tab that vanishes reads as a feature that broke, where an empty
    // one reads as a shelf nobody has filled yet.
    el.classList.toggle('empty', n === 0);
    el.setAttribute('aria-selected', el.dataset.tab === TPREF.tab ? 'true' : 'false');
    let count = el.querySelector('i');
    if (!count) { count = document.createElement('i'); el.appendChild(count); }
    count.textContent = n || '';
  });
  document.querySelectorAll('#tSorts .tsort[data-sort]').forEach(el => {
    const on = el.dataset.sort === TPREF.sort;
    el.classList.toggle('on', on);
    el.classList.toggle('desc', on && TPREF.desc);
  });
}

function renderTrackCards() {
  const grid = $('tGrid');
  if (!grid) return;
  // The switcher sets itself up on its first draw rather than from `bindInput`.
  // Two reasons and the second is the binding one: this keeps the tab strip's
  // setup next to the thing it drives, and `bindInput` is lifted out of this
  // file as a *contiguous slice* by `tests/test_touch.py`, so a call in there
  // to anything defined further down is a `ReferenceError` in QuickJS and 42
  // red tests that have nothing to do with the switcher.
  if (!S.tracksReady) {
    S.tracksReady = true;
    TPREF.load();
    bindTrackControls();
  }
  renderTrackTabs();
  const cards = visibleTrackCards();
  if (!cards.length) {
    grid.innerHTML = '<p class="tempty">' + (TPREF.tab === 'daily'
      ? 'No dailies yet.'
      : TPREF.tab === 'community'
        ? 'No community tracks yet.'
        : 'Nothing here.') + '</p>';
    return;
  }
  grid.innerHTML = cards.map(c => `
    <button class="tcard2${c.today ? ' today' : ''}" data-track="${esc(c.slug)}">
      <span class="tcard2-img"${c.image
        ? ''
        // No render taken yet, so the card wears the *plan* - the shape of the
        // lap, drawn from the ribbon, over the track's own road and sky. It is
        // arguably the better picture of the two: what tells one track from
        // another is its shape, not a three-quarter view of some tarmac.
        : ` style="background:linear-gradient(160deg,${esc(c.sky)} 0 42%,${
            esc(c.tint)} 42% 100%)"`}>${c.image
        // Lazy, or a tab asks for every picture in it at once (90 dailies, 19MB) and a phone finishes none.
        ? `<img src="${esc(c.image)}" alt="" loading="lazy" decoding="async"/>` : !c.plan ? '' :
        `<svg class="tcard2-plan" viewBox="0 0 200 96"
              preserveAspectRatio="xMidYMid meet" aria-hidden="true"
         ><path d="${esc(c.plan)}"/></svg>`}
        <span class="tcard2-live">Now</span>
        <!-- Today's daily, marked on the card rather than only by being first:
             the Dailies tab carries the last month, and which one is *today's*
             is the only question that tab is really asked. -->
        <span class="tcard2-today">Today</span>
        <!-- The one you have just clicked, while it loads. Same corner as "Now",
             because they are the same fact a moment apart. -->
        <span class="tcard2-busy">Loading</span>
        ${c.author && c.shelf === 'pool'
          ? `<span class="shot-by">by ${esc(c.author)}</span>` : ''}
      </span>
      <span class="tcard2-body">
        <span class="tcard2-top">
          <b>${esc(c.name)}${c.author && c.shelf !== 'pool'
            ? `<i class="tcard2-by">by ${esc(c.author)}</i>` : ''}</b>
          <span class="diff d${c.difficulty}">${[0, 1, 2, 3, 4].map(i =>
            `<span class="pip${i < c.difficulty ? ' on' : ''}"></span>`).join('')}</span>
        </span>
        <!-- Your time and nothing else. The record was here too and it made
             every card an argument: two times, two names, one of them somebody
             else's. This is a menu for choosing where to drive - what you have
             done on a track is what tells them apart at a glance. The record is
             still on the board and the home page, where you are reading rather
             than picking. -->
        <span class="tcard2-foot">
          <span class="medal ${c.pb_medal || 'none'}"></span>
          <span>${c.pb_ms ? fmt(c.pb_ms) + (c.pb_rank ? ' (#' + c.pb_rank + ')' : '')
                          : 'not driven'}</span>
        </span>
      </span>
    </button>`).join('');
  grid.querySelectorAll('[data-track]').forEach(el => {
    el.onclick = () => pickTrack(el.dataset.track);
  });
  markActiveTrack();
}

/** The tab and sort buttons. Bound once; the grid is re-rendered, not rebound. */
function bindTrackControls() {
  document.querySelectorAll('#tTabs .ttab').forEach(el => {
    el.onclick = () => {
      if (el.dataset.tab === TPREF.tab) return;
      TPREF.tab = el.dataset.tab;
      TPREF.save();
      renderTrackCards();
    };
  });
  const rnd = $('btnRandomTrack');
  if (rnd) {
    rnd.onclick = () => {
      // Out of the tab you are looking at, because that is the list you were
      // choosing from - and never the one already under the car, which is the
      // one answer that would look like the button is broken.
      const pool = visibleTrackCards().filter(c => c.slug !== S.track.slug);
      if (!pool.length) return;
      pickTrack(pool[Math.floor(Math.random() * pool.length)].slug);
    };
  }
  document.querySelectorAll('#tSorts .tsort').forEach(el => {
    el.onclick = () => {
      // Clicking the sort already on reverses it. One control, two directions -
      // which is what every sortable table does, so it needs no explaining and
      // no second button per key.
      if (el.dataset.sort === TPREF.sort) TPREF.desc = !TPREF.desc;
      else { TPREF.sort = el.dataset.sort; TPREF.desc = false; }
      TPREF.save();
      renderTrackCards();
    };
  });
}

/**
 * Change track without going anywhere.
 *
 * Solo this swaps the world in place and leaves the URL alone: /solo is the
 * address of "driving on your own", and the track is a thing you change while
 * you are there. In a room it is the host's decision to make, so it goes to the
 * server and comes back to everyone at once.
 *
 * **The sheet stays open until the world is up.** It used to close on the click
 * and leave you looking at the track you were trying to leave for as long as the
 * switch took, which on Mount Joy or the Costco is a request plus several
 * hundred milliseconds of synchronous building - so the honest reading of the
 * screen was that the click had not registered. Now the card you pressed says
 * `Loading`, the grid stops taking clicks, and the sheet closes at the moment
 * there is something new behind it. A failed switch leaves it open, because the
 * next thing you want is to pick something else.
 */
async function pickTrack(slug) {
  if (slug === S.track.slug) { toggleTracks(false); return; }
  if (CFG.mode === 'room') {
    if (!S.isHost) { toast('Only the host can change the track'); return; }
    // The room answers this for everybody at once over `track_change`, so there
    // is nothing local to wait for and the sheet's work is done.
    S.socket.emit('set_track', { code: CFG.room, track: slug });
    toggleTracks(false);
    return;
  }
  if (S.switching) return;                 // one at a time; the grid is dimmed anyway
  S.switching = slug;
  setSwitchBusy(slug, true);
  const ok = await switchTrack(slug);
  S.switching = null;
  setSwitchBusy(slug, false);
  if (ok) toggleTracks(false);
}

/** The clicked card, mid-switch: it says `Loading` and the rest stops taking clicks. */
function setSwitchBusy(slug, on) {
  const grid = $('tGrid');
  if (!grid) return;
  grid.classList.toggle('busy', on);
  grid.querySelectorAll('[data-track]').forEach((el) => {
    el.classList.toggle('busy', on && el.dataset.track === slug);
  });
}

/** Which kind of session this is, shown under the track name. */
function setMode(text, racing) {
  const el = $('modeLabel');
  el.textContent = text;
  el.className = 'mode' + (racing ? ' racing' : '');
}

/**
 * The room's phase, said out loud in the top-left corner.
 *
 * **Two or three words, and the card they sit in is a fixed size.** They used
 * to be sentences with `Multiplayer - ` on the front of each, which made the
 * card a different width in every phase - so the one box that is supposed to
 * be the fixed point of the screen resized itself at the green light, on the
 * flag, and again at the results. `Multiplayer` is dropped because the room is
 * the multiplayer: nobody arrives in one by accident and nothing else says
 * this.
 */
const PHASE_LABEL = {
  free: ['Free practice', false],
  qual_countdown: ['Qualifying soon', true],
  qualifying: ['Qualifying', true],
  countdown: ['About to start', true],
  racing: ['Racing live', true],
  results: ['Race finished', false],
};

// The phases the lights belong to. `qual_countdown` uses the same overlay and
// the same sounds as the start of a race, because it is the same thing: five
// seconds, then something begins that everybody is in.
const COUNTDOWN_PHASES = ['qual_countdown', 'countdown', 'racing'];

/** A session is actually running, so nothing about the room may change. */
function livePhase() {
  const p = S.previewPhase || S.racePhase;
  return p === 'qual_countdown' || p === 'qualifying' ||
         p === 'countdown' || p === 'racing';
}

/**
 * Everything that depends on the phase, in one place.
 *
 * The buttons in this room are mutually exclusive by phase and there are now
 * four of them, so they are derived from the phase rather than assigned at
 * each transition - the same reason `syncPaused` exists. Miss one transition
 * with the assigning version and the room offers you a race that has already
 * started.
 */
const LAPS_MAX = 10;             // and `LAPS_MAX` in app.py, which enforces it

/**
 * How many laps a race in this room would be, right now.
 *
 * The host's setting, but only where it means anything: a point-to-point track
 * has no lap to do twice, so it is one there whatever the drawer says - the
 * same answer `_race_laps` gives on the server, and the two have to agree or
 * the HUD counts to a number the finish never arrives at.
 */
function raceLaps() {
  if (!S.track || !S.track.closed) return 1;
  const n = parseInt(S.settings.laps, 10);
  return isFinite(n) ? Math.max(1, Math.min(LAPS_MAX, n)) : 1;
}

function applyPhase() {
  // The bot controls are disabled while a session is live, so they follow the
  // phase as well as the roster.
  renderBotControls(S.roster || []);
  if (CFG.mode !== 'room') return;
  // The run's own lap count, set from the phase rather than at the lights.
  // Every way into a race goes through here - the countdown, the green light,
  // a reload landing mid-race - and every way out of one does too, so there is
  // no path that leaves a practice lap thinking it is three laps long. Only a
  // race you are actually in: somebody who walked in after the lights is
  // spectating it (`spectateRace`), with a parked car that is never sent.
  S.run.laps = (S.raceMode && S.racePhase === 'racing') ? raceLaps() : 1;
  const p = S.previewPhase || S.racePhase;      // `?panel=qual|racing`
  const [text, racing] = PHASE_LABEL[p] || PHASE_LABEL.free;
  setMode(text, racing);

  const start = $('btnStartRace'), end = $('btnEndRace'), resign = $('btnResign');
  const live = livePhase();
  // Only the host starts or stops one, so only the host is offered either.
  // Not during `results`: the sheet covering the screen has Rematch on it, and
  // the same offer twice - once behind the sheet making it - is one too many.
  // Enter still works there, since it is that sheet's Rematch by another name.
  start.style.display = (S.isHost && (p === 'free' || p === 'qualifying'))
    ? '' : 'none';
  // The button says what pressing it does, which is three different things:
  // open the session, skip the rest of it, or - with qualifying switched off -
  // start the race itself. A button labelled "Start race" that opens ninety
  // seconds of practice is a button that lied.
  setLabel(start, p === 'qualifying' ? 'Start race now'
                : (S.settings.qualifying ? 'Start qualifying' : 'Start race'));
  start.title = labelOf(start);
  start.setAttribute('aria-label', start.title);
  // Its twin in the room drawer, for the screens where the drawer covers the
  // row. Copied rather than decided twice, so the two can never disagree.
  const sideStart = $('btnStartRaceSide');
  if (sideStart) {
    sideStart.style.display = start.style.display;
    setLabel(sideStart, labelOf(start));
  }
  end.style.display = (S.isHost && live) ? '' : 'none';
  // It cancels before the lights and flags the race after them. Saying which
  // matters: one of them throws a result away and the other records one. An
  // icon, so it is said in the tooltip here and in the question it asks when
  // pressed - see the click handler.
  disarm(end);
  end.title = p === 'racing' ? 'End race' : 'Cancel race';
  end.setAttribute('aria-label', end.title);

  // You can only retire from something you are in, and only if you are still
  // in it - a car already home or already out has nothing to resign from.
  const out = S.raceDone;
  resign.style.display = ((p === 'countdown' || p === 'racing') && !out) ? '' : 'none';
  if (resign.style.display === 'none') disarm(resign);

  $('qualCard').style.display = p === 'qualifying' ? '' : 'none';
  // The board takes the right-hand third of a phone screen, and the start hint
  // is centred across the whole of it, so the two need telling apart.
  document.body.classList.toggle('qualifying', p === 'qualifying');
  if (p !== 'qualifying') stopQualClock();
  showHostOnly();
  // The host can change mid-room and a session locks the switch, so the
  // settings follow the phase rather than being set when either happens.
  renderSettings();
}

// --- the two irreversible buttons -----------------------------------------
// Resigning and ending a race both happen mid-drive, one press away from the
// settings icon, and neither can be taken back. So both arm on the first press
// and fire on the second, in place: an "are you sure" overlay would cover the
// race you want to look at before answering it, and the answer is nearly
// always "no, I misclicked".

const ARM_MS = 3500;

function disarm(btn) {
  if (!btn) return;
  clearTimeout(btn._arm);
  btn._arm = null;
  btn.classList.remove('armed');
  if (btn._word) { setLabel(btn, btn._word); btn._word = null; }
}

/** The label lives in a span on the icon button and is the whole of the text one. */
function setLabel(btn, text) {
  const span = btn.querySelector('.hbtn-label');
  if (span) span.textContent = text; else btn.textContent = text;
}

function labelOf(btn) {
  const span = btn.querySelector('.hbtn-label');
  return span ? span.textContent : btn.textContent;
}

/** True once the second press lands; the first one only arms it. */
function armed(btn, prompt) {
  if (btn._arm) { disarm(btn); return true; }
  btn._word = labelOf(btn);
  setLabel(btn, prompt);
  btn.classList.add('armed');
  btn._arm = setTimeout(() => disarm(btn), ARM_MS);
  return false;
}

// ---------------------------------------------------------------------------
// Qualifying
// ---------------------------------------------------------------------------
// Ninety seconds of ordinary practice with a clock on it and everyone's best
// lap on the screen. Nothing about the driving changes - which is the point,
// since the grid should be set by the thing you were already doing - so this
// is all presentation plus one message per improved lap.

/** The provisional grid, exactly as the server ordered it. */
function renderQual(q) {
  if (!q) return;
  S.qualEnd = q.ends != null ? performance.now() + (q.ends - serverNow()) : null;
  const el = $('qualRows');
  el.innerHTML = (q.rows || []).map((e, i) => `
    <div class="qual-row${CFG.me && e.pid === CFG.me.pid ? ' me' : ''}">
      <span class="p">${i + 1}</span>
      <span class="st-dot" style="background:${esc(e.color || '#888')}"></span>
      <span class="nm">${esc(e.name)}</span>
      <span class="ms${e.ms == null ? ' none' : ''}">${e.ms != null ? fmt(e.ms) : '&mdash;'}</span>
    </div>`).join('');
  drawQualClock();
}

function drawQualClock() {
  const el = $('qualClock');
  if (!el || S.qualEnd == null) return;
  const left = Math.max(0, (S.qualEnd - performance.now()) / 1000);
  el.textContent = Math.floor(left / 60) + ':' + String(Math.floor(left % 60)).padStart(2, '0');
  el.classList.toggle('urgent', left <= 10);
}

function startQualClock() {
  stopQualClock();
  S.qualTimer = setInterval(() => {
    if (S.racePhase !== 'qualifying') { stopQualClock(); return; }
    drawQualClock();
  }, 250);
  drawQualClock();
}

function stopQualClock() {
  if (S.qualTimer) { clearInterval(S.qualTimer); S.qualTimer = null; }
}

/**
 * Five seconds, then qualifying opens.
 *
 * The same lights and the same sounds as the start of a race, because it is
 * the same event: something everybody is in is about to begin, and everybody
 * should be sitting still and looking at the road when it does. Qualifying
 * used to simply start, which meant the first anyone knew of it was the toast
 * saying they were already in it and a lap in progress that no longer counted.
 *
 * Nobody is placed anywhere. A qualifying session has no start line - everyone
 * leaves when they like, on their own lap - so the countdown runs down over
 * wherever you were, with the car held still so it cannot be jumped.
 */
function onQualCountdown(d) {
  S.racePhase = 'qual_countdown';
  S.raceMode = false;
  S.raceDone = false;
  S.standings = [];
  S.qualBest = null;
  S.qualRef = null;
  if (S.watch) stopWatching();
  toggleBoard(false);
  toggleTracks(false);
  toggleMenu(false);
  showSide(false);
  $('raceOver').style.display = 'none';
  hideResults();
  clearItems();
  applyPhase();
  resetToStart();
  S.car.frozen = true;
  S.cdT0 = performance.now() + (d.t0 - serverNow());
  countdownLoop();
  toast('Qualifying is about to start');
}

function onQualStart(d) {
  S.racePhase = 'qualifying';
  S.raceMode = false;
  S.raceDone = false;
  S.standings = [];
  // A new session, so the lap its deltas are read against has not been driven
  // yet. Until it has, there is no delta - not one against last session's.
  S.qualBest = null;
  S.qualRef = null;
  // Qualifying is driving, so get the reading matter out of the way.
  if (S.watch) stopWatching();
  toggleBoard(false);
  toggleTracks(false);
  toggleMenu(false);
  showSide(false);
  $('raceOver').style.display = 'none';
  hideResults();
  applyPhase();
  renderQual(d.qual);
  startQualClock();
  // You have ninety seconds, so you start the one that counts now rather than
  // finishing whatever you happened to be part-way through.
  resetToStart();
  // Released from the countdown that has just run out - see onQualCountdown.
  S.car.frozen = false;
  // Nobody is on pole yet, so a ghost of it is a ghost of nothing.
  S.pole = null;
  S.poleGhost = null;
  if (S.ghostMode === 'pole') { S.ghost = null; S.ghostTimes = null; showGhostNow(); }
  toast('Qualifying - fastest lap sets the grid');
}

/**
 * R: throw the run away and line up again.
 *
 * Both this and the checkpoint below do **nothing until the clock is running**,
 * silently. Before that there is no run to throw away and no checkpoint to go
 * back to, so nothing is lost by refusing - and it closes a hole that was worth
 * real time: on a grid, pressing either of them moved the car forward to the
 * start gate, which is ahead of every grid slot, so a driver could shuffle
 * themselves up the road while the lights were still counting down.
 *
 * No toast on the refusal. A message would make a non-event into an event, and
 * the answer to "why did nothing happen" is that you have not set off yet.
 */
function restartRun() {
  // The same button, the same key, and the same sentence about what it means:
  // start this again from the beginning. Nothing below applies to a replay -
  // there is no race to protect and no run to throw away - so it is answered
  // here rather than at each of the four doors (R, the HUD button, the phone's
  // button and Retry), which is what stops the phone growing its own idea of
  // what restart means during a replay.
  if (S.watch) { watchSeek(0, { play: true }); return; }
  if (!S.started || raceIsRun()) return;
  if (restartCostsARace() && !armRestart()) return;
  disarmRestart();
  resetToStart();
  toast('Restart');
}

/**
 * Your race is over: R and T do nothing, and say nothing.
 *
 * Both keys are about the lap you are driving, and once you are across the
 * line there is not one - the time is set, the replay is recorded and the
 * standings have you where you finished. Restarting from there put a car back
 * on the grid in the middle of somebody else's race and teleporting it to a
 * checkpoint did the same thing more quietly; neither can change the result,
 * so both are noise at best.
 *
 * **Silently**, because a refusal with a message is an instruction to try
 * again: the only honest reply to "restart" from a driver who has finished is
 * that the key is not for this any more, and a toast saying so is a toast
 * every finisher reads once per race. Practice is untouched - there R is how
 * you go again, which is the whole of practice.
 */
function raceIsRun() {
  return !!(S.raceMode && S.raceDone);
}

/**
 * FINISH! and your time, then "waiting for others" until the race is over.
 *
 * The flash animates itself out; `hud` takes the whole banner down once
 * `raceIsRun()` stops being true. The element is reused race after race, so
 * the animation is reset each time or the second race's flash would already
 * have faded.
 */
/**
 * LAP 2 / 3, popped up the way FINISH! is, as each new lap starts. Not the
 * first (the lights said that) and not past the last (that is FINISH!).
 */
function flashLap(run) {
  const el = $('lapBanner');
  const lap = run.lap | 0;
  if (!el || S.lapShown == null || lap < S.lapShown || !(run.laps > 1)) {
    S.lapShown = lap;
    return;
  }
  if (lap === S.lapShown) return;
  S.lapShown = lap;
  if (lap >= run.laps || !S.raceMode) return;
  $('lapBannerText').textContent = 'LAP ' + (lap + 1) + ' / ' + run.laps;
  const flash = el.querySelector('.fin-flash');
  flash.style.animation = 'none';
  void flash.offsetWidth;
  flash.style.animation = '';
  el.style.display = '';
  clearTimeout(S.lapBannerT);
  S.lapBannerT = setTimeout(() => { el.style.display = 'none'; }, 2600);
}

function showFinish(ms) {
  const el = $('finishBanner');
  if (!el) { toast('Finished ' + fmt(ms)); return; }
  $('finishTime').textContent = fmt(ms);
  const flash = el.querySelector('.fin-flash');
  flash.style.animation = 'none';
  void flash.offsetWidth;
  flash.style.animation = '';
  flash.style.display = $('finWait').style.display = '';
  el.style.display = '';
}

/**
 * Walking into a room mid-race: watch it rather than drive among it.
 *
 * It is the finisher's state - `raceIsRun()`, so the camera goes to whoever is
 * still out there and the arrows step through them - with no FINISH! and no
 * car: nothing is sent, so nobody racing meets a parked car on the road, and
 * your own is not drawn or in the order. `updateSpec` ends it with the race.
 */
function spectateRace() {
  S.spectating = true;
  S.raceMode = true;
  S.raceDone = true;
  S.car.frozen = true;
  S.spec = null;
  $('startHint').style.display = 'none';
  const el = $('finishBanner');
  if (!el) return;
  el.querySelector('.fin-flash').style.display = $('finWait').style.display = 'none';
  el.style.display = '';
}

/**
 * Across the line, the camera goes to somebody still racing.
 *
 * `S.spec` is whose car it follows, chosen from the cars still out there in
 * running order - the best placed first, since that is where the race is
 * still being decided. Left and right (or the arrows on the pill) step
 * through them. When the car being watched crosses the line it is held for
 * `SPEC_HOLD_MS` so you see it finish, then the next one is picked. With
 * nobody left on this screen it is your own car again and the pill goes back
 * to waiting.
 */
const SPEC_HOLD_MS = 2500;

function racersLeft() {
  return liveOrder().filter((e) => !e.self && e.ms == null && S.remotes.has(e.pid));
}

/** You first, then everybody still racing in running order; null is you. */
function cycleSpec(by) {
  const ring = (S.spectating ? [] : [null]).concat(racersLeft().map((e) => e.pid));
  if (!ring.length) return;
  const i = Math.max(0, ring.indexOf(S.spec));
  S.spec = ring[((i + by) % ring.length + ring.length) % ring.length];
  S.specLost = 0;
}

function updateSpec(now) {
  const watch = $('finWatch');
  if (!watch) return;
  const left = raceIsRun() ? racersLeft() : [];
  if (!raceIsRun()) {
    S.spec = null;
    S.spectating = false;
  } else if (S.spectating && !S.spec && left.length) S.spec = left[0].pid;
  else if (S.spec && !left.some((e) => e.pid === S.spec)) {
    // Gone from the list: finished, or retired. Stay for the line, then move
    // on to the next one still racing, or back to you.
    if (S.remotes.has(S.spec) && (!S.specLost || now - S.specLost < SPEC_HOLD_MS)) {
      S.specLost = S.specLost || now;
    } else {
      S.spec = left.length ? left[0].pid : null;
      S.specLost = 0;
    }
  }
  const r = S.spec && S.remotes.get(S.spec);
  // Up while there is somebody to switch to, or somebody being watched.
  const show = raceIsRun() && (left.length > 0 || !!r);
  // Hidden, not removed: the banner is centred on its own height, so taking
  // the pill out of the layout slid the waiting line down the screen.
  watch.style.visibility = show ? '' : 'hidden';
  if (!show) return;
  const order = liveOrder();
  const mine = order.find((e) => e.self) || {};
  const pid = r ? S.spec : mine.pid;
  const place = order.findIndex((e) => (r ? e.pid === S.spec : e.self)) + 1;
  const laps = S.run.laps || 1;
  const lap = r ? Math.min(laps, Math.floor((r.prog || 0) / (S.course.total || 1)) + 1) : laps;
  const done = !left.some((e) => e.pid === pid);
  const info = (place ? 'P' + place : '') +
    (done ? ' · Finished' : laps > 1 ? ' · Lap ' + lap + '/' + laps : '');
  const name = r ? r.name : (mine.name || 'You');
  const color = r ? r.color : mine.color;
  const key = name + '|' + color + '|' + info + '|' + left.length;
  if (watch._key === key) return;
  watch._key = key;
  $('specDot').style.background = color;
  $('specName').textContent = name;
  $('specInfo').textContent = info;
  $('specPrev').disabled = $('specNext').disabled = left.length < 1;
}

/**
 * The driver once you are across the line: follow the road and ease to a stop.
 *
 * **You have no control after the flag**, the way a real race hands the car
 * to its cool-down. Your time is set and your place is taken, so anything you
 * pressed now could only put a finished car in the way of somebody still
 * racing. It stops rather than cruising on because twenty-one of the
 * twenty-six tracks are point-to-point and run out of road just past the
 * line - one behaviour everywhere beats a lap of honour on five of them.
 *
 * Pure pursuit on the centreline, the aim point a little further ahead the
 * faster the car is going. On a point-to-point track the centreline ends at
 * the finish, so past it the aim point carries on straight along the road's
 * last direction instead of pointing back at the line behind you.
 *
 * Writes the same `input` object `readInput` does, so nothing downstream can
 * tell a finished car from a driven one except that nobody is driving it.
 */
const AUTO_BRAKE = 0.3;                   // of T.BRAKE: a stop, not an emergency
const AUTO_STEER = 2.0;                   // steer per radian of aim error
// **It drives on, at a cruise.** It used to brake from the line and park,
// which from the seat is the autopilot not happening. A circuit gets a lap of
// honour for as long as the others take; a point-to-point track cruises until
// the road runs out and only then stops.
const AUTO_CRUISE = 0.55;                 // of T.MAX_SPEED

function autopilot() {
  const car = S.car, c = S.course;
  const loc = c.locate(car.pos);
  const look = 8 + Math.min(20, car.speed * 0.35);
  const s = loc.s + look;
  let p;
  if (S.track && S.track.closed) {
    p = c.pointAtS(((s % c.total) + c.total) % c.total);
  } else if (s <= c.total) {
    p = c.pointAtS(s);
  } else {
    const e = c.pointAtS(c.total), t = c.tangent(c.line.length - 1), k = s - c.total;
    p = [e[0] + t[0] * k, e[1] + t[1] * k, e[2] + t[2] * k];
  }
  const dx = p[0] - car.pos.x, dy = p[1] - car.pos.y, dz = p[2] - car.pos.z;
  const ahead = dx * car.fwd.x + dy * car.fwd.y + dz * car.fwd.z;
  const side = dx * car.right.x + dy * car.right.y + dz * car.right.z;
  const vLong = car.vel.dot(car.fwd);
  input.steer = Math.max(-1, Math.min(1, Math.atan2(side, ahead) * AUTO_STEER));
  // Brake while rolling forward and stop there: holding the brake at a
  // standstill is reverse. A car rolling backwards down a slope is held with a
  // touch of throttle, which is what the physics brakes a reversing car with.
  const roadLeft = !(S.track && S.track.closed) && loc.s > c.total - 5;
  const cruise = roadLeft ? 0 : AUTO_CRUISE * T.MAX_SPEED;
  input.brake = vLong > cruise + 1 ? AUTO_BRAKE : 0;
  input.throttle = vLong < -1 ? AUTO_BRAKE : (vLong < cruise ? 0.7 : 0);
  input.handbrake = false;
  return input;
}

/**
 * Is a stray R about to throw away something that cannot be driven again?
 *
 * **The race and nothing else**, which is the same answer `catchupOn` gives and
 * for a related reason: a race is the only session where the lap you are on is
 * the only one you get. Everywhere else R is the most useful key on the board
 * and asking about it would be in the way - free practice and solo are nothing
 * but restarting, and a qualifying lap thrown away is one of the two or three
 * that ninety seconds holds. In a race it is your race, and R is next to T,
 * which is the key you actually want when you have just fallen off.
 */
function restartCostsARace() {
  return CFG.mode === 'room' && S.raceMode && S.racePhase === 'racing';
}

/**
 * The first press of two. True once the second one lands.
 *
 * Not the `armed()` helper the Resign and End race buttons use: that one arms a
 * *button* and says so by rewriting its label, and this is armed by a key that
 * has no label to rewrite. So the state is here and the button follows it -
 * which is the right way round anyway, since R and the two restart buttons are
 * three doors into one rule and only one of them is under a cursor.
 *
 * The toast is not decoration, it is the whole of the feedback for the key: a
 * first press that silently did nothing would read as a dropped keystroke, and
 * the second press would then be somebody pressing R harder.
 */
let restartArm = null;

/** Both restart buttons at once: the HUD one and the touch one. */
function showRestartArmed(on) {
  for (const id of ['btnRestart', 'tRestart']) {
    const el = $(id);
    if (el) el.classList.toggle('armed', on);
  }
}

function armRestart() {
  if (restartArm) return true;
  restartArm = setTimeout(disarmRestart, ARM_MS);
  showRestartArmed(true);
  toast(S.touch ? 'Tap again to restart' : 'Press R again to restart');
  return false;
}

function disarmRestart() {
  if (restartArm) clearTimeout(restartArm);
  restartArm = null;
  showRestartArmed(false);
}

/**
 * T: back to the last checkpoint with the clock still running.
 *
 * This is the same path a fall takes, so there is only ever one respawn rule -
 * `Run.update` keeps the car's respawn target pinned to the last gate reached.
 */
function backToCheckpoint() {
  // On a replay the last checkpoint is one the *driver* went through, so this is
  // a seek rather than a respawn: same key, same button, same meaning - back to
  // the start of the bit you are trying to watch.
  if (S.watch) { watchLastCheckpoint(); return; }
  if (!S.started || raceIsRun()) return;
  if (countsForTheBoard()) { S.run.tainted = 'teleport'; updatePracticeTag(); }
  S.car.requestRespawn();
}

// ---------------------------------------------------------------------------
// Practice save states
// ---------------------------------------------------------------------------
/**
 * C freezes the car, the run and the ghost into a slot; R puts you back there
 * at the same speed with the clock reading what it read. It is for drilling one
 * corner without driving the three minutes of track in front of it.
 *
 * **Nothing that comes out of a restore is a lap.** `Run.restore` sets
 * `tainted`, `Run.start` is the only thing that clears it, and the finish path
 * refuses a tainted run before `/api/run` - so no board, no medal, no personal
 * best and no ghost. That is deliberately a flag on the *run* and not on the
 * session: the alternative is that a save state left lying around silently
 * costs you the next honest lap you drive, and nobody would ever find out why.
 *
 * The client flag is not the defence, and should not be described as one. A
 * modified client could clear it - but `verify.py` re-drives the recorded input
 * stream from the start line through the real `Car.step`, and a stream that
 * begins halfway round the track lands nowhere near its own anchors. What this
 * protects is the honest player's own numbers.
 *
 * Solo only, drafts included. In a room you would be teleporting past cars that
 * are really there, and `racecheck.py` drops the pose anyway.
 */
const MAX_SLOTS = 9;

/** Which set of slots this session is looking at, or null if it has none. */
function savesKey() {
  if (CFG.mode !== 'solo') return null;
  // A draft is keyed on its token and not on its slug. Every draft in the world
  // drives under the one reserved `draft`, so keying on that would hand one
  // person's states to the next track they built - the trap `localBest`
  // documents for the personal best.
  if (CFG.draft) return CFG.draftToken || null;
  return S.track ? S.track.slug : null;
}

function savesEnabled() { return savesKey() !== null; }

/** Everything stored locally, as `{key: [slot, ...]}`. */
function localSaves() {
  try { return JSON.parse(localStorage.getItem('drive.saves') || '{}') || {}; }
  catch (e) { return {}; }
}

function writeLocalSaves(all) {
  try {
    if (Object.keys(all).length) localStorage.setItem('drive.saves', JSON.stringify(all));
    else localStorage.removeItem('drive.saves');
  } catch (e) { /* private mode: the states live for this page and no longer */ }
}

/**
 * Write this track's slots through to wherever they live.
 *
 * Logged in they go to `drive_saves` and follow you to the next machine; a
 * guest keeps them in `localStorage` and `pending.js` uploads them the moment
 * there is an account to hang them on, exactly as it already does for a lap.
 * Both stores hold the same shape, so the upload is a copy rather than a
 * conversion.
 *
 * Always the whole list, never one slot - see `/api/saves`.
 */
function persistSaves() {
  const key = savesKey();
  if (!key) return;
  const slots = S.saves;
  if (CFG.loggedIn) {
    fetch('/api/saves/' + encodeURIComponent(key), {
      method: slots.length ? 'PUT' : 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: slots.length ? JSON.stringify({ saves: slots }) : undefined,
    }).catch(() => { /* offline: they are still in memory for this session */ });
    return;
  }
  const all = localSaves();
  if (slots.length) all[key] = slots; else delete all[key];
  writeLocalSaves(all);
}

/** This track's slots, from whichever store this player uses. */
async function loadSaves() {
  S.saves = [];
  S.saveActive = -1;
  const key = savesKey();
  if (!key) return;
  if (!CFG.loggedIn) {
    S.saves = localSaves()[key] || [];
  } else {
    // Fetched whole rather than per track, and cached: the panel lists every
    // track's states at once, and the switcher changes track often enough that
    // a request per switch would be a request per glance.
    if (!S.savesAll) {
      try {
        const r = await fetch('/api/saves');
        S.savesAll = (await r.json()).tracks || {};
      } catch (e) { S.savesAll = {}; }
    }
    S.saves = S.savesAll[key] || [];
  }
  // **Nothing is selected on arrival**, however many states the track has.
  // Loading a track is the start of a session and the first thing anybody does
  // is drive it, so R has to be the restart it has always been until a slot is
  // deliberately picked. Arriving already in practice mode means a lap that
  // silently does not count - the one failure this whole feature is shaped to
  // avoid - and it would happen on the press nobody thinks about.
  renderSaves();
}

/** Is this state still describing the road that is actually out there? */
function saveIsStale(s) {
  return !!(S.track && S.track.stamp && s.stamp && s.stamp !== S.track.stamp);
}

/**
 * Where you were, in words, for the panel and the toast.
 *
 * The time plus which checkpoint is behind you, because that is what tells
 * three slots on the same lap apart - and both are known without asking, which
 * is the point: C is pressed at speed and must not stop to ask for a name. The
 * panel lets you type a real one over it.
 */
function autoLabel(run) {
  const cp = run.nextCp;
  return cp > 0 ? 'after CP' + cp : 'before CP1';
}

function slotName(s) { return s.name || s.label || ''; }

/** C: freeze where you are into the next free slot. */
function saveState() {
  if (!savesEnabled()) return;
  if (S.watch) { saveFromReplay(); return; }
  // Nothing to save before the clock starts, and silent about it - the same
  // rule and the same reasoning as R and T. See `restartRun`.
  if (!S.started || !S.run || S.run.state !== 'running') return;
  if (S.saves.length >= MAX_SLOTS) {
    toast('All ' + MAX_SLOTS + ' slots full - clear one with J');
    return;
  }
  S.saves.push({
    car: S.car.snapshot(),
    run: S.run.snapshot(),
    // Where the lap you are chasing had got to. Restored whatever ghost is
    // loaded when you come back to it: the useful part is that it is the same
    // distance up the road, not that it is the same recording.
    ghost: S.ghost ? { t: S.ghost.t, mode: S.ghostMode } : null,
    label: autoLabel(S.run),
    ms: Math.round(S.run.time),
    // What the road looked like when this was taken. A state whose track has
    // since been re-authored would put the car inside whatever is there now, so
    // it is refused rather than restored - see `tracks.stamp`.
    stamp: (S.track && S.track.stamp) || null,
  });
  S.saveActive = S.saves.length - 1;
  persistSaves();
  renderSaves();
  toast('Saved to Slot ' + S.saves.length + '  ' + fmt(S.run.time));
}

/**
 * C, watching somebody's lap: a slot at this moment of the replay.
 *
 * **It is an ordinary slot, and that is the point.** The panel does not label it
 * as a replay one and nothing downstream asks: watch the corner you keep losing,
 * press C, stop watching, press R, and your car is on the road there at the
 * speed they were carrying. The whole reason the feature is worth having on a
 * replay is that the two halves join up, and a second kind of slot that could
 * only be watched would be a bookmark pretending to be a save state.
 *
 * Three things have to be built rather than copied, because a ghost frame is a
 * pose and a save state is a car.
 *
 *  - **Velocity is a central difference** across one frame either side, which is
 *    the best a 15Hz recording can answer and is a good deal better than either
 *    one-sided version at the apex of anything. The frames it reads are
 *    `Ghost.at`'s interpolated ones, so it works at the ends of the lap too.
 *  - **The base is a real snapshot of your own car**, taken while it sits parked
 *    for the replay, with the six fields that say *where and how fast* written
 *    over it. Fabricating the whole dictionary would be inventing values for
 *    twenty fields whose defaults `Car` owns, and every one of them is a place
 *    for the two to drift apart. The transient ones are cleared by name.
 *  - **The run is put where the driver's was**: the clock reads what their clock
 *    read, the checkpoints behind them are behind you, and `respawnGate` is the
 *    one they last went through - so T works from the moment you land.
 *
 * `Run.restore` sets `tainted` on the way back in, so nothing that comes out of
 * this is a lap. That is not a special case for replays; it is the rule every
 * restore has always been under.
 */
function saveFromReplay() {
  const w = S.watch;
  if (S.saves.length >= MAX_SLOTS) {
    toast('All ' + MAX_SLOTS + ' slots full - clear one with J');
    return;
  }
  const c = w.cars[w.at];
  const f = c.g.at(w.t);
  if (!f) return;
  const h = 1 / (c.g.hz || GHOST_RATE);
  const a = c.g.at(Math.max(0, w.t - h)), b = c.g.at(Math.min(w.dur, w.t + h));
  const span = Math.min(w.dur, w.t + h) - Math.max(0, w.t - h);
  const vel = span > 1e-6
    ? [(b[0] - a[0]) / span, (b[1] - a[1]) / span, (b[2] - a[2]) / span]
    : [0, 0, 0];
  const car = S.car.snapshot();
  car.pos = [f[0], f[1], f[2]];
  car.quat = [f[3], f[4], f[5], f[6]];
  car.vel = vel;
  car.speed = Math.hypot(vel[0], vel[1], vel[2]);
  car.grounded = !((f[7] | 0) & FLAG.AIR);
  // Nothing carried is theirs to give: a tow, a pad, a bump and a respawn are
  // all states of a car in a session, and this car is about to be put on the
  // road in a different one. `steer` is zero for the same reason - it is the
  // *smoothed* angle, which the physics rebuilds within a few steps of the first
  // input, and there is nowhere in a pose it could be read from.
  car.steer = 0; car.slip = 0; car.slipCharge = 0; car.slipBoost = 0;
  car.padBoost = 0; car.catchupBoost = 0; car.bumpSlip = 0; car.bumpLean = 0;
  car.bumpTimer = 0; car.bounceLock = 0; car.respawnIn = 0; car.towed = false;
  car.braking = !!((f[7] | 0) & FLAG.BRAKE);
  car.frozen = false;
  car.respawn = null;
  car.tick = Math.round(w.t * 120);
  const cps = S.course.checkpoints();
  const done = c.gates.filter(t => t <= w.t + 1e-6);
  const run = S.run.snapshot();
  run.time = Math.round(w.t * 1000);
  run.splits = done.map(t => Math.round(t * 1000));
  run.nextCp = Math.min(cps.length, done.length);
  run.missed = false;
  run.wrongWay = false;
  run.lastPos = [f[0], f[1], f[2]];
  run.sides = [];
  run.hint = S.course.locate(new THREE.Vector3(f[0], f[1], f[2])).idx;
  run.bestS = S.course.s[run.hint];
  run.respawnGate = run.nextCp > 0
    ? S.course.gates.indexOf(cps[run.nextCp - 1])
    : S.course.gates.indexOf(S.course.startGate());
  run.stepIndex = car.tick;
  S.saves.push({
    car, run,
    // The lap you are chasing, put where the lap you are watching has got to.
    // The same rule a slot taken while driving follows: what is useful is that
    // the ghost is the same distance up the road, not that it is the same
    // recording.
    ghost: { t: w.t, mode: S.ghostMode },
    label: autoLabel(run),
    ms: run.time,
    stamp: (S.track && S.track.stamp) || null,
  });
  S.saveActive = S.saves.length - 1;
  persistSaves();
  renderSaves();
  toast('Saved to Slot ' + S.saves.length + '  ' + fmt(run.time));
}

/**
 * R, or a digit: back to a slot.
 *
 * The ordering here is the one thing that has to be right. Everything driven
 * since the last report is banked **before** the run is rewound, because the
 * rewind is what destroys the numbers being reported - the same rule
 * `resetToStart` follows, and the reason `Run.claimReport` measures a delta
 * rather than a total.
 */
function restoreState(i) {
  if (!savesEnabled()) return false;
  const s = S.saves[i];
  if (!s) return false;
  if (saveIsStale(s)) {
    toast('That state is from an older version of this track');
    return false;
  }
  // Inside a replay a slot is a moment rather than a car: there is no car of
  // yours on the road to put anywhere, and jumping the clock to the same point
  // of the lap is the same request answered in the only currency there is here.
  // It works on a slot taken while driving too - a slot's `ms` is a position on
  // the lap clock whichever side of the screen it was made on.
  if (S.watch) {
    watchSeek((s.ms || 0) / 1000);
    toast('Slot ' + (i + 1) + '  ' + fmt(s.ms || 0) +
          (slotName(s) ? '  ' + slotName(s) : ''));
    return true;
  }
  reportActivity('practice restore');
  S.saveActive = i;
  S.car.restore(s.car);
  S.run.restore(s.run, performance.now());
  // The part-accumulated physics step is thrown away for the reason it is
  // thrown away at a start: carried across, it is up to a whole extra substep
  // of throttle on a coin flip, which is a difference between two attempts at
  // the same corner that the driver did not make. See `Stepper.reset`.
  S.stepper.reset();
  if (S.ghost) S.ghost.t = (s.ghost && s.ghost.t) || 0;
  S.started = true;
  S.finishedPayload = null;
  hideResults();
  clearDelta();
  markHintSeen();
  // No `noteStart()` here. A restore is not an attempt at the track: `/api/start`
  // is posted from the one place that calls `run.start()` and from nowhere else,
  // so a corner drilled thirty times costs the counter nothing. The driving it
  // does still counts - `reportActivity` above banks the minutes and the metres
  // before the rewind destroys them. See `docs/runs-and-scoring.md`.
  updatePracticeTag();
  toast('Slot ' + (i + 1) + '  ' + fmt(s.run.time) +
        (slotName(s) ? '  ' + slotName(s) : ''));
  return true;
}

/**
 * What R does, and what the restart button on a phone does. One rule, because
 * they are one control wearing two shapes.
 *
 * With a slot active this goes back to it; `deactivate` turns practice off and
 * lines up at the start instead. Without a slot it is the plain restart it has
 * always been, and `deactivate` means nothing - two taps of a button that
 * restarts is just two restarts.
 *
 * **The phone had none of this.** The touch button called `restartRun` straight
 * out, so a save state could only be reached by opening the panel - on the one
 * device where the panel is the most expensive thing to open, and where the
 * whole point of the feature is not driving the lap again.
 */
function restartOrRestore(deactivate) {
  // **R is always the restart during a replay**, whatever is in the slots. The
  // split below exists because a driver wants the restore twenty times a minute
  // and the restart twice an hour; watching is the other way round - the thing
  // you keep doing is watching the lap again - and a slot is reached with its
  // own digit anyway.
  if (S.watch) { restartRun(); return; }
  if (S.saveActive >= 0 && savesEnabled()) {
    if (deactivate) deactivateSave();
    else restoreState(S.saveActive);
    return;
  }
  restartRun();
}

/**
 * Shift+R: stop practising, without throwing the slots away.
 *
 * The way *out* of practice mode, and it is one key because otherwise there
 * isn't one: with a slot active, R restores, and somebody who wants to go for a
 * time would have to open the panel and delete work they spent the session
 * placing. So the slot stays and only the *selection* is cleared - nothing is
 * active, R is the restart it has always been, and the run resets clean, which
 * is what lifts the taint.
 *
 * Picking a slot with a digit, or saving a new one with C, makes it active
 * again. Nothing is lost either way.
 */
function deactivateSave() {
  S.saveActive = -1;
  resetToStart();
  renderSaves();
  toast('Save state off - R restarts');
}

/** The PRACTICE badge over the clock: lit exactly while the run is tainted. */
function updatePracticeTag() {
  const el = $('practiceTag');
  if (el) el.style.display = (S.run && S.run.tainted) ? '' : 'none';
}

function toggleSaves(force) {
  const el = $('savesOv');
  const on = force != null ? force : el.style.display === 'none';
  // Before the display moves, like every other panel: one sheet is in front of
  // you at a time, and `syncPaused` reads the DOM.
  if (on) closeOtherPanels('saves');
  el.style.display = on ? '' : 'none';
  if ($('btnSaves')) $('btnSaves').classList.toggle('on', on);
  syncPaused();
  if (on) { renderSaves(); showSavesIntro(); }
}

/**
 * What a save state is, said once and then never again.
 *
 * The first-visit tour points at four buttons in a corner and says what each
 * one opens, which is the whole of what those four need. This one cannot be an
 * arrow, because what has to be said is not *where* the thing is - they just
 * clicked it - but three rules that are invisible from the outside: that the
 * ghost is frozen along with the car, that `R` changes meaning while a slot is
 * active, and that a lap driven from one does not count. The third is the one
 * that matters: finding it out by setting a personal best that silently fails
 * to save is the worst possible way to learn it.
 *
 * Same flag mechanism as the tour (`localStorage`, once per browser, `?tour=1`
 * to force it back) so there is one answer to "how does this game remember what
 * it has already told you".
 */
function showSavesIntro() {
  const el = $('savesIntro');
  if (!el) return;
  if (!tourForced() && (beingPhotographed() || !firstTime(SEEN_SAVES))) return;
  el.style.display = '';
}

/**
 * The panel: every track's states, this one first.
 *
 * All of them rather than only this track's, because a slot outlives the
 * session that made it and there has to be one place that shows what you are
 * actually carrying around - otherwise the only way to find a state on a track
 * you have not driven for a week is to go and drive it.
 */
function renderSaves() {
  const body = $('savesBody');
  if (!body) return;
  const key = savesKey();
  const names = window.DRIVE_TRACK_NAMES || {};
  const other = Object.entries(S.savesAll || {})
    .filter(([k, slots]) => k !== key && slots.length);

  const row = (k, s, i, here) => `
    <div class="saves-row${here && i === S.saveActive ? ' on' : ''}${here && saveIsStale(s) ? ' stale' : ''}"
         data-key="${esc(k)}" data-i="${i}">
      <span class="saves-n">${i + 1}</span>
      <b>${fmt(s.run.time)}</b>
      <input class="saves-name" value="${esc(slotName(s) || s.label || '')}"
             placeholder="${esc(s.label || '')}" maxlength="40">
      <button class="saves-edit" title="Rename" aria-label="Rename">
        <svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14.5 5.5l4 4"/></svg>
      </button>
      ${here && saveIsStale(s) ? '<span class="saves-stale">track has changed</span>'
                               : (here ? `<button class="saves-pick" role="radio"
             aria-checked="${i === S.saveActive}"
             title="${i === S.saveActive ? 'Stop using this state' : 'Use this state'}"></button>` : '')}
      <button class="saves-x" title="Delete">&times;</button>
    </div>`;

  // **All nine, always.** The slots are numbered because 1-9 are the keys that
  // reach them, so a list that shows only the ones you have filled is a list
  // whose numbers stop matching the keyboard the moment you delete one from the
  // middle. Showing the empties also stops the panel resizing as you use it -
  // a sheet that grows a row every time you press C, and jumps when the last
  // one goes, is a sheet that moves the button you were about to click.
  const mine = key ? Array.from({ length: MAX_SLOTS }, (_, i) => {
    const s = S.saves[i];
    return s ? row(key, s, i, true) : `
      <div class="saves-row empty">
        <span class="saves-n">${i + 1}</span>
        <b>--:--.---</b>
        <span class="saves-free">Empty</span>
      </div>`;
  }).join('') : '';

  body.innerHTML = (key ? `
    <div class="saves-group">
      <div class="saves-track">${esc(S.track.name)}<span>${S.saves.length} of ${MAX_SLOTS}</span></div>
      ${mine}
    </div>` : '') + other.map(([k, slots]) => `
    <div class="saves-group">
      <div class="saves-track">${esc(names[k] || k)}<span>${slots.length} state${slots.length > 1 ? 's' : ''}</span></div>
      ${slots.map((s, i) => row(k, s, i, false)).join('')}
    </div>`).join('');

  // Present but dead when there is nothing to clear, rather than absent. A
  // button that comes and goes is the resize this list exists to avoid, and a
  // greyed one also says *what would happen* if there were something to clear.
  const clear = $('btnSavesClear');
  if (clear) clear.disabled = !S.saves.length && !other.length;
}

/**
 * One handler for the whole panel rather than a listener per row, because the
 * rows are rebuilt on every change and per-row listeners would have to be too.
 */
function wireSaves() {
  const body = $('savesBody');
  if (!body) return;
  body.addEventListener('click', (e) => {
    const row = e.target.closest('.saves-row');
    if (!row) return;
    const i = +row.dataset.i;
    const mine = row.dataset.key === savesKey();
    // The name is plain text until you say otherwise: the pencil is what turns
    // it into a field, and it selects what is there so a rename is one gesture
    // rather than a tap followed by a hunt for the end of the word.
    if (e.target.closest('.saves-edit')) {
      const input = row.querySelector('.saves-name');
      if (input) { input.focus(); input.select(); }
      return;
    }
    // A radio you can turn off. Picking one is what R will go back to; picking
    // the one already lit is the panel's way of saying Shift+R, so the two ways
    // out of practice mode are the same gesture in the two places you might
    // look for it - and nothing is deleted either way.
    if (e.target.closest('.saves-pick')) {
      if (!mine) return;
      if (i === S.saveActive) { deactivateSave(); return; }
      if (restoreState(i)) toggleSaves(false);
      return;
    }
    if (!e.target.closest('.saves-x')) return;
    if (mine) {
      S.saves.splice(i, 1);
      if (S.saveActive >= S.saves.length) S.saveActive = S.saves.length - 1;
      persistSaves();
      if (S.savesAll) S.savesAll[row.dataset.key] = S.saves;
    } else {
      // Another track's row: edit the cached copy and write that track's whole
      // list back, which is the same request this track's would make.
      const slots = (S.savesAll || {})[row.dataset.key] || [];
      slots.splice(i, 1);
      S.savesAll[row.dataset.key] = slots;
      fetch('/api/saves/' + encodeURIComponent(row.dataset.key), {
        method: slots.length ? 'PUT' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: slots.length ? JSON.stringify({ saves: slots }) : undefined,
      }).catch(() => {});
    }
    renderSaves();
  });
  // Renaming is committed on the way out of the field rather than per keystroke,
  // so typing a name is one write and not twelve.
  body.addEventListener('change', (e) => {
    const row = e.target.closest('.saves-row');
    if (!row || !e.target.classList.contains('saves-name')) return;
    if (row.dataset.key !== savesKey()) return;
    const s = S.saves[+row.dataset.i];
    if (!s) return;
    s.name = e.target.value.trim().slice(0, 40);
    persistSaves();
  });
  $('btnSavesClose').onclick = () => toggleSaves(false);
  // Dismissed rather than auto-timed, unlike the tour: the tour sits over a
  // results sheet and is in the way of driving again, while this is inside a
  // panel somebody deliberately opened and there is nothing behind it to get
  // back to.
  $('btnSavesIntroOk').onclick = () => { $('savesIntro').style.display = 'none'; };
  // The desktop pair only. Their touch twins are bound in `bindInput` alongside
  // the other thumb buttons, on `touchstart` rather than on click - see the note
  // there. All four still land on these same two functions, so the phone cannot
  // grow its own idea of when a save is allowed.
  const btnNew = $('btnSaveNew');
  if (btnNew) btnNew.onclick = () => saveState();
  const btnList = $('btnSaves');
  if (btnList) btnList.onclick = () => toggleSaves();
  $('btnSavesClear').onclick = () => {
    S.saves = [];
    S.saveActive = -1;
    S.savesAll = {};
    if (CFG.loggedIn) fetch('/api/saves', { method: 'DELETE' }).catch(() => {});
    else writeLocalSaves({});
    renderSaves();
    toast('Save states cleared');
  };
}

/**
 * Enter: whatever the host's button says right now.
 *
 * Deliberately routed through the same guard the button is behind rather than
 * emitting on its own - the server refuses a non-host anyway, and a key that
 * silently does nothing for everybody except one person is easier to explain
 * than one that sends a message nobody acts on. Silent for everyone else, and
 * silent mid-race: there is no third thing Enter could mean there.
 */
function hostStart() {
  if (CFG.mode !== 'room' || !S.isHost || !S.socket) return;
  if (S.racePhase !== 'free' && S.racePhase !== 'results' &&
      S.racePhase !== 'qualifying') return;
  $('raceOver').style.display = 'none';
  S.socket.emit('start_race', { code: CFG.room });
}

/**
 * Escape (or O): close whatever is in front of me.
 *
 * Innermost first - the speed menu, then any panel, then the replay under all of
 * it - and only when there is nothing left does it mean "open settings". The
 * controls sheet was missing from that list, so pressing Escape while reading it
 * opened settings on top of it: the one key everybody presses to get out of
 * something put something else in the way.
 *
 * **The replay used to be first, and that was right until it stopped being.**
 * While watching took the whole HUD away there was nothing that could be over a
 * replay, so "a replay is the innermost thing" and "a replay is the only thing"
 * were the same sentence. Now the corner buttons are back and C, J, L and P all
 * work while watching, so a panel opened from inside a replay is genuinely on
 * top of it - and with `S.watch` first, Escape over the save-state panel did not
 * close the panel, it **ended the lap you were watching**, which is a keypress
 * that cannot be undone. The panels go above it and the order is now what the
 * screen looks like, top to bottom.
 */
function onEscape() {
  // The result sheet first: it is over everything, and it is the thing you
  // have just finished reading.
  if (S.garageOpen) toggleGarage(false);
  else if ($('raceOver') && $('raceOver').style.display !== 'none') closeRaceOver();
  else if ($('rateList') && $('rateList').style.display !== 'none') toggleRates(false);
  else if ($('boardOv').style.display !== 'none') toggleBoard(false);
  else if ($('tracksOv').style.display !== 'none') toggleTracks(false);
  else if ($('savesOv').style.display !== 'none') toggleSaves(false);
  else if (S.helpOpen) toggleHelp(false);
  else if (S.watch) stopWatching();
  else toggleMenu();
}

function readInput() {
  const on = (k) => keys.has(k) || touchKeys.has(k);
  input.throttle = on('up') ? 1 : 0;
  input.brake = on('down') ? 1 : 0;
  input.steer = (on('right') ? 1 : 0) - (on('left') ? 1 : 0);
  input.handbrake = on('drift');
  if (upright()) {
    if (S.thumbGo && !input.brake && !document.body.classList.contains('side-open')) {
      input.throttle = 1;
    }
    input.steer = input.steer || thumbSteer();
  }
  return input;
}

/**
 * The keys a replay claims, or false if this is not one of them.
 *
 * The transport is the driving keys, which is not a coincidence: they are the
 * ones a hand is already on, they are free because nothing is being driven, and
 * every one of them means the same kind of thing it means on the road - the
 * arrows move you through the lap, Space is the one you hold, and R, T, C and J
 * are still restart, last checkpoint, save and the panel.
 *
 * **It returns true for what it took**, so the caller can stop: R, T, C, J and
 * the digits are handled again forty lines further down for a driver, and the
 * two answers are different. Everything it does not claim - H, K, L, O, P, M,
 * Escape, and the Q and F camera holds - falls through untouched.
 *
 * Comma and full stop are the video-editor pair, and one frame is one *ghost*
 * frame (1/15s) rather than one rendered one: the recording has no state between
 * its own samples, so a smaller step would be the same picture twice.
 */
function replayKey(e) {
  const w = S.watch;
  const h = 1 / (w.cars[w.at].g.hz || GHOST_RATE);
  switch (e.code) {
    case 'Space': e.preventDefault(); watchPlay(!w.playing); return true;
    // Seeking pauses, which is what a scrubber does: you moved the film to look
    // at something, and having it run on from where you stopped is the thing
    // taking the picture away again.
    case 'ArrowLeft': case 'KeyA': e.preventDefault(); watchSeek(w.t - 5); return true;
    case 'ArrowRight': case 'KeyD': e.preventDefault(); watchSeek(w.t + 5); return true;
    case 'ArrowUp': case 'KeyW': e.preventDefault(); stepReplayRate(1); return true;
    case 'ArrowDown': case 'KeyS': e.preventDefault(); stepReplayRate(-1); return true;
    case 'Comma': e.preventDefault(); watchSeek(w.t - h); return true;
    case 'Period': e.preventDefault(); watchSeek(w.t + h); return true;
    default: return false;
  }
}

/**
 * Which camera the keyboard is asking for, in the two words the renderer reads.
 *
 * Held, not toggled, and that is the whole design: a look behind you is a glance
 * you take with a hand you need back, so it ends when you let go and there is no
 * state left to be stuck in - which is also what makes it safe to put on glass,
 * where there is no keyup to rely on but a thumb leaving the button is the same
 * event. `touchKeys` is read for `rear` only: the phone's mirror button lives
 * beside the item button in a room, and there is nowhere to put a second one.
 *
 * The names are a contract with `Renderer.follow`, and pinned in test_rules_js.
 */
function viewKeys() {
  return { rear: keys.has('rear') || touchKeys.has('rear'), first: keys.has('first') };
}

// ---------------------------------------------------------------------------
// Frame
// ---------------------------------------------------------------------------
let lastFrame = performance.now();

// Warming up: how many frames in a row have come back quickly. See `noteWarm`,
// which is what holds the framed door shut until they do.
let warmRun = 0;

/**
 * Tell the door when the renderer is genuinely smooth.
 *
 * Not "the world is built": a built world still has shader programs left to
 * link, and each one stalls the frame that first needs it. So the test is the
 * symptom rather than any of its causes - twelve consecutive frames under 34ms
 * means the thing is actually running, whatever machine it is on and whatever
 * was left to compile.
 *
 * Consecutive is the whole of it. A *mean* would be dragged under the line by
 * the good frames between the stalls, which is exactly the state we are waiting
 * to leave: 2fps for ten seconds is not uniformly slow, it is fast frames with
 * compilation spikes through them.
 *
 * There is no time limit in here on purpose. The promise that the door always
 * opens is a `setTimeout` owned by the door itself, because a limit checked from
 * inside the frame loop is not a limit at all: the case it exists for is frames
 * not arriving, and a page whose rAF is throttled - an iframe below the fold, a
 * portal still showing its own splash, a background tab - would sit on Loading
 * for ever waiting for the frame that was going to notice the wait was too long.
 */
function noteWarm(ms) {
  if (!window.DriveDoor || window.DriveDoor.isReady()) return;
  warmRun = ms < 34 ? warmRun + 1 : 0;
  if (warmRun >= 12) window.DriveDoor.ready();
}

/**
 * The loading screen: the picture and name of where you are going, over everything.
 *
 * The page arrives with it already up (play.html), because what it covers is a page
 * with no world on it yet. A switch puts it back with `veil(card)`. It lifts
 * once the game is running smoothly under it, and not when the world is built: the
 * first frames put all of it on the GPU. `liftBy` is when it stops waiting for that,
 * for a machine that is never smooth.
 */
const SMOOTH_MS = 40, SMOOTH_RUN = 20, SMOOTH_WAIT = 3000;
let liftBy = 0, smooth = 0, veilN = 0;
const veiled = () => { const el = $('veil'); return !!el && !el.classList.contains('off'); };
function liftWhenSmooth(now, ms) {
  smooth = ms < SMOOTH_MS ? smooth + 1 : 0;
  // A race does not wait for anybody's loading screen.
  const racing = S.racePhase === 'countdown' || S.racePhase === 'racing';
  if (smooth >= (racing ? 3 : SMOOTH_RUN) || now > liftBy || (racing && now > liftBy - SMOOTH_WAIT + 500)) { veil(null); warmCovers(); }
}
/** The line along the bottom of it: glide to `p` over `ms`. Stages, in order: 0-.49 the page or
 *  the track arriving, -.5 built, -.9 its pictures, 1 as it lifts. */
function veilBar(p, ms) {
  const el = document.querySelector('#veil i');
  if (!el) return;
  if (!p) { el.style.transition = 'none'; el.style.transform = 'scaleX(0)'; el.offsetWidth; return; }
  el.style.transition = `transform ${ms}ms ease-out`;
  el.style.transform = `scaleX(${p})`;
}
/**
 * The line while a track comes down. Nothing says how far along a 20KB file is, so it
 * goes by how long one should take: the last switch, or before any, what the page's own
 * download says about this connection. Running late, it slows down instead of stopping.
 */
let trackMs = 0;
function veilLoading() {
  if (!trackMs) {
    const nav = performance.getEntriesByType('navigation')[0] || {};
    const wait = nav.responseStart - nav.requestStart, per = (nav.responseEnd - nav.responseStart) / nav.transferSize;
    trackMs = Math.min(8000, Math.max(300, wait + 25000 * per || 1500));
  }
  const n = veilN;
  veilBar(0.35, trackMs);
  setTimeout(() => { if (n === veilN && !liftBy && !veilBuilt) veilBar(0.49, Math.max(15000, trackMs * 8)); }, trackMs);
}
let veilBuilt = false;
function veil(card) {
  const el = $('veil');
  veilBuilt = false;
  liftBy = 0; veilN++;
  if (!el) return;
  if (card) {
    const pic = el.firstElementChild;
    pic.className = '';                      // its onload puts it back, whole
    if (card.image) pic.src = card.image; else pic.removeAttribute('src');
    el.lastElementChild.textContent = card.name || '';
    veilBar(0); veilLoading();
  } else veilBar(1, 250);
  el.classList.toggle('off', !card);
}

/**
 * The world is built: get all of it onto the GPU, then let `frame` lift the veil.
 * It waits for the world's pictures, but not for long: on a slow connection the ones
 * still to come are put up as they land. `?.`: both modules can be an hour-old copy.
 */
const ART_WAIT = 4000;
async function arrive() {
  const n = veilN;
  veilBuilt = true;
  veilBar(0.5, 300);
  const art = buildTrack.artReady?.((f) => { if (n === veilN && !liftBy) veilBar(0.5 + 0.4 * f, 300); }) || Promise.resolve();
  const all = await Promise.race([art.then(() => true), new Promise((ok) => setTimeout(ok, ART_WAIT))]);
  if (n !== veilN) return;                      // on the way somewhere else already
  S.renderer.warm?.();
  smooth = 0;
  liftBy = performance.now() + SMOOTH_WAIT;
  veilBar(0.98, SMOOTH_WAIT);
  if (!all) art.then(() => { if (n === veilN - 1) S.renderer.warm?.(); });
}

function frame(now) {
  requestAnimationFrame(frame);
  if (liftBy) liftWhenSmooth(now, now - lastFrame);
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  noteWarm(now - lastFrame);
  lastFrame = now;
  // Paused (a panel, the garage) or another window in front: the car goes
  // quiet. A hidden tab has no frames at all and is `visibilitychange`'s job.
  S.sound.hush(S.paused || !document.hasFocus());

  // Above the early returns, so the counter keeps counting in a replay and while
  // a panel has the game paused - a frame rate that stopped updating the moment
  // you opened something would look like the number itself had frozen.
  fpsTick(now);

  // The music books its next few notes against the audio clock, and this is
  // the only thing on the page running often enough to turn that handle. Above
  // the early returns on purpose: a replay is still the game, and a preview
  // shot has no sound at all, so neither is a reason for the loop to stop.
  S.sound.musicTick();

  // The held items expire on `game.js`'s own clock, not the car's: see
  // `ITEM_TIME`.
  expireItems(now);
  spinItems(now);
  updateItemRing();
  grabItemBoxes(now);

  // Shot mode: hold the whole track in frame and render nothing else. This is
  // how the switcher's pictures are taken (tools/shoot_tracks.py), so the
  // preview of a track is always the track as it is now rather than a drawing
  // of it that has to be kept in step.
  if (S.shot) {
    if (S.shotAt != null) {
      // Park the car and let the *ordinary* camera follow it. `render` is given
      // a real dt so its follow spring settles rather than trailing a car that
      // teleported, which otherwise leaves the camera at the origin looking at
      // nothing for the first second - and a screenshot is all first second.
      seatCarAlongLap(S.shotAt);
      S.renderer.follow(S.car, dt);
      // The mesh has to be moved as well as the body. `S.car` is the simulation
      // and `S.view` is the thing you can see, and the normal frame path updates
      // both - so without this the car is parked correctly on the road and drawn
      // at the origin, which reads as a view with no car in it.
      S.view.update(S.car.pos, S.car.quat, {
        groundY: S.car.groundY,
        groundN: S.car.grounded ? S.car.groundN : null,
      });
    } else if (S.shotMode === 'plan') {
      planCamera();
    } else {
      shotCamera();
    }
    S.renderer.render(dt);
    return;
  }

  // A replay is somebody else's run, so none of the below applies to it: no
  // input, no physics, no clock of yours, and the camera belongs to them.
  if (S.watch) {
    updateWatch(dt);
    // The movers follow the lap's clock, not the parked car's, or every one
    // stands frozen through somebody else's run.
    if (S.built.movers) S.built.movers.place(Math.round(S.watch.t / T.FIXED_DT));
    // Your car is parked for the replay, so nothing is stepping it - and a tow
    // you were in when you pressed Watch would otherwise hang in the air over
    // somebody else's lap. Bleed it, and let the streaks fly themselves out.
    S.car.draft(null, dt);
    // Same for the help you had for being behind: the race you were in is not
    // the one on the screen, and nothing steps the car while a replay runs.
    S.car.catchup(null, dt);
    S.renderer.draft(S.car, dt);
    // And everybody else's, for the same reason: nothing steps a rival while a
    // replay is on, so a tow one of them was in would hang in the air over
    // somebody else's lap for as long as you watched it.
    for (const r of S.remotes.values()) {
      r.slipCharge = 0; r.slipBoost = 0;
      S.renderer.draft(r, dt, r.draftFx);
    }
    // The views work on a replay too, because there is nothing about them that
    // needs the car to be yours: a lap you are watching is exactly where you
    // want to see what the driver could see.
    // The watched car's own seat, not the Classic's: each body has its eye
    // somewhere else, and the default left a strip of road under the bonnet.
    const seen = S.watch.cars[S.watch.at];
    if (S.watch.swarm) swarmCam(dt);
    else S.renderer.follow(S.watch.subject, dt, { ...viewKeys(), hold: replayHitHold(S.watch),
                                                  eye: seen && seen.view ? seen.view.eye : null });
    // Watching is not driving, and it takes the field with it: the room is
    // still going round out there, but a camera on somebody else's lap is not
    // where any of it is happening, so hearing it from here would be noise.
    S.sound.rivals(null);
    // `updateHud` is below the early return and none of it is true here, but the
    // map is: it is the track and where the cars on it are, which is exactly as
    // true of somebody else's lap as of your own. So the replay draws the one
    // piece of the HUD it has kept - and a race's place and lap, which are
    // about the recording too.
    drawMinimap();
    if ((S.hudTick = (S.hudTick + 1) % 3) === 0) { replayPlace(); replaySlots(); }
    S.renderer.render(dt);
    return;
  }

  if (CFG.tv) {
    updateRemotes(dt);
    // The parts of `render` that are the world rather than your own car.
    moveRopes(now);
    animateItemBoxes(now);
    moveShots(dt);
    tvRender(dt);
    drawMinimap();
    return;
  }

  // Across the line in a race, the car is not yours any more - see `autopilot`.
  const inp = raceIsRun() ? autopilot() : readInput();
  // Nobody drives behind the loading screen: a held key would start the clock unseen.
  if (veiled() && !S.raceMode) inp.throttle = inp.brake = inp.steer = 0;
  // Still smoking from a hit: the engine is off the pace until it clears.
  // Through the input rather than the speed, so the recording and the
  // verifier see the same held-back car the screen does.
  if (S.hitSmoke > 0 && S.car.speed > HIT_SLOW * T.MAX_SPEED) inp.throttle = 0;

  // In solo, the clock starts the moment you ask the car to move. In a race it
  // starts on the green light, which the server picks for everyone.
  // Not while a countdown is running. The car is held still for those five
  // seconds either way, but the *clock* would start on the first press and post
  // an attempt that nobody drove. A race countdown is already excluded by
  // `raceMode`; qualifying's is not, because qualifying is not a race.
  //
  // **The clock and the car must share a zero, and for a long time they did
  // not.** The order in this function is: start the clock, step the physics,
  // then `run.update` - which reads `now - startedAt`, i.e. **0**, and records
  // the ghost's frame 0 there. So the car had already been accelerated by a
  // whole frame when the clock said it had not moved, and nobody was charged
  // for the distance. Worse, `Stepper.acc` carried up to one `FIXED_DT` across
  // the start, so the number of free substeps was 0 to 4 depending on frame
  // timing: measured on the real board, laps differed by up to ~33ms of
  // unrecorded run-up, and it rewarded a *low* frame rate.
  //
  // Two lines fix it. `stepper.reset()` drops the carried remainder, and
  // `clockStarting` skips this frame's physics so `run.update` samples a car
  // that is genuinely stationary on the line at t=0. The cost is one frame of
  // throttle (<=17ms) and everybody pays it.
  let clockStarting = false;
  if (!S.started && !S.raceMode && S.racePhase !== 'qual_countdown' &&
      (inp.throttle || inp.brake || inp.steer)) {
    S.started = true;
    S.stepper.reset();
    S.run.start(now);
    clockStarting = true;
    noteStart();
    markHintSeen();
    // **Driving closes the drawer.** You arrive in a room with it open, which
    // is right - the roster and the chat are what a lobby is - but a third of
    // the screen is a strange thing to be looking through once the car is
    // moving, and reaching for the X with the car already going is a moment
    // you did not need to spend. Only on the first move of a run, so somebody
    // who opened it deliberately mid-lap keeps it.
    if (document.body.classList.contains('side-open')) showSide(false);
    // `Run.start` is the one thing that lifts the taint, so it is one of the
    // three places the badge can change. The other two are a restore and a
    // reset; between them they are every transition it has.
    updatePracticeTag();
  }
  if (S.raceMode && S.racePhase === 'racing' && !S.started && S.raceT0 != null && now >= S.raceT0) {
    S.started = true;
    S.car.frozen = false;
    // Same as the practice branch above: the lights have gone out, so the
    // drawer is in the way rather than in use.
    if (document.body.classList.contains('side-open')) showSide(false);
    // Reset for the same reason, but **no skipped frame**: the green light is
    // `raceT0`, which is already in the past by the time this runs, so the clock
    // is legitimately non-zero and the car is owed that motion. Everyone in the
    // room shares the one server timestamp, and no lap set in a room reaches the
    // leaderboard anyway.
    S.stepper.reset();
    S.run.start(S.raceT0);
    noteStart();
    markHintSeen();
    updatePracticeTag();
    // A browser that reloaded mid-race picks its lap and its checkpoints back
    // up here, on the far side of the `start` that would otherwise have wiped
    // them. Once: it describes the moment this page came back, and a later
    // restart is a car going round again from nothing.
    if (S.resumeAt) { S.run.resumeAt(S.resumeAt.lap, S.resumeAt.cp); S.resumeAt = null; }
  }

  // `?draft=charge|boost` pins the tow, for the same reason `?panel=` and
  // `?touch=1` exist: the air round the car is the whole of what a slipstream
  // looks like, and photographing it otherwise takes two browsers, two people
  // and somebody driving eight car lengths ahead of the shutter.
  if (S.draftDemo) {
    if (S.draftDemo === 'boost') S.car.slipBoost = T.SLIP_BOOST;
    else S.car.slipCharge = 1;
  }

  // Rivals are brought up to now *before* the physics that has to hit them.
  // This used to run after, so every fixed substep in the frame resolved contact
  // against where the other cars were a frame ago - a car length of error at
  // racing speed, all of it in the direction of travel.
  updateRemotes(dt);

  // One list per frame rather than one per substep: the remote cars are
  // interpolated above and do not move again inside the fixed-step loop.
  const rivals = contactOn() ? collidables() : null;
  // Same again for the gap to the leader: it is read off the poses that were
  // brought up to date above and cannot change between substeps. `?catchup=`
  // pins it, the way `?draft=` pins a tow.
  const gap = S.catchupDemo != null ? S.catchupDemo : gapToLeader();
  if (!S.paused && !clockStarting) {
    S.stepper.run(dt, (h) => {
      // Before the step, not after: an anchor is the state a step *starts*
      // from, so that the server can seed a car from it and run the same eight
      // steps. See Run.noteStep.
      // The world's clock, taken from the recording rather than counted here -
      // the number the verifier will use for this same step. Outside a run
      // nothing is being recorded and the car's own counter simply keeps going,
      // so the herd walks on the grid and after the flag as well as during.
      const ti = S.run.stepIndex();
      if (ti !== null) S.car.tick = ti;
      S.run.noteStep(S.car, inp, now);
      S.car.step(h, inp);
      if (rivals) S.car.resolveCars(rivals, h);
      // Always called, even with nobody to tow off: that is what bleeds a
      // charge away when you drop out of the hole, or when the phase changes
      // under you and the other cars stop being there at all.
      S.car.draft(rivals, h);
      // And always called with the gap, `null` included, for the same reason:
      // taking the lead or the race ending has to bleed the help away rather
      // than leave the last value of it running.
      S.car.catchup(gap, h);
    });
  }

  // Where the movers are this frame. Posed off the same integer the physics
  // used, so the dinosaur you can see and the dinosaur you can hit are the same
  // one - a separate animation clock is how those two come apart.
  if (S.built.movers) S.built.movers.place(S.car ? S.car.tick : 0);

  // run bookkeeping
  // The input goes in as well as the car: a ghost frame's ninth value is what
  // the driver was pressing, which no amount of looking at the car can recover.
  const events = S.run.update(S.car, now, inp, S.stepper);
  for (const e of events) {
    if (e === 'cp') {
      S.sound.checkpoint();
      toast('Checkpoint ' + S.run.nextCp + '/' + S.run.cps.length + '  ' + fmt(S.run.time));
      // Shown at the checkpoint and then faded out, rather than ticking away
      // all lap: a number that only moves when something happened is a number
      // you read. What it is measured against is the whole question, and the
      // answer is different in each of the three sessions - see splitRef.
      const ref = splitRef(S.run.cpIndex(), S.run.s);
      if (ref != null) showDelta(S.run.time - ref);
    }
    if (e === 'missed') { S.sound.missed(); toast('Missed a checkpoint!'); }
    // A lap of a multi-lap race. The checkpoint chime rather than the finish
    // one: nothing has finished, and the fanfare belongs to the flag.
    if (e === 'lap') {
      S.sound.checkpoint();
      toast('Lap ' + S.run.lap + '/' + S.run.laps + '  ' + fmt(S.run.time));
      // Reported to the room like any other gate, which is two things at once:
      // the delta is your lap against the leader's, and it is what a reload is
      // rebuilt from - without it the room cannot tell a car that has just
      // crossed the line from one sitting on the last checkpoint before it.
      const ref = splitRef(S.run.cpIndex(), S.run.s);
      if (ref != null) showDelta(S.run.time - ref);
      hud(now);
    }
    if (e === 'finish') onFinish();
  }

  drive(inp);
  render(dt, now);
  // The clock and the speed move every frame; everything else in the HUD is
  // cheap to look at but expensive to draw, so it stays on the slow tick.
  hudFast();
  if ((S.hudTick = (S.hudTick + 1) % 3) === 0) { hud(now); if (CFG.pad) padView(); }
  sendPose(now);
}

function drive(inp) {
  const car = S.car;
  // Engine, tyres and wind, driven from the car's own state every frame.
  S.sound.engine(Math.min(1, car.speed / T.MAX_SPEED), inp.throttle, car.slip,
                 !car.grounded, Math.max(-1, Math.min(1, (car.fwd ? car.fwd.y : 0) * 4)),
                 Math.min(1, (car.padBoost || 0) / T.PAD_BOOST));
  // The tow's own air, on the same tick: it fills with the charge and falls
  // away with the boost, so the whole thing is audible without being looked at.
  // The tow's rushing air is the same air a pad's boost makes, so the band
  // opens for either - but only a tow has a charge to fill it with beforehand.
  S.sound.draft(car.slipCharge,
                Math.max(car.slipBoost / T.SLIP_BOOST, car.padBoost / T.PAD_BOOST,
                         car.itemBoost > 0 ? 1 : 0));
  // tyre smoke while sliding, dust when off the road
  const kind = smokeFor(car);
  if (kind) tyreSmoke(car, kind);
}

/**
 * What the tyres are making: nothing, smoke, or dust.
 *
 * A pure reading of a car, which is what lets a *recorded* one use it. Sliding
 * on the road is smoke, sliding on the grass is dust, and simply being on the
 * grass at any pace is dust too - the last one is why a car that has run wide
 * kicks up a trail without the back stepping out.
 */
function smokeFor(car) {
  if (!car.grounded) return null;
  if (car.slip > 0.3) return car.offroad ? 'dust' : 'smoke';
  return car.offroad && car.speed > 8 ? 'dust' : null;
}

/** A puff off the back tyres of a car, driven or recorded. */
function tyreSmoke(car, kind) {
  const back = new THREE.Vector3().copy(car.pos)
    .addScaledVector(car.fwd, -1.3).addScaledVector(car.up, -0.3);
  const jitter = new THREE.Vector3((Math.random() - 0.5) * 2, 0.9, (Math.random() - 0.5) * 2);
  S.renderer.smoke(back, jitter, kind);
}

const REENTRY = [0xfff0b0, 0xffb347, 0xff6a1f, 0xff3b10];

/**
 * A car falling into the void on a track with `pal.reentry` burns up like a
 * capsule coming in: plasma off its leading face, building with the fall.
 * Drawn straight into the renderer's particle pool, which a cached
 * `render.js` already has.
 */
function reentry(car) {
  const pal = S.built && S.built.palette;
  if (!pal || !pal.reentry) return;
  // Only once it is below every road on the track - a jump or a descent
  // never gets here - building to full well before the kill line.
  const burning = !car.grounded && car.respawnIn <= 0 && car.vel.y < -5;
  const k = burning ? Math.min(1, Math.max(0, (S.built.minY - 1 - car.pos.y) / 8)) : 0;
  // A cached sound.js has no `reentry`, and is simply silent.
  if (S.sound.reentry) S.sound.reentry(k);
  if (k <= 0) return;
  // A shell round the nose, the way a heat shield burns: each puff is born
  // on a ring ahead of the bumper and carried with the car while it slides
  // back along the body, so the fire wraps the front and streams off behind.
  const right = new THREE.Vector3().crossVectors(car.fwd, car.up).normalize();
  for (let i = 0, n = 2 + Math.round(k * 2); i < n; i++) {
    const a = Math.random() * Math.PI * 2, r = 0.5 + Math.random() * 0.6;
    const ring = right.clone().multiplyScalar(Math.cos(a) * 1.15 * r)
      .addScaledVector(car.up, Math.sin(a) * 0.6 * r + 0.25);
    const p = car.pos.clone().addScaledVector(car.fwd, 1.5 + Math.random() * 0.4).add(ring);
    const v = car.vel.clone().multiplyScalar(0.92)
      .addScaledVector(car.fwd, -(5 + k * 6))
      .addScaledVector(ring, 3);
    const c = REENTRY[Math.min(3, Math.floor(Math.random() * (1 + k * 3)))];
    S.renderer.particles.spawn(p, v, c, 0.45 + k * 0.45, 0.2 + Math.random() * 0.12, 1.2);
  }
  // and smoke off the back of the fire, left behind to stream up past you
  if (Math.random() < 0.4 + k * 0.5) {
    const p = car.pos.clone().addScaledVector(car.fwd, -0.6).add(new THREE.Vector3(
      (Math.random() - 0.5) * 1.6, (Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 1.6));
    const v = car.vel.clone().multiplyScalar(0.3).add(new THREE.Vector3(
      (Math.random() - 0.5) * 3, 0, (Math.random() - 0.5) * 3));
    S.renderer.particles.spawn(p, v, Math.random() < 0.5 ? 0x2a2522 : 0x45403c,
                               0.9 + k * 0.7, 0.5 + Math.random() * 0.3, 2.2, THREE.NormalBlending);
  }
}

const _stepped = new THREE.Vector3();
/**
 * The car moves in steps of 1/120 s and a frame holds two of them, or three, so
 * drawn where the last step left it the car hops against a camera that does not.
 * It is drawn where it was at the frame's own moment, and put back exactly.
 */
function render(dt, now) {
  const { pos, vel } = S.car;
  _stepped.copy(pos);
  pos.addScaledVector(vel, Math.min(0, S.stepper.acc - T.FIXED_DT));
  try { drawFrame(dt, now); } finally { pos.copy(_stepped); }
}

function drawFrame(dt, now) {
  const car = S.car;
  hitSmoke(dt);
  reentry(car);
  moveRopes(now);
  animateItemBoxes(now);
  moveShots(dt);
  shellWarning(now);
  const watched = S.spec && S.remotes.get(S.spec);
  S.renderer.follow(watched || car, dt,
                    // A remote's smoke starts on the server's word and outlasts
                    // `HIT_HOLD_S`, which covers its tumble arriving a round
                    // trip later on its poses.
                    { ...viewKeys(), hold: watched ? watched.hitSmoke > 0 : S.hitHold > 0,
                      eye: (watched ? watched.view : S.view).eye });
  // The ears ride the camera, so they are moved the moment it has been - and
  // the field is spatialised against where it has just gone rather than where
  // it was last frame. Your own car stays out of this: it is the thing you are
  // sitting in, and it has no direction to arrive from.
  S.sound.listener(S.renderer.camera);
  S.sound.underwater?.(!!S.renderer.underwater);
  S.sound.rivals(rivalSound());
  S.view.update(car.pos, car.quat, {
    lean: car.bumpLean + (-car.steer * Math.min(1, car.speed / T.MAX_SPEED) * 0.06),
    steer: car.steer,
    spin: car.wheelSpin,
    groundY: car.groundY,
    groundN: car.grounded ? car.groundN : null,
    // Read off the same flags the network and the ghost recorder use, so your
    // own car's lamps and the ones every rival sees are the same lamps.
    ...lampsOf(car.flags()),
  });
  S.view.setVisible(car.respawnIn <= 0 && !S.spectating);
  S.renderer.draft(car, dt);

  // the ghost you are chasing, in its owner's colour and showing its lamps
  if (ghostOn() && S.started) {
    const gv = ghostView();
    const t = (S.run.state === 'running' ? S.run.time : 0) / 1000;
    const f = S.ghost.at(t);
    if (f) {
      gv.group.visible = true;
      const q = new THREE.Quaternion(f[3], f[4], f[5], f[6]).normalize();
      // The eighth value is what the driver was doing at that instant, if the
      // lap is new enough to have been recorded with it (see Run._recordGhost).
      const gp = new THREE.Vector3(f[0], f[1], f[2]);
      gv.update(gp, q, lampsOf(f[7]));
      gv.shadow.visible = false;
      /*
       * And the air round it, off the same recording the car is drawn from.
       * A ghost is a lap you are being shown rather than a rival, and where its
       * driver took a pad or got a tow is most of what there is to learn from
       * it - it is the difference between "they are pulling away here" and
       * "they are pulling away here *because* of what they did two corners
       * back". Silent, unlike your own: the whoosh belongs to the car you are
       * sitting in, and two of them a pad reads as an echo.
       */
      ghostAir(t, gp, q, dt);
    } else if (S.ghostView) {
      S.ghostView.group.visible = false;
      S.ghostView.shadow.visible = false;
      ghostAir(null, null, null, dt);
    }
  } else if (S.ghostView) {
    S.ghostView.group.visible = false;
    S.ghostView.shadow.visible = false;
    ghostAir(null, null, null, dt);
  }

  // A phone driving a TV room is the controller, and the TV is the picture.
  if (!CFG.pad) S.renderer.render(dt);
  void now;
}

/** The controller's big place and lap, read off the HUD the phone is not showing. */
function padView() {
  const place = $('place'), lap = $('lapNum');
  $('padPlace').textContent = place.style.display === 'none' ? '' : $('placeNum').textContent;
  $('padPlace').className = place.className;
  $('padLap').textContent = lap.style.display === 'none' ? '' : lap.textContent;
}

/**
 * Big Drive's split screen: one viewport per person in the room, in seat
 * order, each with a camera of its own. `Renderer.follow` keeps its smoothing
 * on the renderer, so each view's camera and that state are swapped in around
 * its own call. Bots are on the road but get no screen.
 */
const TV_CAM = ['camera', 'camPos', 'camUp', 'camLook', 'camFwd', 'mode', 'started', 'shake'];

function tvRects(n, w, h) {
  if (n === 1) return [[0, 0, w, h]];
  // Two stack rather than sit side by side: a racing line wants width.
  if (n === 2) return [[0, h / 2, w, h / 2], [0, 0, w, h / 2]];
  return [[0, h / 2, w / 2, h / 2], [w / 2, h / 2, w / 2, h / 2],
          [0, 0, w / 2, h / 2], [w / 2, 0, w / 2, h / 2]].slice(0, n);
}

function tvRender(dt) {
  const R = S.renderer, gl = R.renderer;
  const people = (S.roster || []).filter(p => !p.bot && S.remotes.has(p.pid)).slice(0, 4);
  tvLabels(people);
  if (!people.length) {
    R.follow(S.car, dt);
    R.render(dt);
    return;
  }
  S.tvCams = S.tvCams || {};
  const size = gl.getSize(new THREE.Vector2());
  const rects = tvRects(people.length, size.x, size.y);
  const mine = {};
  for (const k of TV_CAM) mine[k] = R[k];
  gl.setScissorTest(true);
  people.forEach((p, i) => {
    let cam = S.tvCams[p.pid];
    if (!cam) {
      cam = S.tvCams[p.pid] = {
        camera: R.camera.clone(), camPos: new THREE.Vector3(), camUp: new THREE.Vector3(0, 1, 0),
        camLook: new THREE.Vector3(), camFwd: new THREE.Vector3(0, 0, -1),
        mode: 'chase', started: false, shake: 0 };
    }
    const [x, y, w, h] = rects[i];
    for (const k of TV_CAM) R[k] = cam[k];
    if (R.camera.aspect !== w / h) { R.camera.aspect = w / h; R.camera.updateProjectionMatrix(); }
    R.follow(S.remotes.get(p.pid), dt);
    gl.setViewport(x, y, w, h);
    gl.setScissor(x, y, w, h);
    // The first view also moves the weather and the particles on, once a frame.
    if (i === 0) R.render(dt); else gl.render(R.scene, R.camera);
    for (const k of TV_CAM) cam[k] = R[k];
  });
  for (const k of TV_CAM) R[k] = mine[k];
  gl.setScissorTest(false);
  gl.setViewport(0, 0, size.x, size.y);
}

/** A name in the corner of each view, so you can find your own. */
function tvLabels(people) {
  const box = $('tvViews');
  if (!box) return;
  const key = people.map(p => p.pid).join() + '|' + people.length;
  if (box.dataset.key !== key) {
    box.dataset.key = key;
    box.className = 'tv-n' + people.length;
    box.innerHTML = people.map(p =>
      `<div class="tv-view"><span class="tv-name" style="--c:${esc(p.color)}">${esc(p.name)}</span></div>`).join('');
  }
}

/**
 * Frame a preview picture: over your shoulder on the start line.
 *
 * Fitting the whole track in frame was the obvious thing and it is the wrong
 * picture. From far enough away to hold a point-to-point, the road is a thread -
 * on Jump City it disappeared into the towers completely - and every track
 * became a photograph of its scenery with a track somewhere in it.
 *
 * So this stands behind the start line at a height that scales with the size of
 * the track, and looks along it. The road fills the bottom of the frame at a
 * width you can read, the layout recedes into the distance, and the sky and
 * whatever is underneath are still most of the picture, which is what makes one
 * track recognisably a different place from another.
 */
function shotCamera() {
  const sp = S.track.spawn;
  const pts = S.built.line.map(e => e.p);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
    z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]);
  }
  // How far back to stand grows with the track but nothing like as fast, or a
  // big track is shot from orbit and a small one from inside a hedge.
  const radius = Math.max(30, Math.hypot(x1 - x0, z1 - z0) / 2);
  const back = Math.min(70, 16 + radius * 0.22);
  const up = back * 0.62;
  const f = sp.fwd, p = sp.p;
  const cam = S.renderer.camera;
  cam.position.set(p[0] - f[0] * back, p[1] + up, p[2] - f[2] * back);
  // Aimed down at the road just ahead, not out at the horizon. Level from 40
  // units up is a picture of the skyline with a track somewhere under it - the
  // road has to be the thing in the frame, with the rest of the lap receding
  // behind it.
  cam.lookAt(new THREE.Vector3(p[0] + f[0] * back * 0.5, p[1],
                               p[2] + f[2] * back * 0.5));
  cam.updateProjectionMatrix();
}

/**
 * A daily's cover: straight down onto the whole lap, long side across, at the
 * share card's 1200x630 - the card is drawn over this picture by `ogcard.py`.
 *
 * Fitted to the centre crop of the canvas that `snapCover` keeps, not to the
 * canvas, or a reviewer's tall window would crop the ends of the lap. The sky
 * is hidden and the background set to whatever colour most of the frame came
 * out, which is the ground: `trackmesh.coverFrame` grows a daily's ground to
 * this frame, but the edge of a slab seen from straight above is a hard line,
 * and matching the background makes it nothing.
 */
function coverCamera(cw, ch, src) {
  const R = S.renderer, cam = R.camera;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, hi = -Infinity;
  for (const e of S.built.line) {
    x0 = Math.min(x0, e.p[0]); x1 = Math.max(x1, e.p[0]);
    z0 = Math.min(z0, e.p[2]); z1 = Math.max(z1, e.p[2]);
    hi = Math.max(hi, e.p[1]);
  }
  const turn = z1 - z0 > x1 - x0;
  const across = turn ? z1 - z0 : x1 - x0, down = turn ? x1 - x0 : z1 - z0;
  const tv = Math.tan(cam.fov * Math.PI / 360) * ch / src.height;
  const need = Math.max((down / 2) / tv, (across / 2) / (tv * cw / ch)) * 1.06;
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  cam.position.set(cx, hi + need, cz);
  cam.up.set(turn ? 1 : 0, 0, turn ? 0 : -1);
  cam.lookAt(new THREE.Vector3(cx, hi, cz));
  cam.updateProjectionMatrix();
  R.scene.fog = null;
  if (R.sky) R.sky.visible = false;
  R.render(0);
  // The commonest colour on a coarse grid, averaged over the cells that had it.
  const t = document.createElement('canvas');
  t.width = 64; t.height = 36;
  const g = t.getContext('2d');
  g.drawImage(src, 0, 0, 64, 36);
  const d = g.getImageData(0, 0, 64, 36).data, seen = new Map();
  for (let i = 0; i < d.length; i += 4) {
    const k = (d[i] >> 3) << 10 | (d[i + 1] >> 3) << 5 | d[i + 2] >> 3;
    const v = seen.get(k) || [0, 0, 0, 0];
    v[0] += d[i]; v[1] += d[i + 1]; v[2] += d[i + 2]; v[3]++;
    seen.set(k, v);
  }
  const [r, gg, b, n] = [...seen.values()].sort((p, q) => q[3] - p[3])[0];
  R.scene.background = new THREE.Color().setRGB(r / n / 255, gg / n / 255, b / n / 255,
                                                THREE.SRGBColorSpace);
  R.render(0);
}

function snapCover() {
  const R = S.renderer, cam = R.camera;
  const pos = cam.position.clone(), quat = cam.quaternion.clone(), up = cam.up.clone();
  const fog = R.scene.fog, bg = R.scene.background;
  const cars = [S.view, S.ghostView].filter(Boolean)
    .map(v => [v, v.group.visible, v.shadow.visible]);
  for (const [v] of cars) { v.group.visible = false; v.shadow.visible = false; }
  const src = $('gl');
  const cw = Math.min(src.width, src.height * 1200 / 630), ch = cw * 630 / 1200;
  coverCamera(cw, ch, src);
  const out = document.createElement('canvas');
  out.width = 1200; out.height = 630;
  out.getContext('2d').drawImage(src, (src.width - cw) / 2, (src.height - ch) / 2,
                                 cw, ch, 0, 0, 1200, 630);
  for (const [v, g, s] of cars) { v.group.visible = g; v.shadow.visible = s; }
  R.scene.fog = fog;
  R.scene.background = bg;
  if (R.sky) R.sky.visible = true;
  cam.position.copy(pos);
  cam.quaternion.copy(quat);
  cam.up.copy(up);
  let png = out.toDataURL('image/png');
  for (let w = 1080; png.length > 1.3e6 && w >= 600; w -= 120) {
    const small = document.createElement('canvas');
    small.width = w; small.height = Math.round(w * 630 / 1200);
    small.getContext('2d').drawImage(out, 0, 0, small.width, small.height);
    png = small.toDataURL('image/png');
  }
  return png;
}

function maybeSnapCover() {
  if (!CFG.coverAdmin || CFG.mode !== 'solo' || CFG.draft) return;
  const card = (CFG.cards || []).find(c => c.slug === S.track.slug);
  if (!card || card.tab !== 'daily' || card.image || card.snapped) return;
  card.snapped = true;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (S.track.slug !== card.slug) { card.snapped = false; return; }
    fetch('/api/cover/' + encodeURIComponent(card.slug), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ png: snapCover() }),
    }).then(r => r.ok ? r.json() : null)
      .then(d => { if (d) card.image = d.image; })
      .catch(() => {});
  }));
}

/**
 * `?shot=plan`: straight down on the whole track, north up.
 *
 * The authoring view, and the opposite trade from `shotCamera`. That one is a
 * photograph and gives up on showing the layout; this one gives up on looking
 * like anywhere and shows nothing but the layout. It is what a plan drawing
 * would be if the game could draw one, and it is the picture that answers the
 * questions authoring actually asks - is the last leg back inside the building,
 * did that hairpin bulge into the next aisle, does the road cross itself where
 * it was supposed to, is the closing stretch as long as it felt.
 *
 * Height is fitted rather than scaled: the frame has to hold the track's *bigger*
 * axis at the camera's aspect, and picking the wrong one silently crops the end
 * of a long track - which reads as a track that stops rather than as a camera
 * that is too low.
 */
function planCamera() {
  // **Fog off, always.** This camera is fitted to the track's own extent, so on
  // a long track it sits well over a thousand units up - past the `fogFar` of
  // most palettes and every realistic night one. The whole world then resolves
  // to flat fog colour and the picture is a solid rectangle with no track in it,
  // which reads as a broken renderer rather than as a camera behind weather.
  // Nothing in the pool showed it because they are all daylight tracks whose fog
  // happens to reach further than their own plan height; Tokyo Drift's 900 is
  // the first that does not, and lifting a *palette* to suit an authoring tool
  // would be the wrong way round. A plan drawing has no atmosphere in it.
  S.renderer.scene.fog = null;
  const pts = S.built.line.map(e => e.p);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, hi = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
    z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]);
    hi = Math.max(hi, p[1]);
  }
  const cam = S.renderer.camera;
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const w = Math.max(1, x1 - x0), d = Math.max(1, z1 - z0);
  // Vertical half-angle, and the horizontal one it implies at this aspect.
  const vf = (cam.fov * Math.PI / 180) / 2;
  const hf = Math.atan(Math.tan(vf) * cam.aspect);
  // 12% of margin, so nothing sits on the edge of the frame and a barrier at the
  // extreme of the track is still visibly inside it.
  const need = Math.max((d / 2) / Math.tan(vf), (w / 2) / Math.tan(hf)) * 1.12;
  cam.position.set(cx, hi + need, cz);
  // A camera looking straight down has no unique up vector, so three falls back
  // on its default and the track arrives at whatever rotation that implies.
  // Pinning it to -Z puts north up, which is the orientation every other tool
  // here reports in - `self_proximity` failures, the bbox, SHELL_X/SHELL_Z.
  cam.up.set(0, 0, -1);
  cam.lookAt(new THREE.Vector3(cx, hi, cz));
  cam.updateProjectionMatrix();
}

/**
 * `?shot=at:<f>`: park the car on the centreline a fraction of the way round.
 *
 * Placed with the same `placeAt` a respawn uses, so the car arrives on the road
 * at the road's own attitude - upside down inside a loop, banked on a wall - and
 * not merely at the right coordinates. The alternative was interpolating a pose
 * here, which is a second copy of something `Builder` already baked into every
 * station.
 */
function seatCarAlongLap(f) {
  const line = S.built.line;
  const s = S.built.s;
  const target = s[s.length - 1] * f;
  let i = 1;
  while (i < s.length - 1 && s[i] < target) i++;
  // Forward is the difference to the next station rather than a stored heading,
  // which is what `spawn.fwd` is too - the ribbon does not carry one, because
  // `n x lat` is it.
  const a = line[i - 1].p, b = line[Math.min(i, line.length - 1)].p;
  const fwd = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(fwd[0], fwd[1], fwd[2]) || 1;
  S.car.placeAt(line[i].p, [fwd[0] / len, fwd[1] / len, fwd[2] / len]);
}

// ---------------------------------------------------------------------------
// HUD
// ---------------------------------------------------------------------------
/**
 * The parts of the HUD that are a live reading rather than a state: the clock
 * and the speed. Every frame, deliberately.
 *
 * These used to be inside `hud()`, which runs on every third frame. That is
 * 20Hz on a 60Hz screen, and because frames land on multiples of the refresh
 * interval it did not merely look choppy - the clock could only ever show
 * `start + k * 50ms`, so its last two digits alternated between two values all
 * lap and the milliseconds read as decoration rather than a time. A timer is
 * the one number on the screen whose job is to look continuous, so it is
 * sampled as often as the screen can show it.
 *
 * Everything here is a `textContent`/inline-style write on a handful of nodes,
 * which is why it can afford the frame rate; the minimap canvas and the
 * standings list cannot, and stay in `hud()`.
 */
/**
 * Put `s` in an element that holds nothing but text, touching the page only if
 * it changed. `textContent` replaces the text node every time, same string or
 * not, and the browser lays the HUD out again for it; writing the node that is
 * already there does not.
 */
function setText(el, s) {
  const n = el.firstChild;
  s = String(s);
  if (!n || n.nodeType !== 3 || n.nextSibling) el.textContent = s;
  else if (n.data !== s) n.data = s;
}

let speedW = '';
function hudFast() {
  const car = S.car, run = S.run;
  setText($('speed'), Math.round(car.speed * (S.units === 'mph' ? 3.1 * 0.6214 : 3.1)));
  const w = Math.min(100, (car.speed / T.MAX_SPEED) * 100) + '%';
  if (w !== speedW) $('speedFill').style.width = speedW = w;
  // Over MAX_SPEED means a descent is doing the work, which is worth showing.
  $('speedFill').classList.toggle('over', car.speed > T.MAX_SPEED);
  // And being helped along for being behind is worth showing over the top of
  // it, because it is the one of the two you can do something about. A car that
  // is quietly faster than it was a lap ago and cannot say why is a bug report;
  // the bar is where the engine already is, so it is where this goes. (The tow
  // is drawn in the air round the car instead - it is a move somebody makes,
  // and it belongs out on the road where the car it is aimed at can see it.)
  $('speedFill').classList.toggle('catchup', car.catchupBoost > 0.05);
  setText($('time'), fmt(run.state === 'ready' ? 0 : run.time));
}

/**
 * A race replay's place and lap for the car the camera is on, off the
 * checkpoint times `replayGates` already found for every car. Over the line is
 * ahead of everybody still driving, in finishing order; otherwise more gates
 * is ahead, and of two on the same gate the one there first. Called from the
 * watch branch of the loop, which `hud()` is below the return of.
 */
function replayPlace() {
  const w = S.watch;
  if (!w || w.cars.length < 2) return;
  const at = w.t;
  const key = (c) => {
    if (c.ms && at * 1000 >= c.ms) return [0, c.ms, 0];
    const n = c.gates.filter(t => t <= at).length;
    return [1, -n, n ? c.gates[n - 1] : 0];
  };
  const me = key(w.cars[w.at]);
  const place = 1 + w.cars.filter((c, i) => {
    if (i === w.at) return false;
    const k = key(c);
    return k[0] < me[0] || (k[0] === me[0] && (k[1] < me[1] || (k[1] === me[1] && k[2] < me[2])));
  }).length;
  $('place').style.display = '';
  $('placeNum').textContent = ordinal(place);
  $('place').className = place <= 3 ? 'p' + place : '';
  const laps = Math.max(...w.cars.map(c => (c.gates.laps || []).length));
  const done = (w.cars[w.at].gates.laps || []).filter(t => t <= at).length;
  $('lapNum').style.display = laps > 1 ? '' : 'none';
  if (laps > 1) $('lapNum').textContent = 'LAP ' + Math.min(done + 1, laps) + '/' + laps;
}

/**
 * The camera car's item slots in a race replay, off the `slots` events the
 * recorder writes whenever a car's slots change. A race recorded before those
 * existed has none, and shows no slots rather than two empty ones.
 */
function replaySlots() {
  const w = S.watch, hud = $('itemHud');
  const ev = w && w.items && w.items.events;
  if (!hud || !ev) return;
  if (w.slotsRecorded == null) w.slotsRecorded = ev.some(e => e[1] === 'slots');
  hud.style.display = w.slotsRecorded ? '' : 'none';
  if (!w.slotsRecorded) return;
  const pid = w.cars[w.at].pid;
  let slots = [];
  for (const e of ev) {
    if (e[0] / 1000 > w.t) break;
    if (e[1] === 'slots' && e[2] === pid) slots = e[3];
  }
  for (let i = 0; i < 2; i++) {
    $('item' + i + 'art').innerHTML = itemIcon(slots[i]);
    $('item' + i).classList.remove('spinning');
    $('item' + i).classList.toggle('empty', !slots[i]);
  }
}

function hud(now) {
  const run = S.run;
  setText($('cpCount'), run.nextCp + '/' + run.cps.length);
  // Right under the position, and only when there is more than one of them -
  // see the note on the element. `lap` is 0-based and the driver is on the one
  // after it, which is what a lap board says.
  $('lapNum').style.display = run.laps > 1 ? '' : 'none';
  if (run.laps > 1) setText($('lapNum'), 'LAP ' + (run.lap + 1) + '/' + run.laps);
  flashLap(run);
  // Not once the autopilot has the car: it is not your way to be wrong about,
  // and it would sit on top of the FINISH! banner.
  $('wrongWay').style.display = run.wrongWay && !raceIsRun() ? '' : 'none';
  // Down the moment the car is yours again - results, a reset, an abort, a
  // track change. Every frame rather than at each of those, so no way out of
  // a race can leave it standing.
  const fin = $('finishBanner');
  if (fin && !raceIsRun() && fin.style.display !== 'none') fin.style.display = 'none';
  updateSpec(now);
  $('hudBc').classList.toggle('spectating', !!S.spectating);

  // Race positions - but not during qualifying, which is not a race: running
  // order by distance means nothing when everybody is on their own lap, and
  // the qualifying board directly below it already lists the same people in
  // the order that does mean something.
  const qualifying = S.racePhase === 'qualifying' || S.previewPhase === 'qualifying';
  if (!qualifying && (S.raceMode || S.remotes.size || S.previewOrder)) {
    const order = S.previewOrder || liveOrder();
    const me = order.findIndex(e => e.self) + 1;
    $('place').style.display = me ? '' : 'none';
    setText($('placeNum'), me ? ordinal(me) : '-');
    // **Gold, silver, bronze, then white**, and no "of 4" under it. How many
    // cars there are is the standings list beside it, counted rather than
    // read; what the number needs to say is where you are, and the podium
    // three say that in a colour before the word is read at all.
    $('place').className = me && me <= 3 ? 'p' + me : '';
    renderStandings(order);
    $('standingsCard').style.display = '';
  } else {
    $('place').style.display = 'none';
    $('standings').innerHTML = '';
    // An empty card is just a dark smudge in the corner.
    $('standingsCard').style.display = 'none';
  }
  drawMinimap();
  void now;
}

/**
 * What this split should be measured against, which depends on the session.
 *
 * A delta is only worth reading if the thing on the other side of it is the
 * thing you are currently trying to beat, and in each of the three sessions
 * that is something different:
 *
 * - **Racing: the leader.** Not your own old lap - in a race the only number
 *   that matters is the gap to the car in front of everybody, and a lap you
 *   set alone on a quiet track is not what you are driving against. The
 *   reference is the quickest anyone *else* has reached this checkpoint, which
 *   is by definition whoever was leading on the road at this point. If you are
 *   the one leading, that is the gap back to your nearest rival and shows as a
 *   gain, which is the same number read the other way round.
 * - **Qualifying: your best lap of the session.** The one thing qualifying is
 *   about is improving on your own time here, today, on this track.
 * - **Free practice: the ghost**, whichever lap you have chosen to chase.
 *
 * Returns null when there is nothing honest to compare with - the first car to
 * a checkpoint, or your first qualifying lap - and the caller then shows no
 * delta at all rather than one measured against the wrong lap.
 */
function splitRef(cp, s) {
  if (S.raceMode && S.racePhase === 'racing') {
    if (S.socket) S.socket.emit('split', { cp, ms: S.run.time });
    return bestRivalSplit(cp);
  }
  if (S.racePhase === 'qualifying') {
    return S.qualRef ? timeAlong(S.qualRef, s) : null;
  }
  return ghostTimeAt(s);
}

/** The quickest anybody else has got round, of those already home. */
function bestRivalFinish() {
  const me = CFG.me ? CFG.me.pid : null;
  let best = null;
  for (const e of S.standings) {
    if (e.pid === me || e.ms == null) continue;
    if (best == null || e.ms < best) best = e.ms;
  }
  return best;
}

/** The quickest anybody else has reached this checkpoint in this race. */
function bestRivalSplit(cp) {
  const me = CFG.me ? CFG.me.pid : null;
  let best = null;
  for (const pid in S.raceSplits) {
    if (pid === me) continue;
    const ms = S.raceSplits[pid][cp];
    if (ms != null && (best == null || ms < best)) best = ms;
  }
  return best;
}

/** Flash a split delta above the clock, then fade it out. */
function showDelta(diff) {
  const d = $('delta');
  const cls = 'delta ' + (diff <= 0 ? 'ahead' : 'behind');
  d.textContent = fmtDelta(diff);
  d.className = cls + ' show';
  clearTimeout(d._t);
  d._t = setTimeout(() => { d.className = cls; }, 2800);
}

function clearDelta() {
  const d = $('delta');
  clearTimeout(d._t);
  d.className = 'delta';
  d.textContent = '';
}

function ghostTimeAt(s) { return timeAlong(S.ghostTimes, s); }

/** When a recorded lap had got this far. `arr` is a `lapTimeline`. */
function timeAlong(arr, s) {
  if (!arr || !arr.length) return null;
  // arr[i] = {s, ms}; find the last sample at or before this distance
  let lo = 0, hi = arr.length - 1;
  if (s <= arr[0].s) return arr[0].ms;
  if (s >= arr[hi].s) return arr[hi].ms;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].s <= s) lo = mid; else hi = mid;
  }
  const a = arr[lo], b = arr[hi];
  const u = (s - a.s) / Math.max(1e-6, b.s - a.s);
  return a.ms + (b.ms - a.ms) * u;
}

/**
 * The running order, off one snapshot, projected to one instant.
 *
 * This used to be settled locally by `liveOrder`, and it compared **your own
 * distance right now against everybody else's from a round trip ago**. At 60ms
 * of ping that is about three units of track, always in the reader's favour and
 * mirrored on the other screen, so two cars side by side were each shown ahead
 * on their own monitor - the board saying the opposite of the board next to it,
 * with no way to tell which had it right.
 *
 * The answer is one clock, and there is exactly one clock everybody shares: the
 * snapshot. It carries every car - *including the reader's own*, which the pose
 * loop otherwise skips - each with the server's copy of its progress and, since
 * the age field, its own staleness. So each is walked forward by its own age
 * and the whole field is sorted at `snap.t`. Every browser is handed the same
 * bytes and does the same arithmetic on them, so every browser reaches the same
 * order. Nobody is compared against a fresher copy of themselves.
 *
 * Derived from what is already in the message rather than sent alongside it. A
 * server-computed list would be a second statement of a fact the same packet
 * already carries twice over, and the interesting question would become which
 * of the two to believe when they disagreed.
 *
 * The projection uses speed rather than progress-per-second, which slightly
 * over-credits a car that is sliding: ages run to about a pose interval, so the
 * whole term is under two units and its error is a small fraction of that.
 * Doing nothing instead would hand the place to whichever car's packet happened
 * to land nearest the tick, which is a coin flip thirty times a second.
 *
 * **Field 13 only, and never the upstream leg beside it in field 15.** The
 * drawing adds the two, because it wants the whole journey; this must not,
 * because 15 is a number the car being ranked reported about itself. Add it in
 * and overstating your own ping is worth four units of projected road on
 * everybody's board - a cheat invented by the fix for something else, in the
 * one place this whole function exists to make trustworthy.
 */
function orderFromSnapshot(snap) {
  const out = [];
  for (const pid in snap.cars) {
    const a = snap.cars[pid];
    const age = (a.length > 13 ? a[13] : 0) / 1000;
    out.push({ pid, g: a.length > 16 ? a[16] : 0,
               s: a[10] + Math.hypot(a[7], a[8], a[9]) * age });
  }
  // Ties broken by pid, not by enumeration order: `prog` is rounded to 0.1 on
  // the wire, so two cars genuinely abreast do tie, and the pair of screens has
  // to break it the same way or the whole point is lost on the one case the
  // whole thing is for.
  // Checkpoints first, distance second: a car through more gates is ahead
  // whatever the extrapolated distance says.
  out.sort((x, y) => (y.g - x.g) || (y.s - x.s) || (x.pid < y.pid ? -1 : 1));
  return out;
}

function liveOrder() {
  const mine = CFG.me ? CFG.me.pid : null;
  // Where the server last saw everybody, all at the same instant. Empty in solo
  // and in a replay, where there is no snapshot and nobody to disagree with, and
  // then every line below falls back to what it did before.
  const rank = new Map(), prog = new Map();
  S.order.forEach((e, i) => { rank.set(e.pid, i); prog.set(e.pid, e.s); });
  // Your own row comes off the snapshot too, ~a round trip old like everyone
  // else's. That is the point rather than a cost: a gap is a difference, so
  // what it needs is one clock, and being the only car on the board reading
  // its own live number is precisely what made the two boards disagree.
  const at = (pid, live) => (prog.has(pid) ? prog.get(pid) : live);
  // The pace each row is doing, which is what turns a gap in metres into a gap
  // in seconds - see `gapLabel`. Your own comes off the car, everybody else's
  // off the velocity in their last pose, which is on the wire already.
  const out = S.spectating ? [] : [{ name: CFG.name, color: CFG.me ? CFG.me.color : '#e8453c', pid: mine,
                 s: at(mine, S.run.bestS), self: true, speed: S.car.speed,
                 ms: S.run.state === 'done' ? S.run.time : null }];
  for (const [pid, r] of S.remotes) {
    out.push({ name: r.name, color: r.color, s: at(pid, r.prog), self: false, pid,
               speed: r.vel ? r.vel.length() : 0,
               ms: (S.standings.find(x => x.pid === pid) || {}).ms || null });
  }
  out.sort((a, b) => {
    if (a.ms != null && b.ms != null) return a.ms - b.ms;
    if (a.ms != null) return -1;
    if (b.ms != null) return 1;
    const ra = rank.has(a.pid) ? rank.get(a.pid) : Infinity;
    const rb = rank.has(b.pid) ? rank.get(b.pid) : Infinity;
    // Compared rather than subtracted: two cars the snapshot has never heard of
    // are both Infinity, and `Infinity - Infinity` is a NaN comparator, which
    // sorts to whatever the engine feels like.
    if (ra !== rb) return ra - rb;
    return b.s - a.s;
  });
  return out;
}

function renderStandings(order) {
  const el = $('standings');
  // **The interval, not the gap to the leader.** What you can do something
  // about is the car immediately in front of you, and on a board where every
  // row says "-8.20" behind a runaway leader nobody can read anything at all.
  // Row by row, each number is the distance to the line above it, which is
  // also why the column is tied together with a rule: it is a measurement
  // *between* two rows rather than a property of one.
  //
  // Measured to the nearest car above that is **still driving**, because a
  // finisher keeps rolling and its progress keeps climbing past the flag - so
  // a finisher's row shows its time and is skipped as a reference. The leader
  // on the road has nothing in front of it and says nothing.
  //
  // Except under a finisher: the first car still driving has nobody on the
  // road to measure to, so it shows how far it is from the flag instead.
  // **Not gated on `_finS`.** `course.js` is untokened and cached for an hour,
  // and a copy from before `_finS` existed left this cell blank for that hour
  // after the deploy - which reads as the fix not working. The course length
  // is where the flag is on every track to within a gate's width.
  let ahead = null;
  const flag = { s: (S.run._finS != null ? S.run._finS : S.course.total) +
                    (S.run.laps - 1) * S.course.total };
  el.innerHTML = order.map((e, i) => {
    const ref = ahead || (i > 0 && flag);
    const cell = e.ms != null ? fmt(e.ms) : (ref ? gapLabel(ref, e) : '');
    if (e.ms == null) ahead = e;
    return `
    <div class="st-row${e.self ? ' me' : ''}">
      <span class="st-pos">${i + 1}</span>
      <span class="st-dot" style="background:${esc(e.color)}"></span>
      <span class="st-name">${esc(e.name)}</span>
      <span class="st-gap">${cell}</span>
    </div>`;
  }).join('');
}

/**
 * How far behind the leader this car is, **in seconds**.
 *
 * It was metres, and metres are the wrong unit for the question being asked.
 * "-500m" is a number you have to convert before it means anything: five
 * hundred metres is nothing at all down Big Red's descent and half a race on
 * Shroom Street. A gap in seconds is the same number on every track, it is
 * what every timing screen in motorsport shows, and it is what you are
 * actually trying to know - how long it would take to get there.
 *
 * Divided by the pace of the car it is *about*, so a gap does not swing wildly
 * because the person reading it braked - and floored at a walking pace, so a
 * car stopped on the grass is a big number rather than an infinite one.
 */
const GAP_FLOOR = 12;                     // u/s: slower than this reads as this

function gapLabel(leader, e) {
  if (e.self && leader.self) return '';
  const gap = leader.s - e.s;
  if (gap <= 0.5) return '';
  const pace = Math.max(GAP_FLOOR, e.speed || 0);
  const secs = gap / pace;
  // Two decimals under ten seconds, one above: at nine seconds the hundredths
  // are the difference between catching somebody and not, and at forty they
  // are noise in a number that is already "another lap".
  return '-' + (secs < 10 ? secs.toFixed(2) : secs.toFixed(1));
}

function renderMedalTable() {
  const el = $('medals');
  if (!el) return;                  // rooms do not show medal times at all
  const m = S.track.medals;
  const rows = [['gold', 'Gold'], ['silver', 'Silver'], ['bronze', 'Bronze']];
  // The record heads the list, because it is the fourth time on it: the medals
  // say what the track asks of you and this says what has actually been done
  // here. Just the time, laid out exactly like the three under it - whose lap
  // it is belongs on the leaderboard, not on a card you read at 200km/h.
  // Green, and not a medal colour: it is not a medal and cannot be won.
  const wr = S.track.record_ms;
  // Your own best is not in here - it lives under the clock, bottom left of
  // it, where you look for it while you are driving.
  // Except on a draft, where it is a row that can only ever be a dash: there is
  // no board to hold a record on. The three medals stay - they are derived from
  // the road itself and are the most useful thing an author can read here,
  // because they say whether what they just built is paced like a real track.
  el.innerHTML =
    (CFG.draft ? '' :
      `<div class="mrow"><span class="medal wr"></span><span>WR</span>` +
      `<b>${wr != null ? fmt(wr) : '&mdash;'}</b></div>`) +
    rows.map(([k, label]) =>
      `<div class="mrow"><span class="medal ${k}"></span><span>${label}</span>` +
      `<b>${fmt(m[k] * 1000)}</b></div>`).join('');
}

function showPb() { $('pbTime').textContent = S.bestTime ? fmt(S.bestTime) : fmt(null); }

function toast(msg, ms = 1600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), ms);
}

const esc = (s) => (s + '').replace(/[&<>"]/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------------------------------------------------------------------------
// Minimap
// ---------------------------------------------------------------------------
let mmFit = null;
function drawMinimapBase() {
  const cv = $('minimap');
  const pts = S.built.line.map(e => e.p);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
    z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]);
  }
  const pad = 10;
  const w = cv.width, h = cv.height;
  const sc = Math.min((w - pad * 2) / Math.max(1, x1 - x0), (h - pad * 2) / Math.max(1, z1 - z0));
  mmFit = { x0, z0, sc, ox: (w - (x1 - x0) * sc) / 2, oy: (h - (z1 - z0) * sc) / 2 };
}
function mm(p) {
  return [mmFit.ox + (p[0] - mmFit.x0) * mmFit.sc, mmFit.oy + (p[2] - mmFit.z0) * mmFit.sc];
}
function drawMinimap() {
  const cv = $('minimap');
  if (!mmFit) return;
  const g = cv.getContext('2d');
  g.clearRect(0, 0, cv.width, cv.height);
  g.lineWidth = 5;
  g.strokeStyle = 'rgba(255,255,255,.34)';
  g.lineJoin = 'round';
  g.beginPath();
  S.built.line.forEach((e, i) => {
    const [x, y] = mm(e.p);
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  });
  g.stroke();
  // checkpoints
  g.fillStyle = 'rgba(255,255,255,.55)';
  for (const gate of S.course.checkpoints()) {
    const [x, y] = mm(gate.p);
    g.fillRect(x - 2, y - 2, 4, 4);
  }
  const dot = (p, color, r) => {
    const [x, y] = mm(p);
    g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = color; g.fill();
  };
  // During a replay the dots are the cars in it and your own parked car is not
  // one of them - it is sitting on the line with nobody in it, and a dot for it
  // would be the one car on the map that is not in the lap you are watching.
  // The one the camera is on is drawn last and larger, the same way your own car
  // is when you are driving: the map's job is "where am I", and in a replay
  // "I" is whoever you are watching.
  if (S.watch) {
    const w = S.watch;
    w.cars.forEach((c, i) => {
      if (i === w.at || !c.view.group.visible) return;
      const p = c.view.group.position;
      dot([p.x, 0, p.z], c.color, 3);
    });
    const me = w.cars[w.at];
    if (me.view.group.visible) {
      const p = me.view.group.position;
      dot([p.x, 0, p.z], me.color, 4.2);
    }
    return;
  }
  for (const r of S.remotes.values()) dot([r.pos.x, 0, r.pos.z], r.color, 3);
  // **The two items worth knowing the position of.** A bomb is a place on the
  // road you have to go round, and a blue shell is the one item whose whole
  // interest is *where it currently is* - the leader wants to know it is
  // coming and everybody else wants to watch. The rest are not here on
  // purpose: eight shells and a dozen bananas would turn the map into a list
  // of things rather than a picture of the race.
  // **Neither of them is a circle**, because every car is one: a round mark on
  // this canvas means a driver, and at 5px a dark circle among coloured
  // circles is another driver in a colour you cannot make out. The bomb is a
  // diamond and the blue shell is an arrowhead pointing the way it is going,
  // which is also the one thing you want to know about it.
  if (S.shotById) {
    for (const m of S.shotById.values()) {
      const kind = m.userData.kind;
      if (kind !== 'bomb' && kind !== 'blue') continue;
      const [x, y] = mm([m.position.x, 0, m.position.z]);
      g.beginPath();
      if (kind === 'bomb') {
        g.moveTo(x, y - 5.4); g.lineTo(x + 5.4, y);
        g.lineTo(x, y + 5.4); g.lineTo(x - 5.4, y);
      } else {
        // Pointed the way it is flying.
        const v = m.userData.v || [0, 0, 0];
        const a = Math.atan2(v[2], v[0]) || 0;
        [[6.4, 0], [-3.6, 4.2], [-3.6, -4.2]].forEach(([dx, dz], i) => {
          const px = x + dx * Math.cos(a) - dz * Math.sin(a);
          const py = y + dx * Math.sin(a) + dz * Math.cos(a);
          i ? g.lineTo(px, py) : g.moveTo(px, py);
        });
      }
      g.closePath();
      g.fillStyle = kind === 'bomb' ? '#1e1e24' : '#4da3ff';
      g.fill();
      g.lineWidth = 1.6;
      g.strokeStyle = '#fff';
      g.stroke();
    }
  }
  // A bomb going off, for as long as anybody could act on it: a ring at the
  // real blast radius, fading. It is the one item whose *area* matters, and
  // the map is where you find out whether the thing that just went bang was
  // anywhere near you.
  if (S.mapBlasts) {
    const now = performance.now();
    S.mapBlasts = S.mapBlasts.filter((b) => now - b.t < MAP_BLAST_MS);
    for (const b of S.mapBlasts) {
      const k = (now - b.t) / MAP_BLAST_MS;
      const [x, y] = mm(b.p);
      g.beginPath();
      g.arc(x, y, Math.max(2, b.r * mmFit.sc) * (0.4 + k * 0.8), 0, 7);
      g.lineWidth = 2;
      g.strokeStyle = 'rgba(255,140,40,' + (1 - k).toFixed(2) + ')';
      g.stroke();
    }
  }
  // Your own dot, last and largest, with a white ring round it: in a field of
  // eight coloured dots the question the map is asked is "which one is me",
  // and colour alone does not answer it at a glance on a 190px canvas.
  const [mx, my] = mm([S.car.pos.x, 0, S.car.pos.z]);
  g.beginPath();
  g.arc(mx, my, 4.4, 0, 7);
  g.fillStyle = CFG.me ? CFG.me.color : '#fff';
  g.fill();
  g.lineWidth = 2;
  g.strokeStyle = '#fff';
  g.stroke();
}

// ---------------------------------------------------------------------------
// Ghosts
// ---------------------------------------------------------------------------
async function loadGhost(who) {
  S.ghost = null; S.ghostTimes = null;
  // Nothing has ever driven a draft, so there is nothing to ask for. Asking
  // anyway is a 404 in the console every time somebody tries their own track.
  if (!countsForTheBoard()) return;
  // Which ghost this request is for. Click "world record" and then "my best"
  // before the first answer arrives and the slower reply would otherwise land
  // on top of the newer choice.
  const want = S.ghostMode;
  const slug = S.track.slug;
  try {
    const r = await fetch('/api/ghost/' + slug + '?who=' + who);
    const d = await r.json();
    if (S.ghostMode !== want || S.track.slug !== slug) return;
    if (d.ghost) useGhost(d.ghost, d.hz || GHOST_RATE, d.color, d.livery);
  } catch (e) { /* no ghost is fine */ }
  // **The line has to be written again here.** `setGhostMode` writes it the
  // instant you click, which is before this request has answered - and the
  // first thing above is to clear the ghost - so at that moment there is
  // reliably no ghost loaded and the line said so. That is why picking "world
  // record" reported that the record had no replay even when it plainly did
  // and the ghost car then appeared: the message was describing the half
  // second before the answer arrived, not the answer.
  if (S.ghostMode === want && S.track.slug === slug) showGhostNow();
}

/**
 * Race against these frames from now on.
 *
 * The colour belongs to whoever drove them. A ghost used to be the same grey
 * whoever it was, which made "my best", the world record and somebody you
 * picked off the board three indistinguishable cars - and the one thing you
 * want to know about the car you are chasing is whose it is.
 */
function useGhost(frames, hz, color, livery) {
  if (!frames || frames.length < 2) return;
  S.ghost = new Ghost(frames, hz || GHOST_RATE);
  S.ghostTimes = lapTimeline(S.ghost.frames, S.ghost.hz);
  S.ghostColor = color || null;
  // Their whole car where the server sent one - `/api/ghost` does, the pole lap
  // does - and just the colour otherwise, which `CarView` reads as a livery of
  // its own. `ghostView` keys its rebuild on the colour, so this rides alongside
  // rather than replacing it.
  S.ghostLivery = livery || null;
}

// A lap with nobody attached to it - a guest's, or one from before colours
// belonged to people.
const GHOST_GREY = '#9aa7b8';

/** The colour of your own car: your seat's in a room, your own everywhere else. */
function myColor() {
  return (CFG.me && CFG.me.color) || CFG.carColor || '#e8453c';
}

/**
 * Your whole car, not just its colour.
 *
 * A room's seat carries its own copy so that arriving in one draws the right car
 * on the first frame rather than after the roster lands; everywhere else it came
 * down with the page. Falls back to the colour, which is what a guest has - and
 * a colour on its own is a complete livery as far as `CarView` is concerned, so
 * there is no branch anywhere downstream.
 */
function myLivery() {
  return (CFG.me && CFG.me.livery) || CFG.carLivery || myColor();
}

/**
 * The translucent car, in the car of whoever is being chased.
 *
 * Rebuilt when that changes rather than recoloured, because a CarView bakes its
 * livery into half a dozen materials and some geometry at construction, and this
 * happens once per ghost rather than once per frame.
 *
 * **Keyed on the whole livery and not just the colour.** It used to be the
 * colour alone, which was a complete description of a ghost when a colour was
 * all a car had. It is not one any more: two people on the same body colour with
 * different wheels would have handed the second one the first one's car, and it
 * would have been right about the only thing the key was checking.
 */
function ghostView() {
  const c = S.ghostColor || GHOST_GREY;
  // A ghost wears its owner's *current* car rather than a recorded one: a lap
  // does not store a livery, and your own ghost turning up in last month's paint
  // would be a stranger on your line.
  const spec = S.ghostLivery || c;
  const key = typeof spec === 'string' ? spec : JSON.stringify(spec);
  if (S.ghostView && S.ghostViewColor === key) return S.ghostView;
  if (S.ghostView) S.ghostView.dispose();
  S.ghostView = new CarView(S.renderer.scene, spec, { ghost: true });
  S.ghostViewColor = key;
  return S.ghostView;
}

/**
 * The air around the ghost you are chasing, at this moment of its lap.
 *
 * Built the first time it is asked for and keyed on the `Ghost` object itself,
 * because a ghost is swapped by "my best", the world record, a lap off the
 * board, a track switch and turning the thing off - and none of those five
 * should have to know that an effect exists. A different object is a different
 * lap; the same one is the same answer.
 *
 * Called with no pose to say the ghost is not on the screen - before the lap
 * starts, after it ends, or with ghosts off - which lets what is already in the
 * air fly its run out rather than freezing over the road.
 */
function ghostAir(t, p, q, dt) {
  if (!S.ghost || !S.built) return;
  if (S.ghostTlFor !== S.ghost) {
    S.ghostTlFor = S.ghost;
    S.ghostTl = recordedTimeline(S.ghost);
    S.ghostAir = null;
  }
  if (!S.ghostFx) S.ghostFx = S.renderer.makeDraft();
  if (p) S.ghostAir = recordedCar(S.ghostAir, S.ghostTl, S.ghost, t, p, q);
  else if (!S.ghostAir) return;
  else zeroDraft(S.ghostAir);
  S.renderer.draft(S.ghostAir, dt, S.ghostFx);
  // Its tyres too, on the same terms as your own: where a ghost is sliding and
  // where it has run wide are the two things about somebody else's lap you can
  // read at a glance from behind it.
  if (p) {
    const kind = smokeFor(S.ghostAir);
    if (kind) tyreSmoke(S.ghostAir, kind);
  }
}

/**
 * Distance along the track against elapsed time, for one recorded lap.
 *
 * This is what a split delta is measured with: "how long did the reference lap
 * take to get this far", not "where is it now". Shared by the ghost and by the
 * qualifying reference, which are two different laps answering the same
 * question and must not be two copies of this loop.
 */
function lapTimeline(frames, hz) {
  const out = [];
  const tmp = new THREE.Vector3();
  const course = new Course(S.built);
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    tmp.set(f[0], f[1], f[2]);
    out.push({ s: course.locate(tmp).s, ms: (i / hz) * 1000 });
  }
  // enforce monotonic s so the binary search is valid
  for (let i = 1; i < out.length; i++) {
    if (out[i].s < out[i - 1].s) out[i].s = out[i - 1].s;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Starting and finishing
// ---------------------------------------------------------------------------

/**
 * Tell the server a run has begun.
 *
 * An attempt is the clock starting - not loading the page, not rolling about
 * behind the line - which is why this sits next to `run.start()` and nowhere
 * near setup, and why the race branch calls it too: a green light is a start
 * like any other, and a lap driven against other people is still a lap.
 *
 * **A practice restore is not one**, and used to be: going back to a save state
 * is another go at a corner rather than at the track, and counting it read a
 * corner drilled thirty times as thirty attempts next to somebody's honest
 * twelve. The driving a restore rewinds is still banked, by `reportActivity` -
 * minutes and kilometres are play stats and this is a record of goes taken.
 *
 * Fire and forget, and quietly. A start is a tally rather than a result: there
 * is nothing to tell the player if it fails, nothing to show them if it works,
 * and unlike a lap there is nothing worth keeping on the device to hand over
 * later - a start that never lands is simply one that was not counted. Guests
 * have no row to count it in, so they do not send it at all; the clamp on the
 * way back out keeps their finishes from outnumbering their starts once they
 * log in and the laps their browser kept get replayed.
 */
function noteStart() {
  if (!CFG.loggedIn || typeof fetch !== 'function') return;
  // A start is one half of "how many goes did this track take out of you", and
  // its other half is a finish that counts. In a room neither does.
  if (!countsForTheBoard()) return;
  try {
    fetch('/api/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ track: S.track.slug }),
    }).catch(() => {});
  } catch (e) { /* no network, no counter, no interruption */ }
}

/**
 * Hand over the replay of a daily run that is ending before the line, for the
 * swarm reel. Guests and one-second runs too, which is why it goes ahead of both
 * of `reportActivity`'s ways out. The server decides whether it is today's daily.
 */
function keepUnfinished(run, opts) {
  if (!S.started || !run || run.state !== 'running' || run.tainted) return;
  if (!countsForTheBoard() || !/^daily-/.test(S.track.slug)) return;
  // `Run.start` makes a new array for every run, so the array is the run.
  if (!run.ghost || run.ghost.length < 2 || S.keptGhost === run.ghost) return;
  S.keptGhost = run.ghost;
  // Rounded to what the server keeps: a beacon has 64KB, about 80 seconds of this.
  const body = JSON.stringify({ track: S.track.slug, ghost: run.ghost.map(f =>
    f.map((v, i) => i < 3 ? Math.round(v * 100) / 100
                  : i < 7 ? Math.round(v * 1e4) / 1e4 : v)) });
  try {
    if (opts.beacon && navigator.sendBeacon) navigator.sendBeacon('/api/unfinished', body);
    else fetch('/api/unfinished', { method: 'POST', body,
      headers: { 'Content-Type': 'application/json' } }).catch(() => {});
  } catch (e) { /* a car missing from a reel */ }
}

// Below this you rolled off the line and changed your mind. A POST per twitch is
// noise, and half a second of driving is not a minute played.
const MIN_REPORTED_MS = 500;

/**
 * Report the run in progress as driving that happened - once, and only once.
 *
 * `drive_time` and `distance` used to be written only by `/api/run`, which is
 * posted when a lap **finishes**. On the live database that meant 83% of attempts
 * counted for nothing, and a whole evening in a room counted for nothing at all,
 * because `countsForTheBoard()` gates the board APIs and a room lap fails it. So
 * every other way a run can end now reports what it was worth.
 *
 * **`run.counted` is the correctness of this whole feature.** A finished solo lap is
 * already counted by `/api/run`; if an abandon path reported it as well, every lap
 * would be worth double. So the flag is set by whichever path gets there first, and
 * cleared by `Run.start` - the one place a new run begins.
 */
function reportActivity(why, opts = {}) {
  const run = S.run;
  keepUnfinished(run, opts);
  if (!CFG.loggedIn || !S.started || !run || run.counted) return;
  // **A delta, not a total**, and that is what makes practice add up. `/api/activity`
  // is additive on the server, and a practice restore reports the same run again
  // and then rewinds its clock and its odometer - so sending the total each time
  // would credit everything before the save point on every press of R. For an
  // ordinary run, which reports once from zero, the two are the same number.
  // `Run.claimReport` owns the mark; `Run.restore` moves it back with the clock.
  const got = run.claimReport(MIN_REPORTED_MS);
  if (!got) return;
  run.counted = true;
  const body = JSON.stringify({ track: S.track.slug, ms: got.ms,
                                distance: Math.round(got.m), why });
  // A tab that is going away cannot wait for `fetch`. `sendBeacon` hands the
  // request to the browser to deliver after the page is gone, which is the only
  // way a run abandoned *by closing the tab* survives - and that is how most runs
  // actually end.
  if (opts.beacon && typeof navigator !== 'undefined' && navigator.sendBeacon) {
    try { navigator.sendBeacon('/api/activity', body); return; } catch (e) { /* fall through */ }
  }
  if (typeof fetch !== 'function') return;
  try {
    fetch('/api/activity', {
      method: 'POST', keepalive: true,
      headers: { 'Content-Type': 'application/json' }, body,
    }).then(checkUnlocks).catch(() => {});
  } catch (e) { /* no network, no counter, no interruption */ }
}

async function onFinish() {
  const run = S.run;
  // No medal for a restored lap, and that has to be decided here rather than at
  // the results sheet: the fanfare is picked off this value, and a gold chime
  // for a lap that is about to say "not saved" is the game telling you two
  // different things a second apart.
  const medal = run.tainted ? null : medalFor(run.time);
  S.sound.finish(medal);
  S.car.frozen = false;
  const prev = S.bestTime;
  // **A restored lap is not a lap.** It is shown, because you drove the part of
  // it you were practising and the time is worth seeing, but nothing it could
  // improve is allowed to notice it: not the board, not the medal, not the
  // personal best, not the ghost, not the session best. `improved` is where
  // that has to happen rather than at the submit alone - it is what the PB
  // readout, `localBest` and the ghost swap all key off.
  const improved = !run.tainted && (prev == null || run.time < prev);
  // A race ends with the standings sheet, not this one - and it ends when the
  // last car is in, not when you cross the line.
  const racing = S.raceMode;
  const qualifying = S.racePhase === 'qualifying';

  if (racing && S.socket) {
    S.socket.emit('finish', { ms: run.time });
    S.raceDone = true;
    applyPhase();
  }
  // A qualifying lap is an ordinary practice lap that also counts for the
  // grid, so it goes up the same way any other lap does and the server keeps
  // the best of them - with its replay, because the lap on provisional pole is
  // the one ghost worth having in a session whose whole purpose is that lap.
  // The server throws away every replay but the leader's.
  if (qualifying && S.socket) {
    S.socket.emit('qual_time', { ms: run.time, ghost: run.ghost,
                                 hz: GHOST_RATE });
  }

  // In a room your ghost is the best lap of this practice session. Not your
  // all-time PB: the room is a place you turn up and learn a track together,
  // and a ghost from three weeks ago is not what you are chasing there.
  if (CFG.mode === 'room' && !racing && !run.tainted &&
      (S.sessionBest == null || run.time < S.sessionBest)) {
    S.sessionBest = run.time;
    // Your lap, so your car - the same colour you are driving.
    useGhost(run.ghost.slice(), GHOST_RATE, myColor(), myLivery());
  }

  // The finish is the last split, so it is measured the same way the others
  // were: against the leader in a race, against your best lap of the session
  // in qualifying, and against your personal best the rest of the time.
  if (racing) {
    const lead = bestRivalFinish();
    if (lead != null) showDelta(run.time - lead);
  } else if (qualifying) {
    if (S.qualBest != null) showDelta(run.time - S.qualBest);
  } else if (prev != null) {
    showDelta(run.time - prev);
  }
  // Your best lap of the qualifying session is the reference every split in it
  // is read against, so it is kept whole - the lap, not just its time.
  if (qualifying && (S.qualBest == null || run.time < S.qualBest)) {
    S.qualBest = run.time;
    S.qualRef = lapTimeline(run.ghost, GHOST_RATE);
  }
  // The full-screen sheet is for a session that has ended. Neither of these
  // has: a race ends on the standings when the last car is in, and qualifying
  // ends when the clock does - and covering the road with a results overlay
  // while there are seconds left to improve is taking the session away.
  if (racing) showFinish(run.time);
  else if (qualifying) {
    // Straight back out for another. Ninety seconds is two or three laps on
    // most of these tracks, and making each one cost a keypress on a screen
    // with a running clock on it is making you spend the session on the menu.
    toast('Qualifying lap ' + fmt(run.time) + ' - going again');
    S.qualAgain = setTimeout(() => {
      S.qualAgain = null;
      if (S.racePhase === 'qualifying') resetToStart();
    }, 1200);
  }
  // A restored lap gets its sheet from the practice branch below, which has the
  // note on it. Showing this one first would flash a plain result for a frame.
  else if (!run.tainted) showResults({ time: run.time, medal, pb: improved ? run.time : prev });

  // A lap restored from a practice save state stops here, and it stops for a
  // different reason from a room lap: a room lap was driven and is simply not a
  // record, while this one was not driven - most of it is somebody else's
  // driving, frozen. The time is still shown, because you drove the section you
  // were working on and that is the number you wanted.
  //
  // The driving itself still counts. Minutes and kilometres are play stats and
  // not records, which is the same split that lets a room lap count for them.
  if (run.tainted) {
    reportActivity('practice lap');
    if (!racing && !qualifying) {
      showResults({ time: run.time, medal, pb: S.bestTime,
                    wr: S.track.record_ms,
                    note: run.tainted === 'teleport' ? 'Replay contains a teleport'
                      : 'Practice run - restored from a save state, so it is ' +
                        'not saved. Shift+R for a lap that counts.' });
    }
    return;
  }
  // Nothing from a room goes up: no time, no medal, no ghost, no distance, no
  // attempt - see countsForTheBoard. The session ghost above still gets it,
  // because that is what the room is for.
  if (!countsForTheBoard()) {
    // A draft lap goes nowhere near a board, but it is the one thing the submit
    // gate wants: proof this exact road can be driven from the start line to the
    // flag. Told to the server keyed on the geometry, not the slug, so driving
    // it and then moving a corner does not count.
    reportDraftLap(run.time);
    // The lap does not go on the board, but it was still driven. This is the one
    // place a *finished* lap reports through `/api/activity` rather than
    // `/api/run`: a room lap never reaches `/api/run` at all, so without this an
    // entire evening of racing is nought minutes and nought kilometres.
    reportActivity('room lap');
    if (!racing && !qualifying) {
      showResults({ time: run.time, medal, pb: S.bestTime, wr: S.track.record_ms,
                    note: CFG.draft ? 'Driven - back in the editor, it is ticked off.'
                                    : 'Room lap - times set in a room stay in the room.' });
    }
    return;
  }
  // The lap, frozen now. `resetToStart` resets this same Run in place, so R
  // pressed while the request is out would otherwise have everything below
  // reading the *next* run's clock - a sheet, and a local PB, of 0.07s.
  const lap = { track: S.track.slug, time_ms: run.time,
                splits: run.splits, ghost: run.ghost,
                distance: Math.round(run.distance),
                // What the driver did, step by step. A lap near the top of the
                // board is re-driven on the server before it goes up, and this
                // is what it is re-driven from - see Run.noteStep.
                verify: run.verifyPayload() };
  // And a sheet that has been dismissed since is not put back by the answer.
  const sheet = S.sheetGen;
  const showAnswer = (r) => { if (!racing && S.sheetGen === sheet) showResults(r); };

  // Past here `/api/run` adds the time and distance itself, so claim the run now:
  // whatever ends it afterwards (R, switching track, closing the tab) must not
  // report it a second time.
  run.counted = true;

  try {
    const r = await fetch('/api/run', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lap),
    });
    const d = await r.json();
    if (d.ok && d.stored) checkUnlocks();
    if (d.ok && d.stored) {
      // `is_record` and `medal` both describe the stored PB row, which is not
      // this run unless this run beat it - so a slow lap by the record holder
      // is neither a record nor worth the record's medal.
      if (d.is_record && d.improved) S.sound.record();
      S.bestTime = d.pb_ms;
      if (CFG.pbs) CFG.pbs[S.track.slug] = d.pb_ms;
      // `note` is nearly always absent. The one case that fills it is a lap
      // quick enough to be re-driven on the server before it goes up (see
      // /api/run): it is stored and it is yours, and the board has not got it
      // yet - which is worth a sentence rather than a PB that appears to have
      // been ignored.
      showAnswer({ time: lap.time_ms, medal, rank: d.run_rank,
                   pb: d.pb_ms, pbRank: d.rank, wr: d.record_ms,
                   share: d.time_id, held: !!d.pending,
                   note: d.note || null });
      // Solo, a new PB is a new ghost - **but only if your own lap is the one
      // you asked to drive against.**
      //
      // This used to be an unconditional `loadGhost('me')`, which is the bug
      // behind "a PB switches my ghost off the record". It never touched
      // `S.ghostMode`, so the setting still read *World Record* while the car on
      // the road quietly became your own lap: the mode and the ghost disagreed,
      // and the setting was the one telling the truth about what you had chosen
      // and the lie about what you were chasing.
      //
      // Taking the record is the one case where a `wr` ghost does need
      // reloading, because the record it points at is now yours.
      if (d.improved && CFG.mode !== 'room') {
        if (S.ghostMode === 'me') loadGhost('me');
        else if (S.ghostMode === 'wr' && d.is_record) loadGhost('wr');
      } else if (d.pending && CFG.mode !== 'room') {
        // A held lap is not on the board yet, so `/api/ghost` would hand back
        // the lap this one just beat. Chase the one we have in hand instead.
        const beat = S.ghostMode === 'me' ? d.pb_ms : S.ghostMode === 'wr' ? d.record_ms : 0;
        if (beat == null || lap.time_ms < beat) {
          useGhost(lap.ghost.slice(), GHOST_RATE, myColor(), myLivery());
          showGhostNow();
        }
      }
    } else {
      if (improved) { S.bestTime = lap.time_ms; localBest(lap.time_ms); }
      // A guest's lap is kept whole - replay and all - so that logging in later
      // puts it on the board rather than asking them to drive it again.
      if (d.guest && window.DrivePending) {
        window.DrivePending.save(lap);
      }
      showAnswer({ time: lap.time_ms, medal, rank: d.run_rank, pb: S.bestTime,
                   wr: d.record_ms, guest: !!d.guest,
                   note: d.note || d.error || null });
    }
  } catch (e) {
    // The request never landed, so nobody has this lap but us. Keep it in the
    // same place a guest's laps go and it will be handed over on a later page.
    if (window.DrivePending) {
      window.DrivePending.save(lap);
    }
    if (improved) { S.bestTime = lap.time_ms; localBest(lap.time_ms); }
    showAnswer({ time: lap.time_ms, medal, pb: improved ? lap.time_ms : prev,
                 note: 'Offline - saved, and sent when you reconnect.' });
  }
  renderMedalTable();
  showPb();
}

/**
 * What a flag byte says about how to *draw* the car: lamps, and the bubble.
 *
 * One place, because four different things read one: your own car, a rival's
 * pose, a ghost and a replay. Laps recorded before flags existed hand in
 * `undefined` here, which is a dark car with no shield rather than an error.
 *
 * Only braking, of the driving flags. `FLAG.DRIFT` is in the byte and stays
 * there, but the lamps are red or dark and nothing else: the handbrake counts
 * as braking, so an amber drift state did not turn the lamps *on*, it changed
 * the colour of lamps that were already lit - and a car that goes yellow every
 * time it steps out reads as a fault rather than as a driver.
 *
 * `FLAG.SHIELD` is the one thing in here that is not about the driving, and it
 * is here because it travels the same way: the bubble has to be on every
 * screen, not just its owner's, or the driver lining up a shell has no way of
 * knowing it will be wasted. A cached `physics.js` from before the bit existed
 * makes this `undefined`, which is `false`, which is no bubble - a car that
 * looks unshielded for an hour after a deploy rather than a page that breaks.
 */
function lampsOf(flags) {
  return { braking: !!((flags | 0) & FLAG.BRAKE),
           shield: !!((flags | 0) & FLAG.SHIELD),
           star: !!((flags | 0) & FLAG.STAR) };
}

function medalFor(ms) {
  const m = S.track.medals, s = ms / 1000;
  if (s <= m.gold) return 'gold';
  if (s <= m.silver) return 'silver';
  if (s <= m.bronze) return 'bronze';
  return null;
}

/**
 * Tell the editor's gate that a draft lap finished.
 *
 * Fire and forget: the gate is re-read when the author opens the checks, so a
 * lost request costs them one more lap rather than an error in the middle of
 * driving.
 */
function reportDraftLap(ms) {
  if (!CFG.draft || !CFG.draftToken || !(ms > 0)) return;
  fetch('/api/make/drove', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: CFG.draftToken, ms }),
  }).catch(() => {});
}

function localBest(ms) {
  // Never for a draft. Every draft drives under the one reserved slug, so the
  // key would be shared: set a 20s lap on one track, open a completely
  // different one, and it opens claiming your best is 20s.
  if (CFG.draft) return;
  try {
    const k = 'drive.pb.' + S.track.slug;
    const cur = parseInt(localStorage.getItem(k) || '0', 10);
    if (!cur || ms < cur) localStorage.setItem(k, String(ms));
  } catch (e) { /* private mode */ }
}

function storedBest() {
  if (CFG.draft) return null;              // see localBest
  try {
    const v = parseInt(localStorage.getItem('drive.pb.' + S.track.slug) || '0', 10);
    return v > 0 ? v : null;
  } catch (e) { return null; }
}

const rankLabel = (n) => (n ? '#' + n : '—');

/**
 * The finish sheet: your time, then your PB, then the record, with ranks.
 *
 * Called twice per run - once the instant you cross the line, and again when
 * the server has said where the time places - so anything it does not know yet
 * shows a dash rather than moving the layout around when the answer arrives.
 */
function showResults(r) {
  $('results').style.display = '';
  $('resTime').textContent = fmt(r.time);
  const med = $('resMedal');
  med.className = 'medal-big ' + (r.medal || 'none');
  med.textContent = r.medal ? r.medal.toUpperCase() : 'FINISHED';
  $('resRank').textContent = rankLabel(r.rank);
  $('resPb').textContent = r.pb != null ? fmt(r.pb) : '--:--.---';
  $('resPbRank').textContent = rankLabel(r.pbRank);
  $('resWr').textContent = r.wr != null ? fmt(r.wr) : '--:--.---';
  // Only ever a problem, never a summary - the numbers above are the summary.
  $('resNote').innerHTML = r.note ? `<div>${esc(r.note)}</div>` : '';
  setShare(r.share, r.guest, r.held);
  // A first lap is finished and there is a sheet in front of it: the one moment
  // in the game where pointing at four buttons takes nothing away from anybody.
  // This runs twice per lap and `startTour` is idempotent, so it is on the first
  // call - the one on the line - rather than on the one the server answers.
  startTour();
}

/**
 * Arm (or disarm) the Share button for the lap the sheet is showing.
 *
 * Called from `showResults`, which runs twice per lap - once on the line with
 * nothing known and once when `/api/run` has answered - so the ordinary path is
 * disabled, then enabled a moment later with an id.
 *
 * A guest has no row on any board and therefore no lap anybody could be sent to,
 * which makes this the one place in the game where an account buys something
 * concrete and immediate. So the button stays lit and says what is missing,
 * rather than going grey with no explanation.
 */
function setShare(id, guest, held) {
  const b = $('btnShare');
  if (!b) return;                 // room and replay do not have one
  S.shareId = id || null;
  // A first lap of a track that is quick enough to be re-driven has no row yet
  // (every daily's first lap, nearly). `replayLap` asks for the id when pressed.
  S.shareHeld = !id && !!held;
  S.shareGuest = !!guest;
  b.disabled = !id && !guest && !held;
  b.textContent = guest ? 'Log in to replay' : 'Replay';
}

/** Watch your lap on the board - the same replay the board's Watch button opens. */
async function replayLap() {
  if (!S.shareId && S.shareGuest) {
    location.href = '/login?next=' + encodeURIComponent(location.pathname);
    return;
  }
  const d = await fetchGhost(S.shareId || 'me').catch(() => null);
  if (!d) { toast('Could not load that lap'); return; }
  hideResults();
  startWatching(d.ghost, d.hz || GHOST_RATE, d);
}

// The marks point at buttons the sheet is what lit up; with the sheet gone
// there is a road behind them again and they would be litter over it.
function hideResults() {
  S.sheetGen = (S.sheetGen | 0) + 1;      // see `showAnswer` in onFinish
  endTour();
  document.body.classList.remove('first-result');
  $('results').style.display = 'none';
}

/**
 * There is one panel in front of you, and opening another replaces it.
 *
 * The four - settings, controls, the board, the track switcher - used to know
 * about each other in pairs, and only in the pairs somebody had happened to hit:
 * settings closed controls, controls closed settings, the board closed settings.
 * Nothing closed the switcher and the switcher closed nothing, so `P` over the
 * board, or `L` over the controls sheet, stacked two sheets and left the one
 * underneath to reappear when the top one was dismissed.
 *
 * Doing it here rather than at each of the four keys is what makes it true for
 * *every* way in: the keys, the four buttons in the corner, `?panel=`, and the
 * View Others chip inside settings, which opens the board from a sheet that then
 * has to get out of the way.
 *
 * Only ever called on the way *open*, so a close can never re-enter it.
 */
function closeOtherPanels(keep) {
  // Going straight from one panel to another is a crossfade, not a fresh open:
  // the panels are one size, so only the contents should change.
  const open = { menu: S.menuOpen, help: S.helpOpen,
                 board: $('boardOv').style.display !== 'none',
                 tracks: $('tracksOv').style.display !== 'none',
                 saves: $('savesOv').style.display !== 'none' };
  document.body.classList.toggle('panel-swap',
    Object.keys(open).some(k => k !== keep && open[k]));
  if (keep !== 'menu' && S.menuOpen) toggleMenu(false);
  if (keep !== 'help' && S.helpOpen) toggleHelp(false);
  if (keep !== 'board' && $('boardOv').style.display !== 'none') toggleBoard(false);
  if (keep !== 'tracks' && $('tracksOv').style.display !== 'none') toggleTracks(false);
  if (keep !== 'saves' && $('savesOv').style.display !== 'none') toggleSaves(false);
  // The replay's speed list, unconditionally: it is never the thing being kept,
  // because no panel key opens it. It is a dropdown rather than a sheet, so it
  // would sit *underneath* whatever opened over it and come back when that
  // closed - which is the exact failure this function exists to prevent, in the
  // one shape that is invisible while it is happening.
  toggleRates(false);
}

function toggleMenu(force) {
  const on = force != null ? force : !S.menuOpen;
  // Before the state moves, not after: `syncPaused` reads the DOM, and closing
  // three panels *after* opening this one walks the portal through a spurious
  // "playing again" and back.
  if (on) closeOtherPanels('menu');
  S.menuOpen = on;
  $('menu').style.display = on ? '' : 'none';
  $('btnSettings').classList.toggle('on', on);
  syncPaused();
}

// Something new earned: a car, a badge, a livery, rims. The server says what
// has not been announced yet and marks it seen, so each one pops up once, as a
// card in the corner like a chat message. Clicking it opens the garage where
// there is one.
function checkUnlocks() {
  if (!CFG.loggedIn || typeof fetch !== 'function') return;
  fetch('/api/unlocks', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                          body: '{}' })
    .then(r => r.json())
    .then(d => {
      const list = d.unlocks || [];
      // A pile at once (the first look after new cars ship) is one card, not
      // a column of them over the road.
      if (list.length > 2) {
        const names = list.slice(0, 3).map(u => u.name).join(', ');
        unlockToast(Object.assign({}, list.find(u => u.slot === 'model') || list[0], {
          kind: list.length + ' new unlocks',
          name: names + (list.length > 3 ? ' and ' + (list.length - 3) + ' more' : ''),
          done: null }));
        return;
      }
      list.forEach((u, i) => setTimeout(() => unlockToast(u), i * 600));
    })
    .catch(() => {});
}

// A small picture of your car wearing the new thing, drawn once with a
// throwaway renderer and kept as an image: the toast is gone in seconds, and
// a second live WebGL context for that would be waste.
function unlockPreview(u) {
  try {
    const base = typeof CFG.carLivery === 'object' && CFG.carLivery ? CFG.carLivery
                                                                   : { body: myColor() };
    const liv = Object.assign({}, base, { [u.slot]: u.value });
    const r = new THREE.WebGLRenderer({ antialias: true, alpha: true,
                                        preserveDrawingBuffer: true });
    r.setSize(144, 88, false);
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x3a3f4a, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(-5, 10, -6);
    scene.add(sun);
    const v = new CarView(scene, liv);
    v.update(new THREE.Vector3(0, 0, 0), new THREE.Quaternion(), { groundY: 0 });
    const cam = new THREE.PerspectiveCamera(30, 144 / 88, 0.1, 100);
    const k = u.slot === 'badge' ? 0.2 : 0.25;
    cam.position.set(-14 * k, (u.slot === 'badge' ? 14 : 9) * k, -20 * k);
    cam.lookAt(0, 0.5, 0);
    r.render(scene, cam);
    const url = r.domElement.toDataURL();
    v.dispose();
    r.dispose();
    r.forceContextLoss();
    return url;
  } catch (e) { return null; }
}

function unlockToast(u) {
  let box = $('unlockToasts');
  if (!box) {
    box = document.createElement('div');
    box.id = 'unlockToasts';
    box.setAttribute('aria-live', 'polite');
    document.body.appendChild(box);
  }
  const t = document.createElement('div');
  t.className = 'card unlock-toast';
  const pic = unlockPreview(u);
  if (pic) {
    const img = document.createElement('img');
    img.src = pic; img.alt = '';
    t.appendChild(img);
  }
  const text = document.createElement('div');
  text.className = 'unlock-text';
  const name = document.createElement('div');
  name.className = 'unlock-name';
  name.textContent = u.name;
  const kind = document.createElement('div');
  kind.className = 'mode';
  kind.textContent = u.kind;
  text.append(name, kind);
  const x = document.createElement('button');
  x.className = 'unlock-x';
  x.setAttribute('aria-label', 'Close');
  x.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  t.append(text, x);
  const close = () => {
    if (t.classList.contains('out')) return;
    t.classList.add('out');
    setTimeout(() => t.remove(), 400);
  };
  x.onclick = (e) => { e.stopPropagation(); close(); };
  text.onclick = () => { close(); if ($('btnGarage')) toggleGarage(true); };
  box.appendChild(t);
  setTimeout(close, 4000);
}

// The garage, over the game. It is the garage page itself in a frame; every
// save it makes posts the resolved livery back here, and the car on the track
// is rebuilt from it there and then, so closing it is getting back in.
function toggleGarage(on) {
  const ov = $('garageOv'), fr = $('garageFrame');
  if (!ov) return;
  if (on) closeOtherPanels('garage');
  S.garageOpen = on;
  ov.style.display = on ? '' : 'none';
  clearTimeout(toggleGarage.t);
  if (on && !fr.getAttribute('src')) fr.setAttribute('src', '/garage?embed=1');
  // Unloaded a little after closing rather than at once: the garage saves a
  // moment after the last change, and a frame torn down first loses it.
  if (!on) toggleGarage.t = setTimeout(() => fr.removeAttribute('src'), 2500);
  // Keys go to whichever document has focus, so it has to come back out of
  // the frame on close or the game hears nothing until you click on it.
  if (on) setTimeout(() => fr.focus(), 0);
  else { fr.blur(); window.focus(); }
  syncPaused();
}

function wireGarage() {
  if (!$('btnGarage')) return;
  $('btnGarage').onclick = () => toggleGarage(true);
  $('btnGarageClose').onclick = () => toggleGarage(false);
  addEventListener('message', (e) => {
    if (e.origin !== location.origin || !e.data) return;
    if (e.data.garageClose) toggleGarage(false);
    if (e.data.garage) {
      CFG.carLivery = e.data.garage;
      const shown = S.view.group.visible;
      S.view.dispose();
      S.view = new CarView(S.renderer.scene, CFG.carLivery);
      S.view.update(S.car.pos, S.car.quat);
      S.view.setVisible(shown);
      S.sound.setModel(S.view.model);
    }
  });
}

function toggleHelp(force) {
  const on = force != null ? force : !S.helpOpen;
  if (on) closeOtherPanels('help');
  S.helpOpen = on;
  $('help').style.display = on ? '' : 'none';
  $('btnHelp').classList.toggle('on', on);
  syncPaused();
}

function markActiveTrack() {
  document.querySelectorAll('[data-track]').forEach(el => {
    el.classList.toggle('active', el.dataset.track === S.track.slug);
  });
}

// ---------------------------------------------------------------------------
// Netcode
// ---------------------------------------------------------------------------
const POSE_HZ = 30;

function serverNow() { return Date.now() + S.clockOffset; }

function connect() {
  const socket = S.socket = window.io();
  // **Say so, and then do something about it.** The socket dropping does not
  // stop the car - the physics is local and the lap goes on exactly as before
  // - so without this the only symptom is everybody else freezing, which is
  // indistinguishable from everybody else being slow. `join_room_` below is
  // what puts the car back in the room when the connection returns.
  socket.on('disconnect', () => {
    // **Not immediately.** A socket that blinks and comes back on its own -
    // which is what one does while the main thread is locked building a track
    // - is not something to paint the screen red about; by the time anybody
    // has read the word "disconnected" it has already reconnected, and the
    // red pill ends up being a thing that happens *during track switches*.
    // Only a drop that lasts says so.
    clearTimeout(S.netSay);
    S.netSay = setTimeout(() => say('Disconnected - reconnecting\u2026'), NET_QUIET);
    // **And if it does not come back, reload.** Socket.IO retries for ever, but
    // a session the server has forgotten - it restarted, or the box killed it -
    // comes back as a connection with no room behind it, and the symptom from
    // the seat is a car driving alone on a track everybody else has left. A
    // reload is what somebody does by hand at that point; doing it here is the
    // difference between a blip and being stranded.
    clearTimeout(S.netTimer);
    S.netTimer = setTimeout(() => {
      if (!S.socket.connected && CFG.mode === 'room') location.reload();
    }, DEAD_MS);
  });
  socket.on('connect', () => {
    clearTimeout(S.netTimer);
    clearTimeout(S.netSay);
    // Only worth saying if it was ever worth saying it had gone.
    if (say()) { say(null); toast('Reconnected'); }
    socket.emit(CFG.tv ? 'tv_watch' : 'join_room_', { code: CFG.room });
    for (let i = 0; i < 5; i++) {
      setTimeout(() => {
        const d = { c: Date.now() };
        // The round trip measured so far, which the server halves and hands to
        // everybody else as this car's *upstream* leg - the half of the path it
        // has no way to time for itself, since it stamps a pose when the pose
        // lands. See `on_clock`. Left off the first ping, which is the one with
        // nothing measured yet, and refined by the four behind it.
        if (isFinite(S.bestRtt)) d.rtt = Math.round(S.bestRtt);
        socket.emit('clock', d);
      }, 200 * i);
    }
  });
  socket.on('clock', (d) => {
    const now = Date.now(), rtt = now - d.c;
    // Keep the sample with the shortest round trip: it has the least ambiguity
    // about where in the trip the server timestamp was taken.
    if (rtt < S.bestRtt) { S.bestRtt = rtt; S.clockOffset = d.s + rtt / 2 - now; }
  });
  socket.on('room_hello', (d) => {
    // **A clock to measure the green light against, before the pings land.**
    // The five `clock` round trips are staggered 200ms apart and start on
    // connect, so at this moment `clockOffset` is usually still zero - and the
    // race resumption just below needs to turn a server timestamp into a local
    // one. `server_ms` is this message's own stamp, so a one-way estimate is
    // available immediately; it is out by the downstream leg, tens of
    // milliseconds, and the pings refine it within the second. Only taken when
    // nothing better has been measured, so a late `room_hello` can never walk
    // a good offset backwards.
    if (!isFinite(S.bestRtt) && d.server_ms) S.clockOffset = d.server_ms - Date.now();
    renderRoster(d.players);
    if (d.settings) S.settings = d.settings;
    else if (d.race && d.race.settings) S.settings = d.race.settings;
    S.items = d.items || [];
    setItemBoxes(d.boxes);
    if (S.held) for (const pid of [...S.held.keys()]) setHeld(pid, null);
    for (const pid in (d.held || {})) setHeld(pid, d.held[pid]);
    S.racePhase = d.race ? d.race.phase : 'free';
    S.pole = (d.race && d.race.pole) || null;
    padRtc();
    if (!resumeRace(d) && d.me && ['countdown', 'racing'].includes(S.racePhase)) spectateRace();
    applyPhase();
    // Walking in on a session already running: show it rather than pretending
    // the room is idle until the next message happens to arrive.
    if (S.racePhase === 'qualifying' && d.race && d.race.qual) {
      renderQual(d.race.qual);
      startQualClock();
      if (S.ghostMode === 'pole') loadPoleGhost();
    }
  });
  socket.on('roster', (d) => {
    renderRoster(d.players);
    if (d.track && d.track !== S.track.slug) switchTrack(d.track);
  });
  socket.on('poses', onPoses);
  socket.on('rtc', onRtc);
  // A TV has just arrived (or come back): offer it a channel.
  socket.on('rtc_restart', () => padRtc());
  socket.on('item_box_taken', (d) => { if (d) takeItemBox(d.i, d.until); });
  socket.on('item_box_miss', (d) => {
    if (!d) return;
    // Put it back: this browser hid it on touch without waiting to be told,
    // and the server has just said no. A box that stays hidden after a refusal
    // is a hole in the road and no item, which reads as the game losing it.
    if (d.why !== 'taken') putItemBoxBack(d.i);
    if (d.why === 'full') toast('Both slots full');
  });
  socket.on('items', (d) => {
    // Carries a `pid` when it comes from the pump closing a boost window,
    // which goes to the room because a pump has no socket to reply on.
    if (!d || (d.pid && CFG.me && d.pid !== CFG.me.pid)) return;
    const had = S.items.length;
    S.items = d.slots || [];
    // What landed *in the slot*, which is not the same event as the box: a
    // box you drive through with both hands full makes one sound and not two.
    // It lands spinning, and `spinItems` makes the sound when it settles.
    if (S.spin) {
      // Spending the front one moves a spinning back one forward with it.
      S.spin.slot -= Math.max(0, had - S.items.length);
      if (S.spin.slot < 0) S.spin = null;
    }
    if (S.items.length > had) spinItem(S.items.length - 1, performance.now());
    if (!S.items.includes('boost')) S.boostUntil = 0;
    renderItems();
  });
  socket.on('item_used', (d) => {
    // A blue shell is the one item the whole room is entitled to hear: it is
    // already on its way to the leader and there is nothing it can do about it.
    if (d && d.item === 'blue' && CFG.me && d.pid !== CFG.me.pid) S.sound.itemBlue();
    if (!d || !CFG.me || d.pid !== CFG.me.pid) return;
    // A grapple only comes through here when it hooked nobody.
    if (d.item === 'grapple') {
      (S.sound.itemGrapple || S.sound.itemShell).call(S.sound);
      toast('Grapple missed!');
      return;
    }
    S.sound[ITEM_SOUND[d.item] || 'itemShell']();
    const now = performance.now();
    if (d.item === 'boost') {
      holdItem('itemBoost', now);
      S.boostUntil = d.until || 0;
      // A pad's kick, because from the driver's seat it is a pad: something
      // good just happened and the camera should not lurch for it. The air
      // round the car and the FOV punch carry the rest, and both read
      // `itemBoost` now. (The sound is `ITEM_SOUND`, which is the pad's.)
      S.renderer.kick(0.3);
    }
    if (d.item === 'star') holdItem('star', now);
    if (d.item === 'shield') holdItem('shield', now);
    toast((ITEM_LABEL[d.item] || d.item) + '!');
  });
  socket.on('item_held', (d) => { if (d) setHeld(d.pid, d.item); });
  socket.on('item_grapple', (d) => {
    if (!d) return;
    addRope(d.owner, d.pid, d.ms);
    if (!CFG.me) return;
    const now = performance.now();
    if (d.owner === CFG.me.pid) {
      // Reeled in: the pull toward them is a boost for as long as the rope is out.
      // Guarded: `sound.js` is untokened, and a copy cached from before the
      // grapple has no such method.
      (S.sound.itemGrapple || S.sound.itemShell).call(S.sound);
      S.car.itemBoost = d.ms / 1000;
      S.itemUntil.itemBoost = now + d.ms;
      S.renderer.kick(0.3);
      toast('Grappled ' + nameOf(d.pid) + '!');
    }
    if (d.pid !== CFG.me.pid || S.car.star > 0) return;
    if (S.car.shield > 0) {
      S.car.shield = 0; S.sound.itemBlocked();
      toast('Shield blocked ' + nameOf(d.owner) + "'s grapple!");
      return;
    }
    S.car.vel.multiplyScalar(GRAPPLE_KEEP);
    (S.sound.itemGrapple || S.sound.itemHit).call(S.sound);
    S.renderer.kick(0.6);
    toast('Grappled by ' + nameOf(d.owner) + '!');
  });
  socket.on('item_blocked', (d) => {
    if (!d) return;
    // The thing you were holding took it. Worth its own sound: from the seat
    // this is a hit that did not happen, and silence would read as a miss.
    S.sound.itemBlocked();
    if (CFG.me && d.pid === CFG.me.pid) toast('Blocked!');
  });
  socket.on('item_blast', (d) => {
    if (!d) return;
    // A blue comes down on a car, so the flash goes where that car is drawn.
    const on = d.item === 'blue' && drawnCar(d.pid);
    if (on) d.p = [on.pos.x, on.pos.y, on.pos.z];
    addBlast(d.p, d.r, d.item === 'blue');
    (S.mapBlasts = S.mapBlasts || []).push({ p: d.p, r: d.r || 16,
                                             t: performance.now() });
    // Heard and felt wherever you are: the flash is the place's, not a car's,
    // and a bomb going off ten units away is news whether it caught you or not.
    S.sound.bombBlast();
    const far = S.car.pos.distanceTo(new THREE.Vector3(d.p[0], d.p[1], d.p[2]));
    S.renderer.kick(Math.max(0, 0.8 - far / 40));
  });
  socket.on('item_hit', (d) => {
    // **Your own hits, named.** A shell you threw ten seconds ago arriving
    // round a corner is otherwise something that happens entirely off screen -
    // you get no sound, no sight of it, and no idea whether it was worth
    // throwing. The victim's half of this is the shove, below.
    if (d && CFG.me && d.owner === CFG.me.pid && d.pid !== CFG.me.pid) {
      toast((HIT_SAID[d.item] || 'Hit') + ' ' + nameOf(d.pid) + '!');
    }
    // **Somebody else's hit, seen.** Their tumble reaches this screen a round
    // trip later on their poses; the sparks are on the car the moment the
    // server says so, which is where the shell just was.
    const them = d && S.remotes.get(d.pid);
    if (them && S.renderer) {
      them.hitSmoke = HIT_SMOKE_S;
      for (const up of [6, 3]) {
        S.renderer.smoke(them.pos.clone().setY(them.pos.y + 0.5),
                         new THREE.Vector3((Math.random() - 0.5) * 8, up,
                                           (Math.random() - 0.5) * 8), 'spark');
      }
      if (them.pos.distanceTo(S.car.pos) < 40) S.sound.itemHit();
    }
    if (!d || !CFG.me || d.pid !== CFG.me.pid || S.car.star > 0) return;
    // **And your own, named the other way round.** Being spun by something you
    // never saw is the one event in the game with no explanation attached to
    // it - a shell arrives from behind, the car goes round, and nothing says
    // whether that was a red, a bomb somebody dropped a corner ago, or the
    // banana you drove into yourself. Both halves are said: what, and whose.
    const by = d.owner === CFG.me.pid ? 'your own '
             : nameOf(d.owner) + "'s ";
    const what = (ITEM_LABEL[d.item] || d.item).toLowerCase();
    // The shield is one hit, not a stretch of time: taking one is what ends it.
    if (S.car.shield > 0) {
      S.car.shield = 0; S.sound.itemBlocked();
      toast('Shield blocked ' + by + what + '!');
      return;
    }
    toast('Hit by ' + by + what + '!');
    hitByItem();
  });
  socket.on('track_change', (d) => {
    // The server's `_reset_race` has just emptied every queue; without this
    // the slots went on showing the last track's items, which could not be
    // spent and made every box say both hands were full.
    clearItems();
    setItemBoxes(d.boxes);
    // A circuit and a point-to-point track are the difference between the lap
    // control meaning something and not existing - so the drawer is redrawn
    // *after* the switch rather than with it, or it would be drawn for the
    // track being left.
    applyTrackChange(d.track).then(() => renderSettings());
  });
  socket.on('qual_countdown', onQualCountdown);
  socket.on('qual_start', onQualStart);
  socket.on('qual_progress', (d) => { if (S.racePhase === 'qualifying') renderQual(d.qual); });
  // Pole changed hands. Everyone is told who; the lap itself is fetched by
  // whoever is chasing it.
  socket.on('qual_pole', (d) => {
    S.pole = d || null;
    if (S.ghostMode === 'pole') { loadPoleGhost(); showGhostNow(); }
  });
  socket.on('qual_pole_ghost', (d) => {
    if (S.ghostMode !== 'pole' || S.racePhase !== 'qualifying') return;
    if (d && d.ghost) useGhost(d.ghost, d.hz || GHOST_RATE, d.color, d.livery);
    showGhostNow();
  });
  // Everyone's checkpoint times, so a delta can be measured against the car in
  // front of the field rather than against a lap you drove on your own.
  socket.on('race_split', (d) => {
    (S.raceSplits[d.pid] || (S.raceSplits[d.pid] = {}))[d.cp] = d.ms;
  });
  socket.on('race_start', onRaceStart);
  socket.on('race_green', onRaceGreen);
  socket.on('race_progress', (d) => { S.standings = d.finish || []; });
  socket.on('race_result', onRaceResult);
  socket.on('race_reset', () => {
    S.raceMode = false; S.racePhase = 'free'; S.raceT0 = null;
    S.raceDone = false;
    S.standings = [];
    clearItems();
    applyPhase();
    $('countdown').style.display = 'none';
  });
  // A race that stopped being a race: called off before the lights, or the
  // room emptied. Nothing was recorded, so there is no sheet - just the room
  // back, and a line saying why so it does not look like a glitch.
  socket.on('race_abort', (d) => {
    S.raceMode = false; S.racePhase = 'free'; S.raceT0 = null;
    S.raceDone = false;
    S.standings = [];
    S.car.frozen = false;
    clearItems();
    applyPhase();
    $('countdown').style.display = 'none';
    $('raceOver').style.display = 'none';
    toast(d && d.why ? 'Race called off - ' + d.why : 'Race called off');
    resetToStart();
  });
  // Your own resignation, confirmed. Everyone else's shows up in the standings.
  socket.on('resigned', () => {
    S.raceMode = false;
    S.raceDone = true;
    S.car.frozen = false;
    applyPhase();
    toast('Retired - back to practice');
    resetToStart();
  });
  // The host moved a switch. Said out loud as well as drawn, because the
  // drawer is usually shut and this changes what everybody is about to do.
  socket.on('room_settings', (d) => {
    const was = S.settings.qualifying, wasLaps = raceLaps();
    S.settings = d || S.settings;
    renderSettings();
    if (raceLaps() !== wasLaps) {
      toast(raceLaps() === 1 ? 'One lap' : raceLaps() + '-lap race');
    }
    if (!!S.settings.qualifying !== !!was) {
      toast(S.settings.qualifying ? 'Qualifying on - a lap sets the grid'
                                  : 'Qualifying off - last race, reversed');
    }
  });
  socket.on('kicked', (d) => { if (CFG.me && d.pid === CFG.me.pid) location.href = '/lobbies'; });
  // The room ended under you - the host left, everybody left, or it expired.
  // The reason is carried to the lobby list and said there, because a page
  // that teleports you somewhere without a word is indistinguishable from a
  // bug, and "the host left" is the one thing that explains it.
  // The same seat was taken up in another tab or on another device, and the
  // newest one drives. Off the socket first, or its reconnect takes it back.
  socket.on('replaced', () => {
    socket.disconnect();
    location.href = '/lobbies?closed=' + encodeURIComponent('You joined from somewhere else.');
  });
  socket.on('room_closed', (d) => {
    if (CFG.tv) { location.href = '/tv'; return; }
    const why = (d && d.reason) || '';
    location.href = '/lobbies' + (why ? '?closed=' + encodeURIComponent(why) : '');
  });
  socket.on('room_error', (d) => toast(d.error || 'Error'));

  $('btnStartRace').onclick = () => socket.emit('start_race', { code: CFG.room });
  $('btnStartRaceSide').onclick = () => socket.emit('start_race', { code: CFG.room });
  $('btnEndRace').onclick = (e) => {
    const b = e.currentTarget;
    // "Cancel" throws a session away and "End race" writes a result, so the
    // confirmation says which one the second press is about to do.
    if (!armed(b, S.racePhase === 'racing' ? 'End Race?' : 'Cancel?')) return;
    socket.emit('end_race', { code: CFG.room });
  };
  $('btnResign').onclick = (e) => {
    // Names itself: the button is only an icon until this first press.
    if (!armed(e.currentTarget, 'Resign?')) return;
    socket.emit('resign', {});
  };
  $('btnLeave').onclick = () => { socket.emit('leave'); location.href = '/lobbies'; };
  $('specPrev').onclick = () => cycleSpec(-1);
  $('specNext').onclick = () => cycleSpec(1);
  // Every way out of a room is an ordinary link, so it navigates whatever
  // happens; this just gives the room a chance to hear about it first.
  for (const id of ['btnQuit', 'btnExit', 'btnRaceQuit']) {
    const el = $(id);
    if (el) el.addEventListener('click', () => socket.emit('leave'));
  }
  // After a race: practise the track again, or go round again.
  $('btnPractice').onclick = () => { closeRaceOver(); resetToStart(); };
  $('btnRaceClose').onclick = () => closeRaceOver();
  $('btnRematch').onclick = () => {
    closeRaceOver();
    socket.emit('start_race', { code: CFG.room });
  };
  // Somewhere else, chosen from the sheet that has just told you this race is
  // over. It is the same switcher as always - the host picks and everybody's
  // world changes - so this opens it rather than being a second way to choose.
  $('btnRaceTrack').onclick = () => {
    closeRaceOver();
    resetToStart();
    toggleTracks(true);
  };
  $('btnWatchRace').onclick = () => {
    if (S.lastRaceId) location.href = '/race/' + S.lastRaceId;
  };
  // The level rides on the button, so building a mixed field is one press per
  // car rather than a trip through a dialog each time.
  const botLevel = () => ($('botLevel') || {}).value || 'max';
  if ($('btnAddBot')) {
    $('btnAddBot').onclick = () =>
      socket.emit('add_bot', { code: CFG.room, level: botLevel() });
  }
  if ($('btnFillBots')) {
    // Seating up to seven cars takes a round trip and, the first time a room is
    // on a track, a collider build behind it. Saying so on the button is the
    // whole fix for "it feels laggy": the press is acknowledged in the same
    // frame, and the control then disappears rather than sitting there inviting
    // a second fill of a grid that is already full.
    $('btnFillBots').onclick = () => {
      const b = $('btnFillBots');
      if (b.disabled) return;
      S.fillingBots = true;
      b.disabled = true;
      b.classList.add('busy');
      setLabel(b, 'Adding racers…');
      // If the server refuses - the room filled up from somewhere else between
      // the render and the press - no roster arrives and nothing would ever put
      // the button back. It is a stuck control either way; this way it unsticks.
      clearTimeout(S.fillTimer);
      S.fillTimer = setTimeout(() => {
        S.fillingBots = false;
        renderBotControls(S.roster || [], true);
      }, 5000);
      socket.emit('fill_bots', { code: CFG.room, level: botLevel() });
    };
  }
  $('optQual').onclick = (e) => {
    if (e.currentTarget.disabled) return;
    socket.emit('set_setting', { code: CFG.room, key: 'qualifying',
                                 value: !S.settings.qualifying });
  };
  $('shareLink').value = location.origin + '/j/' + CFG.room;
  $('btnShareCopy').onclick = async () => {
    const inp = $('shareLink');
    inp.select();
    try {
      await navigator.clipboard.writeText(inp.value);
      toast('Link copied');
    } catch (e) {
      // No clipboard permission, which is ordinary on a phone browser and over
      // plain http. The link is selected, so there is still something to do.
      toast('Press copy on your keyboard');
    }
  };
  // Track picking is the switcher's job in both modes now - see pickTrack.
}

function sendPose(now) {
  // A phone driving a TV sends twice as often (`S.poseHz`): see `TV_TICK_HZ` in app.py.
  // Not before it connects: socket.io queues whatever it is given until then, so
  // on a slow link the join went out behind a second of stale poses.
  if (!S.socket || !S.socket.connected || now - S.lastPose < 1000 / (S.poseHz || POSE_HZ)) return;
  // Mid-switch, this car is on a track the room has left. See `applyTrackChange`.
  if (S.switching || S.spectating) return;
  S.lastPose = now;
  const c = S.car;
  S.socket.emit('pose', {
    p: [c.pos.x, c.pos.y, c.pos.z],
    q: [c.quat.x, c.quat.y, c.quat.z, c.quat.w],
    v: [c.vel.x, c.vel.y, c.vel.z],
    prog: S.run.bestS, cp: S.run.nextCp, flags: c.flags(),
    // How full the tow is, 0..1 - and `FLAG.SLIP` in the byte above says which
    // of the two things that is: the charge while it fills, the fraction of the
    // boost left while it pays. One number rather than two, because the flag
    // that disambiguates it was already on the wire for the tail lamps. Without
    // it a rival's slipstream could only ever be drawn as on or off, and the
    // half of it worth watching is the second and a half it spends filling.
    sl: c.slipBoost > 0 ? c.slipBoost / T.SLIP_BOOST : c.slipCharge,
  });
  if (S.rtcDc && S.rtcDc.readyState === 'open') {
    S.rtcDc.send(JSON.stringify([serverNow(), c.pos.x, c.pos.y, c.pos.z,
      c.quat.x, c.quat.y, c.quat.z, c.quat.w, c.vel.x, c.vel.y, c.vel.z, c.flags(),
      // The boosts, which no rival is ever sent (see `Draft.update`) - but on the
      // TV the camera is *in* this car, so the air and the FOV punch are owed.
      c.padBoost, c.itemBoost]));
  }
}

// ---------------------------------------------------------------------------
// Big Drive over WebRTC
// ---------------------------------------------------------------------------
// A pad's pose goes to the server as always - the race, the order and the
// checks all live there - and *also* straight to the TV over a data channel,
// which on the same wifi is a LAN hop instead of a round trip to the box. The
// server only relays the handshake (`rtc`). Where no direct path can be found
// the channel never opens and the TV simply keeps drawing from the snapshots.
const RTC_ICE = [{ urls: 'stun:stun.l.google.com:19302' }];
const RTC_FRESH_MS = 300;

function rtcPeer(onIce) {
  const pc = new RTCPeerConnection({ iceServers: RTC_ICE });
  pc.onicecandidate = (e) => { if (e.candidate) onIce(e.candidate); };
  return pc;
}

/** The pad's side: offer a channel to whichever TV is watching. */
function padRtc() {
  if (!CFG.pad || !window.RTCPeerConnection) return;
  if (S.rtc) S.rtc.close();
  const pc = S.rtc = rtcPeer((ice) => S.socket.emit('rtc', { code: CFG.room, ice }));
  S.rtcDc = pc.createDataChannel('pose', { ordered: false, maxRetransmits: 0 });
  pc.createOffer().then(o => pc.setLocalDescription(o))
    .then(() => S.socket.emit('rtc', { code: CFG.room, sdp: pc.localDescription }))
    .catch(() => {});
}

/** Both sides of the handshake, as relayed by the server. */
async function onRtc(d) {
  if (!d) return;
  try {
    if (CFG.tv) {
      S.rtcPeers = S.rtcPeers || new Map();
      let pc = S.rtcPeers.get(d.pid);
      if (d.sdp) {
        if (pc) pc.close();
        pc = rtcPeer((ice) => S.socket.emit('rtc', { code: CFG.room, pid: d.pid, ice }));
        pc.ondatachannel = (e) => { e.channel.onmessage = (m) => rtcPose(d.pid, m.data); };
        S.rtcPeers.set(d.pid, pc);
        await pc.setRemoteDescription(d.sdp);
        await pc.setLocalDescription(await pc.createAnswer());
        S.socket.emit('rtc', { code: CFG.room, pid: d.pid, sdp: pc.localDescription });
      } else if (d.ice && pc) {
        await pc.addIceCandidate(d.ice);
      }
    } else if (S.rtc) {
      if (d.sdp) await S.rtc.setRemoteDescription(d.sdp);
      else if (d.ice) await S.rtc.addIceCandidate(d.ice);
    }
  } catch (e) { /* no direct path: the snapshots carry on */ }
}

/** A pad's pose, straight from the pad. Read exactly as `onPoses` reads one. */
function rtcPose(pid, raw) {
  const r = S.remotes.get(pid);
  if (!r) return;
  let a;
  try { a = JSON.parse(raw); } catch (e) { return; }
  if (!Array.isArray(a) || a.length < 12) return;
  r.packetT = a[0];
  r.px = a[1]; r.py = a[2]; r.pz = a[3];
  r.q.set(a[4], a[5], a[6], a[7]);
  r.vel.set(a[8], a[9], a[10]);
  r.flags = a[11];
  r.padBoost = +a[12] || 0;
  r.itemBoost = +a[13] || 0;
  r.rtcAt = r.lastSeen = performance.now();
}

function onPoses(snap) {
  // Settled here rather than in the HUD: it belongs to the snapshot, so it is
  // worked out once when one arrives instead of once a frame off whichever one
  // happens to be current.
  S.order = orderFromSnapshot(snap);
  renderShots(snap.shots, snap.t);
  for (const pid in snap.cars) {
    if (CFG.me && pid === CFG.me.pid) continue;
    const a = snap.cars[pid];
    let r = S.remotes.get(pid);
    if (!r) r = addRemote(pid);
    // `snap.t` is when the *snapshot* went out, but a car's pose inside it can
    // be a whole pose-interval older than that - so each car carries its own
    // age, and how far it is extrapolated is measured from when it actually
    // reported. Reading them all as fresh under-extrapolates every car by a
    // different amount each tick, which is jitter no smoothing can remove.
    // (Guarded for a client that outlives a server without the field.)
    //
    // Two ages, added: field 13 is the wait since the pose *landed*, which the
    // server timed itself, and field 15 is the trip it made getting here, which
    // only the client at the other end could measure. A pose describes where a
    // car was when it was sent, so the drawing wants the whole path - without
    // the second term every rival is short by its own upstream leg, on every
    // screen but its own. They stay separate on the wire because the running
    // order wants only the half the server owns: see `orderFromSnapshot`.
    // On a TV, a pad's own pose straight over WebRTC is newer than this one
    // whenever it is arriving at all - see `rtcPose`.
    if (!(r.rtcAt && performance.now() - r.rtcAt < RTC_FRESH_MS)) {
      r.padBoost = r.itemBoost = 0;
      r.packetT = snap.t - (a.length > 13 ? a[13] : 0) - (a.length > 15 ? a[15] : 0);
      r.px = a[0]; r.py = a[1]; r.pz = a[2];
      r.q.set(a[3], a[4], a[5], a[6]);
      r.vel.set(a[7], a[8], a[9]);
      r.flags = a[12];
    }
    r.prog = a[10]; r.cp = a[11];
    // The tow level, guarded the same way the age above it is: a client left
    // open across a deploy simply has no tow to draw rather than a NaN one.
    r.tow = a.length > 14 ? a[14] : 0;
    r.lastSeen = performance.now();
  }
  // drop anyone who stopped reporting
  for (const [pid, r] of S.remotes) {
    if (!(pid in snap.cars) && performance.now() - r.lastSeen > 3000) {
      dropRemote(r);
      S.remotes.delete(pid);
    }
  }
}

/** Everything a rival owns in the scene. Its voice goes when it leaves the list. */
function dropRemote(r) {
  r.view.dispose();
  r.draftFx.dispose();
}

function addRemote(pid) {
  const meta = (S.roster || []).find(p => p.pid === pid) || {};
  const r = {
    pid, name: meta.name || 'Driver', color: meta.color || '#8899aa',
    pos: new THREE.Vector3(), vel: new THREE.Vector3(), fwd: new THREE.Vector3(0, 0, -1),
    q: new THREE.Quaternion(), rq: new THREE.Quaternion(),
    px: 0, py: 0, pz: 0, prog: 0, cp: 0, flags: 0, tow: 0,
    packetT: 0, lastSeen: performance.now(), primed: false,
    view: new CarView(S.renderer.scene, meta.livery || meta.color || '#8899aa'),
    mass: 1, id: pid,
    // A remote car is a car as far as the tow effect is concerned, so it carries
    // the same fields the local one does and `Draft` needs no idea which is
    // which: the three axes it draws its ring about, how fast it is going, and
    // the two halves of the tow. All of them are filled in by updateRemotes.
    right: new THREE.Vector3(1, 0, 0), up: new THREE.Vector3(0, 1, 0),
    speed: 0, slipCharge: 0, slipBoost: 0, respawnIn: 0, T,
    grounded: true,           // for the chase camera when it follows this car
    draftFx: S.renderer.makeDraft(),
  };
  // No colour handed over, so the car answers. `plateColor` is the body colour
  // for almost everybody and the record green for whoever is wearing the laurel,
  // and that plate is most of what the badge is *for*: a decal on a low-poly car
  // is invisible at the distance you see rivals from, where the name over it is
  // legible from anywhere. Passing `r.color` here overrode it, so the one car on
  // the track that had earned a green nameplate was the only one that could
  // never show it.
  r.view.setLabel(r.name);
  S.remotes.set(pid, r);
  return r;
}

/**
 * Bring remote cars up to "now" and smooth them.
 *
 * Packets arrive 30 times a second with a position and a velocity. Rendering the
 * raw positions would stutter, and rendering them delayed would mean bumping a
 * car where it *was*. So: extrapolate the last packet forward to the current
 * server time with its velocity, then chase that target exponentially. The car
 * you see and the car you hit are the same car, and the motion stays smooth
 * between packets - which is what keeps the contact spring quiet.
 *
 * Chasing is for the small corrections between packets and nothing else. A car
 * that respawns, is put on the grid, or simply goes quiet for a moment does not
 * *travel* to its new position - so a jump bigger than any car could have driven
 * is taken whole. Smoothing one is worse than useless: the car streaks across
 * the map at a speed nothing can do, through the middle of everybody, and is
 * solid the entire way.
 *
 * **And the chase has to be led, or it never arrives.** See `CHASE_RATE`.
 */
const REMOTE_SNAP = 12;               // units; ~3.5 car lengths, well past a frame of driving
const CHASE_RATE = 16;                // 1/s; the exponential the position is chased at

/**
 * How far behind a moving target the chase settles, as time.
 *
 * An exponential filter never catches a target that is itself moving: each
 * frame closes a fraction `k` of the gap while the target opens `v*dt` of new
 * one, so it comes to rest `v*dt*(1-k)/k` short - at MAX_SPEED, about three
 * units, most of a car length, on every rival on every screen with no network
 * involved at all. **That was the larger half of this game's multiplayer
 * disagreement, and none of it was ping.** Each driver saw the other one most
 * of a car back, the two errors point opposite ways, and so two cars genuinely
 * level looked like a lead to each of them.
 *
 * Leading the target by exactly that lag cancels it. Solving the filter's fixed
 * point for zero error gives `dt*(1-k)/k`, which is bounded above by the
 * filter's own time constant (1/CHASE_RATE, 62ms) however long a frame runs, so
 * a hitch cannot turn it into a lunge. Exact for a car going in a straight
 * line; for one that is braking or turning it is wrong by the same amount and
 * in the same direction as the extrapolation it is added to, which is the
 * residue nothing short of sending acceleration can remove.
 *
 * It is *added to the packet age* rather than applied separately because they
 * are the same quantity - time this car has spent driving since the position in
 * hand - and the extrapolation does not care which is which.
 */
function chaseLead(dt, k) { return dt * (1 - k) / k; }

function updateRemotes(dt) {
  const nowS = serverNow();
  // The tow is drawn on a rival for exactly the phases it can happen in, and it
  // is the same answer contact and your own tow read - so a car cannot be seen
  // winding up a boost in a session where nobody can get one.
  const towOn = contactOn();
  const k = 1 - Math.exp(-CHASE_RATE * dt);
  const lead = chaseLead(dt, k);
  for (const r of S.remotes.values()) {
    // Only the age is clamped. That clamp is about not flinging a stale packet
    // across the map; the lead is not staleness and is bounded by its own maths.
    const ahead = Math.min(0.35, Math.max(0, (nowS - r.packetT) / 1000)) + lead;
    const tx = r.px + r.vel.x * ahead;
    const ty = r.py + r.vel.y * ahead;
    const tz = r.pz + r.vel.z * ahead;
    // A respawning car is not on the track at all, so wherever it comes back is
    // a jump by definition - and it is hidden below, so the snap is never seen.
    const jump = !r.primed || (r.flags & FLAG.RESPAWN) ||
      (tx - r.pos.x) ** 2 + (ty - r.pos.y) ** 2 + (tz - r.pos.z) ** 2 > REMOTE_SNAP ** 2;
    if (jump) {
      r.pos.set(tx, ty, tz); r.rq.copy(r.q); r.primed = true;
    } else {
      r.pos.x += (tx - r.pos.x) * k;
      r.pos.y += (ty - r.pos.y) * k;
      r.pos.z += (tz - r.pos.z) * k;
      r.rq.slerp(r.q, 1 - Math.exp(-18 * dt));
    }
    r.fwd.set(0, 0, -1).applyQuaternion(r.rq);
    // The other two axes, for the ring of air the tow is drawn as. Off the
    // smoothed rotation rather than the raw packet, so it is the frame the car
    // is actually being drawn in and the streaks cannot sit at an angle to it.
    r.right.set(1, 0, 0).applyQuaternion(r.rq);
    r.up.set(0, 1, 0).applyQuaternion(r.rq);
    r.speed = r.vel.length();
    // `FLAG.SLIP` says which of the two things `sl` is - see sendPose. Zeroed
    // outright where there is no tow to have, so a boost that was running when
    // the lights went out on practice does not hang in the air over qualifying.
    const boosting = towOn && !!(r.flags & FLAG.SLIP);
    r.slipBoost = boosting ? r.tow * T.SLIP_BOOST : 0;
    r.slipCharge = boosting || !towOn ? 0 : r.tow;
    // Remote cars show their brake lights too, which is most of what tells you a
    // rival is slowing. Braking is the one flag that changes nothing else about
    // them: it is what a rival does in every corner, so a car that stopped being
    // drawn or stopped being solid for the length of a braking zone would blink
    // out and be driven through at exactly the moment you are closest to it.
    // Only RESPAWN takes a car off the track.
    const off = !!(r.flags & FLAG.RESPAWN);
    r.respawnIn = off ? 1 : 0;
    r.view.update(r.pos, r.rq, Object.assign({ spin: 0 }, lampsOf(r.flags)));
    r.view.group.visible = !off;
    if (!off) S.renderer.leafRival(r);
    // Solid cars are solid-looking, and the same question decides both: being
    // able to see through a rival is the only warning that you are about to
    // drive through one.
    r.view.setGhostly(!towOn);
    // Their air, in their own frame. Always stepped, even with the tow zeroed
    // above: that is what lets streaks already flying finish their run rather
    // than blinking out, which is the same thing your own car does.
    S.renderer.draft(r, dt, r.draftFx);
  }
}

/**
 * The other cars, as things to hear.
 *
 * Every car out there is a voice at its own position - engine, tyres, and the
 * tow winding up - so where somebody is is something you know before you look.
 * That matters most for the one place you cannot look: the car sitting in your
 * gearbox filling a slipstream is directly behind you, and the sound of it
 * arriving is the only warning you get.
 *
 * **Bounded by the same rule contact is**, `contactOn`: free practice and the
 * race, and nothing else. In qualifying everybody is alone on their own lap on a
 * road they are all using at different points of it, so a car howling past your
 * ear is somebody a corner behind you on their out lap - a rival you are not
 * racing, arriving as though you were. Hand back nothing there and the field
 * goes quiet on its own (see `Sound.rivals`).
 *
 * What a rival is doing comes off the flags already in its pose. There is no
 * throttle on the wire and there does not need to be one: a car that is not
 * braking and is not crawling is on the power, which is what an engine note has
 * to know. Sorted near-to-far, because only the closest few get a voice.
 */
function rivalSound() {
  if (!contactOn()) return null;
  const cam = S.renderer.camera.position;
  const out = [];
  for (const r of S.remotes.values()) {
    if (r.flags & FLAG.RESPAWN) continue;   // not on the track: nothing to hear
    const dx = r.pos.x - cam.x, dy = r.pos.y - cam.y, dz = r.pos.z - cam.z;
    out.push({
      id: r.pid, x: r.pos.x, y: r.pos.y, z: r.pos.z,
      d2: dx * dx + dy * dy + dz * dz,
      speedFrac: r.speed / T.MAX_SPEED,
      throttle: !(r.flags & FLAG.BRAKE) && r.speed > 3,
      drift: !!(r.flags & FLAG.DRIFT),
      air: !!(r.flags & FLAG.AIR),
      charge: r.slipCharge, boost: r.slipBoost / T.SLIP_BOOST,
      // **You hear somebody else's star the way you hear their engine.** It is
      // already on the wire as a flag - it has to be, or the bubble would not
      // be on your screen - so this costs nothing new and answers the question
      // the bubble only answers once they are in shot: something untouchable
      // is coming, and from which side.
      star: !!(r.flags & FLAG.STAR),
      model: r.view && r.view.model,
    });
  }
  out.sort((a, b) => a.d2 - b.d2);
  return out;
}

/**
 * Are the other cars real to you right now - solid, and worth towing off?
 *
 * Contact and the slipstream are the same question asked twice, so they are one
 * answer: both belong to the two phases where the cars around you are cars you
 * are actually driving against - **free practice and the race itself**.
 *
 * Qualifying is the exception, and the reason is the whole point of qualifying:
 * everybody is alone on their own lap against the clock, on a road they are all
 * using at different points of it. Being punted by somebody a corner behind you
 * on their out-lap would take away the one thing the session is for, and a tow
 * off a car you are not racing would hand out a grid slot nobody drove for. So
 * for those ninety seconds the rivals are still drawn - you want to know where
 * they are - and you go straight through them. The results sheet is outside it
 * for the same reason: there is nothing to race there.
 *
 * **The countdown is inside it**, which it was not. The cars are already in the
 * slots they will race from by then, and a field you can drive through for the
 * five seconds before the lights is a field that is interpenetrating when they
 * go out - so the first thing the race does is shove everybody apart.
 */
function contactOn() {
  if (CFG.mode !== 'room') return false;
  return S.racePhase === 'free' || S.racePhase === 'countdown'
      // A TV is in no race of its own, but it is showing the one that is on.
      || ((S.raceMode || CFG.tv) && S.racePhase === 'racing');
}

/**
 * Is anybody being helped along for being behind right now?
 *
 * **The race and nothing else** - which makes this a deliberately different
 * answer from `contactOn`, the only other phase gate here, and the difference
 * is the whole justification for the mechanic. Catching up is help with a
 * *result*: there has to be a leader, a position to lose and a race that a
 * three-second gap would otherwise have decided. In free practice there is no
 * such thing as first place, in qualifying everybody is alone on their own lap
 * and the grid is the one thing the session exists to decide, and a countdown
 * or a results sheet has nobody driving. Handing out engine in any of them
 * would be a car going faster for no reason it could name.
 *
 * It never touches a leaderboard lap either, and by two independent rules: no
 * lap driven in a room counts (`countsForTheBoard`), and no lap driven outside
 * a race gets this at all.
 */
function catchupOn() {
  if (CFG.mode !== 'room') return false;
  return S.raceMode && S.racePhase === 'racing';
}

/**
 * How far behind the leader you are, in seconds, or null if that is not a
 * question this session is asking.
 *
 * **Measured in distance and reported in time.** What the room knows about
 * every car is `prog`, how far round it has got - it is on the wire already,
 * it is what the standings are ordered by, and it is the same number for
 * everybody. What a *gap* means, though, is time, and dividing by MAX_SPEED is
 * the honest conversion: how long it would take to make that ground up flat
 * out. Nobody averages MAX_SPEED, so the answer is a floor on the real gap -
 * which is the right way for it to be wrong, since it is deciding how much help
 * to hand out.
 *
 * **The leader here is the leader on the road**, not the winner. A car that is
 * already home is not being caught, and once it has crossed the line the race
 * left out there is for the places behind it - so a finisher is skipped, and
 * whoever is furthest round of those still driving sets the mark. If that is
 * you, the gap is zero and you get nothing, which is the same thing said twice.
 *
 * A car that has fallen off keeps its place until it drives back past where it
 * was, because `prog` is the best distance reached and not the current one.
 * That is on purpose: it is the number the standings on the screen are built
 * from, and a gap that disagreed with the board would be unexplainable.
 */
function gapToLeader() {
  if (!catchupOn()) return null;
  const home = new Set();
  for (const e of S.standings) if (e.ms != null && e.pid) home.add(e.pid);
  let lead = S.run.bestS;
  for (const [pid, r] of S.remotes) {
    if (home.has(pid)) continue;
    if (r.prog > lead) lead = r.prog;
  }
  return Math.max(0, lead - S.run.bestS) / T.MAX_SPEED;
}

/**
 * Does a lap driven right now belong on the leaderboard?
 *
 * **No lap driven in a room does.** There are other cars on the road in every
 * phase of one: a tow down a straight is worth the better part of a second,
 * contact moves you, and a race starts from a rolling grid rather than a
 * standing lap. A time set that way is a record of the traffic rather than of
 * the driving, and it was going on the board next to laps driven alone against
 * the clock - which is what a time trial is, and what /solo is for.
 *
 * One answer in one place, like `contactOn` and `ghostOn`, because the two
 * halves of a lap counting - the attempt and the time - must never disagree
 * about it.
 */
function countsForTheBoard() {
  // A draft out of the editor is solo in every way the car cares about and is
  // not a track with a board - there is no row for it, and its slug (`draft`)
  // is reserved so there never can be. Gating it here rather than at each call
  // site is the point of this function existing: `/api/run`, `/api/start`, the
  // pending-lap queue and the ghost all read it.
  return CFG.mode === 'solo' && !CFG.draft;
}

function collidables() {
  const out = [];
  for (const r of S.remotes.values()) {
    if (r.flags & FLAG.RESPAWN) continue;   // not on the track: nothing to hit
    out.push(r);
  }
  return out;
}

function renderRoster(players) {
  S.roster = players;
  const isHost = !!(CFG.me && players.some(p => p.pid === CFG.me.pid && p.is_host));
  S.isHost = isHost;
  // The host can change mid-race if the old one leaves, and every button that
  // is the host's has to follow them - which is all of them, so this is the
  // one call rather than four assignments.
  applyPhase();
  // The room's championship, shown for everybody or for nobody. A column that
  // appears on some rows reads as "these people are in it and you are not",
  // and before the first race of a session there is no table to show - so it
  // arrives when the first points are scored and then covers the room,
  // including the zeroes, because a zero next to somebody's four is the whole
  // information.
  const scoring = players.some(p => p.points);
  $('roster').innerHTML = players.map(p => `
    <div class="pl${CFG.me && p.pid === CFG.me.pid ? ' me' : ''}">
      <span class="st-dot" style="background:${esc(p.color)}"></span>
      <span class="pl-name">${esc(p.name)}</span>
      ${p.is_host ? '<span class="tag">HOST</span>' : ''}
      ${p.guest ? '<span class="tag guest">GUEST</span>' : ''}
      ${p.bot ? `<span class="tag lv lv-${esc(p.level || '')}">${esc((p.level || 'bot').toUpperCase())}</span>` : ''}
      <span class="pl-tail">
        ${p.elo != null ? `<span class="pl-elo">${p.elo}</span>` : ''}
        ${scoring ? `<span class="pl-pts" title="Points this session">${p.points || 0}</span>` : ''}
      </span>
      ${isHost && !p.is_host ? `<button class="kick" data-kick="${esc(p.pid)}">&times;</button>` : ''}
    </div>`).join('');
  $('roster').querySelectorAll('[data-kick]').forEach(b => {
    b.onclick = () => S.socket.emit('kick', { code: CFG.room, pid: b.dataset.kick });
  });
  renderBotControls(players, true);
  for (const [pid, r] of S.remotes) {
    const meta = players.find(p => p.pid === pid);
    // Same as `addRemote`: the plate colour is the car's business, not the
    // roster's, or a laurel holder loses their green the first time somebody
    // changes their display name.
    if (meta && meta.name !== r.name) { r.name = meta.name; r.view.setLabel(meta.name); }
  }
}

/**
 * The host's bot controls, under the roster.
 *
 * Hidden entirely for everybody else rather than shown disabled, which is the
 * opposite of what the qualifying switch does one panel down - and the
 * difference is what the two things *are*. Qualifying is a rule of the room
 * that everybody is about to race under, so everybody should be able to read
 * it. This is a way of adding a car, and a control you cannot press is only
 * worth showing when the state it displays is worth knowing.
 *
 * Disabled rather than hidden mid-race, because then the reason is temporary
 * and worth saying.
 */
function renderBotControls(players, fromRoster) {
  const box = $('botAdd');
  if (!box) return;
  if (!S.isHost || !CFG.bots) { box.style.display = 'none'; return; }
  box.style.display = '';
  const bots = players.filter(p => p.bot).length;
  const full = players.length >= (CFG.maxRoom || 12);
  const capped = bots >= (CFG.maxBots || 7);
  const live = ['qual_countdown', 'qualifying', 'countdown', 'racing']
    .includes(S.racePhase);
  // A roster is the answer to the fill - the cars asked for are now in the list
  // being drawn. Only a roster clears it: `applyPhase` also calls this, and
  // clearing on that would put the button back mid-flight for no reason.
  if (fromRoster && S.fillingBots) {
    S.fillingBots = false;
    clearTimeout(S.fillTimer);
  }
  const fill = $('btnFillBots');
  if (!S.fillingBots) { fill.classList.remove('busy'); setLabel(fill, 'Fill the grid'); }
  // Gone once there is nothing left to fill, rather than sitting there disabled.
  fill.style.display = (full || capped) ? 'none' : '';
  $('btnAddBot').disabled = full || capped || live;
  fill.disabled = full || capped || live || S.fillingBots;
}

// ---------------------------------------------------------------------------
// A track's own scenery, on a switch
// ---------------------------------------------------------------------------
// `tracks/<slug>/scenery.js` registers itself on `globalThis.DRIVE_SCENERY` and
// `buildTrack` reads it back out of there - see the comment block in
// trackmesh.js for why it is a global rather than an import. The play page
// inlines the file for the track you *arrive* on, which is the whole story for
// a page load and none of it for a switch: the switcher swaps the world without
// navigating, so the second track's scenery has to be fetched.
//
// **It is not decoration and a switch may not proceed without it.** Costco's
// building is 2834 wall triangles and Mount Joy's mountain is 14744 offroad
// ones - most of each track's solid geometry, and Mount Joy has no `ground`
// under it at all. A track built without its scenery is not a plainer version
// of that track, it is a different one, and a lap driven on it would go to
// /api/run as a time on this one.
//
// Still a classic `<script>` and not `import()`: the file is written to run at
// parse time and assign a global, and `buildTrack` is synchronous.
const sceneryLoads = new Map();       // slug -> the promise for its <script>

const sceneryReady = (slug) => !!(globalThis.DRIVE_SCENERY || {})[slug];

const trackCard = (slug) => (CFG.cards || []).find((c) => c.slug === slug);

function ensureScenery(slug) {
  // Already here: inlined by the page we arrived on, or fetched by an earlier
  // switch. The registry is keyed by slug and never emptied, so switching away
  // from the Costco and back costs nothing.
  if (sceneryReady(slug)) return Promise.resolve();
  // `scenery` rides down with the track summaries, so this is answerable before
  // the click - which is what lets the switch ask for the scenery and the track
  // payload at the same time instead of one after the other. A slug this page
  // has never heard of is *tried* rather than skipped: skipping is the silent
  // failure this whole function exists to stop.
  const card = trackCard(slug);
  if (card && !card.scenery) return Promise.resolve();
  if (sceneryLoads.has(slug)) return sceneryLoads.get(slug);
  const p = new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = '/scenery/' + encodeURIComponent(slug) + '.js';
    // A script put in by hand is low priority, so 3KB waited behind every cover in the picker.
    s.fetchPriority = 'high';
    // Loaded is not the same as registered - a file that parses and assigns
    // nothing leaves `buildTrack` exactly as badly off as no file at all.
    s.onload = () => (sceneryReady(slug) ? ok() : fail(new Error(slug)));
    s.onerror = () => fail(new Error(slug));
    document.head.appendChild(s);
  }).catch((e) => { sceneryLoads.delete(slug); throw e; });   // so a retry can work
  sceneryLoads.set(slug, p);
  return p;
}

/** Wait for the frame the caller's last DOM change is on to actually be drawn. */
const painted = () => new Promise((ok) =>
  requestAnimationFrame(() => requestAnimationFrame(ok)));

/**
 * Change the world to `slug`.
 *
 * The loading screen is up for all of it, whoever asked: the switcher, a room's host
 * picking for everybody, or arriving into a room already on another track.
 *
 * Resolves true only if the switch actually happened, which is what tells the
 * switcher whether to close.
 */
async function switchTrack(slug, opts = {}) {
  veil(trackCard(slug) || {});
  let ok = false;
  // **A failure that is about to be retried says nothing.** The caller that
  // sets this is `applyTrackChange`, which tries twice and then reloads, so
  // the first attempt failing is not news - and announcing it produced the
  // worst possible order of words: "could not load that track", then
  // "loading...", then the track. Complaining and then succeeding is worse
  // than either.
  const cry = (msg) => { if (!opts.hush) toast(msg, 4000); };
  const phaseWas = S.racePhase;
  try {
    // Together, not in sequence. A rejection here is a scenery we could not get,
    // and it lands in the catch below with everything else that means "no".
    const asked = performance.now();
    const [t] = await Promise.all([
      fetch('/api/track/' + slug).then((r) => r.json()),
      ensureScenery(slug),
    ]);
    trackMs = Math.min(8000, Math.max(300, performance.now() - asked));
    if (!t || t.error) { cry('Could not load that track'); return false; }
    // The guard that actually decides, because it reads the payload rather than
    // what this page knew about the pool when it booted. `ensureScenery` skips a
    // track its card says ships none; if that card is stale, this is what
    // catches it before the world is built wrong.
    if (t.scenery && !sceneryReady(slug)) {
      cry('Could not load ' + t.name);
      return false;
    }
    // Everything below is synchronous and the build is most of it - hundreds of
    // milliseconds on the big tracks, with the main thread locked for all of it.
    // So give the browser a frame to paint whatever said this was happening
    // before it stops being able to paint anything. Awaiting the fetch is
    // usually enough on its own; this is what makes it always enough.
    await painted();
    if (S.watch) stopWatching();
    // Only if the room has not started something while this was loading. A
    // track is hundreds of milliseconds of fetch and build, and `race_start`
    // landing inside that window used to be undone here a moment later: the
    // lights went out, everybody else drove away, and this car sat frozen on
    // the grid with `raceMode` false and no clock. See `onRaceGreen`.
    if (S.racePhase === phaseWas) {
      S.raceMode = false; S.racePhase = 'free'; S.raceT0 = null;
    }
    if ($('raceOver')) $('raceOver').style.display = 'none';
    loadTrack(t, { switched: true });
    // `loadTrack` builds a new car, unfrozen, at the spawn - so lights that
    // went on while this was loading would be lights you could drive through.
    // Not a narrow window: `painted` waits on rAF, which a background tab never
    // runs, so a host who switches and starts while you are on another tab
    // lands the whole countdown inside it. Put the new car where the old one was.
    if (S.raceMode && S.raceGrid) { placeOnGrid(S.raceGrid); S.car.frozen = true; }
    else if (S.racePhase === 'qual_countdown') S.car.frozen = true;
    // Solo, the URL is one more thing naming the track, and the one people copy
    // out of the bar. `/solo/<slug>` stays a real link, so it has to name the
    // track actually on the screen.
    //
    // `replaceState`, not `pushState`: switching track is changing a setting
    // inside one session, not travelling somewhere you should be able to go
    // Back out of - Back belongs to the page you came in from. The query string
    // is dropped because it can only be stale by now: `?ghost=`/`?watch=` name a
    // lap on the track you have just left, and `?panel=` was consumed at boot.
    //
    // A room is left alone entirely. Its URL is the room code, which is what
    // people share to join, and it has nothing to do with the current track.
    if (CFG.mode !== 'room') history.replaceState(null, '', '/solo/' + slug);
    // So that "Solo" next time opens the track you were actually driving,
    // rather than the one you happened to arrive on.
    fetch('/api/last-track', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ track: slug }),
    }).catch(() => {});
    return ok = true;
  } catch (e) { console.error('switchTrack', slug, e); cry('Could not load that track'); return false; }
  finally { if (ok) arrive(); else veil(null); }
}

/** How long a dead socket is given before the page reloads itself. */
const DEAD_MS = 20000;
/** And how long before it is even mentioned. See the `disconnect` handler. */
const NET_QUIET = 2500;

/**
 * The one pill that says what is wrong right now. `say()` reads it.
 *
 * Two things use it and they are the same kind of thing: something is stopping
 * this browser from being in the room everybody else is in, and it is not
 * something pressing a key will fix.
 */
function say(text) {
  const el = $('netLost');
  if (!el) return '';
  if (text === undefined) return el.style.display === 'none' ? '' : el.textContent;
  if (!text) { el.style.display = 'none'; return ''; }
  el.textContent = text;
  el.style.display = '';
  return text;
}

/**
 * The room moved to another track. Get there, whatever it takes.
 *
 * **A switch that quietly fails is the worst outcome of the three**, and it
 * was the one that happened: `switchTrack` toasts and returns false if the
 * payload or the scenery does not arrive, and the page then sits on the old
 * track while the room races on the new one. From that seat everything looks
 * broken and nothing says why - your poses are measured against a ribbon you
 * are not on, so the other cars stop making sense and you stop appearing on
 * theirs. The fetch that failed is nearly always a blink, so try again; and if
 * the second one fails too, reload, which is what somebody does by hand and is
 * guaranteed to arrive on whatever the room is on now.
 *
 * `S.switching` holds the poses back meanwhile: a pose from the old track is
 * worse than no pose at all, because the server will believe it.
 */
async function applyTrackChange(slug, attempt = 0) {
  if (!slug || slug === S.track.slug) { S.switching = null; return; }
  S.switching = slug;
  // Quiet on the way in, because there is another go coming; the second
  // attempt is allowed to say so, since after that all it can do is reload.
  // Hushed on every attempt: a room switch that fails is retried and then
  // reloaded, and at no point in that is "could not load that track" news the
  // driver can act on. What they get instead is one grey line saying what is
  // being loaded, which is what the whole sequence amounts to.
  if (await switchTrack(slug, { hush: true })) { S.switching = null; return; }
  if (attempt < 1) {
    setTimeout(() => applyTrackChange(slug, attempt + 1), 1200);
    return;
  }
  // Grey, like every other word about loading a track: the red pill is for
  // being disconnected and nothing else, and a switch that is taking a second
  // attempt is not that.
  toast('Loading the room\u2019s track\u2026');
  setTimeout(() => location.reload(), 900);
}

/**
 * Pick the race back up after a reload. `d` is a `room_hello`.
 *
 * **Reloading mid-race used to put you back on the road as a bystander**, and
 * the whole of the server side exists to stop that: `_drop` marks the car
 * `gone` instead of deleting it, `LOST_GRACE_MS` holds its place, and
 * `on_join_room` clears the mark on the way back in - all so that a reload
 * costs nothing. It is what the game asks people to do when a track switch
 * goes wrong, and what `DEAD_MS` does by itself after twenty seconds without a
 * socket.
 *
 * But `raceMode` and `raceT0` are only ever set by `race_start` and
 * `race_green`, and both of those fired while this page was somewhere else. So
 * the browser came back with `racePhase` 'racing' and `raceMode` false, and
 * every rule that reads the two together read the gap between them:
 *
 *   - `contactOn` was false, so no car touched another;
 *   - `canUseItem` is gated on it, so items did nothing;
 *   - the lap clock at `raceT0` never started, so there was no time to finish
 *     with and `finish` was never emitted - which made the DNF at the flag a
 *     certainty;
 *   - and `restartCostsARace` was false, so `R` - the key next to `T`, which is
 *     the one you reach for the instant you fall off - restarted with a single
 *     press instead of asking twice.
 *
 * `in_race` is the server's own answer to "are you in the race that is
 * running", asked of the grid rather than of the phase, so somebody who walked
 * in after the lights is not resumed but spectates - see `spectateRace`.
 *
 * The elapsed clock is restored to the green light rather than to now, so the
 * time this browser spent away is in the lap. That is the honest reading of it:
 * what is lost is lost, and what is not lost is the race.
 */
function resumeRace(d) {
  if (!d || !d.race || !d.in_race) return false;
  S.raceMode = true;
  S.raceDone = false;
  // Where the room says this car had got to. Kept rather than applied: the run
  // has not started yet, and `Run.start` - which is a frame away, off `raceT0`
  // being in the past - clears exactly these two. See `Run.resumeAt`.
  // Only while that start is still to come: a socket that blinks mid-race lands
  // here with the run already going, nothing would apply the answer, and it
  // waited for the *next* race's green light - which then began a lap or two in.
  S.resumeAt = S.started ? null : (d.lap_at || null);
  if (d.race.t0) S.raceT0 = S.cdT0 = performance.now() + (d.race.t0 - serverNow());
  S.standings = (d.race.finish || []).slice();
  return true;
}


function onRaceStart(d) {
  S.raceMode = true;
  S.racePhase = 'countdown';
  S.raceDone = false;
  S.standings = [];
  S.raceSplits = {};        // this race's checkpoint times, nobody else's
  clearItems();
  stopQualClock();
  // Qualifying is over, so the lap that was on provisional pole is not
  // provisional or pole any more - it is the grid. Keeping it loaded would put
  // last session's ghost on the road the next time the room practises.
  S.pole = null;
  if (S.ghostMode === 'pole') { S.ghost = null; S.ghostTimes = null; }
  // Everything you might have open belongs to practice, and the lights are
  // about to go out.
  if (S.watch) stopWatching();
  toggleBoard(false);
  toggleTracks(false);
  toggleMenu(false);
  // Get the room drawer out of the way - the lights are about to go out.
  showSide(false);
  applyPhase();
  $('raceOver').style.display = 'none';
  S.raceGrid = d;
  placeOnGrid(d);
  S.run.reset();
  S.started = false;
  S.car.frozen = true;
  hideResults();
  // Convert the server's green-light time onto our own clock.
  S.raceT0 = S.cdT0 = performance.now() + (d.t0 - serverNow());
  countdownLoop();
}

/**
 * Line up behind the start line, in qualifying order.
 *
 * Staggered rather than square, and **pole is always on the inside of the first
 * corner**. Two things were wrong with the old two-by-two grid and only one of
 * them was the ordering: cars side by side at the same distance reach the first
 * corner together, so the one on the inside of it simply gets there.
 *
 * The stagger fixes the "at the same instant" half - the odd slot of each row
 * sits a car length back, F1 style, so the pair are not fighting for the same
 * metre of road at the same moment. The side used to be dealt with by
 * alternating it every race, on the grounds that nobody knew which side was the
 * good one, which meant half the time the car that qualified fastest lined up
 * on the outside of turn one and lost the place it had earned. The track knows
 * perfectly well which way it turns first (`pole_side`, worked out from the
 * ribbon in tracks.py), so pole simply gets that side, every race, everywhere.
 *
 * Pole keeps its advantage. It was earned in qualifying - or by being beaten
 * last time, in a room that does not qualify - and taking it away would make
 * either pointless.
 */
function placeOnGrid(d) {
  const slot = (d.grid && CFG.me) ? (d.grid[CFG.me.pid] || 0) : 0;
  const g = S.course.startGate();
  if (!g) return;
  const row = Math.floor(slot / 2);
  // The odd slot of each row sits a little further back, F1 style, so the row
  // is a staircase rather than a rank - and starts its lap a car length behind
  // rather than alongside.
  const back = 4 + row * 5.5 + (slot % 2 ? 2.4 : 0);
  const inside = S.track.pole_side || -1;
  const side = (slot % 2 ? -inside : inside);
  const lat = side * 2.1;
  S.car.placeAt([g.p[0] - g.f[0] * back + g.r[0] * lat,
                 g.p[1] + 0.3,
                 g.p[2] - g.f[2] * back + g.r[2] * lat], g.f);
  if (slot === 0) toast('Pole position');
  else toast('Starting ' + ordinal(slot + 1));
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function countdownLoop() {
  const el = $('countdown');
  el.style.display = '';
  let lastShown = null;
  const tick = () => {
    if (!COUNTDOWN_PHASES.includes(S.racePhase)) { el.style.display = 'none'; return; }
    const left = (S.cdT0 - performance.now()) / 1000;
    if (left > 0) {
      const n = Math.ceil(left);
      el.textContent = n;
      el.className = 'countdown n' + n;
      if (n !== lastShown) { lastShown = n; S.sound.countdown(n); }
      requestAnimationFrame(tick);
    } else if (left > -1.2) {
      if (lastShown !== 0) { lastShown = 0; S.sound.countdown(0); }
      el.textContent = 'GO!';
      el.className = 'countdown go';
      requestAnimationFrame(tick);
    } else {
      el.style.display = 'none';
    }
  };
  tick();
}

/**
 * The lights are out.
 *
 * **It also has to be able to start a race this browser never heard begin.**
 * `race_start` is one message and there are several ways to be somewhere else
 * when it arrives - a track still loading, a socket that blinked over the five
 * seconds of lights, an exception anywhere in `onRaceStart`. Every one of them
 * left `raceMode` false with the phase saying `racing`, which is the state
 * where the car is frozen or in practice, the lap clock never starts, `finish`
 * is never emitted and the flag writes a DNF - while every other car on the
 * screen drives away. So the green light carries the grid as well as the
 * clock, and a car that is on it and has not been placed is placed now: it has
 * missed the countdown, which is the honest cost, and it has not missed the
 * race.
 */
function onRaceGreen(d) {
  if (!S.raceMode && d && d.grid && CFG.me && d.grid[CFG.me.pid] != null) {
    onRaceStart(d);
  }
  S.racePhase = 'racing';
  applyPhase();
  if (d && d.t0) S.raceT0 = performance.now() + (d.t0 - serverNow());
}

/**
 * The race is over, so put the race's own sheet up.
 *
 * Nothing like the solo one on purpose. A time trial ends in a time measured
 * against a medal and a record; a race ends in an *order*, and the only things
 * worth offering afterwards are the three ways to spend the next few minutes:
 * practise the track, go again, or leave.
 */
function onRaceResult(d) {
  S.racePhase = 'results';
  S.raceMode = false;
  S.raceDone = false;
  S.car.frozen = false;
  applyPhase();
  $('raceOverTitle').textContent =
    d.why === 'ended by the host' ? 'Race ended early' : 'Race result';
  hideResults();
  $('raceStandings').innerHTML = d.standings.map((e, i) => {
    const delta = (d.elo || {})[e.pid];
    // Two numbers in one cell: what this race paid, and the session total in
    // the same pill the room list wears - so the pill is recognisably one thing
    // in two places rather than two numbers to work out. The sheet covers the
    // drawer, which is why the total is here at all: after a race the
    // interesting question is who is winning the evening, and the answer would
    // otherwise be behind the thing telling you the result.
    const pts = (d.points || {})[e.pid];
    return `<div class="res-row${CFG.me && e.pid === CFG.me.pid ? ' me' : ''}">
      <span class="p">${i + 1}</span>
      <span class="st-dot" style="background:${esc(e.color || '#888')}"></span>
      <span class="nm">${esc(e.name)}</span>
      <span class="ms">${e.ms != null ? fmt(e.ms) : 'DNF'}</span>
      <span class="pt">${pts ? `<i>${pts.got ? '+' + pts.got : '0'}</i><b>${pts.total}</b>` : ''}</span>
      <span class="el${delta ? (delta.delta >= 0 ? ' up' : ' down') : ''}">${
        delta ? (delta.delta >= 0 ? '+' : '') + delta.delta : ''}</span>
    </div>`;
  }).join('');
  const mine = CFG.me ? (d.elo || {})[CFG.me.pid] : null;
  const elo = $('raceElo');
  elo.style.display = mine ? '' : 'none';
  if (mine) elo.innerHTML = `Rating ${mine.before} &rarr; <b>${mine.after}</b>`;
  // One line naming the two numbers in the column above, by showing your own -
  // the same job the rating line does, and the reason both are worth the room
  // they take: a bare `+4  12` on a row is a puzzle the first time you see it.
  const myPts = CFG.me ? (d.points || {})[CFG.me.pid] : null;
  const ptsLine = $('racePoints');
  ptsLine.style.display = myPts ? '' : 'none';
  if (myPts) ptsLine.innerHTML = `Points <b>+${myPts.got}</b> this race &middot; ` +
                                 `<b>${myPts.total}</b> this session`;
  // The race that has just been driven, watchable from any car in it. There is
  // no replay if nobody was on the road long enough to record one, and a button
  // leading to an empty one is worse than no button.
  S.lastRaceId = d.race || null;
  $('btnWatchRace').style.display = S.lastRaceId ? '' : 'none';
  layoutRaceActions();
  $('raceOver').style.display = '';
  showHostOnly();
}

/**
 * The two things on the results sheet only the host can do.
 *
 * Going again and changing where - both of them are the host's, and the host
 * can change mid-race if the old one leaves, so they are shown from the same
 * place everything else phase-dependent is.
 */
/**
 * Put the result sheet away.
 *
 * It also drops this page back to free practice, which the server does for the
 * whole room a few seconds later anyway - doing it here as well is the
 * difference between the car being drivable the moment the sheet closes and it
 * being drivable "in a moment".
 */
function closeRaceOver() {
  const el = $('raceOver');
  if (el) el.style.display = 'none';
  if (S.racePhase === 'results') {
    S.racePhase = 'free';
    applyPhase();
  }
}

function showHostOnly() {
  for (const id of ['btnRematch', 'btnRaceTrack']) {
    const b = $(id);
    if (b) b.style.display = S.isHost ? '' : 'none';
  }
  // **Four for the host, three for everybody else.** `Back to start` is the
  // guest's own move - the host's equivalent is Rematch, and offering both to
  // the host is the five-button row this replaced.
  const practice = $('btnPractice');
  if (practice) practice.style.display = S.isHost ? 'none' : '';
  layoutRaceActions();
}

/**
 * Tell the row how many buttons it has, because `auto-fit` cannot be told.
 *
 * Four buttons in a row that fits three is one button alone on a second line
 * against the left edge, which is the layout this sheet was complained about
 * for. Counting them is exact: three go across, four go two-by-two - the same
 * arrangement the solo finish sheet settled on, and for the same reason.
 */
function layoutRaceActions() {
  const row = document.querySelector('#raceOver .sheet-actions');
  if (!row) return;
  const shown = [...row.children].filter((b) => b.style.display !== 'none');
  row.dataset.n = shown.length;
}

// ---------------------------------------------------------------------------
boot();
