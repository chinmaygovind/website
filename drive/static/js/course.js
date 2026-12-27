// Where you are on the track, and whether that counts.
//
// Two jobs:
//
// `Course` answers geometry questions about the centreline - how far along you
// are (which is what live race positions and the minimap are built from), which
// way the road is pointing (wrong-way warnings, respawn facing), and which
// checkpoint you last passed.
//
// `Run` owns a single timed attempt: gate crossings in order, splits, the
// finish, and the ghost recording that gets submitted with the time. It treats
// crossing a gate as a *plane crossing*, not a volume overlap, so it cannot be
// missed at speed - at 60 u/s a car moves a metre per physics step, and a
// trigger box would be a lottery.

const GHOST_HZ = 15;

// ---------------------------------------------------------------------------
// The evidence a lap is submitted with
// ---------------------------------------------------------------------------
//
// A replay says where the car was. It does not say the physics could have put it
// there - a browser with a raised `ACCEL` produces a replay that passes every
// self-consistency check there is, which is how a 12.288s Twin Loop once took a
// track record. So a run also carries **what the driver was doing**, one byte per
// fixed physics step, and the state of the car every eighth step; the server
// re-drives it through this same `Car.step` and requires it to land where the
// recording says it did. See runcheck.py and verify.py, which own the other end
// of both of these formats.
//
// Every constant below is mirrored from runcheck.py rather than chosen here,
// and `test_verify.py` holds the two together: it reads these quantisation
// values straight out of this file, and it runs this `inputByte` against
// `runcheck.input_byte` for every input a car can be given. A drift in the
// byte would not fail, it would *verify the wrong lap* - the brake and the
// handbrake are one bit apart.

const STEPS_PER_FRAME = 8;          // FIXED_DT is 1/120 and a frame is 1/15
const MAX_INPUT_STEPS = 120 * 60 * 6;
const IN_THROTTLE = 1, IN_BRAKE = 2, IN_HANDBRAKE = 4, IN_RIGHT = 8, IN_LEFT = 16;
// Anchor quantisation: millimetres, and a steer angle far finer than anything
// that could be driven. Rounding here rather than on the server only makes the
// request smaller - the server quantises what it is sent to the same grid.
const A_POS_Q = 1000, A_ROT_Q = 32768, A_VEL_Q = 1000, A_STEER_Q = 100000;

/** The four fields `Car.step` reads, as one byte. `runcheck.input_byte`. */
export function inputByte(inp) {
  let b = 0;
  if (inp.throttle) b |= IN_THROTTLE;
  if (inp.brake) b |= IN_BRAKE;
  if (inp.handbrake) b |= IN_HANDBRAKE;
  if (inp.steer > 0) b |= IN_RIGHT;
  else if (inp.steer < 0) b |= IN_LEFT;
  return b;
}

/** Run-length pairs. A driver holds the throttle for seconds; this is ~50x. */
function packInputs(bytes) {
  const out = [];
  for (const b of bytes) {
    if (out.length && out[out.length - 2] === b && out[out.length - 1] < 0xFFFF) {
      out[out.length - 1]++;
    } else {
      out.push(b, 1);
    }
  }
  return out;
}

// Named rather than `q`, because in the headless test/verifier bundle every
// module shares one scope and a one-letter const is a collision waiting for
// whoever adds one to trackmesh.js.
const quant = (v, n) => Math.round(v * n) / n;

export class Course {
  constructor(built) {
    this.line = built.line;
    this.s = built.s;
    this.total = built.total;
    this.gates = built.gates;
    this.killY = built.killY;
    this.collider = built.collider;
    this.hint = 0;
    // How close to a gate the car has to be, along the gate's own axis, before
    // its crossings are watched at all. Wide enough that even a boosted car
    // spends many physics steps inside it; narrow enough that a different part
    // of the track lying on the same line cannot trip it.
    this.gateNear = 20;
  }

  /** Put the hint back where we know the car is (after a respawn or a teleport). */
  resetHint(idx) { this.hint = Math.max(0, Math.min(this.line.length - 1, idx | 0)); }

