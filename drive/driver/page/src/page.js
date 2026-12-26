// The game view: the game's own track, car, physics, clock and renderer, with a small
// loop around them. Nothing here sends anything anywhere; the only requests are for
// files that sit beside this page.
import * as THREE from './game/vendor/three.module.js';
import { buildTrack } from './game/trackmesh.js';
import { Car, Stepper, FLAG } from './game/physics.js';
import { Course, Run, Ghost } from './game/course.js';
import { Renderer, CarView } from './game/render.js';
import { fmt, diff, records, status, extras, mark } from './tables.js';

const $ = (id) => document.getElementById(id);
const V = (a) => new THREE.Vector3(...a);
const COLOR = { claude: '#ff7a2f', record: '#3d8bfd', you: '#ffd23d' };
const LABEL = { claude: '#ffb27f', record: '#a9ccff', you: '#ffe47a' };
const stage = $('stage'), scrub = $('scrub');
const getJSON = (u) => fetch(u).then(r => { if (!r.ok) throw new Error(u + ' ' + r.status); return r.json(); });
const store = {
  get(k) { try { return localStorage.getItem('cvr.' + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('cvr.' + k, v); } catch { /* private window */ } },
};

let T, KEYS, INDEX;
let R = null;                       // the game's Renderer
let W = null;                       // the loaded track, see load()
let mode = 'watch', cam = 'record', rate = 1, playing = true, t = 0;
let seen = true, token = 0, toastTimer = 0, topH = 90;
const keys = new Set(), touch = new Set();

// ---------------------------------------------------------------------------
// A recorded lap
// ---------------------------------------------------------------------------

/** The saved record has positions only: face it along its path, up off the road. */
function orient(rec, built) {
  const course = new Course(built), P = rec.p, n = P.length, out = [];
  const up = V(built.line[0].n), f = new THREE.Vector3(0, 0, -1), side = new THREE.Vector3();
  const m = new THREE.Matrix4(), q = new THREE.Quaternion();
  for (let i = 0; i < n; i++) {
    let a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    while (b < n - 1 && V(P[b]).distanceTo(V(P[a])) < 0.5) b++;
    const d = V(P[b]).sub(V(P[a]));
    if (d.length() > 0.3) f.copy(d.normalize());
    const at = course.locate(V(P[i]));
    const air = rec.air && rec.air[i];
    if (!air && at.dist < 16) up.lerp(V(built.line[at.idx].n), 0.6).normalize();
    side.crossVectors(f, up).normalize();
    const u = new THREE.Vector3().crossVectors(side, f);
    q.setFromRotationMatrix(m.makeBasis(side, u, f.clone().negate()));
    out.push([...P[i], q.x, q.y, q.z, q.w, air ? FLAG.AIR : 0]);
  }
  return out;
}

/** A lap that can be posed at any time, and asked when it reached any point. */
class Lap {
  constructor(who, frames, hz, ms, built, track) {
    this.who = who; this.ms = ms; this.ghost = new Ghost(frames, hz);
    this.pos = new THREE.Vector3(); this.quat = new THREE.Quaternion(); this.vel = new THREE.Vector3();
    this.fwd = new THREE.Vector3(); this.up = new THREE.Vector3();
    this.speed = 0; this.grounded = true; this.flags = 0; this.spin = 0;
    // The game's own Run decides where the checkpoints are, for the record too.
    const run = new Run(new Course(built), track), me = this;
    const car = { pos: this.pos, quat: this.quat, fwd: this.fwd, speed: 0, flags: () => me.flags, setRespawn() {} };
    this.prog = [];
    const step = 1000 / 60;
    run.start(0);
    for (let k = 0; k * step <= ms + 200; k++) {
      this.pose(k * step / 1000);
      if (run.state === 'running') { run.update(car, k * step); this.seenMs = run.time; }
      this.prog.push(run.bestS);
    }
    this.splits = run.splits; this.finished = run.state === 'done';
    this.pose(0);
  }
  pose(sec) {
    const g = this.ghost, f = g.at(sec), a = g.at(Math.max(0, sec - 0.03)), b = g.at(sec + 0.03);
    this.pos.set(f[0], f[1], f[2]);
    this.quat.set(f[3], f[4], f[5], f[6]).normalize();
    this.vel.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).divideScalar(sec < 0.03 ? sec + 0.03 : 0.06);
    this.fwd.set(0, 0, -1).applyQuaternion(this.quat);
    this.up.set(0, 1, 0).applyQuaternion(this.quat);
    this.speed = this.vel.length();
    this.flags = f[7] | 0;
    this.grounded = !(this.flags & FLAG.AIR);
  }
  at(ms) { return this.prog[Math.max(0, Math.min(this.prog.length - 1, Math.round(ms * 0.06)))]; }
  /** Lap time (ms) at which this lap had covered `s`. */
  when(s) {
    const p = this.prog;
    let lo = 0, hi = p.length - 1;
    if (s <= p[0]) return 0;
    if (s >= p[hi]) return this.ms;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (p[mid] < s) lo = mid; else hi = mid; }
    return Math.min(this.ms, (lo + (s - p[lo]) / ((p[hi] - p[lo]) || 1)) * 1000 / 60);
  }
}