  /**
   * Where the car is on the centreline: {idx, s, dist, lateral}.
   *
   * The search is **local and forward-biased**, and only falls back to a global
   * sweep if the local window finds nothing plausible. That matters more than it
   * sounds: a loop passes back over its own entry and a figure-eight crosses
   * itself, so the globally nearest centreline sample can belong to a completely
   * different part of the lap. Snapping to it would make race positions jump,
   * fire the wrong-way warning mid-loop and confuse the live split.
   *
   * `dist` is the true perpendicular distance to the road's centreline, not the
   * distance to the nearest sample - samples are a cell apart, so the naive
   * version reads several metres off even when the car is perfectly centred.
   */
  locate(pos, hint) {
    const line = this.line;
    const n = line.length;
    if (hint == null) hint = this.hint;

    let best = -1, bestD = Infinity;
    const scan = (from, to) => {
      const lo = Math.max(0, from), hi = Math.min(n - 1, to);
      for (let i = lo; i <= hi; i++) {
        const p = line[i].p;
        const d = (p[0] - pos.x) ** 2 + (p[1] - pos.y) ** 2 + (p[2] - pos.z) ** 2;
        if (d < bestD) { bestD = d; best = i; }
      }
    };
    scan(hint - 8, hint + 34);
    // Nothing within 26 units of the window means we really did move somewhere
    // else (respawn, race grid) rather than simply driving on.
    if (best < 0 || bestD > 26 * 26) { bestD = Infinity; best = -1; scan(0, n - 1); }
    if (best < 0) return { idx: 0, s: 0, dist: 0, lateral: 0 };
    this.hint = best;

    // Project onto whichever of the two adjoining segments is closer.
    let s = this.s[best], dist = Math.sqrt(bestD);
    for (const j of [best - 1, best + 1]) {
      if (j < 0 || j >= n) continue;
      const a = line[Math.min(best, j)].p, b = line[Math.max(best, j)].p;
      const sa = this.s[Math.min(best, j)];
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      const len2 = dx * dx + dy * dy + dz * dz;
      if (len2 < 1e-9) continue;
      let t = ((pos.x - a[0]) * dx + (pos.y - a[1]) * dy + (pos.z - a[2]) * dz) / len2;
      t = Math.max(0, Math.min(1, t));
      const cx = a[0] + dx * t, cy = a[1] + dy * t, cz = a[2] + dz * t;
      const d = Math.hypot(pos.x - cx, pos.y - cy, pos.z - cz);
      if (d < dist) { dist = d; s = sa + t * Math.sqrt(len2); }
    }

    // Signed offset across the road, for anything that needs "how far wide am I".
    // In full 3D, not just XZ: inside a corkscrew the road's lateral axis has a
    // large vertical component (at the quarter turn it is vertical), and an
    // XZ-only projection reports nearly zero however far wide the car is.
    const lat = line[best].lat;
    const lp = line[best].p;
    const lateral = (pos.x - lp[0]) * lat[0] + (pos.y - lp[1]) * lat[1] +
                    (pos.z - lp[2]) * lat[2];

    return { idx: best, s: Math.max(0, Math.min(this.total, s)), dist, lateral };
  }

  /** Index of the centreline sample at (or just before) distance `s`. */
  indexAtS(s) {
    const arr = this.s;
    let lo = 0, hi = arr.length - 1;
    if (s <= 0) return 0;
    if (s >= arr[hi]) return hi;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (arr[mid] <= s) lo = mid; else hi = mid;
    }
    return lo;
  }

  /** Point on the centreline at distance `s` along it. */
  pointAtS(s) {
    const i = this.indexAtS(s);
    const j = Math.min(this.line.length - 1, i + 1);
    const a = this.line[i].p, b = this.line[j].p;
    const seg = this.s[j] - this.s[i];
    const u = seg > 1e-6 ? Math.max(0, Math.min(1, (s - this.s[i]) / seg)) : 0;
    return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
  }

  /** Unit tangent of the road at centreline index i. */
  tangent(i) {
    const line = this.line;
    const a = line[Math.max(0, i - 1)].p, b = line[Math.min(line.length - 1, i + 1)].p;
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    return [dx / len, dy / len, dz / len];
  }

  startGate() { return this.gates.find(g => g.kind === 'start') || null; }
  checkpoints() { return this.gates.filter(g => g.kind === 'cp'); }
  finishGate() { return this.gates.find(g => g.kind === 'finish') || null; }
}

// See `LAP_WRAP` in `racecheck.py`, which is the same number doing the same job
// on the server's own projection. Both have to agree, or the standings the
// server sorts and the gap this car measures are about different laps.
const LAP_WRAP = 0.75;
const GATE_SIDE_PAD = 2.5;
const RESPAWN_BIT = 4;      // `FLAG.RESPAWN` in physics.js

export class Run {
  /**
   * @param course Course
   * @param track  the raw track dict (for slug/checkpoint count/medals)
   */
  constructor(course, track) {
    this.course = course;
    this.track = track;
    this.cps = course.checkpoints();
    this.finish = course.finishGate();
    // How high above a gate still counts as going through it - see _withinGate.
    // Per track, because how much room there is over a checkpoint is a fact
    // about the track. The fallback is the old flat roof, which is safe on any
    // geometry.
    this.gateCeil = (track && track.gate_ceil) || 5.0;
    // `tracks.WIDE_GATES`: the margin past a walled kerb is kept on these.
    this.wideGates = !!(track && track.wide_gates);
    // A ring's finish gate *is* its start gate, so the line is the first thing
    // you cross rather than the last - see `finish_at_start` in tracks.py.
    this.closed = !!(track && track.closed);
    // How many times round the line has to be crossed before the run is done.
    // One for everything except a room race on a closed circuit, where the host
    // sets it - so it is the caller's to write and `reset` deliberately leaves
    // it alone: a run is restarted a dozen times a session and the race it is
    // part of is still the same length.
    this.laps = 1;
    // Where each gate sits along the ribbon, so progress can be held at the
    // next gate the car still owes - see `capS`.
    const sOf = (g) => {
      let best = 0, bestD = Infinity;
      course.line.forEach((pt, i) => {
        const d = (pt.p[0] - g.p[0]) ** 2 + (pt.p[1] - g.p[1]) ** 2 + (pt.p[2] - g.p[2]) ** 2;
        if (d < bestD) { bestD = d; best = i; }
      });
      return course.s[best];
    };
    this._cpS = this.cps.map(sOf);
    this._finS = this.finish ? sOf(this.finish) + (this.closed ? course.total : 0)
                             : course.total;
    this.reset();
  }

  reset() {
    this.state = 'ready';        // ready -> running -> done
    this.startedAt = 0;          // ms on the caller's clock
    this.time = 0;               // ms
    this.splits = [];
    this.nextCp = 0;
    this.missed = false;
    this.distance = 0;
    this.ghost = [];
    this._ghostN = 0;
    this._prevPose = null;
    this.inputs = [];            // one byte per physics step - see noteStep
    this._stepPos = [];
    this.anchors = [];           // the car itself, every STEPS_PER_FRAME steps
    this._sides = new Map();     // gate -> which side of its plane we were on
    this._lastPos = null;
    // The last input byte seen by `update`, for the ninth value of a ghost
    // frame. Zero is a car nobody is touching, which is what the line is.
    this._lastInput = 0;
    this.respawnGate = this.course.startGate();
    this.wrongWay = false;
    this.bestS = 0;
    // Which lap is being driven (0-based), and the *separate* lap count the
    // cumulative distance is built from. They are not the same question and
    // must not share a counter: `lap` is scored - it only moves when the line
    // is crossed with every checkpoint behind you - while `sLap` is geometry,
    // detected from the ribbon position wrapping, so a car that crosses the
    // line and rolls back over it does not gain a lap's worth of progress.
    this.lap = 0;
    this.sLap = 0;
    this._lastS = null;
    // Steps that happened before the recording arrays were last cleared. Zero
    // for every ordinary run; see `stepIndex` and `restore`.
    this.stepBase = 0;
    // Restored from a practice save state, so the lap is not a lap: no board,
    // no medal, no PB, no ghost. See `restore`.
    this.tainted = false;
    // How much of this run has already been sent to `/api/activity`, as a
    // position on the run clock rather than a total - see `reportedSoFar`.
    this.reportedMs = 0;
    this.reportedM = 0;
    this.course.resetHint(0);
  }

  /** Begin timing. In a race the caller passes the shared green-light time. */
  start(nowMs) {
    if (this.state === 'running') return;
    this.state = 'running';
    this.startedAt = nowMs;
    // Whether this run's time and distance have been added to the driver's totals
    // yet - see `reportActivity` in game.js. Cleared here because this is the one
    // place a new run begins, and a new run has not been counted. It is the thing
    // that stops a finished lap being counted twice: once by `/api/run` and again
    // by whatever ends the run afterwards.
    this.counted = false;
    this.time = 0;
    this.splits = [];
    this.nextCp = 0;
    this.lap = 0;
    this.sLap = 0;
    this._lastS = null;
    this.missed = false;
    this.distance = 0;
    this.ghost = [];
    this._ghostN = 0;
    this._prevPose = null;
    this.inputs = [];
    this.anchors = [];
    this._stepPos = [];
    this._sides.clear();
    // A new run from the line is a clean one, whatever the last one was, which
    // is what makes "press Shift+R and drive it properly" always give you a lap
    // that counts - without it a session would have to be reloaded to set a
    // time again.
    //
    // `reset` clears these too, and it is actually the one that fires: a
    // restored run is already `running`, so `start` returns at its first line
    // and the path back to a clean lap is `resetToStart` and then setting off.
    // Both do it, because a flag whose meaning is "this run is not a lap" must
    // not depend on which of the two ways a run began.
    this.stepBase = 0;
    this.tainted = false;
    this.reportedMs = 0;
    this.reportedM = 0;
  }