/** With no lap at all to show, the camera flies the road. */
class Flyby {
  constructor(built) {
    this.b = built; this.c = new Course(built); this.speed = 26; this.grounded = true;
    this.pos = new THREE.Vector3(); this.fwd = new THREE.Vector3(); this.up = new THREE.Vector3();
    this.vel = new THREE.Vector3(); this.ms = built.total / 26 * 1000;
  }
  pose(sec) {
    const s = Math.min(this.b.total, sec * 26), i = this.c.indexAtS(s);
    this.pos.set(...this.c.pointAtS(s)); this.pos.y += 1;
    this.fwd.set(...this.c.tangent(i)); this.up.set(...this.b.line[i].n);
  }
}

// ---------------------------------------------------------------------------
// Loading a track
// ---------------------------------------------------------------------------

const scripts = {};
const scenery = (slug) => scripts[slug] || (scripts[slug] = new Promise((res, rej) => {
  const s = document.createElement('script');
  s.src = `data/${slug}.scenery.js`; s.onload = res; s.onerror = () => { delete scripts[slug]; rej(new Error('scenery')); };
  document.head.append(s);
}));
const paint = () => new Promise(r => setTimeout(r, 40));

let CLAUDE;

async function load(slug, drive) {
  const my = ++token, row = INDEX.tracks.find(x => x.slug === slug);
  $('load').textContent = 'Building ' + row.name;
  $('load').hidden = false;
  $('track').value = slug;
  mark(slug);
  try { history.replaceState(null, '', '#' + slug); } catch { /* sandboxed */ }
  try {
    const [d, all] = await Promise.all([getJSON(`data/${slug}.json`),
      (CLAUDE ||= getJSON('data/laps.json')), row.scenery ? scenery(slug) : 0]);
    d.claude = all[slug];
    await paint();
    if (my !== token) return;
    if (!R) R = new Renderer($('gl'), matchMedia('(pointer:coarse)').matches ? 'medium' : 'high');
    if (W) for (const v of Object.values(W.views)) v.dispose();
    const built = buildTrack(d.track, T);
    R.setTrack(built);
    const laps = {};
    if (d.claude) laps.claude = new Lap('claude', d.claude.ghost, d.claude.hz, d.claude.ms, built, d.track);
    if (d.record) laps.record = new Lap('record', orient(d.record, built), d.record.hz, row.record.ms, built, d.track);
    if (laps.claude) laps.claude.splits = d.claude.splits;
    const inputs = [];
    if (d.claude) for (let i = 0, k = 0; i < d.claude.inputs.length; i += 2) {
      k += d.claude.inputs[i + 1]; inputs.push([k, d.claude.inputs[i]]);
    }
    const views = {};
    for (const who of Object.keys(laps)) {
      views[who] = new CarView(R.scene, COLOR[who]);
      views[who].setLabel(who === 'claude' ? 'Claude' : 'Record', LABEL[who]);
    }
    views.you = new CarView(R.scene, COLOR.you);
    W = { slug, row, track: d.track, built, laps, inputs, views, fly: new Flyby(built),
          course: new Course(built) };
    W.end = Math.max(...Object.values(laps).map(l => l.ms), 0) || W.fly.ms;
    W.car = new Car(T, built);
    W.run = new Run(W.course, d.track);
    wire(W.car);
    window.__page = { get W() { return W; }, get R() { return R; }, get t() { return t; } };
    setMode(drive ? 'drive' : 'watch');
    R.resize();
    $('load').hidden = true;
  } catch (e) {
    if (my !== token) return;
    console.error(e);
    $('load').textContent = 'This track did not load. Pick another one, or reload the page.';
  }
}