  /**
   * One physics step happened: what was asked of the car, and - every eighth
   * step - the car itself.
   *
   * Called from inside the fixed-step loop, **before** the step it is
   * describing, which is what makes the recording exact rather than
   * approximate: anchor *i* is the state at step *i * 8* and inputs *8i..8i+7*
   * are the ones that carry it to anchor *i + 1*. There is no interpolation
   * anywhere in that sentence, and a server that re-drives those eight steps
   * has to land on the next anchor to within the quantisation of these numbers.
   *
   * `nowMs` is the frame's clock, so the recorded `t` is up to one render frame
   * later than the step really was. That is deliberate slack in the harmless
   * direction: `t` exists to say which part of the *replay* an anchor belongs
   * to, and the replay is sampled on the same clock.
   */
  noteStep(car, input, nowMs) {
    if (this.state !== 'running') return;
    this._stepPos.push([car.pos.x, car.pos.y, car.pos.z]);
    if (this.inputs.length >= MAX_INPUT_STEPS) return;
    if (this.inputs.length % STEPS_PER_FRAME === 0) {
      this.anchors.push([
        Math.round(Math.max(0, nowMs - this.startedAt)),
        quant(car.pos.x, A_POS_Q), quant(car.pos.y, A_POS_Q), quant(car.pos.z, A_POS_Q),
        quant(car.quat.x, A_ROT_Q), quant(car.quat.y, A_ROT_Q),
        quant(car.quat.z, A_ROT_Q), quant(car.quat.w, A_ROT_Q),
        quant(car.vel.x, A_VEL_Q), quant(car.vel.y, A_VEL_Q), quant(car.vel.z, A_VEL_Q),
        quant(car.steer, A_STEER_Q),
      ]);
    }
    this.inputs.push(inputByte(input));
  }

  /**
   * The index the step about to run will have in the recorded input stream, or
   * null while nothing is being recorded.
   *
   * This is the number the anti-cheat calls `i * STEPS_PER_FRAME + k`, and it is
   * what poses every mover on the track - see `Movers` in trackmesh.js. It is
   * published here rather than counted separately by the game loop precisely so
   * that there is one definition of it: `inputs.length` before the push *is* the
   * index of the step whose input is about to be pushed.
   *
   * `stepBase` is what keeps that true across a practice restore. Dino Park's
   * herd is posed off this number, so a restore that put the clock back to 0:41
   * and left the step count where it was would meet the hadrosaurs somewhere
   * else - the section you are drilling would not be the section you saved. So
   * `restore` clears the recording arrays and carries the count in `stepBase`
   * instead, which costs nothing and does not fabricate input bytes to pad with.
   */
  stepIndex() {
    if (this.state !== 'running') return null;
    if (this.inputs.length >= MAX_INPUT_STEPS) return null;
    return this.stepBase + this.inputs.length;
  }

  /** The evidence, as `/api/run` sends it, or null if there is none. */
  verifyPayload() {
    // A restored run has no evidence to give: the input stream starts wherever
    // the save state was, so re-driving it from the line lands nowhere near the
    // anchors. Nothing should be asking - a tainted run never reaches
    // `/api/run` - but the refusal belongs next to the format rather than only
    // at the call site, because a half-lap of inputs claiming to be a whole one
    // is the shape of an attack rather than of a mistake.
    if (this.tainted) return null;
    if (!this.inputs.length || !this.anchors.length) return null;
    return { i: packInputs(this.inputs), a: this.anchors };
  }

  /**
   * The driving done since the last time anything was banked, and marking it
   * banked. Milliseconds and metres.
   *
   * `/api/activity` is additive on the server, so what it wants is a delta and
   * not a total. For an ordinary run that distinction is invisible - one report,
   * from zero - but practice reports the same run over and over, and a restore
   * *rewinds* the clock and the odometer. Reporting the total each time would
   * credit everything before the save point again on every press of R; keeping a
   * mark on the run clock instead means the sum across any number of restores is
   * exactly the driving that happened. `restore` moves the mark back with the
   * clock, which is what makes that come out right.
   */
  claimReport(minMs) {
    const ms = Math.round(this.time - this.reportedMs);
    // Below the floor nothing is claimed **and the mark does not move**, so the
    // driving accumulates into the next report instead of being dropped. That
    // matters here in a way it never did for a single report per run: drilling
    // a corner in four-second bites would otherwise throw away every metre of
    // it, four seconds at a time.
    if (ms < (minMs || 0)) return null;
    const m = this.distance - this.reportedM;
    this.reportedMs = this.time;
    this.reportedM = this.distance;
    return { ms, m: Math.max(0, m) };
  }

  /**
   * Everything a practice save state has to put back. See `Car.snapshot`, which
   * is the other half and carries the harder part.
   *
   * Gates are stored as indices into `course.gates` rather than as the objects
   * themselves, because a state outlives the world it was taken in: it goes to
   * the database, comes back on another machine, and is applied to a `Course`
   * rebuilt from scratch whose gate objects are different objects. The ribbon
   * fingerprint stored beside it is what says those indices still mean the same
   * corners - see `/api/saves`.
   */
  snapshot() {
    const gi = (g) => (g ? this.course.gates.indexOf(g) : -1);
    return {
      time: this.time, splits: this.splits.slice(), nextCp: this.nextCp,
      missed: this.missed, distance: this.distance, wrongWay: this.wrongWay,
      bestS: this.bestS, hint: this.course.hint,
      lap: this.lap, sLap: this.sLap, lastS: this._lastS,
      respawnGate: gi(this.respawnGate),
      lastPos: this._lastPos ? this._lastPos.slice() : null,
      sides: [...this._sides].map(([g, side]) => [gi(g), side]),
      stepIndex: this.stepBase + this.inputs.length,
    };
  }

  /**
   * Put the run back to a save state, and mark it as no longer a lap.
   *
   * `nowMs` rebases the clock so it resumes reading what it read when the state
   * was taken, rather than jumping to zero or carrying on from where practice
   * had got to.
   */
  restore(s, nowMs) {
    const gates = this.course.gates;
    this.state = 'running';
    this.startedAt = nowMs - s.time;
    this.time = s.time;
    this.splits = s.splits.slice();
    this.nextCp = s.nextCp;
    this.missed = s.missed;
    this.distance = s.distance;
    this.wrongWay = s.wrongWay;
    this.bestS = s.bestS;
    this.lap = s.lap | 0;
    this.sLap = s.sLap | 0;
    this._lastS = s.lastS == null ? null : s.lastS;
    this.course.resetHint(s.hint | 0);
    this.respawnGate = s.respawnGate >= 0 ? gates[s.respawnGate] : null;
    this._lastPos = s.lastPos ? s.lastPos.slice() : null;
    this._sides = new Map();
    for (const [i, side] of s.sides || []) {
      if (gates[i]) this._sides.set(gates[i], side);
    }
    // The recording starts again from here and the step count carries on in
    // `stepBase`, so the movers keep their place - see `stepIndex`.
    this.stepBase = s.stepIndex | 0;
    this.inputs = [];
    this.anchors = [];
    // The ghost frames are dropped rather than truncated. They are only ever
    // read as a whole lap - submitted with a time, or replayed against - and a
    // tainted run is never either, so keeping a discontinuous half of one would
    // only be something to get wrong later.
    this.ghost = [];
    this._ghostN = 0;
    this._prevPose = null;
    // Everything up to the save point has already been banked by whoever called
    // this; the mark moves back with the clock so the next report is the driving
    // done *from here*. See `claimReport`.
    this.reportedMs = s.time;
    this.reportedM = s.distance;
    this.counted = false;
    this.tainted = true;
  }

  /**
   * Record ghost frame `i` as the pose at exactly `i / GHOST_HZ` seconds.
   *
   * This used to be a dt accumulator - add the frame time, push a sample every
   * time a sixteenth of a second had gone by - which quietly recorded frame 0
   * one whole interval *after* the start, because the accumulator has to fill
   * before it fires. Playback reads frame `t * GHOST_HZ` at run time `t`, so
   * every ghost ran 1/15s ahead of the lap it was recording: a car and a half
   * up the road at racing speed, from the line to the flag. That is the "the
   * ghost starts ahead of me" bug, and it applied to every ghost ever saved.
   *
   * Interpolating to the sample time rather than pushing the pose we happen to
   * be holding also takes the frame rate out of it, so a ghost recorded at
   * 30fps lines up with the same lap replayed at 144.
   */
  _recordGhost(pos, quat, flags, input) {
    const t = this.time / 1000;
    // The eighth value is what the driver was doing - braking, sliding, off the
    // track - so a replay can light its own lamps. It is the one value here
    // that must not be interpolated: half a brake is not a state.
    //
    // The ninth is what the driver was *pressing*, which is a different fact and
    // not derivable from the eighth: `FLAG.DRIFT` says the car is sliding, not
    // that the handbrake is down, and nothing in the flag byte knows about
    // steering or the throttle at all. It is `inputByte` - the same five bits
    // the verifier's input stream is written in, so there is one definition of
    // what a driver's hands are and `test_verify.py` already holds it against
    // `runcheck.input_byte`.
    const cur = [pos.x, pos.y, pos.z, quat.x, quat.y, quat.z, quat.w, flags | 0,
                 input | 0];
    while (this._ghostN / GHOST_HZ <= t) {
      const want = this._ghostN / GHOST_HZ;
      const prev = this._prevPose;
      if (!prev || want >= t || t <= prev.t) {
        this.ghost.push(cur.slice());
      } else {
        const p = prev.f;
        // A respawn is a jump, so nothing is blended across it: a pose halfway
        // between the fall and the gate is a place the car never was, and
        // `runcheck` refused the lap for it.
        const back = (p[7] & RESPAWN_BIT) && !(cur[7] & RESPAWN_BIT);
        const u = back ? 0 : Math.max(0, Math.min(1, (want - prev.t) / (t - prev.t)));
        // Quaternions are lerped, not slerped: 1/15s of yaw is a few degrees,
        // and playback normalises anyway. The sign fix matters more than the
        // arc does - without it a quaternion that flipped sign between samples
        // interpolates the long way round and the ghost snaps.
        const dot = p[3] * cur[3] + p[4] * cur[4] + p[5] * cur[5] + p[6] * cur[6];
        const sgn = dot < 0 ? -1 : 1;
        this.ghost.push([
          p[0] + (cur[0] - p[0]) * u, p[1] + (cur[1] - p[1]) * u, p[2] + (cur[2] - p[2]) * u,
          p[3] + (cur[3] * sgn - p[3]) * u, p[4] + (cur[4] * sgn - p[4]) * u,
          p[5] + (cur[5] * sgn - p[5]) * u, p[6] + (cur[6] * sgn - p[6]) * u,
          // Whichever end of the interval this sample is nearer to. A flag byte
          // has no midpoint, so it is picked rather than blended, and neither
          // has an input byte: half a key is not a key.
          u < 0.5 ? (p[7] | 0) : cur[7],
          u < 0.5 ? (p[8] | 0) : cur[8],
        ]);
      }
      this._ghostN++;
    }
    this._prevPose = { t, f: cur };
  }