function wire(car) {
  car.onWall = (mag, pos) => { R.kick(Math.min(1, mag / 26)); R.smoke(pos.clone(), new THREE.Vector3(0, 2, 0), 'spark'); };
  car.onBoostPad = () => R.kick(0.35);
  car.onBounce = () => R.kick(0.3);
  car.onLand = (air) => { if (air > 0.5) R.kick(Math.min(0.8, air * 0.5)); };
  car.onFall = () => toast('Off the track');
}

// ---------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------

function setMode(m) {
  mode = m;
  const has = W.laps;
  document.body.classList.toggle('isdrive', m === 'drive');
  stage.classList.toggle('driving', m === 'drive');
  $('drive').textContent = has.claude ? 'Drive against it' : 'Drive this track';
  $('watch').classList.toggle('alt', true);
  $('keys').style.display = has.claude ? '' : 'none';
  $('note').textContent = has.claude && has.record ? '' : has.claude ? 'No saved record here. Compare with gold, ' + fmt(W.row.medals.gold) + '.'
    : has.record ? 'Claude has not driven this one yet.' : 'No lap here yet. You can still drive it.';
  for (const b of $('cams').querySelectorAll('button')) b.disabled = b.dataset.cam !== 'top' && !has[b.dataset.cam];
  if (cam !== 'top' && !has[cam]) cam = has.record ? 'record' : 'claude';
  $('help').textContent = m !== 'drive'
    ? (has.claude && has.record ? 'Both laps start on the same clock. The camera starts behind the record, so you can see Claude pull away.' : '')
    : stage.classList.contains('touchy') ? 'Hold Go, and steer with the arrows. The clock starts when you press.'
    : 'Arrows or WASD to drive, space to slide, R to restart, T for the last checkpoint. The clock starts when you press a key.';
  $('result').hidden = true;
  if (m === 'drive') restart();
  else { t = 0; press(); }
  R.resize();
  R.started = false;
}

function press() {
  for (const b of $('cams').querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.cam === cam);
  for (const b of $('rates').querySelectorAll('button')) b.setAttribute('aria-pressed', +b.dataset.rate === rate);
  $('play').textContent = playing ? 'Pause' : 'Play';
}

let started = false, now = 0, since = 0, stepper = null;
function restart() {
  if (!W) return;
  W.car.placeAt(W.track.spawn.p, W.track.spawn.fwd);
  W.car.tick = 0;
  W.run.reset();
  stepper = new Stepper(T);
  started = false; since = 0;
  R.started = false;
  R.wipeLens();
  $('result').hidden = true;
  toast(stage.classList.contains('touchy') ? 'Hold Go to start' : 'Press up to go', 60000);
}

function toast(text, ms = 1600) {
  $('toast').textContent = text;
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), ms);
}

const input = { throttle: 0, brake: 0, steer: 0, handbrake: false };
function readInput() {
  const on = (k) => keys.has(k) || touch.has(k);
  if (W.run.state === 'done') { input.throttle = 0; input.brake = W.car.speed > 3 ? 1 : 0; input.steer = 0; input.handbrake = false; return input; }
  input.throttle = on('up') ? 1 : 0;
  input.brake = on('down') ? 1 : 0;
  input.steer = (on('right') ? 1 : 0) - (on('left') ? 1 : 0);
  input.handbrake = on('drift');
  return input;
}

/** One frame of driving, in the order game.js does it. */
function drive(dt) {
  const { car, run } = W, inp = readInput();
  now += dt * 1000;
  let starting = false;
  if (!started && (inp.throttle || inp.brake || inp.steer)) {
    started = starting = true;
    stepper.reset(); run.start(now);
    $('toast').classList.remove('on');
  }
  if (!starting) stepper.run(dt, (h) => {
    const k = run.stepIndex();
    if (k !== null) car.tick = k;
    run.noteStep(car, inp, now);
    car.step(h, inp);
  });
  for (const e of run.update(car, now, inp, stepper)) {
    if (e === 'cp') {
      const i = run.splits.length - 1, L = W.laps;
      const vs = ['claude', 'record'].filter(w => L[w] && L[w].splits[i] != null)
        .map(w => `${w === 'claude' ? 'Claude' : 'Record'} ${diff(run.time - L[w].splits[i])}`);
      toast([`Checkpoint ${run.nextCp} of ${run.cps.length}`, ...vs].join('\n'), 2200);
    } else if (e === 'missed') toast('You missed a checkpoint');
    else if (e === 'finish') finish();
  }
  if (run.state === 'done') since += dt * 1000;
}