  _finishTime(gate, car, nowMs, stepper) {
    const wall = nowMs - this.startedAt;
    const P = this._stepPos;
    if (!stepper || !P.length) return Math.round(wall);
    const step = stepper.T.FIXED_DT * 1000;
    const pts = P.concat([[car.pos.x, car.pos.y, car.pos.z]]);
    const side = (p) => (p[0] - gate.p[0]) * gate.f[0] + (p[1] - gate.p[1]) * gate.f[1] +
                        (p[2] - gate.p[2]) * gate.f[2];
    let seg = -1, u = 1;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = side(pts[i]), b = side(pts[i + 1]);
      if (a < 0 && b >= 0) { seg = i; u = -a / (b - a); }
    }
    if (seg < 0) return Math.round(wall);
    const after = pts.length - 2 - seg;
    const t = wall - stepper.acc * 1000 - (after + 1 - u) * step;
    return (t > 0 && t <= wall) ? Math.round(t) : Math.round(wall);
  }

  _trimGhost() {
    const want = Math.floor(this.time / 1000 * GHOST_HZ) + 1;
    if (this.ghost.length > want) this.ghost.length = want;
    while (this.ghost.length && this.ghost.length < want) {
      this.ghost.push(this.ghost[this.ghost.length - 1].slice());
    }
    this._ghostN = this.ghost.length;
  }

  _side(gate, pos) {
    return (pos.x - gate.p[0]) * gate.f[0] + (pos.y - gate.p[1]) * gate.f[1] +
           (pos.z - gate.p[2]) * gate.f[2];
  }

  /**
   * Is the car actually passing *through* the gate, rather than merely crossing
   * the infinite plane it sits in?
   *
   * The roof of the window is the interesting number, and it is the track's
   * (`gate_ceil`, derived in tracks.py) rather than a constant. Too low and a
   * car that is simply in the air over the gate - off a jump, over a crest,
   * out of a tow - flies through the checkpoint without being credited, which
   * loses a lap that was actually driven. Too high and a car on a bridge
   * triggers the gate on the road underneath it, which is what the flat
   * five-unit roof was there to prevent. So each track is allowed exactly as
   * much room as it has clear above itself: everything with no crossing at all
   * gets the lot.
   */
  _withinGate(gate, pos) {
    const lx = (pos.x - gate.p[0]) * gate.r[0] + (pos.z - gate.p[2]) * gate.r[2];
    const dy = pos.y - gate.p[1];
    // Laterally generous by a bit more than a car's width past the kerb, so
    // running two wheels onto the grass through a gate still counts - but not
    // past a wall, where the margin is on the far side of it and a car outside
    // the wall took the checkpoint. `runcheck._pads`.
    const left = this.wideGates || !gate.wl ? GATE_SIDE_PAD : 0;
    const right = this.wideGates || !gate.wr ? GATE_SIDE_PAD : 0;
    return lx >= -gate.hw - left && lx <= gate.hw + right && dy > -2.5 && dy < this.gateCeil;
  }

  /**
   * Advance the run. Returns a list of event strings for sound/HUD:
   * 'cp', 'finish', 'missed'.
   */
  update(car, nowMs, input, stepper) {
    const events = [];
    const pos = car.pos;
    // What the driver was pressing this frame, for the ninth value of a ghost
    // frame. Optional, and remembered rather than required: `noteStep` sees the
    // same input eight times a frame and is the one place it is definitely the
    // input the physics used, so a caller that does not pass one - the headless
    // driver, a test stepping a stub car - simply keeps the last byte instead of
    // fabricating a zero, which would read as a driver who let go.
    if (input) this._lastInput = inputByte(input);

    const loc = this.course.locate(pos);
    this.s = loc.s;
    // `bestS` is the distance covered over the whole run, so on a multi-lap
    // race it keeps climbing past the length of the ribbon - it is what the
    // standings are ordered by and what the catch-up boost measures a gap
    // with, and both of those have to put a car on lap three ahead of one on
    // lap two.
    //
    // **The wrap is nearly a whole lap, not half of one**, which is the same
    // number and the same reason as `LAP_WRAP` in `racecheck.py` - keep the
    // two together. Half a lap looks right and is wrong on Suzuka, whose
    // crossover puts two pieces of road twelve units apart in space and 1727
    // apart on a 3422-unit lap: a global re-locate between those two branches
    // is not a lap, and crediting it as one hands the car the lead. Signed, so
    // driving back over the line undoes it.
    const total = this.course.total;
    if (this._lastS != null && total) {
      const step = loc.s - this._lastS;
      if (step < -total * LAP_WRAP) this.sLap++;
      else if (step > total * LAP_WRAP) this.sLap--;
    } else if (this.closed && this.lap === 0 && this.nextCp === 0 && loc.s > total / 2) {
      // A grid slot far enough back to miss the local window reads as nearly a
      // whole lap done. It is behind the line, not a lap ahead.
      this.sLap = -1;
    }
    this._lastS = loc.s;
    // **Never past the next gate this car still owes.** Distance alone was
    // trusted, and it is wrong in two ways the replays show: a re-locate onto
    // the other branch of Suzuka's crossover handed cars 2000 units, and a car
    // that crossed the line with a checkpoint missed went on climbing as if the
    // lap had counted - first on the board while really eighth.
    const covered = Math.min(loc.s + this.sLap * total, this.capS());
    if (covered > this.bestS) this.bestS = covered;

    // wrong way: are we pointing against the road?
    const t = this.course.tangent(loc.idx);
    const dot = car.fwd.x * t[0] + car.fwd.y * t[1] + car.fwd.z * t[2];
    this.wrongWay = this.state === 'running' && car.speed > 6 && dot < -0.4;

    if (this.state === 'running') {
      this.time = nowMs - this.startedAt;
      if (this._lastPos) {
        this.distance += Math.hypot(pos.x - this._lastPos[0], pos.y - this._lastPos[1],
                                    pos.z - this._lastPos[2]);
      }
      // Record the ghost at a fixed rate regardless of frame rate.
      this._recordGhost(pos, car.quat, car.flags(), this._lastInput);

      // Gate crossings.
      //
      // The side of a gate is only tracked while the car is actually in that
      // gate's mouth and within a couple of cells of it. Tracking it everywhere
      // is subtly broken: a gate's plane is infinite, so a car crossing it
      // somewhere else on the track flips the remembered side to "past it", and
      // the real pass later produces no sign change and never counts. That is
      // exactly how two of three checkpoints silently went missing.
      const NEAR = this.course.gateNear;
      const check = (gate, onCross) => {
        const side = this._side(gate, pos);
        if (Math.abs(side) > NEAR || !this._withinGate(gate, pos)) {
          this._sides.delete(gate);
          return;
        }
        const prev = this._sides.get(gate);
        this._sides.set(gate, side);
        if (prev !== undefined && prev < 0 && side >= 0) onCross();
      };

      // Crossing the checkpoint you are due counts. Crossing any other one is
      // simply ignored - a track that runs back past its own gates, or a car
      // that clips a later gate's plane while cutting a corner, must not be able
      // to spoil a run that is otherwise legitimate. Validity is only ever "did
      // you cross all of them before the finish", checked at the finish.
      for (let i = 0; i < this.cps.length; i++) {
        const gate = this.cps[i];
        check(gate, () => {
          if (i !== this.nextCp) return;
          this.nextCp++;
          this.splits.push(Math.round(this.time));
          this.respawnGate = gate;
          this.missed = false;      // went back and got it: run is live again
          events.push('cp');
        });
      }
      if (this.finish) {
        check(this.finish, () => {
          if (this.nextCp >= this.cps.length) {
            if (this.lap + 1 < this.laps) {
              // Another lap to go. The checkpoints all have to be taken again,
              // so the counter goes back to zero and the remembered sides go
              // with it - a gate whose side was last recorded a lap ago would
              // produce no sign change on the way past it this time, which is
              // exactly how a checkpoint goes silently missing.
              this.lap++;
              this.nextCp = 0;
                        this._sides.clear();
              this.respawnGate = this.finish;
              events.push('lap');
            } else {
              this.state = 'done';
              this.time = this._finishTime(this.finish, car, nowMs, stepper);
              this._trimGhost();
              events.push('finish');
            }
          } else if (this.closed && this.nextCp === 0) {
            // Leaving the grid, not skipping anything. On a ring the finish
            // gate is the start gate, so the first thing every lap does is
            // cross the line - and with no checkpoint behind you yet there is
            // nothing you could have missed. The finish itself is already safe
            // (the branch above needs every checkpoint), but the *warning* was
            // not, so Spa opened every attempt by telling you off.
            // Deliberately `=== 0` rather than "closed": come back round to the
            // line having actually skipped one and you still hear about it.
          } else {
            // Not a failed run - just go back and get the ones you skipped.
            this.missed = true;
            events.push('missed');
          }
        });
      }
    }

    this._lastPos = [pos.x, pos.y, pos.z];
    this._stepPos = [];

    // Keep the car's respawn target up to date (last checkpoint reached).
    if (this.respawnGate) {
      const g = this.respawnGate;
      car.setRespawn([g.p[0], g.p[1] + 0.4, g.p[2]], g.f);
    }
    return events;
  }

  /**
   * The gate just taken, counted over the whole run rather than the lap.
   *
   * A split is reported to the room by this number and looked up by it again to
   * find what the leader did there, so on a multi-lap race it has to tell lap
   * two's first checkpoint from lap one's - otherwise the second one is dropped
   * by the server (`on_split` keeps the first time for a given index) and every
   * delta after the first lap is measured against the wrong gate.
   *
   * **The stride is one more than the number of checkpoints**, because the
   * start-finish line is reported as a gate too (`nextCp === 0`, the moment a
   * lap is completed). At a stride of `cps.length` the line crossing that opens
   * lap two and the last checkpoint of lap one are the same number, and the
   * room's own record of where a car got to - which is what a reload is
   * rebuilt from, see `_lap_progress` - cannot tell those two apart. One spare
   * slot per lap, and every gate on the track has its own index for ever.
   */
  cpIndex() {
    return this.lap * (this.cps.length + 1) + this.nextCp;
  }

  /**
   * Put the lap counter back where the room says this car had got to.
   *
   * For a browser that reloaded mid-race. `start` clears both of these - it is
   * the one place a run begins and a new run has taken no gates - so this is
   * applied *after* it rather than instead of it, from the one place that
   * starts a race run. `sLap` goes with them: it is the lap the *distance* is
   * on, and leaving it at zero would report a car most of a lap back and hand
   * it the catch-up boost for a gap it does not have.
   */
  resumeAt(lap, nextCp) {
    this.lap = Math.max(0, lap | 0);
    this.nextCp = Math.max(0, Math.min(this.cps.length, nextCp | 0));
    this.sLap = this.lap;
    this.respawnGate = this.nextCp > 0 ? this.cps[this.nextCp - 1]
                                       : this.course.startGate();
  }

  /** The race distance of the next gate still owed: the cap on `bestS`. */
  capS() {
    const base = this.lap * this.course.total;
    return base + (this.nextCp < this.cps.length ? this._cpS[this.nextCp] : this._finS);
  }

  progress01() {
    return this.course.total ? Math.min(1, this.bestS / this.course.total) : 0;
  }
}