function finish() {
  const ms = W.run.time, key = 'pb.' + W.slug, pb = +store.get(key) || 0;
  if (!pb || ms < pb) store.set(key, ms);
  const box = $('result'), dl = document.createElement('dl');
  const line = (name, target, cls) => {
    for (const [tag, text] of [['dt', name], ['dd', fmt(target)], ['dd', diff(ms - target) + ' s']]) {
      const e = document.createElement(tag); e.textContent = text; if (cls && tag === 'dt') e.className = cls; dl.append(e);
    }
  };
  if (W.laps.claude) line('Claude', W.laps.claude.ms, 'c');
  if (W.laps.record) line('Record', W.laps.record.ms, 'r');
  line('Gold medal', W.row.medals.gold);
  if (pb) line('Your best here', pb);
  const h = document.createElement('h3');
  h.textContent = 'You: ' + fmt(ms);
  const go = document.createElement('button'), see = document.createElement('button'), row = document.createElement('div');
  go.textContent = 'Drive again (R)'; go.className = 'big'; go.onclick = () => { restart(); stage.focus({ preventScroll: true }); };
  see.textContent = 'Watch the laps'; see.onclick = () => setMode('watch');
  row.append(go, see);
  box.replaceChildren(h, dl, row);
  box.hidden = false;
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

function draw(who, lap, ms, dt, solid) {
  const v = W.views[who];
  lap.pose(Math.min(ms, lap.ms) / 1000);
  if (ms < lap.ms) lap.spin += lap.speed * dt / 0.42;
  v.setGhostly(!solid);
  const steer = who === 'claude' ? KEYS[byteAt(ms) & 31].steer : 0;
  v.update(lap.pos, lap.quat, { spin: lap.spin, steer, lean: -steer * 0.05, braking: !!(lap.flags & FLAG.BRAKE) });
  v.setVisible(true);
}
/** Names grow with distance, so a car far up the road can still be told apart. */
function labels() {
  for (const [who, v] of Object.entries(W.views)) {
    if (!v.label) continue;
    const k = Math.max(0.8, Math.min(14, v.group.position.distanceTo(R.camera.position) / 16));
    v.label.scale.set(4.2 * k, 1.05 * k, 1);
    v.label.position.y = 1.9 + (who === 'claude' ? 1.5 : 0.7) * k;   // one above the other when level
  }
}
function byteAt(ms) {
  const k = Math.floor(ms * 0.12);
  let lo = 0, hi = W.inputs.length - 1;
  if (hi < 0 || k >= W.inputs[hi][0]) return 0;
  while (lo < hi) { const m = (lo + hi) >> 1; if (W.inputs[m][0] > k) hi = m; else lo = m + 1; }
  return W.inputs[lo][1];
}

function overhead(dt) {
  const L = W.laps, a = (L.claude || L.record || W.fly).pos, b = (L.record || L.claude || W.fly).pos;
  const mid = a.clone().add(b).multiplyScalar(0.5), aspect = Math.min(1, R.camera.aspect);
  const want = Math.min(420, Math.max(60, a.distanceTo(b) * 1.15 + 34)) / aspect;
  topH += (want - topH) * (dt ? 1 - Math.exp(-3 * dt) : 1);
  const c = R.camera;
  c.position.set(mid.x, Math.max(a.y, b.y) + topH, mid.z);
  c.up.set(0, 0, -1);
  c.lookAt(mid);
  // Cut away anything well above the cars, so a roof or a tunnel does not hide them.
  c.near = Math.max(1, topH - 13); c.fov = 60; c.updateProjectionMatrix();
  if (R.sky) R.sky.position.copy(c.position);
  R.started = false;
}

function gapText() {
  const L = W.laps;
  if (mode === 'drive') {
    const { run } = W;
    for (const [id, w, name] of [['gapC', 'claude', 'Claude'], ['gapR', 'record', 'Record']]) {
      $(id).textContent = !L[w] ? '' : `${name} ` + (run.state === 'done' ? diff(run.time - L[w].ms)
        : run.state === 'running' ? diff(run.time - L[w].when(run.bestS)) : fmt(L[w].ms));
    }
    $('time').textContent = fmt(run.time);
    $('speed').textContent = Math.round(W.car.speed * 3.1);
    return;
  }
  $('time').textContent = fmt(Math.min(t, W.end));
  let text = '';
  if (L.claude && L.record) {
    // How much later (or earlier) the record gets to where Claude is now.
    const lead = t >= Math.min(L.claude.ms, L.record.ms) ? L.record.ms - L.claude.ms : L.record.when(L.claude.at(t)) - t;
    text = Math.abs(lead) < 5 ? 'Level' : `${lead > 0 ? 'Claude' : 'Record'} leads ${(Math.abs(lead) / 1000).toFixed(3)}`;
    $('gapC').className = lead >= 0 ? 'c' : 'r';
  }
  $('gapC').textContent = text;
  $('gapR').textContent = '';
}

let last = performance.now();
function frame(time) {
  requestAnimationFrame(frame);
  // Never more than the stepper can catch up on, so the clock and the car agree
  // on a slow machine: the game slows down instead of skipping.
  const dt = Math.min(T.MAX_STEPS * T.FIXED_DT * 0.98, Math.max(0, (time - last) / 1000));
  last = time;
  if (!W || !R || !seen || document.hidden || !$('load').hidden) return;
  R.camera.near = 0.4;
  const L = W.laps, you = W.views.you;
  if (mode === 'drive') {
    drive(dt);
    const { car, run } = W, ms = run.state === 'running' ? run.time : run.state === 'done' ? run.time + since : 0;
    for (const w of Object.keys(L)) draw(w, L[w], ms, dt, false);
    W.built.movers.place(car.tick);
    if (car.slip > 0.3 && car.grounded) {
      R.smoke(car.pos.clone().addScaledVector(car.fwd, -1.3), new THREE.Vector3(Math.random() * 2 - 1, 0.9, Math.random() * 2 - 1),
              car.offroad ? 'dust' : 'smoke');
    }
    R.follow(car, dt, { eye: you.eye });
    you.update(car.pos, car.quat, {
      lean: -car.steer * Math.min(1, car.speed / T.MAX_SPEED) * 0.06, steer: car.steer, spin: car.wheelSpin,
      groundY: car.groundY, groundN: car.grounded ? car.groundN : null, braking: car.braking,
    });
    you.setVisible(car.respawnIn <= 0);
    // At the line all three cars stand in one place; keep the ghosts out of yours.
    for (const w of Object.keys(L)) W.views[w].setVisible(L[w].pos.distanceTo(car.pos) > 1.2);
  } else {
    if (playing) t += dt * 1000 * rate;
    if (t > W.end + 1800) t = 0;                                // hold the finish, then go again
    you.setVisible(false);
    const main = cam === 'top' ? 'claude' : cam;
    for (const w of Object.keys(L)) draw(w, L[w], t, playing ? dt * rate : 0, w === main || !L[main]);
    W.fly.pose(t / 1000);
    W.built.movers.place(Math.round(Math.min(t, W.end) * 0.12));
    const who = L[cam] || L.record || L.claude || W.fly;
    R.follow(who, playing ? dt * Math.max(rate, 0.5) : dt);
    if (cam === 'top') overhead(dt);
    if (document.activeElement !== scrub || playing) scrub.value = 1000 * Math.min(1, t / W.end);
    const b = L.claude && t < L.claude.ms ? KEYS[byteAt(t) & 31] : null;
    for (const i of $('keys').children) {
      const k = i.dataset.k;
      if (k) i.classList.toggle('on', !!b && (k === 'up' ? b.throttle > 0 : k === 'down' ? b.brake > 0
        : k === 'left' ? b.steer < 0 : k === 'right' ? b.steer > 0 : !!b.handbrake));
    }
  }
  labels();
  if (cam !== 'top' || mode === 'drive') R.camera.updateProjectionMatrix();
  gapText();
  R.render(dt);
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

const CODE = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left',
               ArrowRight: 'right', KeyD: 'right', Space: 'drift' };
function bind() {
  addEventListener('keydown', (e) => {
    if (mode !== 'drive' || !seen || e.ctrlKey || e.metaKey || e.altKey || e.target.tagName === 'SELECT') return;
    if (e.target.closest?.('button') && (e.code === 'Space' || e.code === 'Enter')) return;
    if (CODE[e.code]) { keys.add(CODE[e.code]); e.preventDefault(); }
    else if (e.code === 'KeyR' && !e.repeat) restart();
    else if (e.code === 'KeyT' && !e.repeat && W.run.state === 'running') W.car.requestRespawn();
  });
  addEventListener('keyup', (e) => keys.delete(CODE[e.code]));
  addEventListener('blur', () => { keys.clear(); touch.clear(); });
  addEventListener('touchstart', () => stage.classList.add('touchy'), { passive: true });
  if (matchMedia('(pointer:coarse)').matches) stage.classList.add('touchy');
  for (const b of $('touch').querySelectorAll('button')) {
    const k = b.dataset.k, off = () => { touch.delete(k); b.classList.remove('on'); };
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); touch.add(k); b.classList.add('on'); try { b.setPointerCapture(e.pointerId); } catch { /* gone */ } });
    for (const n of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(n, off);
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  const show = () => { stage.scrollIntoView({ block: 'start', behavior: 'smooth' }); stage.focus({ preventScroll: true }); };
  $('drive').onclick = () => { if (W) { setMode('drive'); show(); } };
  $('watch').onclick = () => { if (W) { playing = true; setMode('watch'); } };
  $('restart').onclick = () => { restart(); stage.focus({ preventScroll: true }); };
  $('play').onclick = () => { playing = !playing; press(); };
  for (const b of $('cams').querySelectorAll('button')) b.onclick = () => { cam = b.dataset.cam; topH = 90; R.started = false; press(); };
  for (const b of $('rates').querySelectorAll('button')) b.onclick = () => { rate = +b.dataset.rate; press(); };
  scrub.oninput = () => { t = scrub.value / 1000 * W.end; playing = false; R.started = false; press(); };
  const go = (d) => { const o = [...$('track').options], i = o.findIndex(x => x.value === $('track').value); load(o[(i + d + o.length) % o.length].value, mode === 'drive'); };
  $('prev').onclick = () => go(-1);
  $('next').onclick = () => go(1);
  $('track').onchange = (e) => { load(e.target.value, mode === 'drive'); stage.focus({ preventScroll: true }); };
  if (document.fullscreenEnabled) {
    $('full').hidden = false;
    $('full').onclick = () => { stage.requestFullscreen().catch(() => { $('full').hidden = true; }); stage.focus({ preventScroll: true }); };
  }
  const size = new ResizeObserver(() => { if (R) R.resize(); });
  size.observe(stage);
  const view = new IntersectionObserver((es) => { seen = es[es.length - 1].isIntersecting; if (!seen) keys.clear(); });
  view.observe(stage);
}