export const GHOST_RATE = GHOST_HZ;

/** Plays back a recorded run as a ghost car, interpolating between samples. */
export class Ghost {
  constructor(frames, hz) {
    this.frames = frames || [];
    this.hz = hz || GHOST_HZ;
    this.t = 0;
  }
  get duration() { return this.frames.length / this.hz; }
  /**
   * Sample at time t seconds. Returns null past the end.
   *
   * The pose is interpolated; the flag and input bytes on the end (see
   * Run._recordGhost) are taken from the frame we are in, because they are
   * states rather than quantities. Laps recorded before either existed are
   * seven or eight wide and simply have none - the replay reads a missing input
   * byte as "this lap did not record one" and falls back to inferring the
   * driver's hands from the motion, which is a different thing from a driver
   * holding nothing.
   */
  at(t) {
    if (!this.frames.length) return null;
    const f = t * this.hz;
    const i = Math.floor(f);
    if (i < 0) return this.frames[0];
    if (i >= this.frames.length - 1) return this.frames[this.frames.length - 1];
    const a = this.frames[i], b = this.frames[i + 1], u = f - i;
    // Position on a Catmull-Rom curve through the neighbours, not a straight
    // line between two: at 15Hz a straight line is a corner every 66ms, and
    // the car's speed stepped at each one.
    const z = this.frames[Math.max(0, i - 1)], c = this.frames[Math.min(this.frames.length - 1, i + 2)];
    const u2 = u * u, u3 = u2 * u;
    // Not across a respawn, where the curve would swing wide of both ends.
    const far = (x, y) => (x[0] - y[0]) ** 2 + (x[1] - y[1]) ** 2 + (x[2] - y[2]) ** 2 > 900;
    const jump = far(z, a) || far(a, b) || far(b, c);
    const cr = jump ? (k) => a[k] + (b[k] - a[k]) * u : (k) => 0.5 * (2 * a[k] + (b[k] - z[k]) * u
      + (2 * z[k] - 5 * a[k] + 4 * b[k] - c[k]) * u2 + (3 * a[k] - z[k] - 3 * b[k] + c[k]) * u3);
    const out = [cr(0), cr(1), cr(2),
                 a[3] + (b[3] - a[3]) * u, a[4] + (b[4] - a[4]) * u,
                 a[5] + (b[5] - a[5]) * u, a[6] + (b[6] - a[6]) * u];
    if (a.length > 7) out.push(a[7]);
    if (a.length > 8) out.push(a[8]);
    return out;
  }
}