/** Claude's lead on a track in seconds: under the record, or under gold where there is none. */
const lead = (x) => ((x.record ? x.record.ms : x.medals.gold) - x.claude.ms) / 1000;

function picker(tracks) {
  const label = (x) => {
    if (!x.claude) return x.name;
    const d = lead(x), n = (d >= 0 ? '\u2212' : '+') + Math.abs(d).toFixed(3) + ' s';
    return `${n}  ${x.name}` + (x.claude.ok ? '' : ' (refused)');
  };
  const group = (name, list) => {
    if (!list.length) return null;
    const g = document.createElement('optgroup');
    g.label = name;
    for (const x of list) g.append(new Option(label(x), x.slug));
    return g;
  };
  const done = tracks.filter(x => x.claude).sort((a, b) => lead(b) - lead(a));
  $('track').append(...[group('Gap to the record, biggest first', done.filter(x => x.record)),
                        group('No record yet, gap to gold', done.filter(x => !x.record)),
                        group('Not driven yet', tracks.filter(x => !x.claude))].filter(Boolean));
}

async function boot() {
  const [index, st, ex] = await Promise.all([getJSON('data/index.json'),
    getJSON('status.json').catch(() => ({})), getJSON('extras.json').catch(() => ({}))]);
  INDEX = index; T = index.tuning; KEYS = index.keys;
  const open = (slug) => { load(slug, false); document.body.scrollIntoView({ block: 'start', behavior: 'smooth' }); };
  records(index.tracks, open);
  status(st);
  extras(ex, index.tracks, open);
  picker(index.tracks);
  bind();
  if (matchMedia('(prefers-reduced-motion:reduce)').matches) playing = false;
  const ok = (s) => index.tracks.some(x => x.slug === s);
  const start = [location.hash.slice(1), st.featured, (index.tracks.find(x => x.claude) || index.tracks[0]).slug].find(ok);
  addEventListener('hashchange', () => { const s = location.hash.slice(1); if (ok(s) && s !== W?.slug) load(s, mode === 'drive'); });
  requestAnimationFrame(frame);
  await load(start, false);
}
boot().catch((e) => { console.error(e); $('load').textContent = 'The page could not load its files. Try reloading it.'; });
