// Turns a track's station ribbon into (a) one merged flat-shaded mesh and (b) the
// triangle soup the car actually drives on.
//
// The important idea here: **the collision surface is the render surface.** Every
// driveable triangle that goes into the mesh also goes into a spatial hash, and
// the physics does closest-point queries against it. Hills, banked arcs,
// corkscrews, crests and crossings all work through one code path with no
// per-shape special cases in the car code, and nothing can ever look solid but
// not be (or vice versa). The cost is a few thousand triangles per track, which
// is nothing.
//
// Geometry: a track is a list of stations (see tracks.py), each carrying a centre
// `p`, a surface normal `n`, a road-right vector `lat` and a half-width `hw`. The
// road is the strip of quads between consecutive stations - edges at
// `p ± lat*hw` - so this whole file is one loop over pairs. A station flagged
// `air` emits nothing, which is how gaps exist; `wl`/`wr` add a barrier along
// that edge.

import * as THREE from './vendor/three.module.js';
import { placeAll } from './scenery_kit.js';

// BOOST is a road you can drive on in every way ROAD is - the ground query, the
// steering normal, the racing line all treat it identically. It is a separate
// kind purely so the car can *notice* it, the same way OFFROAD is a surface
// rather than an object standing on one. See `Builder.boost` in tracks.py.
// BOUNCE is the same again and the only surface that *gives* rather than takes:
// a mushroom cap, which reflects the landing instead of absorbing it. Same
// shape of thing - the ground query, the steering normal and the racing line
// all treat it as road - so it needs no collision code of its own either. See
// `Builder.bounce` in tracks/builder.py and BOUNCE_VEL in tuning.py.
export const KIND = { ROAD: 0, WALL: 1, OFFROAD: 2, BOOST: 3, BOUNCE: 4, ICE: 5 };

// ---------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------
// **A palette arrives on the track, from Python.** There used to be a `PALETTES`
// object of fifteen entries here, 560 lines of it, and it was the seam that made
// this file hard to work in: a track's geometry was authored in tracks.py and its
// appearance in this file, so anything that was *both* had to be written down
// twice in two languages. Sandy Cove's waterline and the Costco shell are exactly
// that - the road is authored against them - and they were held together by tests
// that scraped this file with a regular expression.
//
// They are `tracks/<slug>/palette.py` now, attached to the track dict by the
// loader, and they reach here through plumbing that already existed:
// `_track_payload` inlines the whole track as `window.DRIVE_TRACK`, and `jsrt`
// hands the pool to QuickJS as JSON. Colours are still packed RGB integers, so
// nothing downstream of this function changed at all.
//
// The fallback is for the anti-cheat and the tests, which build tracks from
// hand-made fixtures rather than from the loader. A real track always has `pal`;
// `tracks/look.py` refuses to load one that does not.
const FALLBACK_PAL = {
  road: 0x4d5464, kerb: 0xf4f4f2, kerb2: 0xe8453c, ground: 0x5ea364,
  rail: 0xf2eee8, prop: 0x37624a, deco: 0xf2c94c, fog: 0xc9d3dc, density: 0,
};

export function palette(track) {
  return track.pal || FALLBACK_PAL;
}

// ---------------------------------------------------------------------------
// Per-track scenery
// ---------------------------------------------------------------------------
// Some tracks need mesh code nothing else does. The Costco is a shell the road
// drives *into*, with racking you can hit and a roof over your head; no amount of
// palette configuration produces that, and no other track wants it.
//
// So a track may ship `tracks/<slug>/scenery.js`, which registers itself here:
//
//     (function () {
//       if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
//       globalThis.DRIVE_SCENERY.costco = { props: props };
//       function props(ctx) { ... }
//     })();
//
// **A plain global rather than an import, and that is forced rather than lazy.**
// The file is a classic `<script>`, which runs at parse time - *before* any
// deferred module, so before this file has executed and before an exported
// `registerScenery` would exist to call. The same shape is what
// `window.DRIVE_TUNING` and `window.DRIVE_TRACK` already use, and it is what lets
// `jsrt` concatenate these files into the QuickJS bundle unchanged.
//
// **Three things load it, and this registry is where they meet.** The play page
// inlines the file for the track you arrive on. The switcher fetches it from
// `/scenery/<slug>.js` (`ensureScenery` in game.js) when you change track,
// because a switch swaps the world without navigating and nothing else would
// bring the new track's scenery with it. And `jsrt` bundles every track's for
// QuickJS. All three write the same global; the registry is keyed by slug and
// never emptied, so a track already in it is never fetched twice.
//
// **It has to reach QuickJS, and getting that wrong is silent.** `verify.py` calls
// `buildTrack` to re-drive a submitted lap, so the Costco's walls and racking are
// in the collider the anti-cheat measures against. A bundle missing this file
// verifies laps on a Costco with no building in it - and the symptom is not an
// error, it is fast laps sitting in `drive_run_checks` forever.
//
// **The browser has the same failure the other way up**, and it is why a switch
// that cannot get the scenery is abandoned rather than built without it: the
// Costco's building and Mount Joy's mountain are most of each track's collider,
// and a lap driven on the version without them is a lap on a different track
// that would go on this one's board.
//
// Hooks are named because scenery cannot all happen at one moment: `props` runs
// after the road and the scatter, which is where anything standing on the ground
// belongs. More phases can be added when something needs one; a track declaring a
// hook name nothing calls is caught by `test_scenery.py` rather than doing nothing.
//
// `movers` is the second, and it is a different *kind* of thing: everything
// `props` builds is baked into one static mesh and one baked collider, and a
// mover is by definition neither. See `Movers` below for why it returns numbers
// rather than meshes, and why its clock is an integer.
const SCENERY_HOOKS = ['props', 'movers'];

function sceneryFor(track) {
  const all = (typeof globalThis !== 'undefined' && globalThis.DRIVE_SCENERY) || {};
  // A hand-made daily's is registered under its key: see `special_scenery`.
  return all[track.slug] || all[track.special] || null;
}

// ---------------------------------------------------------------------------
// Triangle soup + spatial hash
// ---------------------------------------------------------------------------

export class Collider {
  constructor(cell) {
    this.cell = cell;
    this.v = [];        // 9 floats per triangle
    this.n = [];        // 3 floats per triangle (unit normal)
    this.k = [];        // KIND per triangle
    this.hash = new Map();
  }

  add(a, b, c, kind) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) return;
    nx /= len; ny /= len; nz /= len;
    const i = this.k.length;
    this.v.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    this.n.push(nx, ny, nz);
    this.k.push(kind);
    // Register in every XZ hash cell the triangle's footprint touches.
    const s = this.cell;
    const x0 = Math.floor(Math.min(a[0], b[0], c[0]) / s), x1 = Math.floor(Math.max(a[0], b[0], c[0]) / s);
    const z0 = Math.floor(Math.min(a[2], b[2], c[2]) / s), z1 = Math.floor(Math.max(a[2], b[2], c[2]) / s);
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const key = x * 73856093 ^ z * 19349663;
        let arr = this.hash.get(key);
        if (!arr) this.hash.set(key, arr = []);
        arr.push(i);
      }
    }
  }

  addQuad(a, b, c, d, kind) {
    this.add(a, b, c, kind);
    this.add(a, c, d, kind);
  }

  finish() {
    this.v = new Float32Array(this.v);
    this.n = new Float32Array(this.n);
    this.k = new Uint8Array(this.k);
    // Visited-set for queries, as a stamp array rather than a Set: the ground
    // query runs 120 times a second and allocating there is the one place in
    // this project where GC pressure would actually show up as stutter.
    this._mark = new Int32Array(this.k.length);
    this._gen = 0;
    return this;
  }

  // Triangle indices in the 3x3 block of hash cells around (x,z).
  *near(x, z) {
    const s = this.cell;
    const cx = Math.floor(x / s), cz = Math.floor(z / s);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const arr = this.hash.get((cx + dx) * 73856093 ^ (cz + dz) * 19349663);
        if (arr) yield arr;
      }
    }
  }

  /**
   * Closest driveable surface under a point, in that point's own frame.
   *
   * "Under" means the surface normal has to agree with the car's up vector, which
   * is what lets the same query work upside down inside a loop: at the top of a
   * loop the road's normal points down, and so does the car's up.
   *
   * Returns {hit, px,py,pz, nx,ny,nz, dist, kind} - dist measured along the
   * triangle normal, so it is signed and usable as a penetration depth.
   */
  ground(x, y, z, ux, uy, uz, maxDist) {
    let best = -1, bestD = Infinity, bestAlong = 0;
    let bqx = 0, bqy = 0, bqz = 0;
    // A second, weaker candidate: the best surface found *ignoring* the car's
    // attitude. Only ever used when the ordinary search comes back with
    // nothing. See below.
    let alt = -1, altD = Infinity, altAlong = 0;
    let aqx = 0, aqy = 0, aqz = 0;
    const gen = ++this._gen, mark = this._mark;
    for (const arr of this.near(x, z)) {
      for (let ii = 0; ii < arr.length; ii++) {
        const i = arr[ii];
        if (mark[i] === gen) continue;
        mark[i] = gen;
        if (this.k[i] === KIND.WALL) continue;
        const nx = this.n[i * 3], ny = this.n[i * 3 + 1], nz = this.n[i * 3 + 2];
        // **The attitude test is a preference now, not a gate**, and that
        // distinction is the whole fix.
        //
        // It used to be `if (n . up < 0.15) continue` - throw away any surface
        // whose normal is more than 81 degrees off the car's own up. That is not
        // "the car is on the wrong side of this road", it is "the car is
        // arriving at a steep angle", and the two are different questions. The
        // symptom was passing straight through solid geometry: nose-first into a
        // mushroom, head-on into the face of a banked wall (its normal is
        // horizontal and yours is not, so the dot is ~0), sideways across a
        // half-pipe, and landing upside down off a long jump. None of it is
        // tunnelling - the surface was never a candidate, so there was nothing
        // to hit at any speed or any step size.
        //
        // **But removing it outright is too much, and Spa proved it.** That
        // track is the only one with a height field, and a field has surfaces
        // lying almost coincident with the apron swept along the ribbon - which
        // the old cut happened to keep apart. Letting them all compete moved
        // *every* lap on Spa's board 1-2 units closer to its slip budget and
        // pushed three over it. Re-driven, 29/29 became 26/29.
        //
        // So the aligned surface is found exactly as it always was, and the
        // unaligned one is remembered separately and used **only when the
        // ordinary search finds nothing at all**. Wherever a car has a surface
        // under it the answer is bit-identical to before - which is every
        // grounded moment on every track in the pool - and the fallback only
        // speaks up in the case that used to return "there is no road here".
        closestOnTri(x, y, z, this.v, i * 9, Q);
        const dx = x - Q[0], dy = y - Q[1], dz = z - Q[2];
        const d = Math.hypot(dx, dy, dz);
        if (d > maxDist) continue;
        // Height above the surface along its own normal. Slightly negative is a
        // penetration we still want to see (so we can push out of it); deeply
        // negative means we are behind the surface, not on it.
        const along = dx * nx + dy * ny + dz * nz;
        if (along < -0.8) continue;
        // Ranking, not raw distance:
        //  - road beats grass on a near-tie, so a car straddling a kerb is
        //    treated as on-track instead of flickering between grip levels;
        //  - a surface whose normal agrees with where the car already thinks
        //    "up" is beats one that does not. Where a track passes over itself -
        //    a loop's two halves, a bridge - both surfaces can be inside the
        //    probe, and picking the one the car is aligned with is what stops it
        //    snapping onto the wrong deck.
        const agree = nx * ux + ny * uy + nz * uz;
        const score = d - agree * 0.8 + (this.k[i] === KIND.OFFROAD ? 0.35 : 0);
        if (agree < 0.15) {
          // Not something the car is standing on. Kept as the fallback only,
          // and only if the car is in *front* of it: the case this exists for is
          // a car arriving at a surface it is about to hit, where `along` is
          // positive. Letting a slightly-behind one through is what was still
          // moving Spa's laps - a height field has surfaces lying almost
          // coincident with the apron swept along the ribbon, and the car is a
          // hair behind one of them often enough to matter.
          if (along > 0 && d < altD) {
            altD = d; alt = i; altAlong = along; aqx = Q[0]; aqy = Q[1]; aqz = Q[2];
          }
          continue;
        }
        if (score < bestD) { bestD = score; best = i; bestAlong = along; bqx = Q[0]; bqy = Q[1]; bqz = Q[2]; }
      }
    }
    if (best < 0 && alt >= 0) {
      best = alt; bestAlong = altAlong; bqx = aqx; bqy = aqy; bqz = aqz;
    }
    if (best < 0) return HIT_MISS;
    HIT.hit = true; HIT.px = bqx; HIT.py = bqy; HIT.pz = bqz;
    HIT.nx = this.n[best * 3]; HIT.ny = this.n[best * 3 + 1]; HIT.nz = this.n[best * 3 + 2];
    HIT.dist = bestAlong; HIT.kind = this.k[best];
    return HIT;
  }

  /** Walls overlapping a sphere; calls back with (nx,ny,nz,depth). */
  walls(x, y, z, radius, cb) {
    const gen = ++this._gen, mark = this._mark;
    for (const arr of this.near(x, z)) {
      for (let ii = 0; ii < arr.length; ii++) {
        const i = arr[ii];
        if (mark[i] === gen) continue;
        mark[i] = gen;
        if (this.k[i] !== KIND.WALL) continue;
        closestOnTri(x, y, z, this.v, i * 9, Q);
        let dx = x - Q[0], dy = y - Q[1], dz = z - Q[2];
        const d = Math.hypot(dx, dy, dz);
        if (d >= radius) continue;
        if (d < 1e-4) {
          dx = this.n[i * 3]; dy = this.n[i * 3 + 1]; dz = this.n[i * 3 + 2];
        } else { dx /= d; dy /= d; dz /= d; }
        cb(dx, dy, dz, radius - d);
      }
    }
  }
}

// Scratch space for the queries above, reused rather than reallocated.
const Q = [0, 0, 0];
const HIT = { hit: true, px: 0, py: 0, pz: 0, nx: 0, ny: 1, nz: 0, dist: 0, kind: 0 };
const HIT_MISS = { hit: false, dist: Infinity, kind: 0, nx: 0, ny: 1, nz: 0 };

// Ericson, Real-Time Collision Detection - closest point on a triangle.
// Writes into `out` to keep this allocation-free.
function closestOnTri(px, py, pz, V, o, out) {
  const ax = V[o], ay = V[o + 1], az = V[o + 2];
  const bx = V[o + 3], by = V[o + 4], bz = V[o + 5];
  const cx = V[o + 6], cy = V[o + 7], cz = V[o + 8];
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const put = (x, y, z) => { out[0] = x; out[1] = y; out[2] = z; return out; };
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return put(ax, ay, az);
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return put(bx, by, bz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return put(ax + abx * v, ay + aby * v, az + abz * v);
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return put(cx, cy, cz);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return put(ax + acx * w, ay + acy * w, az + acz * w);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return put(bx + (cx - bx) * w, by + (cy - by) * w, bz + (cz - bz) * w);
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  return put(ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w);
}

// ---------------------------------------------------------------------------
// Movers: the one thing in the world that is not baked
// ---------------------------------------------------------------------------

/**
 * Solid obstacles that move, and the only ones in the game.
 *
 * Everything else about a track is baked once: the mesh is one buffer and the
 * collider is a triangle soup in a spatial hash, both built at load and never
 * touched again. That is what makes the anti-cheat possible - `verify.py`
 * rebuilds the identical world inside QuickJS and re-drives a submitted lap
 * through the real `Car.step`. A moving obstacle threatens exactly that, and the
 * whole design of this class is about not breaking it.
 *
 * **The clock is the physics step index, not a wall clock.** A mover driven off
 * `performance.now()` would be at a slightly different place in the browser than
 * in the re-drive, and a contact is binary: one missed touch moves the car by
 * metres, where an honest lap re-drives to within 0.0006 units. So a pose is a
 * pure function of one integer, and that integer is the same on both sides by
 * construction - the browser's is `run.inputs.length`, the number of inputs
 * recorded, and the verifier's is `i * STEPS_PER_FRAME + k`, the index into that
 * same array. They are two names for one number. `Car.tick` carries it, and both
 * callers write it rather than letting it free-run, so a dropped or repeated
 * step cannot quietly desynchronise the two.
 *
 * A second, unearned benefit: every mover is at phase zero when the lap starts,
 * so the track is learnable rather than a dice roll, and two players on the same
 * lap see the same herd in the same place.
 *
 * **A mover is numbers, not a mesh.** The track's `movers` hook returns plain
 * objects - two endpoints, a period, a half-extent, and a list of boxes in the
 * mover's own frame - and this file turns those into both the visual group and
 * the collision box. QuickJS gets the same objects and simply never builds the
 * meshes, so there is no path where the browser's obstacle and the verifier's
 * are described by two different pieces of code.
 *
 * **Movers are walls and never ground.** They answer `walls()` and nothing else,
 * so `Collider.ground`, the racing line, `laptime.py` and every medal time are
 * untouched by them. You can be shoved by one; you cannot drive on one.
 */
export class Movers {
  constructor(list) {
    this.list = list || [];
  }

  /**
   * Where mover `m` is at step `k`, as {x, y, z, yaw}.
   *
   * A there-and-back walk along a segment, eased at both ends so the thing turns
   * round rather than reversing instantly. Integer in, so bit-identical in both
   * runtimes: the only arithmetic on `k` is a remainder.
   */
  static pose(m, k) {
    if (m.path) return Movers.follow(m, k);
    const p = m.period;
    let u = ((k + m.phase) % p + p) % p / p;      // 0..1 round the cycle
    const back = u >= 0.5;
    let t = back ? 2 - u * 2 : u * 2;             // 0..1 out, then 0..1 home
    t = t * t * (3 - 2 * t);                      // ease, so the ends are a turn
    const x = m.ax + (m.bx - m.ax) * t;
    const z = m.az + (m.bz - m.az) * t;
    let dx = m.bx - m.ax, dz = m.bz - m.az;
    if (back) { dx = -dx; dz = -dz; }
    return { x: x, y: m.y, z: z, yaw: Math.atan2(dx, dz) };
  }

  /**
   * Put every mover's group where step `k` says it is. Visual only, and the
   * *same* `pose` the collision uses - so what you see and what you hit cannot
   * come apart, which is the failure a separate animation path would have.
   */
  place(k) {
    for (const m of this.list) {
      if (!m.obj) continue;
      if (m.geyser) { Movers.erupt(m, k); continue; }
      const p = Movers.pose(m, k);
      // Assigned rather than `set`: QuickJS's three stub has a plain object.
      m.obj.rotation.order = 'YXZ';
      if (m.spin) {
        // A turntable: stands still and turns. Integer step times a rate.
        m.obj.position.set(p.x, p.y, p.z);
        m.obj.rotation.y = ((k + m.phase) * m.spin) % (Math.PI * 2);
      } else if (m.tumble || m.roll || m.path) {
        const t = Movers.turned(m, p);
        m.obj.visible = p.live !== false;
        m.obj.position.set(t.x, t.y, t.z);
        m.obj.rotation.y = t.yaw;
        m.obj.rotation.x = t.pitch;
      } else {
        m.obj.position.set(p.x, p.y, p.z);
        m.obj.rotation.y = p.yaw;
      }
    }
  }

  /**
   * **A die tumbling end over end, or a ball rolling: where it is and how it
   * is turned, for the picture and the collision alike.** One function, so
   * what you see and what you hit are the same box.
   *
   * The heading is held fixed at a->b rather than flipping on the way home, so
   * the rotation is a function of distance along the segment alone: walking
   * back unrolls exactly what walking out rolled, with no pop at the turn.
   *
   * `tumble` is a cube's half-side `h`: it pivots a quarter-turn over its
   * leading bottom edge every `2h` travelled, lifting as it goes over, and lands
   * flat - which wants the segment to be a whole number of `2h`. `roll` is a
   * ball's radius: a plain rotation of distance over radius. A `path` mover
   * rolls by its own `r` along its own heading.
   */
  static turned(m, p) {
    if (m.path) return { x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.s / m.r };
    const dx = m.bx - m.ax, dz = m.bz - m.az;
    const L = Math.hypot(dx, dz) || 1, fx = dx / L, fz = dz / L;
    const s = (p.x - m.ax) * fx + (p.z - m.az) * fz;     // distance along a->b
    const yaw = Math.atan2(dx, dz);
    if (m.roll) return { x: p.x, y: p.y, z: p.z, yaw: yaw, pitch: s / m.roll };
    const h = m.tumble, q = s / (2 * h);
    const n = Math.floor(q), th = (q - n) * Math.PI / 2;
    const c = Math.cos(th), sn = Math.sin(th);
    const along = n * 2 * h + h - h * c + h * sn;
    return { x: m.ax + fx * along, y: m.y + h * (c + sn - 1), z: m.az + fz * along,
             yaw: yaw, pitch: n * Math.PI / 2 + th };
  }

  /**
   * A ball rolling a route: `path` is a flat list of points, `cum` their running
   * distance, `len` the total. For the first `active` steps of every `period`
   * it rolls from the first point to the last, gathering speed the way a ball
   * running downhill does, drifting across the road from `off0` to `off1` of
   * its half-width along `lat`; for the rest of the period it is parked out of
   * the world (`live: false`) - not drawn and not solid. Integer `k` in, plain
   * arithmetic out, so both runtimes put it in the same place.
   */
  static follow(m, k) {
    const P = m.period;
    const u = ((k + m.phase) % P + P) % P;
    if (u >= m.active) return { x: m.path[0], y: -1e4, z: m.path[2], yaw: 0, s: 0, live: false };
    const t = u / m.active;
    const s = m.len * t * (m.v0 + (1 - m.v0) * t);
    let lo = 0, hi = m.cum.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (m.cum[mid] <= s) lo = mid; else hi = mid; }
    const seg = (m.cum[hi] - m.cum[lo]) || 1, f = (s - m.cum[lo]) / seg;
    const a = lo * 3, b = hi * 3, P2 = m.path, Lt = m.lat;
    const off = (m.off0 + (m.off1 - m.off0) * (s / m.len)) * m.hw;
    const x = P2[a] + (P2[b] - P2[a]) * f + (Lt[a] + (Lt[b] - Lt[a]) * f) * off;
    const y = P2[a + 1] + (P2[b + 1] - P2[a + 1]) * f + m.r;
    const z = P2[a + 2] + (P2[b + 2] - P2[a + 2]) * f + (Lt[a + 2] + (Lt[b + 2] - Lt[a + 2]) * f) * off;
    return { x: x, y: y, z: z, yaw: Math.atan2(P2[b] - P2[a], P2[b + 2] - P2[a + 2]), s: s, live: true };
  }

  /**
   * Sphere against every mover's box, in the same shape `Collider.walls` reports
   * in - `cb(nx, ny, nz, depth)` - so `Car._resolveWalls` accumulates a contact
   * with a dinosaur exactly as it does one with a barrier, and there is no
   * second response path to get wrong.
   */
  walls(k, x, y, z, r, cb) {
    for (const m of this.list) {
      // `ghost`: scenery that moves and is never in the way (a wheel turning
      // inside the road it is drawn under), so it has no box at all.
      if (m.geyser || m.ghost) continue;
      const p = Movers.pose(m, k);
      if (p.live === false) continue;
      if (m.sphere) {
        // A ball is a ball: sphere against sphere.
        let dx = x - p.x, dy = y - p.y, dz = z - p.z;
        const d = Math.hypot(dx, dy, dz);
        if (d >= r + m.sphere) continue;
        if (d < 1e-6) { cb(0, 1, 0, r + m.sphere); continue; }
        cb(dx / d, dy / d, dz / d, r + m.sphere - d);
        continue;
      }
      if (m.tumble) {
        // The box where it is drawn: lifted, yawed and pitched over by
        // `turned`, the same function the picture uses. Into its frame by the
        // inverse of three's Y-then-X rotation, and back out by the forward one.
        const t = Movers.turned(m, p);
        const cy = Math.cos(t.yaw), sy = Math.sin(t.yaw), cp = Math.cos(t.pitch), sp = Math.sin(t.pitch);
        const wx = x - t.x, wy = y - t.y, wz = z - t.z;
        const ax = cy * wx - sy * wz, az = sy * wx + cy * wz;
        const ly = cp * wy + sp * az, lz = -sp * wy + cp * az, lx = ax;
        const h = m.tumble;
        const qx = Math.max(-h, Math.min(h, lx)), qy = Math.max(-h, Math.min(h, ly)), qz = Math.max(-h, Math.min(h, lz));
        let ox = lx - qx, oy = ly - qy, oz = lz - qz;
        let d = Math.hypot(ox, oy, oz);
        if (d > r) continue;
        if (d < 1e-6) {
          const ex = h - Math.abs(lx), ey = h - Math.abs(ly), ez = h - Math.abs(lz);
          if (ex <= ey && ex <= ez) { ox = lx < 0 ? -1 : 1; oy = 0; oz = 0; }
          else if (ey <= ez) { ox = 0; oy = ly < 0 ? -1 : 1; oz = 0; }
          else { ox = 0; oy = 0; oz = lz < 0 ? -1 : 1; }
          d = 0;
        } else { ox /= d; oy /= d; oz /= d; }
        const py = cp * oy - sp * oz, pz = sp * oy + cp * oz;
        cb(cy * ox + sy * pz, py, -sy * ox + cy * pz, r - d);
        continue;
      }
      // Into the box's frame: yaw only, because a mover walks on the ground.
      const c = Math.cos(-p.yaw), s = Math.sin(-p.yaw);
      const dx = x - p.x, dy = y - p.y, dz = z - p.z;
      const lx = dx * c - dz * s, lz = dx * s + dz * c;
      // Closest point on the box to the sphere centre, in that frame.
      const qx = Math.max(-m.hx, Math.min(m.hx, lx));
      const qy = Math.max(-m.hy, Math.min(m.hy, dy));
      const qz = Math.max(-m.hz, Math.min(m.hz, lz));
      let ox = lx - qx, oy = dy - qy, oz = lz - qz;
      let d = Math.hypot(ox, oy, oz);
      if (d > r) continue;
      if (d < 1e-6) {
        // Dead centre: push out along the shallowest axis, which is the only
        // direction that is not arbitrary.
        const ex = m.hx - Math.abs(lx), ey = m.hy - Math.abs(dy), ez = m.hz - Math.abs(lz);
        if (ex <= ey && ex <= ez) { ox = lx < 0 ? -1 : 1; oy = 0; oz = 0; d = 0; }
        else if (ey <= ez) { ox = 0; oy = dy < 0 ? -1 : 1; oz = 0; d = 0; }
        else { ox = 0; oy = 0; oz = lz < 0 ? -1 : 1; d = 0; }
      } else { ox /= d; oy /= d; oz /= d; }
      // Back out to the world, yaw only again.
      const cc = Math.cos(p.yaw), ss = Math.sin(p.yaw);
      cb(ox * cc - oz * ss, oy, ox * ss + oz * cc, r - d);
    }
  }

  /**
   * Where geyser `m` is in its cycle at step `k`: the step into the eruption
   * (0..burst-1), or -1 when it is not erupting. The cycle opens on the
   * eruption and ends on `warn` steps of bubbling, so the warning always comes
   * immediately before the eruption it is warning about. Integer arithmetic only,
   * for the reason `pose` is.
   */
  static phase(m, k) {
    const u = ((k + m.phase) % m.period + m.period) % m.period;
    return u < m.burst ? u : -1;
  }

  /**
   * **A geyser is a mover that throws rather than shoves.** It is a vertical
   * cylinder over the lava, and a car inside it while it erupts is given
   * `vel` straight up - the launch, not a force, the same as a mushroom
   * cap's. Returns that speed, or 0. The car only asks while its `bounceLock` is
   * spent, so one pass through a column is one launch.
   */
  lift(k, x, y, z) {
    for (const m of this.list) {
      if (!m.geyser || Movers.phase(m, k) < 0) continue;
      if (y < m.y - 4 || y > m.y + m.reach) continue;
      const dx = x - m.x, dz = z - m.z;
      if (dx * dx + dz * dz > m.r * m.r) continue;
      return m.vel;
    }
    return 0;
  }

  /**
   * Everything a geyser shows at step `k`. Visual only.
   *
   * **The warning is drawn on the road, not on the lava.** The column comes up
   * through a grate seven units over the lake, and a pool bubbling down there
   * is invisible from a car - which is what made the first geysers blind. So
   * the ring on the road surface is always lit dimly (you always know where
   * one stands), and for the `warn` steps before an eruption it flares, pulses
   * faster as the eruption nears, sputters and throws embers.
   */
  static erupt(m, k) {
    const u = ((k + m.phase) % m.period + m.period) % m.period;
    const g = m.parts;
    const warnAt = m.period - m.warn;
    const H = m.height, n = g.segs.length;
    if (u < m.burst) {
      const t = u / m.burst;
      // Shoots up in a tenth of the eruption, holds, and falls back over the
      // last quarter - the column drains from the top, not the bottom.
      const h = H * Math.min(1, t / 0.1);
      const drain = t > 0.75 ? (t - 0.75) / 0.25 : 0;
      const segH = h / n;
      for (let i = 0; i < n; i++) {
        const sg = g.segs[i];
        const live = (i + 1) / n <= 1 - drain * 0.95;
        sg.visible = live;
        const w = 1 + 0.18 * Math.sin(u * 0.45 + i * 1.7);
        sg.position.y = i * segH;
        sg.scale.set(w, segH, w);
      }
      g.core.visible = true;
      g.core.scale.set(1 + 0.1 * Math.sin(u * 0.7), h * (1 - drain), 1 + 0.1 * Math.cos(u * 0.6));
      // Blobs thrown off the top, on a parabola of their own.
      const top = h * (1 - drain * 0.95);
      for (let i = 0; i < g.blobs.length; i++) {
        const bl = g.blobs[i];
        const tt = ((u + i * 13) % 50) / 50;
        const a = i * 2.39996;
        const rr = m.r * (0.4 + 1.6 * tt);
        bl.visible = top > 4;
        bl.position.set(Math.cos(a) * rr, top + 9 * tt - 14 * tt * tt, Math.sin(a) * rr);
      }
      g.hot.visible = true;
      g.hot.material.opacity = 0.9;
      g.glow.material.opacity = 0.3;
      g.sheath.visible = true;
      g.sheath.scale.set(1 + 0.08 * Math.sin(u * 0.33), h * (1 - drain), 1 + 0.08 * Math.cos(u * 0.29));
      g.sputter.visible = false;
      for (const e of g.embers) e.visible = false;
      g.pool.scale.set(1.3, 1, 1.3);
      return;
    }
    for (const sg of g.segs) sg.visible = false;
    g.core.visible = false;
    g.sheath.visible = false;
    for (const bl of g.blobs) bl.visible = false;
    if (u >= warnAt) {
      const t = (u - warnAt) / m.warn;              // 0 .. 1 toward the eruption
      // Pulses that quicken: the phase advances faster as t grows.
      const pulse = 0.5 + 0.5 * Math.sin(t * t * 38);
      g.hot.visible = true;
      g.hot.material.opacity = 0.35 + 0.6 * pulse * (0.4 + 0.6 * t);
      g.glow.material.opacity = 0.15 + 0.5 * t * pulse;
      g.sputter.visible = true;
      g.sputter.scale.set(1, 0.4 + (1.5 + 3 * t) * (0.5 + 0.5 * Math.sin(u * 1.3)), 1);
      for (let i = 0; i < g.embers.length; i++) {
        const e = g.embers[i];
        const tt = ((u + i * 17) % 40) / 40;
        const a = i * 2.39996 + u * 0.02;
        e.visible = true;
        e.position.set(Math.cos(a) * m.r * 0.6, g.road + tt * (4 + 6 * t), Math.sin(a) * m.r * 0.6);
      }
      g.pool.scale.set(0.8 + 0.5 * t, 1, 0.8 + 0.5 * t);
    } else {
      g.hot.visible = false;
      g.glow.material.opacity = 0.0;
      g.sputter.visible = false;
      for (const e of g.embers) e.visible = false;
      g.pool.scale.set(0.8, 1, 0.8);
    }
  }
}

/** An n-sided prism from y0 to y1, radius r0 at the foot and r1 at the top. */
function prism(buf, n, r0, r1, y0, y1, color, top) {
  for (let i = 0; i < n; i++) {
    const a0 = i / n * Math.PI * 2, a1 = (i + 1) / n * Math.PI * 2;
    const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
    buf.quad([c0 * r0, y0, s0 * r0], [c0 * r1, y1, s0 * r1],
             [c1 * r1, y1, s1 * r1], [c1 * r0, y0, s1 * r0], color);
    if (top) buf.tri([0, y1, 0], [c1 * r1, y1, s1 * r1], [c0 * r1, y1, s0 * r1], top);
  }
}

/** A flat ring at height y, both faces. */
function annulus(buf, n, r0, r1, y, color) {
  for (let i = 0; i < n; i++) {
    const a0 = i / n * Math.PI * 2, a1 = (i + 1) / n * Math.PI * 2;
    const A = [Math.cos(a0) * r0, y, Math.sin(a0) * r0], B = [Math.cos(a0) * r1, y, Math.sin(a0) * r1];
    const C = [Math.cos(a1) * r1, y, Math.sin(a1) * r1], D = [Math.cos(a1) * r0, y, Math.sin(a1) * r0];
    buf.quad(A, B, C, D, color);
    buf.quad(A, D, C, B, color);
  }
}

// ---------------------------------------------------------------------------
// Mesh building
// ---------------------------------------------------------------------------

export class MeshBuf {
  constructor() { this.pos = []; this.col = []; }
  tri(a, b, c, color) {
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    const r = ((color >> 16) & 255) / 255, g = ((color >> 8) & 255) / 255, bl = (color & 255) / 255;
    for (let i = 0; i < 3; i++) this.col.push(r, g, bl);
  }
  quad(a, b, c, d, color) { this.tri(a, b, c, color); this.tri(a, c, d, color); }
  /** One colour per corner, so a face can carry a gradient across itself.
   *
   *  `tri` above writes the same colour to all three vertices, which is why the
   *  `fade` livery is ten flat strips rather than a ramp - fine there, where the
   *  strips are 0.34 long and nobody counts them, and not fine for the garage's
   *  studio floor, which is metres across and bands visibly. The attribute is
   *  the one `toGeometry` already publishes; only the writing changes.
   */
  triV(a, b, c, ca, cb, cc) {
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    for (const k of [ca, cb, cc]) {
      this.col.push(((k >> 16) & 255) / 255, ((k >> 8) & 255) / 255, (k & 255) / 255);
    }
  }
  quadV(a, b, c, d, ca, cb, cc, cd) {
    this.triV(a, b, c, ca, cb, cc); this.triV(a, c, d, ca, cc, cd);
  }
  box(cx, cy, cz, hx, hy, hz, color) {
    const P = (sx, sy, sz) => [cx + sx * hx, cy + sy * hy, cz + sz * hz];
    const v = [P(-1,-1,-1), P(1,-1,-1), P(1,-1,1), P(-1,-1,1),
               P(-1,1,-1), P(1,1,-1), P(1,1,1), P(-1,1,1)];
    this.quad(v[4], v[7], v[6], v[5], color);   // top
    this.quad(v[0], v[1], v[2], v[3], color);   // bottom
    this.quad(v[0], v[4], v[5], v[1], color);
    this.quad(v[1], v[5], v[6], v[2], color);
    this.quad(v[2], v[6], v[7], v[3], color);
    this.quad(v[3], v[7], v[4], v[0], color);
  }
  /** The accumulated triangles as a geometry, for a caller supplying its own
   *  material - or several meshes sharing one buffer, which is how a wheel rim
   *  is four wheels' worth of rim without being four geometries. */
  toGeometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeVertexNormals();
    return g;
  }
  toMesh(material) { return new THREE.Mesh(this.toGeometry(), material); }
}

/**
 * A MeshBuf that keeps nothing: what `buildTrack` draws into when there is no
 * browser to draw.
 *
 * The anti-cheat (`verify.py`) runs this exact file in QuickJS to re-drive a
 * lap, and all it needs from a track is the collider. Every `solid`, `bright`
 * and `soft` write is picture - buildings, fences, water, the far city - and
 * in QuickJS it was only ever filled and thrown away. Baku's city ran the
 * engine out of memory doing that. Collision goes into `col` beside these
 * writes, never through them, so skipping them cannot change what a car hits:
 * `test_scenery.py` pins every track's collider count and is unchanged.
 */
class NullBuf extends MeshBuf {
  tri() {}
  triV() {}
}

/**
 * Falling and running water, moved in the fragment shader: no geometry changes
 * and nothing here reaches the simulation.
 *
 * A corner's color is not a color. For a fall, facing z: red is how far it has
 * dropped, 64 units at full, green how ragged it is, blue how far down
 * as a fraction. Green at full is a river running toward +z, and red its tone.
 */
function flowing(buf) {
  const t = { value: 0 };
  const m = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true });
  m.forceSinglePass = true;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uFlow = t;
    sh.vertexShader = 'varying vec3 vFlow;\n' + sh.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\nvFlow = (modelMatrix * vec4(position, 1.0)).xyz;');
    sh.fragmentShader = `uniform float uFlow; varying vec3 vFlow;
      float fh(vec2 p) { p = fract(p * vec2(0.1031, 0.1130)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 7.13); }
      float fn(vec2 p) { vec2 i = floor(p), f = fract(p); f *= f * (3.0 - 2.0 * f);
        return mix(mix(fh(i), fh(i + vec2(1, 0)), f.x), mix(fh(i + vec2(0, 1)), fh(i + vec2(1, 1)), f.x), f.y); }
      ` + sh.fragmentShader.replace('#include <color_fragment>', `
      vec3 deep = vec3(0.10, 0.30, 0.38), pale = vec3(0.30, 0.60, 0.76), white = vec3(0.86, 0.95, 1.0);
      if (vColor.g > 0.99) {
        vec2 q = vec2(vFlow.x + 0.8 * sin(vFlow.z * 0.16), vFlow.z * 0.16 - uFlow * 1.5);
        float a = fn(q * vec2(0.45, 0.7)), b = fn(q * vec2(1.5, 1.3) + 40.0);
        float line = 1.0 - abs(2.0 * fn(q * vec2(0.8, 0.9) + 90.0) - 1.0);
        diffuseColor.rgb = mix(mix(deep, pale, clamp(vColor.r * 1.3 + 0.5 * (a - 0.5), 0.0, 1.0)), white,
                               smoothstep(0.90, 0.98, line) * smoothstep(0.45, 0.75, b) * 0.8);
      } else {
        // Time since this water left the lip, so it stretches as it speeds up.
        float q = uFlow * 1.7 - sqrt(vColor.r * 64.0 + 1.0) * 0.62, v = vColor.b;
        float x = vFlow.x + vFlow.z * 0.35 + 0.5 * sin(q * 1.3 + vFlow.x * 0.5) * v;
        float w = 0.5 * fn(vec2(x * 0.8, q * 1.6)) + 0.3 * fn(vec2(x * 2.3 + 17.0, q * 2.7)) + 0.2 * fn(vec2(x * 6.0 + 51.0, q * 4.0));
        float gap = vColor.g * smoothstep(0.06, 0.45, v);
        diffuseColor.a = smoothstep(gap - 0.05, gap + 0.05, w + 0.04);
        if (diffuseColor.a < 0.04) discard;
        diffuseColor.rgb = mix(pale, white, smoothstep(0.34, 0.84, w + 0.2 * v));
      }`);
  };
  const mesh = buf.toMesh(m);
  mesh.onBeforeRender = () => { t.value = performance.now() / 1000 % 2000; };
  return mesh;
}

/**
 * A MeshBuf for the track itself, which is hundreds of thousands of triangles.
 *
 * Same calls, same bytes out. It writes into typed arrays that double when they
 * fill, where `MeshBuf` grows two ordinary ones and then copies both, and it
 * works its normals out over the raw array with the arithmetic (and the 32-bit
 * rounding) `computeVertexNormals` does through vector objects. Browser only,
 * so what `verify.py` re-drives a lap on never comes through here.
 */
class TrackBuf extends MeshBuf {
  constructor() {
    super();
    this.n = 0;                          // floats written, to each array
    this._p = new Float32Array(9 * 1024);
    this._c = new Float32Array(9 * 1024);
  }
  get pos() { return this._p.subarray(0, this.n); }
  set pos(v) { this._p = v; }
  get col() { return this._c.subarray(0, this.n); }
  set col(v) { this._c = v; }
  _room() {
    if (this.n + 9 <= this._p.length) return;
    const p = new Float32Array(this._p.length * 2), c = new Float32Array(p.length);
    p.set(this._p); c.set(this._c);
    this._p = p; this._c = c;
  }
  tri(a, b, c, color) { this.triV(a, b, c, color, color, color); }
  triV(a, b, c, ca, cb, cc) {
    this._room();
    const p = this._p, k = this._c;
    let i = this.n;
    p[i] = a[0]; p[i + 1] = a[1]; p[i + 2] = a[2];
    k[i] = ((ca >> 16) & 255) / 255; k[i + 1] = ((ca >> 8) & 255) / 255; k[i + 2] = (ca & 255) / 255;
    i += 3;
    p[i] = b[0]; p[i + 1] = b[1]; p[i + 2] = b[2];
    k[i] = ((cb >> 16) & 255) / 255; k[i + 1] = ((cb >> 8) & 255) / 255; k[i + 2] = (cb & 255) / 255;
    i += 3;
    p[i] = c[0]; p[i + 1] = c[1]; p[i + 2] = c[2];
    k[i] = ((cc >> 16) & 255) / 255; k[i + 1] = ((cc >> 8) & 255) / 255; k[i + 2] = (cc & 255) / 255;
    this.n += 9;
  }
  toGeometry() {
    const p = this._p.slice(0, this.n), f = Math.fround;
    const nrm = new Float32Array(this.n);
    for (let i = 0; i < p.length; i += 9) {
      const bx = p[i + 3], by = p[i + 4], bz = p[i + 5];
      const ux = p[i + 6] - bx, uy = p[i + 7] - by, uz = p[i + 8] - bz;
      const vx = p[i] - bx, vy = p[i + 1] - by, vz = p[i + 2] - bz;
      const x = f(uy * vz - uz * vy), y = f(uz * vx - ux * vz), z = f(ux * vy - uy * vx);
      const s = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
      nrm[i] = nrm[i + 3] = nrm[i + 6] = x * s;
      nrm[i + 1] = nrm[i + 4] = nrm[i + 7] = y * s;
      nrm[i + 2] = nrm[i + 5] = nrm[i + 8] = z * s;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    g.setAttribute('color', new THREE.BufferAttribute(this._c.slice(0, this.n), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    return g;
  }
}

const THICK = 0.9;      // depth of the tarmac slab under the road surface
const RAIL_H = 1.15;    // barrier height
const KERB_W = 0.7;     // width of the painted stripe along each edge

export function buildTrack(track, T) {
  const CELL = T.CELL;
  const pal = palette(track);
  const group = new THREE.Group();
  const col = new Collider(CELL);
  // No DOM means the anti-cheat, which needs the collider and none of this.
  const Buf = typeof document === 'undefined' ? NullBuf : TrackBuf;
  const solid = new Buf();     // flat-shaded, receives light
  const bright = new Buf();    // unlit accents: kerbs, gate banners
  const soft = new Buf();      // lit but translucent: cloud
  const glass = new Buf();     // lit and mostly clear: window panes
  const flow = new Buf();      // water that moves: see `flowing`
  const line = track.line;
  let minY = Infinity, maxY = -Infinity;
  const bbox = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };

  function note(p) {
    minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
    bbox.x0 = Math.min(bbox.x0, p[0]); bbox.x1 = Math.max(bbox.x1, p[0]);
    bbox.z0 = Math.min(bbox.z0, p[2]); bbox.z1 = Math.max(bbox.z1, p[2]);
  }

  // Walls get ONE collision quad, not two. The wall query derives its push-out
  // direction from the closest point on the triangle rather than from the stored
  // normal, so a single-sided quad stops a car arriving from either side. Adding
  // the back face as well used to make every contact fire twice with opposing
  // normals, which cancelled the car's velocity and scrubbed its speed twice per
  // step - it is what made rails inside a corkscrew undrivable. The *mesh* still
  // gets both faces, so nothing looks hollow.
  //
  // The offset is along the road's own normal rather than world up, so a barrier
  // on the inverted part of a corkscrew still stands off the road.
  function wallStrip(p0, p1, n0, n1, height, color) {
    const at = [p0[0] + n0[0] * height, p0[1] + n0[1] * height, p0[2] + n0[2] * height];
    const bt = [p1[0] + n1[0] * height, p1[1] + n1[1] * height, p1[2] + n1[2] * height];
    col.addQuad(p0, p1, bt, at, KIND.WALL);
    solid.quad(p0, p1, bt, at, color);
    solid.quad(at, bt, p1, p0, color);
  }

  // A drawn box that is also solid: the five faces a car can reach, as WALL.
  // Same single-sided rule as wallStrip - the wall query works out its push-out
  // direction from the closest point on the triangle, so one face per side is
  // both necessary and sufficient.
  function solidBox(cx, cy, cz, hx, hy, hz, color) {
    solid.box(cx, cy, cz, hx, hy, hz, color);
    const P = (sx, sy, sz) => [cx + sx * hx, cy + sy * hy, cz + sz * hz];
    const v = [P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1),
               P(-1, 1, -1), P(1, 1, -1), P(1, 1, 1), P(-1, 1, 1)];
    col.addQuad(v[4], v[7], v[6], v[5], KIND.WALL);   // top
    col.addQuad(v[0], v[4], v[5], v[1], KIND.WALL);
    col.addQuad(v[1], v[5], v[6], v[2], KIND.WALL);
    col.addQuad(v[2], v[6], v[7], v[3], KIND.WALL);
    col.addQuad(v[3], v[7], v[4], v[0], KIND.WALL);
  }

  // Where the surface is at lateral `u` (-1..+1) across a station. A flat
  // station is the plane it always was; a profiled one - a half-pipe, a banked
  // wall - lifts the point along its own normal by the station's baked samples.
  // Those samples come from tracks.py so there is exactly one description of
  // any track's cross-section, and it is the one the lap-time model measured.
  const riseAt = (e, u) => {
    const pf = e.pf;
    if (!pf) return 0;
    if (u <= pf[0][0]) return pf[0][1];
    for (let j = 0; j + 1 < pf.length; j++) {
      const [u0, r0] = pf[j], [u1, r1] = pf[j + 1];
      if (u <= u1) return u1 <= u0 ? r0 : r0 + (r1 - r0) * (u - u0) / (u1 - u0);
    }
    return pf[pf.length - 1][1];
  };
  const surf = (e, u) => {
    const r = riseAt(e, u);
    return [e.p[0] + e.lat[0] * u * e.hw + e.n[0] * r,
            e.p[1] + e.lat[1] * u * e.hw + e.n[1] * r,
            e.p[2] + e.lat[2] * u * e.hw + e.n[2] * r];
  };
  // The lateral samples to build a pair of stations across. A flat pair is the
  // two edges it always was - one quad, exactly as before - so nothing about a
  // track without pipes changes, down to the vertex order.
  const spanOf = (a, b) => {
    const pf = a.pf || b.pf;
    if (pf) return pf.map(s => s[0]);
    // Rainbow Road shades its road across the width as well as along it, and a
    // single quad has one colour, so its flat sections are split into lanes
    // purely to have something to put a gradient on. Every other track gets the
    // two edges it always had - one quad, same vertex order, no change at all.
    if (pal.rainbow || pal.mud || pal.frost) {
      const n = pal.rainbowLanes || 8;
      return Array.from({ length: n + 1 }, (_, k) => -1 + 2 * k / n);
    }
    return [-1, 1];
  };

  // Edge points of the road at a station, and the same points lifted a hair
  // along the normal for the painted kerb (which is drawn, never collided).
  const edge = (e, s) => surf(e, s);
  const inset = (e, s, d) => {
    const u = s * (e.hw - d) / e.hw;
    const p = surf(e, u);
    return [p[0] + e.n[0] * 0.05, p[1] + e.n[1] * 0.05, p[2] + e.n[2] * 0.05];
  };
  const sink = (p, e, d) => [p[0] - e.n[0] * d, p[1] - e.n[1] * d, p[2] - e.n[2] * d];

  // Rainbow Road's surface is drawn unlit and swept through the spectrum along
  // its length, so it glows against a violet sky instead of being dimmed by a
  // key light that is barely there.
  //
  // Two gradients, not one. Along the road `pal.rainbow` degrees of hue per
  // station gives a slow wash - hard bands were tried first and are too loud,
  // and a *fast* per-station sweep was tried before that and read as a flat
  // carpet, because a gradient with no shading across it has no shape. Across
  // the road the lightness falls off toward the kerbs and the saturation comes
  // up, which is what gives the ribbon a lit centre and a deep edge; the small
  // hue skew either side is the iridescence, and it is what stops the two
  // halves of the road looking like one flat colour.
  const roadColor = (i, u) => {
    // A cap is not tarmac and must not be striped like it: the alternating
    // every-four-stations shade below is what makes a long road read as moving,
    // and on a fourteen-unit disc it is one band across the middle of the
    // mushroom, which reads as a join rather than as a cap.
    if (line[i] && line[i].bn) {
      return pal.cap != null ? pal.cap : 0xc4342c;
    }
    if (pal.mud || pal.frost) return pal.road;
    if (!pal.rainbow) return i % 8 < 4 ? pal.road : shade(pal.road, 0.045);
    const a = Math.abs(u);
    const h = (i * pal.rainbow) / 360 + 0.038 * u;
    return hsl((h % 1 + 1) % 1, Math.min(1, 0.70 + 0.24 * a), 0.62 - 0.19 * a * a);
  };
  const roadBuf = pal.rainbow ? bright : solid;

  // ---- boost pads ---------------------------------------------------------
  // A pad has to be readable from far enough back to aim at, on a road whose
  // colour is the track's business - so it is drawn rather than tinted: a dark
  // inset panel to lift it off the tarmac, and chevrons pointing the way you
  // are going. Both go in the `bright` buffer, so a pad glows on Spiral
  // Ascent's midnight road exactly as it does in daylight and needs no light of
  // its own.
  //
  // Everything is built in the station pair's own (u, s) space and lifted along
  // the *road's* normal, not world up, which is what makes a pad on the wall of
  // a loop lie flat on the wall.
  const PAD_LIFT = 0.03, CHEV_LIFT = 0.05;
  const PAD_LANES = 8;          // lateral strips a chevron is drawn from
  // A chevron is drawn across CHEV_SPAN stations rather than between one pair
  // of them, and that is the whole reason it reads as an arrow. Stations are
  // 3.5 units apart and the road is 12 to 14 wide, so a V confined to a single
  // gap can rake its arms back by at most a couple of units across six of
  // width - which from behind the car is a *straight line*, drawn three times.
  // Over two gaps the tip is four units up the road from the arms and it is
  // unmistakably pointing somewhere.
  const CHEV_SPAN = 2;          // stations a single chevron is drawn across
  const CHEV_EVERY = 2;         // stations between one chevron and the next
  const padPt = (a, b, u, s, lift) => {
    const p = surf(a, u), q = surf(b, u);
    const out = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      out[k] = p[k] + (q[k] - p[k]) * s
               + (a.n[k] + (b.n[k] - a.n[k]) * s) * lift;
    }
    return out;
  };
  function padStrip(i) {
    const a = line[i], b = line[i + 1];
    const base = pal.padBase != null ? pal.padBase : 0x101828;
    const glow = pal.pad != null ? pal.pad : 0x62f0ff;
    // The panel stops short of the kerb, or it fights the painted stripe that
    // is already there and the edge of the pad reads as a lane marking.
    const w = 0.86;
    bright.quad(padPt(a, b, -w, 0, PAD_LIFT), padPt(a, b, w, 0, PAD_LIFT),
                padPt(a, b, w, 1, PAD_LIFT), padPt(a, b, -w, 1, PAD_LIFT), base);
    if (i % CHEV_EVERY) return;
    // The whole chevron has to fit inside the pad, or the arms of the last one
    // hang off the end and there is a cyan V painted on ordinary road.
    for (let k = 0; k <= CHEV_SPAN; k++) if (!line[i + k] || !line[i + k].bp) return;
    const far = line[i + CHEV_SPAN];
    // A V pointing the way you are travelling: the tip is furthest along the
    // road and the arms rake back toward the kerbs. Drawn as lateral strips
    // because a quad has one colour and the shape is easier to keep on the
    // surface than to fold out of two big triangles.
    const TIP = 0.92, RAKE = 0.62, THICK_S = 0.17;
    for (let j = 0; j < PAD_LANES; j++) {
      const u0 = -w + 2 * w * j / PAD_LANES, u1 = -w + 2 * w * (j + 1) / PAD_LANES;
      const s0 = TIP - Math.abs(u0) * RAKE, s1 = TIP - Math.abs(u1) * RAKE;
      bright.quad(padPt(a, far, u0, s0, CHEV_LIFT), padPt(a, far, u1, s1, CHEV_LIFT),
                  padPt(a, far, u1, s1 - THICK_S, CHEV_LIFT),
                  padPt(a, far, u0, s0 - THICK_S, CHEV_LIFT), glow);
    }
  }

  // ---- mushroom caps ------------------------------------------------------
  // The whole mushroom is here, and that is the second version of this. The
  // first drew only the spots, per *station pair*, and left the rim, the gills
  // and the stalk to the one track that had caps on it. Two things were wrong
  // with that and they are the same thing twice.
  //
  // **A cap has to be drawn as one object, because that is what it is.** Per
  // pair, the widest thing you can know about is two stations of a 13-wide road
  // - so the top of the cap was the road strip itself, and a straight-edged
  // strip sitting on a round disc reads as *a square tile planted on a
  // mushroom*, which is exactly what it looked like. The top is now a filled
  // ellipse wider than the road, drawn once per run, so the silhouette from
  // above is a circle and the road is buried inside it.
  //
  // **A pattern needs the whole cap to be a pattern at all.** Spots hashed per
  // pair cannot be anything but noise: there is no frame in which to place a
  // ring, so they came out as scattered lozenges. They are two concentric
  // interleaved rings in the cap's own polar frame now, which is what an
  // Amanita actually does and the only version of this that looks designed.
  //
  // And it belongs in the engine rather than in a track's `scenery.js` for the
  // Costco's reason: the rim and the top have to agree about the cap's radius,
  // and two files cannot hold one number.
  const CAP_OVER = 1.86;   // rim radius across, as a multiple of the half width
  const CAP_NOSE = 7.0;    // how far the cap runs past the road's ends
  // Nearly circular by construction: with a 26-unit run those two put the cap at
  // 20 along by 22 across. A cap twice as long as it is wide reads as a lozenge
  // however well it is shaded, and roundness is the whole tell of a mushroom.
  const CAP_SINK = 0.12;   // top's drop under the road, so the two never fight
  // The dome, as (radius, depth below the top) - a quarter-ellipse rolling into a
  // slight flare at the lip. One straight band from the top edge to the rim was
  // the first go and it is nearly vertical, which reads as a **drum**: the cap
  // needs a shoulder to be a cap.
  //
  // Hand-sampled rather than computed, and the samples are bunched where they
  // are for a reason: the road is 15.5 wide against a 22-wide cap, so everything
  // inside about r=0.54 is *under the road* and never seen. The shoulder from
  // there out to the rim is the entire visible profile, so that is where the
  // detail goes.
  const CAP_PROFILE = [[0.00, 0.00], [0.52, 0.08], [0.78, 0.38],
                       [0.93, 1.00], [1.02, 2.20], [1.06, 4.20]];
  const CAP_UNDER = 6.4;   // from the rim in and down to the top of the stalk
  const CAP_SEG = 24;      // segments round a cap
  const STALK_TOP = 0.30, STALK_BOT = 0.20, STALK_DROP = 46.0;
  const SPOT_LIFT = 0.07;  // spots ride over the road, not under it
  const SPOT_SEG = 9;      // segments per spot; odd, so no two edges are parallel
  // The pattern. Two rings, counts coprime-ish and offset by half a step so they
  // interleave instead of lining up into spokes, and the outer spots smaller -
  // which is both what a cap does and what stops the rim looking crowded.
  const SPOTS = [{ r: 0.40, n: 6, size: 0.115, phase: 0.0 },
                 { r: 0.72, n: 10, size: 0.088, phase: Math.PI / 10 }];

  function mushroom(i0, i1) {
    const a = line[i0].p, b = line[i1].p;
    const mid = line[(i0 + i1) >> 1];
    const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2, cz = (a[2] + b[2]) / 2;
    let fx = b[0] - a[0], fz = b[2] - a[2];
    const fl = Math.hypot(fx, fz) || 1;
    fx /= fl; fz /= fl;
    const lx = mid.lat[0], lz = mid.lat[2];
    const rl = fl / 2 + CAP_NOSE, rw = mid.hw * CAP_OVER;
    const red = pal.cap != null ? pal.cap : 0xc4342c;
    const gill = pal.capStalk != null ? pal.capStalk : 0xe8dcbe;

    // A point at polar (th, k) on the cap, at height y.
    const P = (th, k, y) => {
      const u = Math.cos(th) * rl * k, v = Math.sin(th) * rw * k;
      return [cx + fx * u + lx * v, y, cz + fz * u + lz * v];
    };
    const topY = cy - CAP_SINK;
    const last = CAP_PROFILE[CAP_PROFILE.length - 1];
    const rimY = topY - last[1];
    const gillY = rimY - CAP_UNDER;

    for (let s = 0; s < CAP_SEG; s++) {
      const t0 = (s / CAP_SEG) * Math.PI * 2, t1 = ((s + 1) / CAP_SEG) * Math.PI * 2;
      // Shaded off the angle to the light's azimuth, because there are no shadow
      // maps here and twenty-four facets at one colour is a coin, not a dome.
      const k0 = 0.5 + 0.5 * Math.cos(t0 - 2.15);
      // The crown, as a fan from the centre. This is the fix for the square tile:
      // it fills everything between the road's straight edges and the round rim.
      //
      // **`t1` before `t0`, and a fan does not wind like the bands below it.**
      // With `lat` as road-right and `n` as up, `n x lat` is forward - so going
      // centre, t0, t1 in this frame produces a *downward* normal, and `solid` is
      // `MeshLambertMaterial`, which is `FrontSide`. Wound the other way the whole
      // top is culled from above and you look straight through the cap at its own
      // gills and stalk: the mushroom came out as a cream ring with a grey ellipse
      // in the middle of it and nothing said a word. Same trap as Spa's invisible
      // pit building, and the reason `docs/track-defects.md` says to copy the
      // engine's own ground-quad winding rather than reason it out.
      const [r1, d1] = CAP_PROFILE[1];
      solid.quad(P(0, 0, topY), P(t1, r1, topY - d1), P(t0, r1, topY - d1),
                 P(0, 0, topY), shade(red, -0.02 + 0.20 * k0));
      // ...and then the shoulder, band by band down to the lip. These *do* wind
      // like side walls - t0 to t1, then back along the next ring - which is the
      // one pattern in here that was right the first time.
      for (let m = 1; m + 1 < CAP_PROFILE.length; m++) {
        const [ra, da] = CAP_PROFILE[m], [rb, db] = CAP_PROFILE[m + 1];
        solid.quad(P(t0, ra, topY - da), P(t1, ra, topY - da),
                   P(t1, rb, topY - db), P(t0, rb, topY - db),
                   shade(red, -0.02 - 0.075 * m + 0.22 * k0));
      }
      // `bright` because these face down: a downward quad gets nothing from a key
      // light overhead and only the hemisphere's ground colour from below, and
      // these hang over a gorge with nothing under them to bounce - so a
      // "correctly" lit gill is very nearly black. Costco's ceiling, again.
      bright.quad(P(t0, last[0], rimY), P(t1, last[0], rimY),
                  P(t1, STALK_TOP, gillY), P(t0, STALK_TOP, gillY), gill);
      // The stalk, tapered and carried down into the fog rather than landing on
      // anything. Parallel sides read as a pipe.
      solid.quad(P(t0, STALK_TOP, gillY), P(t1, STALK_TOP, gillY),
                 P(t1, STALK_BOT, gillY - STALK_DROP),
                 P(t0, STALK_BOT, gillY - STALK_DROP),
                 shade(gill, -0.34 + 0.20 * k0));
    }

    // The spots, last, so they sit over both the crown and the road.
    const dot = pal.capSpot != null ? pal.capSpot : 0xf0e6cd;
    for (const ring of SPOTS) {
      for (let q = 0; q < ring.n; q++) {
        const th = ring.phase + (q / ring.n) * Math.PI * 2;
        const ox = Math.cos(th) * rl * ring.r, ov = Math.sin(th) * rw * ring.r;
        // A fan of SPOT_SEG, not a pair of trapezoids. Six vertices reads as a
        // hexagon from the car - you can count the sides - and these are the most
        // looked-at marks on the track. A fan is also winding-proof, which two
        // hand-wound trapezoids are not.
        const at = (m) => {
          const p = (m / SPOT_SEG) * Math.PI * 2;
          return [cx + fx * (ox + Math.cos(p) * rl * ring.size)
                     + lx * (ov + Math.sin(p) * rw * ring.size),
                  cy + SPOT_LIFT,
                  cz + fz * (ox + Math.cos(p) * rl * ring.size)
                     + lz * (ov + Math.sin(p) * rw * ring.size)];
        };
        const mid = [cx + fx * ox + lx * ov, cy + SPOT_LIFT, cz + fz * ox + lz * ov];
        for (let m = 0; m < SPOT_SEG; m++) {
          bright.quad(mid, at(m + 1), at(m), mid, dot);
        }
      }
    }
  }

  // ---- the road: one strip of quads between consecutive stations -----------
  //
  // This loop is the entire track geometry. Everything the old grid version
  // needed a separate branch for - straights, corners, ramps, kicker lips,
  // loops, bridges - is the same four vertices here, because the stations
  // already carry the position, the normal, the lateral axis and the width.
  //
  // A profiled station (a half-pipe, a banked wall) is the one thing that is
  // not four vertices: it is the quads between one station's cross-section
  // samples and the next one's. That is still this loop and still ROAD quads,
  // which is why a car can drive up the wall of a pipe with nothing in the
  // physics knowing pipes exist - the ground query finds the closest surface
  // and steering is applied about its normal, exactly as it is inside a loop.
  // Where `pal.mud` left standing water: round pools laid on the road, and the
  // list render.js splashes from. Visual only.
  const puddles = [];
  if (pal.mud) {
    const every = pal.mud.every || 46;
    const water = pal.mud.puddle != null ? pal.mud.puddle : shade(pal.road, -0.5);
    const wetMud = shade(pal.road, -0.34), dry = shade(pal.road, -0.16);
    const glint = shade(water, 0.22);
    const N = 26;
    // One pool: a lumpy outline, long in the direction of travel, the way water
    // sits in a rut.
    const lay = (e, f, c, r, stretch, seed) => {
      const ph = [0, 1, 2].map(j => mudHash(seed, 20 + j) * 6.28);
      const ring = (scale, lift) => Array.from({ length: N }, (_, j) => {
        const t = j / N * Math.PI * 2;
        const rr = r * scale * (0.8 + 0.2 * Math.sin(2 * t + ph[0])
          + 0.15 * Math.sin(3 * t + ph[1]) + 0.09 * Math.sin(5 * t + ph[2]));
        const x = Math.cos(t) * rr * stretch, z = Math.sin(t) * rr;
        return [c[0] + f[0] * x + e.lat[0] * z + e.n[0] * lift,
                c[1] + f[1] * x + e.lat[1] * z + e.n[1] * lift,
                c[2] + f[2] * x + e.lat[2] * z + e.n[2] * lift];
      });
      const rim = ring(1.2, 0.1), pool = ring(1, 0.13);
      const mid = [c[0] + e.n[0] * 0.13, c[1] + e.n[1] * 0.13, c[2] + e.n[2] * 0.13];
      for (let j = 0; j < N; j++) {
        const j2 = (j + 1) % N;
        roadBuf.quadV(rim[j], rim[j2], pool[j2], pool[j], dry, dry, wetMud, wetMud);
        roadBuf.quadV(pool[j2], pool[j], rim[j], rim[j2], wetMud, wetMud, dry, dry);
        roadBuf.triV(mid, pool[j], pool[j2], glint, water, water);
        roadBuf.triV(mid, pool[j2], pool[j], glint, water, water);
      }
      puddles.push([c[0], c[1], c[2], r * stretch]);
    };
    let d = 0, next = pal.mud.first != null ? pal.mud.first : 30, k = 0;
    for (let i = 3; i + 3 < line.length; i++) {
      const e = line[i], pr = line[i - 2], nx = line[i + 2];
      d += Math.hypot(e.p[0] - line[i - 1].p[0], e.p[2] - line[i - 1].p[2]);
      if (d < next) continue;
      // Level-ish, on the ground, and not where the grade is changing: a flat
      // pool across a crest would cut into the road.
      if (e.air || e.bp || e.bn || e.skin || e.grid || pr.air || nx.air || e.n[1] < 0.9
          || Math.abs(pr.p[1] - 2 * e.p[1] + nx.p[1]) > 0.1) continue;
      k++;
      next = d + every * (0.55 + mudHash(k, 11) * 0.9);
      const r = Math.min(1.1 + mudHash(k, 12) * 1.2, e.hw * 0.3);
      const stretch = 1.6 + mudHash(k, 16) * 0.9;
      const u = (mudHash(k, 13) * 2 - 1) * Math.max(0, 1 - (r * 2.4 + 0.8) / e.hw);
      let f = [nx.p[0] - pr.p[0], nx.p[1] - pr.p[1], nx.p[2] - pr.p[2]];
      const fl = Math.hypot(f[0], f[1], f[2]) || 1;
      f = [f[0] / fl, f[1] / fl, f[2] / fl];
      const c = surf(e, u);
      lay(e, f, c, r, stretch, k);
      // Often a smaller one beside it.
      if (mudHash(k, 17) > 0.4) {
        const side = u > 0 ? -1 : 1, off = r * 1.5 + 0.5, along = (mudHash(k, 18) - 0.5) * 3;
        lay(e, f, [c[0] + e.lat[0] * side * off + f[0] * along, c[1] + e.lat[1] * side * off,
                   c[2] + e.lat[2] * side * off + f[2] * along], r * 0.55, stretch * 0.8, k + 500);
      }
    }
  }
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1];
    if (a.air || b.air) continue;          // a gap: no road, by construction

    const aL = edge(a, -1), aR = edge(a, 1);
    const bL = edge(b, -1), bR = edge(b, 1);
    const span = spanOf(a, b);
    for (let j = 0; j + 1 < span.length; j++) {
      const u0 = span[j], u1 = span[j + 1];
      const p0 = surf(a, u0), p1 = surf(a, u1);
      const q0 = surf(b, u0), q1 = surf(b, u1);
      // Wound so the surface normal comes out along `n`, which is what lets the
      // ground query find the road while the car is upside down inside a
      // corkscrew - or high on the wall of a pipe.
      // Open terrain (`free`): the scenery's ground is the only surface, and the
      // ribbon is just where the gates hang and where the bots aim.
      if (!(track.free && a.skin)) col.addQuad(p0, p1, q1, q0,
                  a.bp ? KIND.BOOST : a.bn ? KIND.BOUNCE
                  : track.surface === 'ice' ? KIND.ICE : KIND.ROAD);
      if (a.skin) continue;
      if ((pal.mud || pal.frost) && !a.bn) {
        // Two steps along and a colour per vertex, so the patches blend
        // instead of tiling. Drawn only: the collider quad above is unchanged.
        const L3 = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t,
                                 p[2] + (q[2] - p[2]) * t];
        for (let k = 0; k < 2; k++) {
          const t0 = k / 2, t1 = (k + 1) / 2;
          roadBuf.quadV(L3(p0, q0, t0), L3(p1, q1, t0), L3(p1, q1, t1), L3(p0, q0, t1),
                        mudColor(pal, i + t0, u0), mudColor(pal, i + t0, u1),
                        mudColor(pal, i + t1, u1), mudColor(pal, i + t1, u0));
        }
      } else {
        roadBuf.quad(p0, p1, q1, q0, roadColor(i, (u0 + u1) / 2));
      }
    }
    if (a.bp) padStrip(i);
    // **`skin`: the collider quad above and nothing else.** The stations are
    // flagged by `Builder.skin` to say that this stretch of road is the back of
    // something the scenery builds, so the engine draws no surface, no slab, no
    // flank and no kerb here - the scenery draws all of it, and its crown is
    // built through these same station points, so what you see and what the car
    // stands on are one surface. The collider quad stays because it is the one
    // guarantee that does not depend on a track's own file being right: the
    // centre of the road is solid whatever the scenery does or fails to do.
    if (track.free) { note(aL); note(aR); }   // the kill line and the map need the extent
    if (a.skin) continue;
    note(aL); note(aR);

    // Underside: the slab, so the track reads as solid edge-on and from below.
    // It follows the cross-section rather than cutting straight across, or a
    // half-pipe seen from below is a flat plate with a trough floating in it.
    const aLu = sink(aL, a, THICK), aRu = sink(aR, a, THICK);
    const bLu = sink(bL, b, THICK), bRu = sink(bR, b, THICK);
    const under = shade(pal.road, -0.34);
    for (let j = 0; j + 1 < span.length; j++) {
      const u0 = span[j], u1 = span[j + 1];
      solid.quad(sink(surf(b, u0), b, THICK), sink(surf(b, u1), b, THICK),
                 sink(surf(a, u1), a, THICK), sink(surf(a, u0), a, THICK), under);
    }
    solid.quad(aL, bL, bLu, aLu, shade(pal.road, -0.16));   // left flank
    solid.quad(bR, aR, aRu, bRu, shade(pal.road, -0.16));   // right flank

    // Kerbs: painted stripes just inside each edge, alternating colour - but not
    // on a mushroom cap, for the same reason its road quads are not striped
    // tarmac either. A kerb is a marking painted at the edge of a *road*, and a
    // cap is a thing growing out of a gorge: rumble strips down both sides of one
    // read as a red road with a mushroom's colours rather than as a mushroom.
    if (!a.bn) {
      const stripe = (i % 4 < 2) ? pal.kerb : pal.kerb2;
      bright.quad(inset(a, -1, 0), inset(b, -1, 0),
                  inset(b, -1, KERB_W), inset(a, -1, KERB_W), stripe);
      bright.quad(inset(a, 1, KERB_W), inset(b, 1, KERB_W),
                  inset(b, 1, 0), inset(a, 1, 0), stripe);
    }

    if (a.wl && b.wl) wallStrip(aL, bL, a.n, b.n, RAIL_H, pal.rail);
    if (a.wr && b.wr) wallStrip(aR, bR, a.n, b.n, RAIL_H, pal.rail);

    // Where the road stops dead - the lip of a jump - paint the end face so you
    // can see exactly where it goes. Not on a cap: the flared rim under it
    // already says where the mushroom ends, far better than a stripe does, and
    // `pal.deco` over `pal.cap` is a warm bar on a red disc - too low-contrast to
    // inform anybody and just loud enough to look like a mistake.
    if (i + 2 < line.length && line[i + 2].air && !a.bn) {
      solid.quad(bL, bR, bRu, bLu, shade(pal.deco, -0.1));
      bright.quad(inset(b, -1, 0), inset(b, 1, 0),
                  sink(inset(b, 1, 0), b, 0.4), sink(inset(b, -1, 0), b, 0.4), pal.deco);
    }
  }

  // One mushroom per maximal run of cap stations. A separate pass rather than a
  // branch inside the road loop, because a cap is one object spanning seven or
  // eight station pairs and the road loop's whole subject is a single pair.
  //
  // **`caps: 0` draws none of it and changes nothing a car can feel.** The whole
  // mushroom is `solid` and `bright`; the only collider quads over a `bn` run are
  // the road's own, written by the road loop, so a track can take the physics
  // without the toadstool. BOO! needs exactly that - a bounce pad on a chapel
  // floor is a ghost shoving the car up, and a forty-six unit stalk through the
  // nave is not. Same shape as `legs`, and an opt-out, so no existing track moves.
  const caps = pal.caps != null ? pal.caps : 1;
  for (let i = 0; caps && i < line.length; i++) {
    if (!line[i].bn) continue;
    let j = i;
    while (j + 1 < line.length && line[j + 1].bn) j++;
    mushroom(i, j);
    i = j;
  }

  // ---- supports -----------------------------------------------------------
  // A pair of legs every so often, so an elevated road reads as built rather
  // than floating. Sparse on purpose: one every three stations turned every
  // raised section into a picket fence you could not see the track through.
  const groundY = track.ground != null ? track.ground : null;
  // Built here rather than down in the ground block because the supports, the
  // scenery and the trackside furniture all have to stand on it.
  // How far the run-off sits under the tarmac. `terrain.drop` lowers it for a
  // road that should lie flush in its ground.
  const GRASS_DROP = pal.terrain && pal.terrain.drop != null ? pal.terrain.drop : 1.2;
  const terrain = (groundY != null && pal.terrain)
    ? buildTerrain(track, CELL, bbox,
                   pal.terrain.apron != null ? pal.terrain.apron : 34, GRASS_DROP)
    : null;
  let armcoRuns = [];              // barrier polylines, for hanging boards on
  const signs = [];                // textured sponsor boards, batched per word
  // Is some lower part of the track underneath station `i`? The same question
  // `crossings` in tracks.py asks, asked here so a support can decline to stand
  // on a road. Neighbours along the ribbon are skipped, or every station is
  // "over" the one before it.
  const overRoad = (i) => {
    const e = line[i];
    const skip = Math.ceil(30 / (track.station || 3.5)) + 1;
    for (let j = 0; j < line.length; j++) {
      if (Math.abs(j - i) <= skip) continue;
      const o = line[j];
      if (o.air || o.p[1] > e.p[1] - 2) continue;
      const dx = o.p[0] - e.p[0], dz = o.p[2] - e.p[2];
      if (Math.hypot(dx, dz) < e.hw + o.hw + 2) return true;
    }
    return false;
  };
  // **How often a leg pair is drawn, in units, and `legs: 0` means never.**
  //
  // They exist so an elevated road reads as built rather than floating, which is
  // the right instinct on a trestle over a gorge and the wrong one for a road
  // that is *supposed* to be floating: on a track in open sky with nothing under
  // it, a rank of stilts descending into the void is answering a question
  // nobody asked, and it is the first thing anybody has ever complained about
  // here. Opt-out rather than opt-in, so no existing track moves.
  const legSpacing = pal.legs != null ? pal.legs : 26;
  const legEvery = legSpacing <= 0
    ? Infinity : Math.max(4, Math.round(legSpacing / (track.station || 3.5)));
  for (let i = Math.floor(legEvery / 2); i < line.length; i += legEvery) {
    const e = line[i];
    if (e.air || e.fix || e.pf) continue;       // nor under a pipe, whose edges
                                                // are walls rather than a deck
    if (e.n[1] < 0.7) continue;                 // not under a banked or rolled bit
    // On a terrain track the ground is right under the road, so `drop` comes
    // out around the ride height and the `< 1.5` test below skips the legs
    // entirely - which is correct: the road there is built on a hillside, not
    // held up in the air.
    //
    // A mushroom cap holds itself up. It is the one kind of road in the game
    // that is free-standing *by construction* - it is a cap on a stalk over a
    // gorge - so a trestle under one is a steel pier bolted to the underside of
    // a mushroom. On a void track `base` is a flat `e.p[1] - 16`, so every cap
    // was getting the full fifteen units of both posts and the cross-beam
    // hanging in the open air beneath it, which from the cap above reads as grey
    // structure poking up through the red.
    if (e.bn) continue;
    const base = terrain ? terrain.height(e.p[0], e.p[2])
               : groundY != null ? groundY : e.p[1] - 16;
    const drop = e.p[1] - THICK - base;
    if (drop < 1.5) continue;
    // A trestle stands on the ground, never on another part of the track. Until
    // one track put a car park on its own roof, road was only ever over *ground*
    // and this could not come up; the rooftop deck flies over four aisles, and
    // its legs came down straddling roads you drive along - a pair of pillars in
    // the middle of an aisle, and not even solid ones, since supports are drawn
    // and never collided. Where the deck is over floor the legs are right, so
    // this drops the pair rather than the whole run.
    if (overRoad(i)) continue;
    for (const s of [-1, 1]) {
      const p = edge(e, s * 0.7);
      solid.box(p[0], base + drop / 2, p[2], 0.62, drop / 2, 0.62,
                shade(pal.prop, -0.08));
    }
    // A cross-beam under the deck so the pair reads as one trestle - built
    // **across the road**, not as a world-axis box. An axis-aligned box sized
    // from the two leg tops is as long *along* a diagonal road as it is wide
    // across it, nine units on a twelve-wide road at 45 degrees, and on a steep
    // ramp nine units of level beam centred just under the surface comes
    // several units out through the uphill side: a wedge standing in the
    // middle of the road. Every daily with a diagonal climb had one.
    const l = edge(e, -0.7), r = edge(e, 0.7);
    const span = Math.hypot(r[0] - l[0], r[2] - l[2]) || 1;
    const ux = (r[0] - l[0]) / span, uz = (r[2] - l[2]) / span;
    const cx = (l[0] + r[0]) / 2, cy = e.p[1] - THICK - 0.5, cz = (l[2] + r[2]) / 2;
    const hu = span / 2 + 0.4, hf = 0.4, hy = 0.32;
    // Corners in the beam's own frame: u across the road, y up, f = u x y, so
    // the frame has the same handedness as x, y, z and `box`'s winding holds.
    const B = (su, sy, sf) => [cx + ux * su * hu - uz * sf * hf, cy + sy * hy,
                               cz + uz * su * hu + ux * sf * hf];
    const v = [B(-1, -1, -1), B(1, -1, -1), B(1, -1, 1), B(-1, -1, 1),
               B(-1, 1, -1), B(1, 1, -1), B(1, 1, 1), B(-1, 1, 1)];
    const beam = shade(pal.prop, -0.2);
    solid.quad(v[4], v[7], v[6], v[5], beam);
    solid.quad(v[0], v[1], v[2], v[3], beam);
    solid.quad(v[0], v[4], v[5], v[1], beam);
    solid.quad(v[1], v[5], v[6], v[2], beam);
    solid.quad(v[2], v[6], v[7], v[3], beam);
    solid.quad(v[3], v[7], v[4], v[0], beam);
  }
  // ---- gates --------------------------------------------------------------
  // Positions come from tracks.py, so the thing you drive through and the thing
  // the timer watches can never disagree.
  const gates = [];
  for (const g of track.gates) {
    const color = g.kind === 'start' ? 0xffffff
                : g.kind === 'finish' ? 0xe8453c : pal.deco;
    const st = line[g.si] || { n: [0, 1, 0] };
    const n = st.n;
    gates.push({ kind: g.kind, gi: g.gi, p: g.p, f: g.f, r: g.r, hw: g.hw, y: g.p[1],
                 wl: !!st.wl, wr: !!st.wr });
    if (g.kind !== 'start' && pal.gate === 'free') continue;   // tracks/free.js draws them
    if (g.kind === 'cp' && pal.gate === 'torii') { torii(g, n); continue; }
    // The posts are solid, so clipping a checkpoint on the way through costs you
    // the same as clipping a barrier. They sit just *outside* the kerb rather
    // than on it, so the full width of the road is still yours to use.
    const POST = 0.34;
    for (const s of [-1, 1]) {
      const off = s * (g.hw + POST + 0.1);
      const post = [g.p[0] + g.r[0] * off, g.p[1] + g.r[1] * off, g.p[2] + g.r[2] * off];
      solidBox(post[0] + n[0] * 1.9, post[1] + n[1] * 1.9, post[2] + n[2] * 1.9,
               POST, 1.9, POST, color);
    }
    const lift = (p, d) => [p[0] + n[0] * d, p[1] + n[1] * d, p[2] + n[2] * d];
    const L = [g.p[0] - g.r[0] * g.hw, g.p[1] - g.r[1] * g.hw, g.p[2] - g.r[2] * g.hw];
    const R = [g.p[0] + g.r[0] * g.hw, g.p[1] + g.r[1] * g.hw, g.p[2] + g.r[2] * g.hw];
    bright.quad(lift(L, 3.4), lift(R, 3.4), lift(R, 4.4), lift(L, 4.4), color);
    if (g.kind !== 'cp') {
      const w = 0.9;
      const back = (p) => [p[0] - g.f[0] * w + n[0] * 0.06,
                           p[1] - g.f[1] * w + n[1] * 0.06,
                           p[2] - g.f[2] * w + n[2] * 0.06];
      const fwd = (p) => [p[0] + g.f[0] * w + n[0] * 0.06,
                          p[1] + g.f[1] * w + n[1] * 0.06,
                          p[2] + g.f[2] * w + n[2] * 0.06];
      bright.quad(back(L), back(R), fwd(R), fwd(L), color);
    }
  }

  // A checkpoint as a torii (`pal.gate`). Posts are solid like the plain gate's;
  // the beams are all well over the car and drawn only. Both windings on every
  // face, because (r, n, f) is not guaranteed to be right-handed.
  function torii(g, n) {
    const at = (u, h, v) => [0, 1, 2].map((k) => g.p[k] + g.r[k] * u + n[k] * h + g.f[k] * v);
    const RED = 0xe00a02, INK = 0x24211f, GOLD = 0xd9a93a;
    const face = (a, b, c, d, color) => { solid.quad(a, b, c, d, color); solid.quad(a, d, c, b, color); };
    const box = (u, h, hu, hh, hv, color, hit) => {
      const P = (a, b, c) => at(u + a * hu, h + b * hh, c * hv);
      const v = [P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1),
                 P(-1, 1, -1), P(1, 1, -1), P(1, 1, 1), P(-1, 1, 1)];
      const quads = [[4, 7, 6, 5], [0, 1, 2, 3], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]];
      for (const [a, b, c, d] of quads) {
        face(v[a], v[b], v[c], v[d], color);
        if (hit) col.addQuad(v[a], v[b], v[c], v[d], KIND.WALL);
      }
    };
    const po = g.hw + 0.65;                        // post centre, clear of the kerb
    for (const s of [-1, 1]) {
      box(s * po, 3.2, 0.5, 4.4, 0.5, RED, true);   // hashira, into the run-off
      box(s * po, -0.2, 0.62, 1.0, 0.62, INK);      // kamaki, the black foot
    }
    box(0, 5.6, po + 1.3, 0.3, 0.3, RED);          // nuki, through the posts
    box(0, 6.55, 0.95, 0.72, 0.12, GOLD);          // gakuzuka, the plaque
    box(0, 6.55, 0.8, 0.56, 0.18, INK);
    box(0, 7.45, po + 1.9, 0.25, 0.42, RED);       // shimaki
    // kasagi: the black top lintel, swept so its ends turn up
    const L = po + 2.7, N = 16, HH = 0.36, HV = 0.6;
    const ring = [];
    for (let i = 0; i <= N; i++) {
      const u = -L + 2 * L * i / N, h = 8.06 + 0.95 * Math.pow(Math.abs(u) / L, 2.4);
      ring.push([at(u, h - HH, -HV), at(u, h - HH, HV), at(u, h + HH, HV), at(u, h + HH, -HV)]);
    }
    for (let i = 0; i < N; i++) {
      const a = ring[i], b = ring[i + 1];
      for (let k = 0; k < 4; k++) face(a[k], b[k], b[(k + 1) % 4], a[(k + 1) % 4], INK);
    }
    for (const e of [ring[0], ring[N]]) face(e[0], e[1], e[2], e[3], INK);
  }

  // --- ground / void -------------------------------------------------------
  const pad = CELL * 7;
  // A daily's cover is shot straight down onto the whole lap (`snapCover` in
  // game.js), so its ground and its scatter reach the edges of that frame -
  // otherwise the trees stop in a rectangle around the road with bare ground
  // beyond it. Dailies only, because nothing else is photographed that way.
  const world = groundY != null && (track.coverFrame || /^daily-/.test(track.slug || ''))
    ? coverFrame(bbox) : bbox;
  const gx0 = world.x0 - pad, gx1 = world.x1 + pad, gz0 = world.z0 - pad, gz1 = world.z1 + pad;
  let killY;
  if (groundY != null && pal.shore) {
    // A coast. The ground plane stops at the waterline instead of running to
    // the edge of the world, so what is past it is *nothing* - the sea is drawn
    // and never collided, and driving off the sand is a fall like any other
    // rather than a slow patch. Sand is still the run-off everywhere it exists,
    // which is the whole reason this is a ground track.
    const sh = pal.shore;
    const seaY = groundY - (sh.drop != null ? sh.drop : 3.0);
    // `axis` names the coordinate the waterline is a *value of*: 'z' means the
    // coast runs along x and the sea is everything past some z. `along` is the
    // way we march down the beach, `cross` is the way the water extends.
    const onZ = sh.axis !== 'x';
    const [a0, a1] = onZ ? [gx0, gx1] : [gz0, gz1];
    // `at` is a world coordinate, not a fraction of the bounding box: the track
    // is authored against the waterline (see SHORE_Z in tracks.py), so it has
    // to stay put when the layout changes rather than sliding with the bbox.
    // The water then extends `reach` past it, since the sea is generally
    // outside the track's own extent and would otherwise be a sliver.
    const at = sh.at;
    const c0 = onZ ? gz0 : gx0;
    const c1 = Math.max(onZ ? gz1 : gx1, at + (sh.reach != null ? sh.reach : 700));
    const pt = (a, c, y) => onZ ? [a, y, c] : [c, y, a];

    // Two waves at unrelated wavelengths, so the coast wanders without ever
    // visibly repeating.
    const shoreAt = (a) => at + sh.amp * Math.sin(a / sh.wave * Math.PI * 2)
                              + sh.amp * 0.38 * Math.sin(a / (sh.wave * 0.37) * Math.PI * 2);

    // Open water, drawn unlit so it stays bright into the distance. The sand
    // goes on top, so this only shows where there is no beach.
    bright.quad(pt(a0, c0, seaY), pt(a0, c1, seaY),
                pt(a1, c1, seaY), pt(a1, c0, seaY),
                sh.sea != null ? sh.sea : 0x1f7fa8);
    // Deeper water further out, so the sea has somewhere to go.
    const deepAt = at + sh.amp + 240;
    if (deepAt < c1) {
      bright.quad(pt(a0, deepAt, seaY), pt(a0, c1, seaY),
                  pt(a1, c1, seaY), pt(a1, deepAt, seaY),
                  sh.deep != null ? sh.deep : 0x11527a);
    }

    // The beach: one quad per column with its seaward edge on the waterline, so
    // the coast is a real curve rather than a staircase, at two triangles each.
    const step = CELL * 2;
    const fw = 5.5;
    for (let a = a0; a < a1; a += step) {
      const aa = a, ab = Math.min(a + step, a1);
      const wa = shoreAt(aa), wb = shoreAt(ab);
      const A = pt(aa, c0, groundY), B = pt(aa, wa, groundY);
      const C = pt(ab, wb, groundY), D = pt(ab, c0, groundY);
      col.addQuad(A, B, C, D, KIND.OFFROAD);
      solid.quad(A, B, C, D, pal.ground);
      // Foam, just seaward of the line and a hair above the water.
      bright.quad(pt(aa, wa, seaY + 0.06), pt(aa, wa + fw, seaY + 0.06),
                  pt(ab, wb + fw, seaY + 0.06), pt(ab, wb, seaY + 0.06),
                  sh.foam != null ? sh.foam : 0x9fe0ea);
    }
    killY = groundY - 30;
  } else if (terrain) {
    // Ground that follows the road instead of one flat plate - the only way a
    // track that falls 63 units can still be a ground track. See buildTerrain.
    const APRON = pal.terrain.apron != null ? pal.terrain.apron : 34;
    drawTerrain(solid, col, terrain, pal, APRON,
                pal.terrain.gravel != null ? pal.terrain.gravel : 22);
    addApron(solid, col, track, pal, terrain, pal.terrain, GRASS_DROP);
    if (pal.peaks) addPeaks(solid, bbox, pal, minY);
    // `armco: 0` is an opt-out for a track that builds its own barrier in
    // `scenery.js` (Harvest's post-and-rail fence).
    armcoRuns = pal.terrain.armco === 0 ? []
      : addArmco(solid, col, track, pal, terrain, pal.terrain, GRASS_DROP);
    killY = minY - 40;
    if (pal.furniture) {
      const keepOut = addFurniture(solid, bright, signs, track, pal, terrain,
                                   pal.furniture, GRASS_DROP);
      if (pal.furniture.sponsors) {
        addHoardings(signs, armcoRuns, pal.furniture.sponsors,
                     pal.furniture.boardEvery || 26, pal.furniture, keepOut);
      }
    }
  } else if (groundY != null) {
    // The grass sits well below the road surface, so the track is a raised
    // ribbon of tarmac. Coplanar road and grass is what made the ground query a
    // coin toss between the two - the car spent whole laps behaving as if it
    // were on grass, and the two surfaces z-fought all over the screen.
    const A = [gx0, groundY, gz0], B = [gx0, groundY, gz1];
    const C = [gx1, groundY, gz1], D = [gx1, groundY, gz0];
    col.addQuad(A, B, C, D, KIND.OFFROAD);
    solid.quad(A, B, C, D, pal.ground);
    killY = groundY - 30;
  } else {
    killY = minY - 26;
    // `below.kill` makes the lava the floor of the world rather than the view
    // from it: touch the surface and you respawn, instead of falling past it.
    if (pal.below && pal.below.kill) {
      killY = minY - (pal.below.deck != null ? pal.below.deck : 24) + 0.6;
    }
    // A distant plate so the void has a floor to look at - unless the palette
    // puts a whole world down there, in which case that is the floor.
    if (!pal.below) {
      const gy = minY - 34;
      solid.quad([gx0, gy, gz0], [gx0, gy, gz1], [gx1, gy, gz1], [gx1, gy, gz0],
                 shade(pal.ground, -0.3));
    }
  }

  // --- scenery (procedural, seeded, deterministic) -------------------------
  const gridStations = track.line.findIndex((e) => !e.grid);
  const scenic = gridStations > 0 ? { ...track, line: track.line.slice(gridStations) } : track;
  addScenery(solid, scenic, pal, bbox, CELL, terrain, world);
  // Whatever this track brought of its own. A sibling of the scatter rather than
  // of Spa's furniture, which is reachable only from the terrain branch above.
  //
  // The context is everything a scenery function could otherwise only get by
  // being defined inside `buildTrack`: the three mesh buffers, the collider
  // (because a shelf you can drive through is not a shelf), the `signs` list
  // (because textured geometry is batched by word at the end of this function),
  // and the module-level primitives. `terrain` is here and is null for a flat
  // track - a height field is the one thing scenery cannot rebuild for itself.
  // Four helpers every hand-written scenery.js defines for itself, identically,
  // before using nothing else. They are on the context now because a sixth
  // implementation was about to be written by a stranger in the track maker,
  // and because each local copy is an independent chance to get `face`'s double
  // winding wrong - the trap that made Spa's pit building an invisible shed with
  // a roof floating in the sky, and both of Silverstone's hangars blank walls.
  const sctx = sceneryContext(solid, scenic, pal, terrain, groundY, GRASS_DROP);
  let sceneryProblems = [];
  // A placement list, drawn by the engine. This is the declarative half of
  // scenery and it runs *here*, in `buildTrack`, which is what makes it reach
  // the editor's preview, the play page, the switcher and the QuickJS
  // anti-cheat identically - the list rides the track dict exactly as the
  // palette does, so there is no per-path copy of the interpreter to miss and
  // no path where a player's barrier is absent from the collider.
  const sctxFull = Object.assign({
    solid, bright, soft, signs, col, track: scenic, pal, bbox, CELL, terrain,
    groundY, minY, maxY, KIND, shade, hsl, mulberry, inside, plate, sheet,
    solid_plate,
  }, sctx);
  if (track.placed && track.placed.length) {
    // Problems are collected rather than thrown: a live track's placements were
    // checked when it was approved, and a draft wants the road drawn with the
    // rest of its scenery on it plus a message about the one that is wrong.
    sceneryProblems = placeAll(sctxFull, track.placed);
  }
  const sc = sceneryFor(track);
  if (sc && sc.props) {
    sc.props({
      solid, bright, soft, glass, flow, signs, col, track: scenic, pal, bbox, CELL, terrain,
      groundY, minY, maxY,
      cfg: pal.building || pal.furniture || null,
      KIND, shade, hsl, mulberry, inside, plate, sheet, solid_plate,
      ...sctx,
    });
  }
  if (groundY == null && pal.below) addWorldBelow(solid, soft, bright, track, pal, bbox, CELL, minY, maxY);

  // The movers. Built from the same context and after `props`, so a track can
  // put a herd where its own scenery decided the open ground is.
  //
  // Each one gets its own mesh and its own group, which is the whole reason
  // they are not in `solid`: a group can be moved and a baked buffer cannot.
  // The mesh building is skipped where there is no material to build - QuickJS
  // has inert graphics shells, so this costs nothing there and needs no guard,
  // but a mover with no `parts` is still a legal obstacle.
  let movers = new Movers([]);
  if (sc && sc.movers) {
    const list = sc.movers(Object.assign(
      { cfg: pal.building || pal.furniture || null }, sctxFull)) || [];
    for (const m of list) {
      m.phase = m.phase || 0;
      m.period = Math.max(2, Math.round(m.period || 240));
      if (m.geyser) {
        // Steps, not seconds, and integers, for `pose`'s reason.
        m.burst = Math.round(m.burst || m.period / 3);
        m.warn = Math.round(m.warn || m.period / 3);
        m.r = m.r || 6; m.reach = m.reach || 14; m.vel = m.vel || 40;
        m.height = m.height || 40;
        const hot = m.hot || 0xff6a14, core = m.core || 0xffd890;
        const road = (m.top != null ? m.top : m.y + m.reach - 3) - m.y + 0.12;
        const g = new THREE.Group();
        g.position.set(m.x, m.y, m.z);
        const unlit = () => new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
        const fade = () => new THREE.MeshBasicMaterial({
          vertexColors: true, transparent: true, opacity: 0, depthWrite: false,
          side: THREE.DoubleSide });
        const mesh = (fill, mat) => { const b = new MeshBuf(); fill(b); const o = b.toMesh(mat); g.add(o); return o; };
        // Unit-tall pieces, so a y scale is a height.
        const segs = [];
        for (let i = 0; i < 7; i++) {
          const r = m.r * (0.72 - i * 0.05);
          segs.push(mesh((b) => prism(b, 10, r, r * 0.92, 0, 1.04, i % 2 ? hot : 0xff8a2a), unlit()));
        }
        const coreM = mesh((b) => prism(b, 8, m.r * 0.36, m.r * 0.22, 0, 1, core), unlit());
        // A translucent sheath wider than the column, so it reads as a column
        // of light rather than a stack of solid pieces.
        const sheath = mesh((b) => prism(b, 12, m.r * 1.05, m.r * 0.6, 0, 1, 0xff9a40), fade());
        sheath.material.opacity = 0.35;
        const blobs = [];
        for (let i = 0; i < 9; i++) {
          const sz = 0.7 + (i % 3) * 0.35;
          blobs.push(mesh((b) => b.box(0, 0, 0, sz, sz, sz, i % 2 ? hot : core), unlit()));
        }
        const pool = mesh((b) => prism(b, 10, m.r * 1.05, m.r, 0, 0.5, hot, core), unlit());
        mesh((b) => annulus(b, 16, m.r - 0.7, m.r, road, 0x7a2a0c), unlit());
        const hotRing = mesh((b) => annulus(b, 16, m.r - 1.1, m.r + 0.3, road + 0.03, 0xffb040), fade());
        const glow = mesh((b) => annulus(b, 16, 0, m.r - 1.1, road + 0.02, 0xff7a20), fade());
        // Authored from its own foot and stood on the road, so a y scale grows
        // it up out of the grate rather than out of the lava.
        const sputter = mesh((b) => prism(b, 6, m.r * 0.3, m.r * 0.12, 0, 1, core), unlit());
        sputter.position.set(0, road, 0);
        const embers = [];
        for (let i = 0; i < 7; i++) {
          embers.push(mesh((b) => b.box(0, 0, 0, 0.18, 0.18, 0.18, core), unlit()));
        }
        m.parts = { segs, core: coreM, sheath, blobs, pool, hot: hotRing, glow, sputter, embers, road };
        m.obj = g;
        group.add(g);
        Movers.erupt(m, 0);
        continue;
      }
      const buf = new MeshBuf();
      for (const b of (m.parts || [])) {
        buf.box(b[0], b[1], b[2], b[3], b[4], b[5], b[6]);
      }
      // Free quads in the mover's own frame, both windings - for a shape no
      // stack of axis-aligned boxes makes, like a wheel's wedges. Visual only.
      for (const q of (m.quads || [])) {
        buf.quad(q[0], q[1], q[2], q[3], q[4]);
        buf.quad(q[0], q[3], q[2], q[1], q[4]);
      }
      if (buf.pos.length) {
        const g = new THREE.Group();
        // **`glow` makes a mover unlit, and it is opt-in so no herd moves.**
        // A Lambert mover is multiplied down by whatever key light the track
        // has, which is right for a dinosaur in daylight and wrong for the one
        // thing on a night track that is supposed to be the brightest object
        // in the frame. Unlit renders at the literal vertex colour - so author
        // those in linear, the way `bright` is authored.
        g.add(buf.toMesh(m.glow
          ? new THREE.MeshBasicMaterial({ vertexColors: true })
          : new THREE.MeshLambertMaterial({
              vertexColors: true, flatShading: true })));
        m.obj = g;
        group.add(g);
      }
    }
    movers = new Movers(list);
    // Put them where step zero says they are, here and not only in the frame
    // loop. Everything that builds a track without running one - the switcher's
    // preview, the plan view, the cover shooter, the track maker - draws
    // whatever the group's transform happens to be, and an unplaced group is at
    // the world origin. Which is where the whole herd was.
    movers.place(0);
  }

  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const matBright = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  group.add(solid.toMesh(mat));
  group.add(bright.toMesh(matBright));
  if (flow.pos.length) group.add(flowing(flow));
  // Sponsor boards, batched by word: every hoarding reading DRIVE is one mesh
  // sharing one canvas, so the circuit's advertising is a handful of draw calls.
  //
  // Skipped when there is no DOM, and that is load bearing rather than tidy:
  // the anti-cheat runs this exact file inside QuickJS to re-drive a lap
  // (`jsrt.bundle`, `verify.py`), and there is no `document` there. Without
  // this guard `buildTrack` throws for any track with boards, which does not
  // fail loudly - it means every fast lap on that track waits in
  // `drive_run_checks` forever and never reaches the leaderboard.
  if (signs.length && typeof document !== 'undefined') {
    const byText = new Map();
    // What each batch is a picture *of*. A sign is keyed by its word, and a
    // sign carrying `art` is keyed by the file instead - so two paintings of
    // the same picture share one canvas exactly as two hoardings reading DRIVE
    // do, and a batch knows which of the two kinds it is without a second list.
    const artOf = new Map();
    for (const s of signs) {
      const key = s.art || s.text;
      if (s.art) artOf.set(key, s);
      let buf = byText.get(key);
      if (!buf) byText.set(key, buf = new SignBuf());
      const c = buf.panel(s.c, s.r, s.u, s.hw, s.hh, s.n);
      // The back and the edges, in the world mesh. Without these a board is a
      // sheet of paper you can see the wrong way through from behind the stand.
      const n = s.n || [0, 0, 1];
      const B = (p) => [p[0] - n[0] * 0.35, p[1] - n[1] * 0.35, p[2] - n[2] * 0.35];
      const back = 0x2a2e35;
      solid.quad(B(c[0]), B(c[3]), B(c[2]), B(c[1]), back);
      solid.quad(c[0], B(c[0]), B(c[1]), c[1], back);   // bottom
      solid.quad(c[3], c[2], B(c[2]), B(c[3]), back);   // top
      solid.quad(c[0], c[3], B(c[3]), B(c[0]), back);   // ends
      solid.quad(c[1], B(c[1]), B(c[2]), c[2], back);
    }
    for (const [key, buf] of byText) {
      const s = artOf.get(key);
      group.add(buf.toMesh(s ? artTexture(s.art, s.aspect) : signTexture(key)));
    }
  }
  // Cloud is its own mesh so it can be translucent. depthWrite is off on
  // purpose: it is what lets overlapping boxes *accumulate* into something
  // dense in the middle and wispy at the edges, which is the entire difference
  // between a cloud and a slab of polystyrene.
  if (soft.pos.length) {
    const matSoft = new THREE.MeshLambertMaterial({
      vertexColors: true, flatShading: true, transparent: true,
      opacity: 0.82, depthWrite: false });
    const m = soft.toMesh(matSoft);
    m.renderOrder = 1;
    group.add(m);
  }

  // Glass: what a window pane is, a tint you see straight through. `soft` is
  // too dense for it (0.82, a cloud), so it is its own mesh, drawn after the
  // opaque world and both sides of every pane.
  if (glass.pos.length) {
    const matGlass = new THREE.MeshLambertMaterial({
      vertexColors: true, flatShading: true, transparent: true,
      opacity: 0.3, depthWrite: false, side: THREE.DoubleSide });
    const m = glass.toMesh(matGlass);
    m.renderOrder = 2;
    group.add(m);
  }

  col.finish();

  // Centreline with cumulative distance, for race positions and respawns.
  const s = [0];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1].p, b2 = line[i].p;
    s.push(s[i - 1] + Math.hypot(b2[0] - a[0], b2[1] - a[1], b2[2] - a[2]));
  }
  // start, then checkpoints in order, then finish - the order you must cross them
  const gateKey = (g) => g.kind === 'start' ? -1 : g.kind === 'finish' ? 1e6 : g.gi;
  gates.sort((a, b2) => gateKey(a) - gateKey(b2));

  // A sea the road dives under (`Car.step` slows and floats in it). Only when
  // a station is a unit below the authored surface, so a water floor stays one.
  const wy = pal.water && pal.water.y != null ? pal.water.y : null;
  const water = wy != null && line.some(e => !e.air && e.p[1] < wy - 1) ? wy : null;
  return { group, collider: col, movers, gates, line, s, total: s[s.length - 1],
           killY, palette: pal, bbox, minY, maxY, sceneryProblems, water, puddles,
           // Handed out for the track maker's sandbox, which has to sample it:
           // `ground()` is the helper every placement stands on, and a sandbox
           // that answered it from a flat plate would put a player's building
           // at a different height from the one the engine draws it at.
           terrain };
}

// Hue/sat/lightness to packed RGB. Only Rainbow Road needs it, and it needs it
// per station along the whole road, so it is worth not going through three.js.
/**
 * `pal.mud`: a dirt road. Smooth noise per vertex - lighter and darker
 * stretches, a worn line down the middle, drier shoulders - and round puddles
 * laid on top (see `buildTrack`). Colour only: the collider never hears about any
 * of it, so no lap moves.
 */
function mudHash(a, b) {
  let x = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263);
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

/** Value noise, smooth in both directions. */
function mudNoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  let fx = x - xi, fy = y - yi;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  const a = mudHash(xi, yi), b = mudHash(xi + 1, yi);
  const c = mudHash(xi, yi + 1), d = mudHash(xi + 1, yi + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/**
 * `pal.peaks`: a ring of snow-capped mountains standing off beyond the terrain,
 * for a horizon. Drawn only, and far enough out that the fog does the blending.
 */
function addPeaks(buf, bbox, pal, minY) {
  const cfg = typeof pal.peaks === 'object' ? pal.peaks : {};
  const rock = cfg.rock != null ? cfg.rock : 0x6f86a3;
  const snow = cfg.snow != null ? cfg.snow : 0xf4f8fc;
  const cx = (bbox.x0 + bbox.x1) / 2, cz = (bbox.z0 + bbox.z1) / 2;
  const R = Math.hypot(bbox.x1 - bbox.x0, bbox.z1 - bbox.z0) / 2 + (cfg.off != null ? cfg.off : 300);
  const count = cfg.count || 30, S = 8, base = minY - 60;
  const face = (a, b, c, mid, color) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const out = (uy * vz - uz * vy) * (a[0] - mid[0]) + (uz * vx - ux * vz) * (a[1] - mid[1])
      + (ux * vy - uy * vx) * (a[2] - mid[2]);
    if (out >= 0) buf.tri(a, b, c, color); else buf.tri(a, c, b, color);
  };
  for (let i = 0; i < count; i++) {
    const h1 = (j) => mudHash(i, 900 + j);
    const ang = (i + h1(0) * 0.8) / count * Math.PI * 2;
    const dist = R + (i % 2 ? 260 : 0) + h1(1) * 160;
    const br = (170 + h1(2) * 150) * (i % 2 ? 1.35 : 1);
    const px = cx + Math.cos(ang) * dist, pz = cz + Math.sin(ang) * dist;
    const top = [px + (h1(3) - 0.5) * br * 0.4, base + br * (0.95 + h1(4) * 0.75),
                 pz + (h1(5) - 0.5) * br * 0.4];
    const mid = [px, base + (top[1] - base) * 0.3, pz];
    const foot = [], line = [];
    for (let j = 0; j < S; j++) {
      const t = j / S * Math.PI * 2, rr = br * (0.75 + mudHash(i * 31 + j, 7) * 0.5);
      const p = [px + Math.cos(t) * rr, base, pz + Math.sin(t) * rr];
      const sl = 0.5 + mudHash(i * 31 + j, 8) * 0.22;
      foot.push(p);
      line.push([p[0] + (top[0] - p[0]) * sl, p[1] + (top[1] - p[1]) * sl, p[2] + (top[2] - p[2]) * sl]);
    }
    for (let j = 0; j < S; j++) {
      const k = (j + 1) % S;
      const tone = shade(rock, (mudHash(i * 31 + j, 9) - 0.5) * 0.16);
      face(foot[j], foot[k], line[k], mid, tone);
      face(foot[j], line[k], line[j], mid, tone);
      face(line[j], line[k], top, mid, shade(snow, (mudHash(i * 31 + j, 10) - 0.7) * 0.08));
    }
  }
}

function mixHex(a, b, t) {
  const m = (sh) => Math.round(((a >> sh) & 255) + (((b >> sh) & 255) - ((a >> sh) & 255)) * t);
  return (m(16) << 16) | (m(8) << 8) | m(0);
}

/** The road's colour at station-distance `s` (stations, fractional), lateral `u`. */
function mudColor(pal, s, u) {
  if (pal.frost) {
    // Glassy ice: long streaks down the road, deep patches, frost at the edges.
    const streak = mudNoise(s / 26, u * 2.6 + 11);
    const deep = Math.max(0, mudNoise(s / 12 + 500, u * 0.8 + 3) - 0.5) * 2;
    const edge = Math.max(0, (Math.abs(u) - 0.7) / 0.3);
    const snow = Math.min(1, edge * edge * 1.1 + Math.min(0.3, Math.max(0, mudNoise(s / 5 + 70, u * 1.7) - 0.78) * 2.2));
    const ice = mixHex(mixHex(0x5fa9d8, 0xbfe6f8, streak * streak), 0x2f6fa8, deep * 0.8);
    return mixHex(ice, 0xf4f9fd, snow);
  }
  const amt = typeof pal.mud === 'number' ? pal.mud
    : pal.mud.strength != null ? pal.mud.strength : 1;
  const broad = mudNoise(s / 9, u * 0.9 + 40) - 0.5;
  const fine = mudNoise(s / 2.3 + 90, u * 3.1) - 0.5;
  const wet = Math.max(0, mudNoise(s / 14 + 300, u * 0.7 + 7) - 0.56) * 0.9;
  const worn = 0.09 * (1 - Math.min(1, Math.abs(u) / 0.6));
  return shade(pal.road, amt * (broad * 0.30 + fine * 0.10 - wet - worn + 0.04));
}

function hsl(h, s, l) {
  const f = (n) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return (f(0) << 16) | (f(8) << 8) | f(4);
}

// Exported so the track maker's sandbox can inject it by source rather than
// carry a copy. The first copy written by hand had it as a multiplier instead
// of an amount, which is a plausible-looking function that darkens everything.
export function shade(hex, amt) {
  let r = (hex >> 16) & 255, g = (hex >> 8) & 255, b = hex & 255;
  if (amt >= 0) { r += (255 - r) * amt; g += (255 - g) * amt; b += (255 - b) * amt; }
  else { r *= 1 + amt; g *= 1 + amt; b *= 1 + amt; }
  return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b);
}

// A tiny deterministic PRNG so scenery is identical for everyone in a room.
/**
 * The spatial grammar of every building in this game, which is three words.
 *
 * `at` turns a fraction of the lap into a station index; `spot` turns a station
 * and an offset to the road's right into a world x/z; `ground` is the height
 * there; `face` draws a quad both windings. Read the five hand-written
 * `scenery.js` files beside each other and they are the same file five times,
 * every one opening by defining these and then spending three hundred lines
 * using only them.
 *
 * Exported because the track maker's sandbox hands the identical four to
 * untrusted code: a player writing scenery and the engine drawing a grandstand
 * have to be using one API, or the examples in the spec are lies.
 */
export function sceneryContext(solid, track, pal, terrain, groundY, drop) {
  const line = track.line, n = line.length;
  const APRON = (pal.terrain && pal.terrain.apron != null)
    ? pal.terrain.apron : 34;
  const at = (f) => Math.max(0, Math.min(n - 1, Math.round(f * (n - 1))));
  const spot = (i, o) => {
    const e = line[Math.max(0, Math.min(n - 1, i | 0))];
    return [e.p[0] + e.lat[0] * o, e.p[2] + e.lat[2] * o];
  };
  // Inside the apron this is the road's own height less the drop, and NOT
  // `terrain.height` - the field returns whatever road is nearest, so beside a
  // fold in the layout it flips from one leg to the other and anything standing
  // on it jumps with it. A flat track is its plate; a void track has no ground
  // at all, so it gets the road less the drop, which is at least attached to
  // the thing the scenery is beside.
  const ground = (i, o) => {
    const e = line[Math.max(0, Math.min(n - 1, i | 0))];
    if (!terrain) return groundY != null ? groundY : e.p[1] - drop;
    return Math.abs(o) <= APRON ? e.p[1] - drop
                                : terrain.height.apply(null, spot(i, o));
  };
  // Both windings, always. The world mesh is MeshLambertMaterial, which is
  // FrontSide, so anything placed by a signed side is invisible from one of
  // them - and an invisible wall is not an error in either language.
  const face = (a, b, c, d, colr) => {
    solid.quad(a, b, c, d, colr);
    solid.quad(a, d, c, b, colr);
  };
  return { at, spot, ground, face, APRON, DROP: drop };
}

export function mulberry(seed) {
  return function () {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/**
 * The world underneath a track that floats.
 *
 * The six floating tracks have nowhere to stand scenery, so this is the other
 * half of it: whatever is a long way down. `pal.below.kind` picks which world.
 *
 * It is all scenery - none of it is in the collider. Nothing may reach the
 * road, and every generator here obeys the same two rules: stay out of the
 * road corridor, *and* stay under a hard cap below the track's lowest point.
 * Either would usually do; a landmark tower or a mesa is tall enough that it is
 * not worth betting the geometry on one of them.
 */
function addWorldBelow(buf, soft, bright, track, pal, bbox, CELL, minY, maxY) {
  const cfg = pal.below;
  let seed = 91;
  for (let i = 0; i < track.slug.length; i++) seed = seed * 31 + track.slug.charCodeAt(i);
  const rnd = mulberry(seed);

  const deckY = minY - (cfg.deck != null ? cfg.deck : 24);
  const floorY = deckY - (cfg.depth != null ? cfg.depth : 120);
  const reach = cfg.reach != null ? cfg.reach : 460;
  const x0 = bbox.x0 - reach, x1 = bbox.x1 + reach;
  const z0 = bbox.z0 - reach, z1 = bbox.z1 + reach;
  const cap = minY - 10;              // nothing below may rise past this

  // Cells the road passes over, so nothing ever comes up through the track.
  const occupied = new Set();
  for (const e of track.line) {
    const r = Math.ceil((e.hw + CELL * 2) / CELL);
    const cx = Math.round(e.p[0] / CELL), cz = Math.round(e.p[2] / CELL);
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) occupied.add((cx + dx) + ',' + (cz + dz));
    }
  }
  // Clear of the road, optionally for a whole footprint rather than a point -
  // a tower is wide, and it is its corner that ends up over the kerb.
  const clear = (px, pz, half) => {
    const n = half ? Math.ceil(half / CELL) : 0;
    const cx = Math.round(px / CELL), cz = Math.round(pz / CELL);
    for (let dx = -n; dx <= n; dx++) {
      for (let dz = -n; dz <= n; dz++) if (occupied.has((cx + dx) + ',' + (cz + dz))) return false;
    }
    return true;
  };

  if (cfg.kind === 'desert') {
    desertBelow(buf, cfg, rnd, x0, x1, z0, z1, deckY, cap, CELL, clear);
    return;
  }
  // An overcast ceiling, for the tracks that want weather on top of them too.
  if (cfg.above) {
    cloudDeck(soft, cfg.above, rnd, x0, x1, z0, z1,
              maxY + (cfg.above.deck != null ? cfg.above.deck : 120), CELL);
  }
  // A layer of cloud *between* the road and whatever is under it, at its own
  // depth and its own coverage. The default world already ends in a cloud deck
  // sitting on top of its drowned towers, which is one thing rather than two -
  // so a track that wants to be above the weather and still see a city a long
  // way further down had no way to say so, because every other `kind` returns
  // before the deck is drawn. This is drawn first and dispatched past, so any
  // world can carry one.
  if (cfg.haze) {
    cloudDeck(soft, cfg.haze, rnd, x0, x1, z0, z1,
              minY - (cfg.haze.deck != null ? cfg.haze.deck : 60), CELL);
  }
  if (cfg.kind === 'void') return;      // nothing down there at all, on purpose
  if (cfg.kind === 'lava') {
    lavaBelow(buf, bright, cfg, rnd, x0, x1, z0, z1, deckY, cap, CELL, clear);
    return;
  }
  if (cfg.kind === 'downtown') {
    downtownBelow(buf, bright, cfg, rnd, bbox, x0, x1, z0, z1, deckY, CELL, clear);
    return;
  }
  if (cfg.kind === 'pillars') {
    pillarsBelow(buf, soft, cfg, rnd, x0, x1, z0, z1, deckY, floorY, cap, CELL, clear);
    return;
  }

  // --- default: a city drowned in cloud ------------------------------------
  //
  // Cloud works here because you look *down* on it: from above you see lit
  // tops, and the gaps between slabs read as holes in the layer rather than as
  // the edges of boxes, which is exactly what sank the same idea as a sky.
  solid_plate(buf, x0, x1, z0, z1, floorY, cfg.floor != null ? cfg.floor : 0x2a3446);

  // --- towers ---------------------------------------------------------------
  const tStep = CELL * (cfg.towerStep != null ? cfg.towerStep : 9);
  const towerTop = deckY + (cfg.rise != null ? cfg.rise : 26);
  for (let x = x0; x < x1; x += tStep) {
    for (let z = z0; z < z1; z += tStep) {
      if (rnd() > (cfg.towerDensity != null ? cfg.towerDensity : 0.5)) continue;
      const px = x + rnd() * tStep, pz = z + rnd() * tStep;
      if (!clear(px, pz)) continue;
      // Most are drowned; a few break the surface. That ratio is the whole
      // effect - a forest of towers all poking through is just a city.
      const breaks = rnd() < (cfg.breakThrough != null ? cfg.breakThrough : 0.34);
      // A couple of genuine landmarks among them, rather than every tower
      // topping out at the same height.
      const tall = breaks && rnd() < 0.14;
      const top = Math.min(cap,
        breaks ? deckY + (tall ? 1 : rnd()) * (towerTop - deckY) * (tall ? 1.9 : 1)
               : deckY - 6 - rnd() * 40);
      const w = 4 + rnd() * 11, d = 4 + rnd() * 11;
      const body = shade(cfg.tower != null ? cfg.tower : 0x3a4761, (rnd() - 0.5) * 0.22);
      buf.box(px, (floorY + top) / 2, pz, w / 2, (top - floorY) / 2, d / 2, body);
      if (breaks) {
        // a lighter cap and a thin mast, so the ones you can see have a profile
        buf.box(px, top + 0.8, pz, w * 0.56, 0.8, d * 0.56, shade(body, 0.22));
        if (rnd() < 0.45) {
          buf.box(px, top + 4 + rnd() * 5, pz, 0.5, 4 + rnd() * 5, 0.5, shade(body, 0.3));
        }
      }
    }
  }

  // --- the cloud deck -------------------------------------------------------
  cloudDeck(soft, cfg, rnd, x0, x1, z0, z1, deckY, CELL);
}

/**
 * A layer of cloud, as clumps rather than a lattice.
 *
 * The first version tiled slabs across a grid at 70% coverage and read as a
 * snowfield, which is what any even coverage of opaque boxes will do. Clouds
 * are lumps with sky between them, so: sparse seed points, and around each one
 * a mound of overlapping boxes sampled in a disc - biggest and tallest in the
 * middle, small and low at the rim. Combined with a translucent material the
 * rim boxes fade out on their own and the mass stays solid, so the thing has an
 * edge you cannot point at.
 */
function cloudDeck(soft, cfg, rnd, x0, x1, z0, z1, deckY, CELL) {
  const step = CELL * (cfg.cloudStep != null ? cfg.cloudStep : 16);
  const lit = cfg.cloud != null ? cfg.cloud : 0xf7fbff;
  const cover = cfg.cover != null ? cfg.cover : 0.5;
  const TAU = Math.PI * 2;
  for (let x = x0; x < x1; x += step) {
    for (let z = z0; z < z1; z += step) {
      if (rnd() > cover) continue;
      const cx = x + rnd() * step, cz = z + rnd() * step;
      const R = 38 + rnd() * 58;
      const cy = deckY + (rnd() - 0.5) * 26;
      const puffs = 9 + Math.floor(rnd() * 8);
      for (let i = 0; i < puffs; i++) {
        // sqrt keeps the sample uniform over the disc rather than piling up in
        // the middle; the size falls off with radius instead.
        const a = rnd() * TAU, r = R * Math.sqrt(rnd()) * 0.92;
        const t = 1 - r / R;                       // 1 centre, 0 rim
        const w = R * (0.26 + 0.34 * t) * (0.75 + rnd() * 0.5);
        // `puff` deepens the layer. Flat wide boxes read as floes on water from
        // anywhere near their own level; a lumpier deck keeps looking like
        // cloud from a shallower angle, which is what a long track needs.
        const h = (4 + 11 * t) * (0.7 + rnd() * 0.6) * (cfg.puff != null ? cfg.puff : 1);
        soft.box(cx + Math.cos(a) * r, cy + t * 10 + (rnd() - 0.5) * 5,
                 cz + Math.sin(a) * r,
                 w, h, w * (0.72 + rnd() * 0.55),
                 shade(lit, (rnd() - 0.5) * 0.08));
      }
    }
  }
}

function desertBelow(buf, cfg, rnd, x0, x1, z0, z1, sandY, cap, CELL, clear) {
  solid_plate(buf, x0, x1, z0, z1, sandY, cfg.sand != null ? cfg.sand : 0xd9b478);
  const sand = cfg.sand != null ? cfg.sand : 0xd9b478;
  const rock = cfg.rock != null ? cfg.rock : 0xb5744a;

  // --- dunes ---------------------------------------------------------------
  const dStep = CELL * 10;
  for (let x = x0; x < x1; x += dStep) {
    for (let z = z0; z < z1; z += dStep) {
      if (rnd() > (cfg.duneDensity != null ? cfg.duneDensity : 0.55)) continue;
      const px = x + rnd() * dStep, pz = z + rnd() * dStep;
      // Broad and very low. A dune with any height to it is a crate: from a
      // long way up you only read the footprint, so the swell has to be wide
      // enough that the slab never shows you a side.
      const w = 70 + rnd() * 90, d = 40 + rnd() * 50;
      const drift = (rnd() - 0.5) * w * 0.45;     // which way the wind piled it
      let y = sandY;
      for (let k = 0; k < 2; k++) {
        const u = k / 2;
        const h = 1.5 + rnd() * 1.8;
        buf.box(px + drift * u, y + h, pz + drift * u * 0.4,
                w * (1 - u * 0.42) / 2, h, d * (1 - u * 0.38) / 2,
                shade(sand, (rnd() - 0.35) * 0.1));
        y += h * 1.6;
      }
    }
  }

  // --- mesas ---------------------------------------------------------------
  const mStep = CELL * 22;
  for (let x = x0; x < x1; x += mStep) {
    for (let z = z0; z < z1; z += mStep) {
      if (rnd() > (cfg.mesaDensity != null ? cfg.mesaDensity : 0.42)) continue;
      const px = x + rnd() * mStep, pz = z + rnd() * mStep;
      if (!clear(px, pz)) continue;
      // Narrow buttes rather than broad mesas. You are looking *down* on all of
      // this from a hundred units up, so anything as wide as it is tall shows
      // you its top face and reads as a crate; height is the only thing that
      // survives the angle.
      const hgt = Math.min(cap - sandY, 46 + rnd() * 54);
      if (hgt < 24) continue;
      const w = 14 + rnd() * 22, d = 12 + rnd() * 20;
      const tiers = 2 + Math.floor(rnd() * 2);
      let y = sandY;
      for (let k = 0; k < tiers; k++) {
        const u = (k + 1) / tiers;
        const th = hgt / tiers;
        // stepped and inset going up, and lighter with it, so the top catches
        // the sun and the base sits in its own shade
        buf.box(px, y + th / 2, pz, w * (1 - u * 0.28) / 2, th / 2, d * (1 - u * 0.28) / 2,
                shade(rock, -0.16 + u * 0.26 + (rnd() - 0.5) * 0.08));
        y += th;
      }
    }
  }

  // --- loose rock ----------------------------------------------------------
  const rStep = CELL * 8;
  for (let x = x0; x < x1; x += rStep) {
    for (let z = z0; z < z1; z += rStep) {
      if (rnd() > (cfg.rockDensity != null ? cfg.rockDensity : 0.22)) continue;
      const px = x + rnd() * rStep, pz = z + rnd() * rStep;
      const s = 2 + rnd() * 6;
      buf.box(px, sandY + s * 0.45, pz, s, s * 0.45, s * (0.6 + rnd() * 0.6),
              shade(rock, -0.24 + (rnd() - 0.5) * 0.16));
    }
  }
}

/**
 * A downtown at your own level, not underneath you.
 *
 * The other floating tracks put their world far below and cap it under the
 * road. This one deliberately does not: the towers come up *past* the road, so
 * you are launching between them rather than over them, and the four gaps have
 * something to fall between. That means the corridor test is the only thing
 * keeping geometry out of the track, so it checks a tower's whole footprint
 * rather than its centre.
 *
 * Density falls off from a core, which is most of what makes a skyline read as
 * a city rather than a field of blocks - a financial district with a couple of
 * hundred metres of glass in it, and everything else low around it.
 */
function downtownBelow(buf, bright, cfg, rnd, bbox, x0, x1, z0, z1, groundY, CELL, clear) {
  solid_plate(buf, x0, x1, z0, z1, groundY, cfg.floor != null ? cfg.floor : 0x1a2133);
  const glass = cfg.tower != null ? cfg.tower : 0x36435c;
  const lampCol = cfg.window != null ? cfg.window : 0xffd79a;
  // The core sits off to one side of the track rather than on it, so the
  // skyline is something you drive past and into rather than through.
  const coreX = (bbox.x0 + bbox.x1) / 2 + (cfg.coreX || 0);
  const coreZ = (bbox.z0 + bbox.z1) / 2 + (cfg.coreZ || 0);
  const coreR = cfg.coreR != null ? cfg.coreR : 340;

  const step = CELL * (cfg.step != null ? cfg.step : 4);
  for (let x = x0; x < x1; x += step) {
    for (let z = z0; z < z1; z += step) {
      const px = x + rnd() * step, pz = z + rnd() * step;
      // how downtown this is, 1 in the core and falling away
      const d = Math.hypot(px - coreX, pz - coreZ) / coreR;
      const core = Math.max(0, 1 - d * d * 0.55);
      if (rnd() > 0.25 + core * 0.6) continue;
      const w = (5 + rnd() * 10) * (0.7 + core * 0.7);
      const dp = (5 + rnd() * 10) * (0.7 + core * 0.7);
      if (!clear(px, pz, Math.max(w, dp) * 0.5 + 6)) continue;
      // Most stay under the road; in the core a good number come up past it.
      const tall = rnd() < 0.2 + core * 0.45;
      const hgt = (cfg.low || 46) + rnd() * (cfg.spread || 70) +
                  (tall ? core * (cfg.rise || 150) * (0.35 + rnd() * 0.65) : 0);
      const body = shade(glass, -0.18 + rnd() * 0.3);
      buf.box(px, groundY + hgt / 2, pz, w / 2, hgt / 2, dp / 2, body);
      // a setback or a plant room on top, so the roofline is not all flat
      const r = rnd();
      if (r < 0.32) {
        buf.box(px, groundY + hgt + 3, pz, w * 0.3, 3, dp * 0.3, shade(body, 0.12));
      } else if (r < 0.45) {
        buf.box(px, groundY + hgt + 9, pz, 0.5, 9, 0.5, shade(body, 0.3));
      }
      // Lit windows: thin vertical strips just proud of two faces. Cheaper and
      // more legible at this scale than any per-window geometry, and they are
      // in the unlit buffer so they read as light rather than as paint.
      if (rnd() < 0.82) {
        const lit = shade(lampCol, (rnd() - 0.6) * 0.35);
        const n = 1 + Math.floor(rnd() * 3);
        for (let i = 0; i < n; i++) {
          const u = (i + 1) / (n + 1);
          const y0 = groundY + hgt * (0.05 + rnd() * 0.1);
          const y1 = groundY + hgt * (0.8 + rnd() * 0.18);
          const sx = px - w / 2 + w * u, t = 0.55;
          for (const face of [pz - dp / 2 - 0.06, pz + dp / 2 + 0.06]) {
            bright.quad([sx - t, y0, face], [sx + t, y0, face],
                        [sx + t, y1, face], [sx - t, y1, face], lit);
          }
        }
      }
    }
  }

  // --- the landmark --------------------------------------------------------
  // Every skyline needs the one thing you recognise it by. A tapering shaft, a
  // pod near the top and a long antenna above it.
  if (cfg.landmark !== false) {
    const lx = coreX + (cfg.landmarkX || 0), lz = coreZ + (cfg.landmarkZ || 0);
    const H = cfg.landmarkH || 300;
    const seg = 5;
    for (let i = 0; i < seg; i++) {
      const u0 = i / seg, u1 = (i + 1) / seg;
      const w0 = 9 * (1 - u0 * 0.62);
      buf.box(lx, groundY + H * (u0 + u1) / 2, lz, w0 / 2, H * (u1 - u0) / 2, w0 / 2,
              shade(glass, 0.3 - u0 * 0.1));
    }
    const podY = groundY + H * 0.74;
    buf.box(lx, podY, lz, 11, 5.5, 11, shade(glass, 0.42));
    buf.box(lx, podY + 8, lz, 7.5, 3, 7.5, shade(glass, 0.34));
    buf.box(lx, groundY + H * 0.9, lz, 4.5, 3, 4.5, shade(glass, 0.38));
    buf.box(lx, groundY + H * 1.13, lz, 0.9, H * 0.13, 0.9, shade(glass, 0.5));
    // the pod is lit right round
    for (const s of [-1, 1]) {
      bright.quad([lx - 11, podY - 2.4, lz + s * 11.1], [lx + 11, podY - 2.4, lz + s * 11.1],
                  [lx + 11, podY + 2.4, lz + s * 11.1], [lx - 11, podY + 2.4, lz + s * 11.1],
                  lampCol);
      bright.quad([lx + s * 11.1, podY - 2.4, lz - 11], [lx + s * 11.1, podY - 2.4, lz + 11],
                  [lx + s * 11.1, podY + 2.4, lz + 11], [lx + s * 11.1, podY + 2.4, lz - 11],
                  lampCol);
    }
    // and the domed stadium next door, because that is the pair you picture
    const dx = lx + 62, dz = lz + 26;
    for (let i = 0; i < 4; i++) {
      const u = i / 4;
      buf.box(dx, groundY + 6 + i * 5, dz, 34 * (1 - u * 0.5), 2.6, 30 * (1 - u * 0.5),
              shade(glass, 0.16 + u * 0.1));
    }
  }
}

/**
 * A lava floor, crusted over.
 *
 * The trick is the order: a single glowing plane across the whole area in the
 * *unlit* buffer, then plates of dark crust laid on top of it in the lit one,
 * covering most but not all of it. The gaps between plates are the lava, so the
 * veins come out irregular and connected for free instead of being drawn - and
 * because the lava is unlit it stays at full brightness while everything on top
 * of it sits in the dark, which is what makes it read as molten.
 */
function lavaBelow(buf, bright, cfg, rnd, x0, x1, z0, z1, floorY, cap, CELL, clear) {
  const hot = cfg.lava != null ? cfg.lava : 0xff5a12;
  const crust = cfg.crust != null ? cfg.crust : 0x1c1a20;
  bright.quad([x0, floorY, z0], [x0, floorY, z1], [x1, floorY, z1], [x1, floorY, z0], hot);

  // --- crust ---------------------------------------------------------------
  const step = CELL * (cfg.crustStep != null ? cfg.crustStep : 5);
  for (let x = x0; x < x1; x += step) {
    for (let z = z0; z < z1; z += step) {
      if (rnd() > (cfg.crustCover != null ? cfg.crustCover : 0.86)) continue;
      const px = x + (rnd() - 0.5) * step * 0.3, pz = z + (rnd() - 0.5) * step * 0.3;
      const w = step * (0.4 + rnd() * 0.28), d = step * (0.4 + rnd() * 0.28);
      const h = 1.2 + rnd() * 2.6;
      buf.box(px, floorY + h, pz, w, h, d, shade(crust, (rnd() - 0.4) * 0.5));
    }
  }

  // --- spires --------------------------------------------------------------
  // Black rock, jagged, leaning. Height is what survives being seen from above.
  const sStep = CELL * (cfg.spireStep != null ? cfg.spireStep : 16);
  for (let x = x0; x < x1; x += sStep) {
    for (let z = z0; z < z1; z += sStep) {
      if (rnd() > (cfg.spireDensity != null ? cfg.spireDensity : 0.5)) continue;
      const px = x + rnd() * sStep, pz = z + rnd() * sStep;
      const w0 = 7 + rnd() * 12;
      if (!clear(px, pz, w0)) continue;
      const hgt = Math.min(cap - floorY, 40 + rnd() * 90);
      if (hgt < 20) continue;
      const tiers = 3 + Math.floor(rnd() * 3);
      const lean = (rnd() - 0.5) * 0.6;
      let y = floorY;
      for (let k = 0; k < tiers; k++) {
        const u = k / tiers, th = hgt / tiers;
        const w = w0 * (1 - u * 0.78) * (0.8 + rnd() * 0.4);
        buf.box(px + lean * u * w0, y + th / 2, pz + lean * u * w0 * 0.6,
                w / 2, th / 2, w * (0.7 + rnd() * 0.5) / 2,
                shade(crust, -0.25 + u * 0.22 + (rnd() - 0.5) * 0.12));
        y += th;
      }
      // molten at the base, where it came out of the floor
      if (rnd() < 0.45) {
        bright.quad([px - w0, floorY + 0.4, pz - w0], [px + w0, floorY + 0.4, pz - w0],
                    [px + w0, floorY + 0.4, pz + w0], [px - w0, floorY + 0.4, pz + w0],
                    shade(hot, 0.1));
      }
    }
  }
}

/**
 * Rock spires standing up through an overcast - the world under Cloudbreak.
 *
 * The whole point of this one is that the track threads *between* the spires
 * rather than over a landscape, so unlike the towers and mesas these are
 * allowed all the way up to the cap - they are meant to stand beside you at
 * road level and above it. That makes the footprint test load-bearing on its
 * own (same as Jump City's towers): `clear` is asked about the spire's whole
 * width, because it is a corner of a wide rock that ends up over a kerb.
 *
 * None of it is in the collider. A spire is scenery you drive past, and on a
 * track where missing the road is a fall anyway, one you could hit would only
 * ever be an invisible wall the procedural placement put in the racing line.
 */
function pillarsBelow(buf, soft, cfg, rnd, x0, x1, z0, z1, deckY, floorY, cap, CELL, clear) {
  // **No floor plate.** The first version laid one, and from a camera that is
  // nearly level with the road the result was unmistakably a grey sea with
  // white floes on it and the spires standing in it like pilings. Leaving the
  // bottom open means the space under the cloud is the sky dome fading into
  // fog, which is what being a long way up actually looks like. `floor` is
  // still honoured if a palette explicitly asks for one.
  if (cfg.floor != null) solid_plate(buf, x0, x1, z0, z1, floorY, cfg.floor);

  const rock = cfg.rock != null ? cfg.rock : 0x6a5c4c;
  // Spires grow out of the cloud rather than up off a floor, so their base is
  // just under the deck and their feet are lost in it - which is the whole
  // image, and also why there is nothing to see where a floor would have been.
  const root = deckY - (cfg.root != null ? cfg.root : 80);
  const step = CELL * (cfg.spireStep != null ? cfg.spireStep : 13);
  for (let x = x0; x < x1; x += step) {
    for (let z = z0; z < z1; z += step) {
      if (rnd() > (cfg.spireDensity != null ? cfg.spireDensity : 0.6)) continue;
      const px = x + rnd() * step, pz = z + rnd() * step;
      // Wide enough to read as rock at this distance. Thin reads as a piling.
      const w0 = 26 + rnd() * 38;
      if (!clear(px, pz, w0 * 0.9)) continue;
      const top = Math.min(cap, deckY + (cfg.rise != null ? cfg.rise : 58) * (0.35 + rnd()));
      if (top - root < 40) continue;
      // Stacked tiers, each narrower and slightly offset, so a spire has a
      // silhouette instead of being a column.
      const tiers = 4 + Math.floor(rnd() * 4);
      let y = root, w = w0;
      const lx = (rnd() - 0.5) * 0.5, lz = (rnd() - 0.5) * 0.5;
      for (let t = 0; t < tiers; t++) {
        const h = (top - root) / tiers * (0.8 + rnd() * 0.45);
        const u = t / tiers;
        buf.box(px + lx * (top - root) * u, y + h / 2, pz + lz * (top - root) * u,
                w / 2, h / 2, w * (0.8 + rnd() * 0.4) / 2,
                shade(rock, (rnd() - 0.5) * 0.24 - u * 0.06));
        y += h;
        w *= 0.72 + rnd() * 0.16;
        if (w < 1.6) break;
      }
      // No green cap. These were meant to read as land on top of the taller
      // spires, and at this distance a flat green slab on a grey rock reads as
      // a slab on a rock - it made the good ones look like they were wearing
      // hats. The silhouette does the work instead.
    }
  }

  cloudDeck(soft, cfg, rnd, x0, x1, z0, z1, deckY, CELL);
}

function solid_plate(buf, x0, x1, z0, z1, y, color) {
  buf.quad([x0, y, z0], [x0, y, z1], [x1, y, z1], [x1, y, z0], color);
}

/**
 * Ground that follows the ribbon, for a track whose road climbs and falls too
 * far for one flat plate.
 *
 * Every other ground track keeps its road between 0 and 20 and sits it on a
 * single quad at `track.ground`, which is both the grass you see and the
 * OFFROAD surface you are punished on. Spa falls 63 units, so that plate would
 * be an opaque, collidable ceiling over most of the lap - the car would spend
 * from Pouhon to Stavelot driving underneath the world.
 *
 * So the ground here is a height field sampled off the road itself: near the
 * ribbon it is the height of the closest point *on* it, and further out it
 * blends into an inverse-distance-squared average of the stations in reach.
 * Three things follow from doing it this way rather than authoring a heightmap:
 *
 *  - it cannot disagree with the track, because it is derived from it;
 *  - a road cut into a hillside falls out for free, and so does the bank
 *    between Pouhon and Blanchimont where the two legs pass at different
 *    heights;
 *  - and the same sampler places the trees, the gravel, the armco and the
 *    grandstands, so none of them can float or sink.
 *
 * The field is built once at CELL resolution and bilinear-sampled after that.
 */
function buildTerrain(track, CELL, bbox, apron, drop) {
  const line = track.line;

  // **A station with road underneath it is not ground, and must not be in the
  // field.** This grid takes one height per cell from the *nearest* station, so
  // where a circuit crosses over itself the upper road wins the cells beside
  // the lower one and the field fills the gap between them solid - the road you
  // drive under ends up buried in a mound, and the mound is in the collider. On
  // Suzuka's crossing that measured 12.8 units of ground over the tarmac.
  //
  // Dropping those stations leaves the field following the lower road, which is
  // what the ground there actually is; the road above it is then a bridge, and
  // a bridge's deck, piers and parapet are `scenery.js`'s job. The other two
  // consumers need no change and get this for free, because both already ask
  // `toRoad` whether some other leg is nearer: `addApron` clips the run-off
  // back and `addArmco` skips the barrier, so the span correctly gets neither.
  //
  // **Seeded narrowly, then grown along the ribbon**, and it has to be done in
  // that order. The seed is a real overlap of tarmac - `hw + hw`, the same test
  // `overRoad` uses - which on a track that never crosses itself marks nothing
  // at all. Growing it by plan distance instead was tried and is what not to
  // do: at `hw + hw + apron` it marked 568 of Spa's 906 stations, because a
  // circuit on a hillside has lower road within fifty units of most of itself,
  // and it put ground over Spa's own tarmac in 185 places. Growing *along the
  // road* from a seed cannot do that - an empty seed stays empty, so Spa and
  // Silverstone are untouched by construction rather than by luck.
  //
  // The growth exists because a crossing is shallow: the span either side of
  // where the tarmac actually overlaps is still ten units up and only twenty or
  // thirty out, so it goes on winning the cells beside the lower road's run-off.
  // Seeding alone left 3.9 units of ground over Suzuka's under-bridge road.
  // What has to be clear of the field is the whole footprint the lower road's
  // apron needs, measured along the bridge rather than around it.
  const over = new Uint8Array(line.length);
  {
    const step = track.station || 3.5;
    const near = Math.ceil(30 / step) + 1;
    let any = false;
    for (let i = 0; i < line.length; i++) {
      const e = line[i];
      for (let j = 0; j < line.length; j++) {
        if (Math.abs(j - i) <= near) continue;
        const o = line[j];
        if (o.air || o.p[1] > e.p[1] - 2) continue;
        const r = e.hw + o.hw + 2;
        const dx = o.p[0] - e.p[0], dz = o.p[2] - e.p[2];
        if (dx * dx + dz * dz < r * r) { over[i] = 1; any = true; break; }
      }
    }
    if (any) {
      const grow = Math.ceil((apron + 8) / step);
      const ring = !!track.closed;
      const seed = over.slice();
      const n = line.length;
      for (let i = 0; i < n; i++) {
        if (!seed[i]) continue;
        for (let d = -grow; d <= grow; d++) {
          let k = i + d;
          if (ring) k = ((k % n) + n) % n;
          else if (k < 0 || k >= n) continue;
          over[k] = 1;
        }
      }
    }
  }

  const PAD = CELL * 10;
  const x0 = bbox.x0 - PAD, x1 = bbox.x1 + PAD;
  const z0 = bbox.z0 - PAD, z1 = bbox.z1 + PAD;
  const nx = Math.ceil((x1 - x0) / CELL) + 1;
  const nz = Math.ceil((z1 - z0) / CELL) + 1;

  // Bucket the stations so each grid point only looks at what is near it.
  //
  // The buckets live in a flat array indexed by integer coordinates rather than
  // in a Map keyed on `bx + ',' + bz`. It is the same buckets holding the same
  // stations, and it is most of what this function costs: every cell reads its
  // whole 9x9 neighbourhood, so a string key is 15,810 x 81 concatenations and
  // hashes - 1.3 million of them - to answer a question that is an array index.
  const BUCKET = 48, REACH = 190, REACH2 = REACH * REACH;
  const span = Math.ceil(REACH / BUCKET);
  const bxMin = Math.floor(x0 / BUCKET) - span - 1;
  const bzMin = Math.floor(z0 / BUCKET) - span - 1;
  const nbx = Math.floor(x1 / BUCKET) + span + 2 - bxMin;
  const nbz = Math.floor(z1 / BUCKET) + span + 2 - bzMin;
  const buckets = new Array(nbx * nbz).fill(null);
  for (let i = 0; i < line.length; i++) {
    if (over[i]) continue;                 // on a bridge: not ground, see above
    const p = line[i].p;
    const bx = Math.floor(p[0] / BUCKET) - bxMin, bz = Math.floor(p[2] / BUCKET) - bzMin;
    if (bx < 0 || bx >= nbx || bz < 0 || bz >= nbz) continue;
    const k = bx * nbz + bz;
    let a = buckets[k];
    if (!a) buckets[k] = a = [];
    a.push(i);
  }
  // The stations' coordinates, flat. `line[i].p[0]` is three property loads and
  // a bounds check per axis per candidate, and the inner loop below runs about
  // eighteen million times on Spa.
  const px_ = new Float64Array(line.length), py_ = new Float64Array(line.length),
        pz_ = new Float64Array(line.length);
  for (let i = 0; i < line.length; i++) {
    px_[i] = line[i].p[0]; py_[i] = line[i].p[1]; pz_[i] = line[i].p[2];
  }
  // The neighbourhood, nearest bucket first. Visiting it in this order is what
  // lets the projection bound below actually reject anything: scanning from a
  // corner leaves `best` at infinity until most of the work is already done.
  const ring = [];
  for (let dx = -span; dx <= span; dx++) {
    for (let dz = -span; dz <= span; dz++) ring.push([dx, dz]);
  }
  ring.sort((a, b) => (a[0] * a[0] + a[1] * a[1]) - (b[0] * b[0] + b[1] * b[1]));
  const ringX = new Int32Array(ring.map((o) => o[0]));
  const ringZ = new Int32Array(ring.map((o) => o[1]));

  // The nearest road is the nearest point on the *ribbon*, not the nearest
  // station, and that distinction is the whole difference between run-off that
  // reads as gravel and run-off with grass torn through it.
  //
  // Nearest-station makes `near` a staircase: every point in a station's
  // Voronoi cell gets that station's exact height, so the field steps by a
  // whole station's rise at each cell boundary. The swept apron, meanwhile,
  // interpolates smoothly between the same two stations. On Spa's steepest
  // grade a station is 0.64 units of descent, so the two surfaces disagree by
  // up to a third of a unit either way - a hundred times the 0.03 the apron is
  // lifted by - and the height field pokes up through the gravel in patches all
  // the way down the hill. Measured before this: 19% of the run-off had grass
  // standing above it, by as much as 3.4 units.
  //
  // Projecting onto the segment and lerping its height is exactly what the
  // apron's own sweep does, so on a straight the two agree to the bit and on a
  // corner to the ribbon's curvature. It also makes `toRoad` an honest distance
  // to the road rather than to the nearest survey peg, which is what the apron's
  // clipping, the armco and the stands all wanted it to be anyway.
  // Projecting onto a segment costs a divide and a dozen flops, and doing it for
  // every station in reach of every cell is 100M of them on Spa - it took the
  // field from 83ms to build to 630ms, and this runs inside QuickJS on the
  // server as well as in the browser. Two things make it cheap again without
  // changing a single sample:
  //
  //  - `1/L2` is a property of the segment, not of the cell, so it is computed
  //    once here rather than 90,000 times;
  //  - and a segment whose *station* is further off than `best + segMax` cannot
  //    contain a nearer point than the one already found, so it is never
  //    projected at all. That bound is only worth anything if `best` gets small
  //    early, which is why the buckets are visited nearest-first below instead
  //    of starting from a corner of the neighbourhood.
  const closed = !!track.closed;
  const segs = new Float64Array(line.length * 7);
  let segMax = 0;
  for (let i = 0; i < line.length; i++) {
    const a = line[i].p;
    const j = i + 1 < line.length ? i + 1 : (closed ? 0 : i);
    const b = line[j].p;
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const L2 = dx * dx + dz * dz;
    const o = i * 7;
    segs[o] = a[0]; segs[o + 1] = a[1]; segs[o + 2] = a[2];
    segs[o + 3] = dx; segs[o + 4] = dy; segs[o + 5] = dz;
    segs[o + 6] = L2 > 0 ? 1 / L2 : 0;
    segMax = Math.max(segMax, Math.sqrt(L2));
  }

  // height, and the distance to the nearest road centre - the second is what
  // paints gravel next to the road and grass beyond it.
  const H = new Float32Array(nx * nz);
  const D = new Float32Array(nx * nz);
  for (let ix = 0; ix < nx; ix++) {
    const px = x0 + ix * CELL;
    const bx = Math.floor(px / BUCKET) - bxMin;
    for (let iz = 0; iz < nz; iz++) {
      const pz = z0 + iz * CELL;
      const bz = Math.floor(pz / BUCKET) - bzMin;
      let wsum = 0, hsum = 0, best = Infinity, bestY = 0, gate = Infinity;
      for (let r = 0; r < ringX.length; r++) {
        const qx2 = bx + ringX[r], qz2 = bz + ringZ[r];
        if (qx2 < 0 || qx2 >= nbx || qz2 < 0 || qz2 >= nbz) continue;
        const a = buckets[qx2 * nbz + qz2];
        if (a === null) continue;
        for (let n = 0; n < a.length; n++) {
          const i = a[n];
          const ex = px_[i] - px, ez = pz_[i] - pz;
          const d2 = ex * ex + ez * ez;
          // Nearest point on this station's segment, and its height there -
          // but only where this segment could possibly hold one.
          if (d2 < gate) {
            const o = i * 7;
            const sx = segs[o], sz = segs[o + 2], dx2 = segs[o + 3], dz2 = segs[o + 5];
            const u = Math.max(0, Math.min(1,
              ((px - sx) * dx2 + (pz - sz) * dz2) * segs[o + 6]));
            const ax = sx + dx2 * u - px, az = sz + dz2 * u - pz;
            const q2 = ax * ax + az * az;
            if (q2 < best) {
              best = q2; bestY = segs[o + 1] + segs[o + 4] * u;
              const g = Math.sqrt(best) + segMax;
              gate = g * g;
            }
          }
          if (d2 > REACH2) continue;
          const w = 1 / (d2 + 12);
          wsum += w; hsum += w * py_[i];
        }
      }
      const idx = ix * nz + iz;
      // Nothing in reach happens only out past the padding, where the nearest
      // station is still the only sensible answer - a global base level there
      // turns the outfield into a bowl with the circuit on a plateau in it.
      const far = wsum > 0 ? hsum / wsum : bestY;
      const d = best === Infinity ? 1e6 : Math.sqrt(best);
      // Inside the apron the ground is *exactly* the nearest road's height,
      // less the same drop the apron uses. That is what lets the swept run-off
      // and this grid agree where they meet. An inverse-distance blend right up
      // to the kerb was the first attempt and is what made the gravel wander
      // above and below the road: it averages in stations from further up and
      // down the hill, so beside a climb the ground came out higher than the
      // tarmac and buried it.
      const BLEND = 70;
      const near = bestY - drop;
      const t = Math.max(0, Math.min(1, (d - apron) / BLEND));
      H[idx] = near + (far - near) * (t * t * (3 - 2 * t));
      D[idx] = d;
    }
  }

  // A flush road (`terrain.drop` under the usual 1.2) has no slack for this
  // grid's bilinear cells, which stand proud of the tarmac wherever the road
  // curves upward - the foot of a jump ramp. So under and beside the road each
  // cell takes the lowest of itself and its neighbours; the swept apron, which
  // is exact, is what shows there.
  if (drop < 1.2) {
    const H0 = H.slice(), lim = apron * 0.6;
    for (let ix = 1; ix < nx - 1; ix++) {
      for (let iz = 1; iz < nz - 1; iz++) {
        const idx = ix * nz + iz;
        if (D[idx] > lim) continue;
        H[idx] = Math.min(H0[idx], H0[idx - 1], H0[idx + 1], H0[idx - nz], H0[idx + nz],
                          H0[idx - nz - 1], H0[idx - nz + 1], H0[idx + nz - 1], H0[idx + nz + 1]);
      }
    }
  }

  const sample = (arr, x, z) => {
    const fx = Math.min(nx - 1.001, Math.max(0, (x - x0) / CELL));
    const fz = Math.min(nz - 1.001, Math.max(0, (z - z0) / CELL));
    const ix = Math.floor(fx), iz = Math.floor(fz);
    const tx = fx - ix, tz = fz - iz;
    const a = arr[ix * nz + iz], b = arr[(ix + 1) * nz + iz];
    const c = arr[ix * nz + iz + 1], d = arr[(ix + 1) * nz + iz + 1];
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
  };

  return {
    nx, nz, x0, z0, CELL,
    /** Terrain surface height under a world point. */
    height: (x, z) => sample(H, x, z),
    /** Distance from a world point to the nearest road centre. */
    toRoad: (x, z) => sample(D, x, z),
    gridH: H, gridD: D,
  };
}

/**
 * The run-off, swept along the ribbon rather than sampled from the grid.
 *
 * This is the whole reason the gravel is not part of `drawTerrain`. The height
 * field is an 8-unit grid, and its vertices do not lie on the road edge - so a
 * cell straddling the kerb interpolates across it and comes out above the
 * tarmac in some places and below it in others. What that looks like is gravel
 * sawing in and out of the road, gravel lying *over* the road, and a hole at
 * the edge of a corner you can drop through. All of that was one bug.
 *
 * Sweeping the ribbon fixes it by construction: these quads are built from the
 * same stations and the same `lat` the road is, so the inner edge of the run-off
 * is the road's edge, exactly, all the way round.
 *
 * The apron sits `drop` below the road from the kerb outward rather than
 * meeting it flush, for the reason the flat ground plate does: coplanar road
 * and run-off makes the ground query a coin toss between them, and the car
 * spends whole corners behaving as if it were on gravel.
 */
function addApron(buf, col, track, pal, terrain, cfg, drop) {
  const line = track.line;
  const A = cfg.apron != null ? cfg.apron : 34;
  const gTo = cfg.gravel != null ? cfg.gravel : 22;
  const grit = pal.gravel != null ? pal.gravel : pal.ground;
  // Bands, as distances from the road *centre*. The gravel/grass change is a
  // band boundary rather than a per-quad colour test, so the edge is a clean
  // line along the road instead of a staircase.
  // The lift is not slop. Where the swept apron and the height field overlap
  // they are all but coplanar - both are "nearest road height, less the drop" -
  // and coplanar surfaces z-fight into a shimmering mess along the entire
  // circuit, so the apron is raised a hair to settle the depth test in its
  // favour.
  //
  // It was 0.03, and 0.03 is only enough if the two surfaces really do agree.
  // They did not: the field used to take its height from the nearest *station*
  // rather than the nearest point on the ribbon, so it stepped by a whole
  // station's rise while the apron interpolated, and on the descent it stood a
  // third of a unit proud of the gravel in patches all the way down the hill.
  // `buildTerrain` no longer does that, and this is the margin over what is
  // left: an eighth of the drop, well under what reads as a step, and past the
  // 99th percentile of the disagreement that remains.
  //
  // **A banked station has far less room for it, and none to spare.** The apron
  // is one horizontal band at the station's *centre* height, so on a rolled
  // station the road's lower kerb is already `|lat.y| * hw` beneath that centre
  // - 1.17 units through Pouhon's eight degrees, against a drop of 1.2. The
  // whole clearance between the run-off and the low side of the road there is
  // three hundredths of a unit, and a flat 0.15 spends five times it: the gravel
  // comes up *through* the left-hand kerb and the edge of the road reads as
  // lifted, which is exactly what it looks like from the car. So the lift is
  // whatever the bank leaves - full value on the 96% of the circuit that is flat,
  // and squeezed to nothing round the one corner that is not.
  const LIFT = 0.15;
  const lift = (e) => Math.max(0.01,
    Math.min(LIFT, drop - Math.abs(e.lat[1]) * e.hw - 0.01));
  const at = (e, o) => [e.p[0] + e.lat[0] * o, e.p[1] - drop + lift(e),
                        e.p[2] + e.lat[2] * o];

  // How far this station's run-off may reach on this side before it starts
  // laying gravel over some *other* part of the circuit.
  //
  // Spa's legs pass as close as 43 units, and two aprons of 38 do not fit in
  // that - so without this the Pouhon apron is drawn straight across the
  // Blanchimont tarmac, at Pouhon's height. That is the "gravel covering the
  // road" and the stray quads hanging in the infield: both are one apron
  // trespassing on another leg.
  //
  // The test needs nothing to know which corners are tight. `toRoad` is the
  // distance to the *nearest* road centre, so at a point `o` out from our own
  // road it reads back `o` exactly when we are the nearest thing - and less
  // when somebody else is. Clipping on that makes the union of all the aprons
  // cover everything within reach of the ribbon exactly once.
  const reach = (e, s) => {
    let lim = A;
    for (let o = e.hw; o <= A; o += 2) {
      const p = at(e, s * o);
      if (terrain.toRoad(p[0], p[2]) < o - 2.5) { lim = o - 2; break; }
    }
    return Math.max(e.hw, lim);
  };
  const lims = [];
  for (const e of line) lims.push([reach(e, -1), reach(e, 1)]);

  // Taper the limit instead of letting it drop off a cliff. The test above is
  // per station, so a run-off that has to give way to a neighbouring leg used
  // to go from its full width to nothing between two stations 3.5 units apart,
  // and that wedge is the last of the stray shards in the infield. Two sweeps
  // with a slope cap turn the cut into a gentle taper; the track is a ring, so
  // they wrap.
  const N = lims.length, SLOPE = 1.4;
  for (const k of [0, 1]) {
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 1; i <= N; i++) {
        const p = lims[(i - 1) % N][k], c = i % N;
        lims[c][k] = Math.min(lims[c][k], p + SLOPE);
      }
      for (let i = N - 1; i >= -1; i--) {
        const nx = lims[((i + 1) % N + N) % N][k], c = ((i % N) + N) % N;
        lims[c][k] = Math.min(lims[c][k], nx + SLOPE);
      }
    }
  }

  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1];
    if (a.air || b.air) continue;
    for (const s of [-1, 1]) {
      const cap = Math.min(lims[i][s < 0 ? 0 : 1], lims[i + 1][s < 0 ? 0 : 1]);
      const edges = [a.hw, Math.min(gTo, cap), Math.min(A, cap)];
      for (let k = 0; k + 1 < edges.length; k++) {
        const o0 = s * edges[k], o1 = s * edges[k + 1];
        if (Math.abs(edges[k + 1]) <= Math.abs(edges[k]) + 0.05) continue;
        // No snapping the outer edge onto the height field. It looks like the
        // careful thing to do and it is what produced the shards hanging in the
        // infield: `terrain.height` returns the height of whatever road is
        // *nearest*, so wherever two legs pass close the outer corners of these
        // quads got yanked to the other leg's height and the band came out as a
        // skewed sheet across the gap. It is unnecessary as well as wrong -
        // inside the apron the height field is already `nearest road - drop`
        // by construction (see buildTerrain), which is exactly this height, so
        // the two surfaces meet on their own.
        const p0 = at(a, o0), p1 = at(b, o0), p2 = at(b, o1), p3 = at(a, o1);
        const c = k === 0 ? grit : pal.ground;
        buf.quad(p0, p1, p2, p3, c);
        buf.quad(p3, p2, p1, p0, c);
        // **Collided only where it faces up.** Which way round this quad winds
        // depends on the side of the road, so on one side it was a floor facing
        // down. An upright car never picks one of those (its normal disagrees
        // with the car's up), so leaving them out changes nothing for it - but
        // a car flipped by an item hit agreed with it, grounded on it, and
        // drove along underneath the ground until it fell out of the world.
        // The height field is under the whole apron, so nothing is lost.
        if ((p1[2] - p0[2]) * (p2[0] - p0[0]) - (p1[0] - p0[0]) * (p2[2] - p0[2]) > 0) {
          col.addQuad(p0, p1, p2, p3, KIND.OFFROAD);
        }
      }
      // The lip under the kerb, so the step down to the gravel reads as a step
      // rather than as the road floating. It has to reach the *kerb*, which on a
      // rolled station is not `drop` above the run-off: the apron is one
      // horizontal band at the station's centre height, so a bank puts one kerb
      // above it and the other below. Standing the lip a fixed `drop` tall was
      // the old way and it built a wall - through Pouhon's eight degrees the
      // inside lip finished 1.19 units *over* the road it was supposed to be
      // holding up, which from the car is the left-hand edge of the track lifted
      // into the air for the length of the corner, and the outside kerb was left
      // hanging over a lip 1.16 too short to meet it. Both are the same missing
      // term. (`e.lat[1] * hw` is the kerb height for a station with no
      // cross-section; the run-off only exists on a terrain track and no track
      // in the pool is both, so there is no profile to sample here.)
      const kerbY = (e) => e.p[1] + e.lat[1] * s * e.hw;
      const k0 = at(a, s * a.hw), k1 = at(b, s * b.hw);
      const t0 = [k0[0], kerbY(a), k0[2]], t1 = [k1[0], kerbY(b), k1[2]];
      buf.quad(t0, t1, k1, k0, shade(pal.road, -0.25));
      buf.quad(k0, k1, t1, t0, shade(pal.road, -0.25));
    }
  }
}

/**
 * The armco: a continuous barrier set well back from the road, standing on the
 * terrain, with sponsor hoardings on it.
 *
 * This is deliberately **not** the `rail` mechanic. A rail is a wall on the
 * kerb, which on a Grand Prix circuit would make the run-off decorative and the
 * whole lap a bobsleigh run. This sits past the gravel: you can run wide, lose
 * time in the grit and come back, but you cannot drive into the forest.
 *
 * Where the circuit doubles back on itself - the inside of La Source, Rivage,
 * the Bus Stop - there is not room for a barrier and the two sides would meet
 * in the middle. Nothing has to know which corners those are: if the nearest
 * road centre to a barrier post is closer than the barrier's own offset, some
 * *other* part of the track is there, and the segment is skipped.
 *
 * One collision quad per segment, not two, for the reason `wallStrip` gives:
 * the wall query works its push-out direction out from the closest point on the
 * triangle, so a single face stops a car arriving from either side, and a
 * second face makes every contact fire twice and scrub the car's speed.
 */
function addArmco(buf, col, track, pal, terrain, cfg, drop) {
  const line = track.line;
  const back = cfg.armco != null ? cfg.armco : 26;
  const H = cfg.armcoH != null ? cfg.armcoH : 1.7;
  const rail = pal.rail != null ? pal.rail : 0xd8dde2;
  const posts = [];                 // where a hoarding may later be hung

  // Each post carries the way back to the road, so a board hung here knows
  // which face to print on.
  //
  // The footing comes from the barrier's *own* station rather than from
  // `terrain.height`, and that is the fix for the jagged pale streak that used
  // to run through the infield. The height field returns the height of whatever
  // road is nearest, so a barrier standing 27 units out beside a place where
  // two legs pass close had its footing flip between the two from post to post
  // and zigzagged through forty units of height. Everything inside the apron
  // stands on the road it belongs to, which is also what the run-off does.
  const at = (e, s) => {
    const x = e.p[0] + e.lat[0] * s * back;
    const z = e.p[2] + e.lat[2] * s * back;
    const p = [x, e.p[1] - drop - 0.2, z];
    p.n = [-s * e.lat[0], 0, -s * e.lat[2]];
    return p;
  };
  for (const s of [-1, 1]) {
    let run = [];
    const flush = () => {
      for (let k = 0; k + 1 < run.length; k++) {
        const a = run[k], b = run[k + 1];
        const at2 = [a[0], a[1] + H, a[2]], bt = [b[0], b[1] + H, b[2]];
        col.addQuad(a, b, bt, at2, KIND.WALL);
        buf.quad(a, b, bt, at2, rail);
        buf.quad(at2, bt, b, a, rail);
        // a dark plinth, so the barrier reads as standing on the ground rather
        // than as a ribbon hovering over it
        buf.quad([a[0], a[1], a[2]], [b[0], b[1], b[2]],
                 [b[0], b[1] - 0.55, b[2]], [a[0], a[1] - 0.55, a[2]], shade(rail, -0.55));
      }
      if (run.length > 3) posts.push(run.slice());
      run = [];
    };
    for (let i = 0; i < line.length; i++) {
      const e = line[i];
      if (e.air || e.pf || e.n[1] < 0.75) { flush(); continue; }
      const p = at(e, s);
      // Another part of the circuit is closer than our own offset, so there is
      // no room here - the inside of a hairpin, or a leg passing alongside.
      if (terrain.toRoad(p[0], p[2]) < back - 2.5) { flush(); continue; }
      run.push(p);
    }
    flush();
  }
  return posts;
}

/**
 * A buffer of textured quads, one per sponsor board.
 *
 * The rest of the world here is flat-shaded vertex colour with no textures at
 * all, and this is the one exception: a hoarding has to be *readable*, and
 * letters built out of boxes stop being letters about forty units away, which
 * is where you actually see them from. So boards carry a canvas texture - the
 * same trick render.js already uses for the name tags over the cars.
 *
 * The quads are written in world space with their UVs, and every board sharing
 * a sponsor shares one buffer, so the whole circuit's advertising is five or
 * six draw calls rather than one per board.
 */
class SignBuf {
  constructor() { this.pos = []; this.uv = []; }
  /** A quad from its centre, a half-width along `r` and a half-height along `u`.
   *
   *  `r` is flipped if needed so the face's winding points at `n` - the board
   *  has to face the road it is advertising to, and which way a mirrored
   *  placement ends up winding is not something the caller should have to
   *  reason about. Everything here is single sided: the back of a board is a
   *  plain panel in the world mesh, not the same word printed in mirror
   *  writing, which is what DoubleSide gives you.
   */
  panel(c, r, u, hw, hh, n) {
    // face normal is r x u; flip r if that points away from the road
    const cr = [r[1] * u[2] - r[2] * u[1], r[2] * u[0] - r[0] * u[2],
                r[0] * u[1] - r[1] * u[0]];
    if (n && cr[0] * n[0] + cr[1] * n[1] + cr[2] * n[2] < 0) {
      r = [-r[0], -r[1], -r[2]];
    }
    const P = (sr, su) => [c[0] + r[0] * sr * hw + u[0] * su * hh,
                           c[1] + r[1] * sr * hw + u[1] * su * hh,
                           c[2] + r[2] * sr * hw + u[2] * su * hh];
    const a = P(-1, -1), b = P(1, -1), d = P(1, 1), e = P(-1, 1);
    for (const [v, uv] of [[a, [0, 0]], [b, [1, 0]], [d, [1, 1]],
                           [a, [0, 0]], [d, [1, 1]], [e, [0, 1]]]) {
      this.pos.push(v[0], v[1], v[2]);
      this.uv.push(uv[0], uv[1]);
    }
    return [a, b, d, e];
  }
  toMesh(tex) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeVertexNormals();
    return new THREE.Mesh(g, new THREE.MeshBasicMaterial({
      map: tex, side: THREE.FrontSide, fog: true,
    }));
  }
}

/**
 * Every mark that goes on a board, as a file.
 *
 * None of these is drawn in code, and the four that are not this site's used to
 * be. A shield, a bell, a chevron and an eagle's head are each a few dozen
 * canvas paths, they were all *recognisable*, and every one of them was
 * obviously a drawing of a logo rather than the logo - which on a board whose
 * entire job is to read as a brand at a hundred miles an hour is the only thing
 * that matters. The real artwork is smaller than the code that approximated it.
 *
 * Three come from inside this repo: Conductor's locomotive is the file its
 * own site draws, and King of Tokyo's monster and Rat Screw's pyramid are those
 * games' app icons. The other four are the brands' own, off Wikipedia. Penn's
 * is a PNG resampled to 1200 wide - the original is 2908 and half a megabyte,
 * for a mark that is never drawn wider than about 200 pixels.
 *
 * They load as `Image`s off the static tree and land after the track is built,
 * which is fine - see `signTexture`, which repaints when they do.
 */
const LOGOS = {
  ttr: '/static/img/sponsors/ttr-train.svg',
  kot: '/static/img/sponsors/kot.svg',
  ers: '/static/img/sponsors/ers.svg',
  penn: '/static/img/sponsors/penn.png',
  taco: '/static/img/sponsors/tacobell.svg',
  marlboro: '/static/img/sponsors/marlboro.svg',
  eagles: '/static/img/sponsors/eagles.svg',
  costco: '/static/img/sponsors/costco.svg',
};
const _logo = {};
function logo(key) {
  if (key in _logo) return _logo[key].im;
  const im = new Image();
  const ready = new Promise((res) => { im.onload = res; im.onerror = res; });
  im.src = LOGOS[key];
  _logo[key] = { im, ready };
  return im;
}

/** Every face a board is set in, asked for by name so the browser fetches it.
 *
 *  A `@font-face` is only downloaded when something on the page is *set* in it,
 *  and nothing on the play page is set in any of these - they exist for the
 *  boards alone. Without an explicit `load` the rule sits there unused, the
 *  canvas silently falls back, and Spa's advertising comes out in whatever the
 *  machine had lying around. `document.fonts.ready` on its own does not fix
 *  this: it resolves happily, having loaded nothing.
 */
const BOARD_FONTS = ['700 60px Cinzel', '400 60px "xkcd Script"',
                     '400 60px Metamorphous', '900 60px "Titillium Web"',
                     'italic 800 60px "Barlow Condensed"'];
/** One promise for the whole of a board's artwork, shared by every board.
 *
 *  It has to be shared. Each texture used to hang its own `onload` on the three
 *  `Image`s, which are one object each however many boards want them - so the
 *  ninth board's handler replaced the eighth's, the first eight never heard
 *  that anything had arrived, and the only board on the circuit that ever
 *  repainted was whichever happened to be built last. What you get is the
 *  layout you designed with none of the logos on it and the fallback font, and
 *  it looks deliberate.
 */
let _art = null;
function boardArt() {
  if (_art) return _art;
  if (typeof document === 'undefined') return (_art = Promise.resolve());
  const waits = Object.keys(LOGOS).map((k) => { logo(k); return _logo[k].ready; });
  if (document.fonts) {
    waits.push(...BOARD_FONTS.map((f) => document.fonts.load(f).catch(() => {})));
  }
  return (_art = Promise.all(waits));
}

// --- drawing helpers shared by the boards -----------------------------------

/** Fill the board and put a hairline frame on it. */
function plate(g, W, H, bg, edge) {
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  if (edge) {
    g.strokeStyle = edge;
    g.lineWidth = Math.round(H * 0.035);
    g.strokeRect(g.lineWidth / 2, g.lineWidth / 2, W - g.lineWidth, H - g.lineWidth);
  }
}

/** A wordmark, centred on (cx, cy), squeezed rather than clipped if it is wide.
 *
 *  Canvas has no letter-spacing, so tracking is drawn a glyph at a time. The
 *  squeeze is horizontal only: a sponsor with a long name gets a condensed
 *  wordmark, which is what a real one would do, rather than a smaller one that
 *  stops being readable from the far side of the road.
 */
function word(g, str, cx, cy, maxW, opt) {
  const o = opt || {};
  g.save();
  g.font = o.font;
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  const tr = o.track || 0;
  const glyphs = str.split('');
  const w = glyphs.reduce((a, ch) => a + g.measureText(ch).width, 0) + tr * (glyphs.length - 1);
  const k = w > maxW ? maxW / w : 1;
  g.translate(cx, cy);
  if (o.slant) g.transform(1, 0, -o.slant, 1, 0, 0);
  g.scale(k, 1);
  let x = -w / 2;
  for (const ch of glyphs) {
    if (o.shadow) {
      g.fillStyle = o.shadow;
      g.fillText(ch, x + (o.shadowAt || 3), (o.shadowAt || 3));
    }
    g.fillStyle = o.fill;
    g.fillText(ch, x, 0);
    if (o.stroke) {
      g.lineWidth = o.strokeW || 3;
      g.strokeStyle = o.stroke;
      g.strokeText(ch, x, 0);
    }
    x += g.measureText(ch).width + tr;
  }
  g.restore();
  return w * k;
}

/** A hot dog, in paths, centred on (cx, cy) and `h` tall.
 *
 *  Drawn rather than fetched, and that is not the same decision the four outside
 *  brands made. Their marks are commissioned artwork with a single correct
 *  version, so the file has to *be* that version; a hot dog is a hot dog, there
 *  is no authoritative drawing of one to get wrong, and drawing it keeps the
 *  board free of an eighth asset.
 *
 *  Only ops the board test's stub canvas implements: no `ellipse` and no
 *  `roundRect`, so the rounded ends are `arc` under a `scale` and the mustard is
 *  a `quadraticCurveTo` zigzag. A painter that reaches past the stub throws
 *  inside `buildTrack`, which takes the whole track down with it.
 */
function hotdog(g, cx, cy, h) {
  // Short and fat rather than long and thin. At 1.55 by 0.27 it came out a sliver
  // on the board and read as a stray yellow line, not as food.
  const L = h * 1.28, r = h * 0.38;
  // Bun: a long capsule, drawn as a rect between two round ends.
  const cap = (x, rad, k) => {
    g.beginPath();
    g.arc(x, cy, rad, 0, Math.PI * 2);
    g.fillStyle = k;
    g.fill();
  };
  g.fillStyle = '#e0a75c';
  g.fillRect(cx - L / 2, cy - r, L, r * 2);
  cap(cx - L / 2, r, '#e0a75c');
  cap(cx + L / 2, r, '#e0a75c');
  // Sausage, sitting a little proud of the bun.
  const sr = r * 0.62, sl = L * 1.04;
  g.fillStyle = '#a8422c';
  g.fillRect(cx - sl / 2, cy - sr * 0.55, sl, sr * 1.1);
  for (const s of [-1, 1]) cap(cx + s * sl / 2, sr * 0.55, '#a8422c');
  // Mustard.
  g.strokeStyle = '#f2c033';
  g.lineWidth = Math.max(1, h * 0.075);
  g.beginPath();
  g.moveTo(cx - sl * 0.42, cy);
  const step = sl * 0.84 / 4;
  for (let k = 0; k < 4; k++) {
    const x0 = cx - sl * 0.42 + step * k;
    g.quadraticCurveTo(x0 + step * 0.5, cy + (k % 2 ? sr * 0.85 : -sr * 0.85),
                       x0 + step, cy);
  }
  g.stroke();
}

/** One of the copied SVGs, recoloured and fitted into a box.
 *
 *  Recolouring is a `source-in` fill on a scratch canvas rather than a filter,
 *  because these are flat single-colour marks on boards whose palette is not
 *  the website's - Conductor's locomotive is black artwork and its board
 *  is gold on near-black. `tint` of null leaves the artwork as it is, which is
 *  what the two app icons want: they are whole badges, not silhouettes.
 *
 *  **Both box dimensions are required and the tint is seventh.** Every call
 *  site used to pass six arguments, so the tint landed in `maxH`: the scale
 *  came out `NaN` for a colour and `0` for a `null`, `drawImage` got a
 *  degenerate rectangle, and not one of the seven logos was ever drawn. Nothing
 *  threw and every board still painted, which is the whole problem - a mark
 *  that fails does so by leaving a gap in a layout that is otherwise correct.
 *  `test_boards.py` now checks the destination rectangle of every `drawImage`.
 */
function mark(g, key, x, y, maxW, maxH, tint) {
  markPart(g, key, null, x, y, maxW, maxH, tint);
}

/** Part of a lockup - its symbol, or its name - as a fraction of the file.
 *
 *  Taco Bell's artwork and Marlboro's are one image with the mark stacked above
 *  the name, and a hoarding is 4:1. Fitted whole, the Taco Bell lockup is a
 *  fifth of the board wide and the other four fifths are plate: from the car
 *  that is a white rectangle with a smudge on it, which is the one thing a
 *  hoarding may not be. Drawn as two source rectangles side by side it fills
 *  the board the way Conductor's mark-then-wordmark does, and every pixel
 *  is still the brand's own - which matters, because all three of these brands
 *  use commissioned lettering that no font will give you.
 *
 *  `box` is `[x, y, w, h]` in fractions of the natural size, so it survives the
 *  artwork being re-exported at another resolution. **Measure them, do not
 *  guess**: the two are not cleanly stacked. Marlboro's roof reaches lower at
 *  its outer corners than the wordmark's ascenders reach up, so the obvious cut
 *  puts a red triangle over each end of the word and a black serif under the
 *  roof. The boxes below are where the ink actually is.
 */
function markPart(g, key, box, x, y, maxW, maxH, tint) {
  const im = logo(key);
  if (!im.complete || !im.naturalWidth) return;
  // Crop off a rasterised copy, never off the SVG. A source rectangle on an
  // `<img>` holding an SVG is measured against whatever Chrome decided to
  // rasterise it at, which is **not** `naturalWidth` unless the file carries
  // width and height attributes - and `marlboro.svg` carries only a viewBox, so
  // it reports the 249x150 default-replaced-element size and then reads its own
  // source rectangle against a much larger bitmap. What that looks like is both
  // halves of the lockup showing the wrong band of the artwork: the roof came
  // out a plain red bar and the wordmark came out as the right-hand slope of
  // the roof with the tops of four letters under it. Every other file here has
  // intrinsic dimensions and cropped correctly, which is how it survived being
  // looked at. A canvas has exact pixel semantics and no such question.
  const src = box ? sheet(key, im) : im;
  const nw = box ? src.width : im.naturalWidth;
  const nh = box ? src.height : im.naturalHeight;
  const b = box || [0, 0, 1, 1];
  const sx = b[0] * nw, sw = b[2] * nw;
  const sy = b[1] * nh, sh = b[3] * nh;
  const s = Math.min(maxW / sw, maxH / sh);
  const w = sw * s, h = sh * s;
  const dx = x - w / 2, dy = y - h / 2;
  if (!tint) { g.drawImage(src, sx, sy, sw, sh, dx, dy, w, h); return; }
  const sc = document.createElement('canvas');
  sc.width = Math.max(1, Math.round(w)); sc.height = Math.max(1, Math.round(h));
  const sg = sc.getContext('2d');
  sg.drawImage(src, sx, sy, sw, sh, 0, 0, sc.width, sc.height);
  sg.globalCompositeOperation = 'source-in';
  sg.fillStyle = tint;
  sg.fillRect(0, 0, sc.width, sc.height);
  g.drawImage(sc, dx, dy, w, h);
}

const _sheet = {};
/** The artwork rasterised once at a known size, so a crop can index into it.
 *
 *  Drawn whole and unscaled-from, which is the one drawImage form an SVG with
 *  no intrinsic size still gets right. 1024 on the long edge is more than any
 *  board asks for - the widest a mark is ever drawn is about 630.
 */
function sheet(key, im) {
  if (_sheet[key]) return _sheet[key];
  const k = 1024 / Math.max(im.naturalWidth, im.naturalHeight);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(im.naturalWidth * k));
  c.height = Math.max(1, Math.round(im.naturalHeight * k));
  c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
  return (_sheet[key] = c);
}

// Where the mark stops and the name starts in the two stacked lockups, as
// fractions of the file. Measured off the rendered artwork, not authored.
const PARTS = {
  tacoBell: [0, 0, 1, 0.816],       // the bell, clear of the wordmark
  tacoWord: [0, 0.874, 1, 0.126],   // "TACO BELL"
  marlRoof: [0, 0, 1, 0.452],       // the roof, cut at the first serif below it
  marlWord: [0.049, 0.50, 0.902, 0.432],
};

/**
 * The sponsors, each drawing its own board.
 *
 * These used to be a colour and a font stack fed through one generic layout,
 * and six near-identical rectangles is what that looks like from the car. Each
 * one now paints the whole 4:1 canvas, so it can carry the mark the thing it
 * advertises actually uses and be laid out the way that brand lays itself out.
 *
 * The colours are still the ones those pages use, which is what makes a board
 * read as *that* game rather than as advertising in general: the landing page's
 * per-game accents, ERS's wood and gold, King of Tokyo's purple-and-gold poster,
 * Conductor's gold on near-black, and Drive's own ink-on-paper with the
 * red it uses for a finish line.
 *
 * The four that are not this site are their own artwork end to end. Three of
 * them ship their name as part of it - Penn's shield beside "Penn Engineering",
 * Taco Bell's bell over "TACO BELL", Marlboro's roof over "Marlboro" - and all
 * three of those names are commissioned lettering with no public font behind
 * them, so the file is the only correct version and nothing here is set in
 * type beside it. `GO BIRDS` is the exception and the reason for the fourth
 * self-hosted face: it is a fan phrase, not a wordmark, so no artwork of it
 * exists anywhere to draw.
 */
const SPONSORS = {
  // White ground, lowercase, hand-drawn - the landing page's own voice.
  'CGOVIND.COM': (g, W, H) => {
    plate(g, W, H, '#ffffff', '#1d1d1f');
    word(g, 'cgovind.com', W / 2, H * 0.5, W * 0.80,
         { font: '400 ' + (H * 0.52) + 'px "xkcd Script", cursive', fill: '#1d1d1f' });
  },

  'CONDUCTOR': (g, W, H) => {
    plate(g, W, H, '#14120f', '#c8a84b');
    mark(g, 'ttr', H * 0.58, H * 0.5, H * 0.68, H * 0.68, '#c8a84b');
    word(g, 'CONDUCTOR', W * 0.60, H * 0.5, W * 0.63,
         { font: '700 ' + (H * 0.50) + 'px Cinzel, Georgia, serif',
           fill: '#e8c97a', track: H * 0.03 });
  },

  // The short name the site's own nav uses, not the full one, and set in caps
  // like every other wordmark on the circuit.
  'RAT SCREW': (g, W, H) => {
    plate(g, W, H, '#3f2311', '#b8860b');
    mark(g, 'ers', H * 0.60, H * 0.5, H * 0.72, H * 0.72, null);
    word(g, 'RAT SCREW', W * 0.60, H * 0.52, W * 0.62,
         { font: '400 ' + (H * 0.50) + 'px Metamorphous, Georgia, serif',
           fill: '#f2c94c', shadow: 'rgba(0,0,0,0.55)', shadowAt: H * 0.035 });
  },

  'KING OF TOKYO': (g, W, H) => {
    plate(g, W, H, '#211b33', '#f2c94c');
    mark(g, 'kot', H * 0.60, H * 0.5, H * 0.74, H * 0.74, null);
    word(g, 'KING OF TOKYO', W * 0.60, H * 0.5, W * 0.64,
         { font: '900 ' + (H * 0.44) + 'px "Arial Narrow", "Franklin Gothic Bold", '
                 + 'Impact, "Titillium Web", sans-serif',
           fill: '#f2c94c', track: H * 0.02, stroke: '#eb5757', strokeW: H * 0.012 });
  },

  // The one lockup that is already horizontal - shield beside wordmark, near
  // enough 3:1 - so unlike the other two it fills a hoarding without being
  // unstacked. The artwork is navy on transparent, which makes the Penn blue
  // this board used to be ground the one colour it cannot go on: navy on navy
  // is a blank board. The blue is the hairline instead, and drawn untinted the
  // shield keeps its red band.
  'PENN ENGINEERING': (g, W, H) => {
    plate(g, W, H, '#f7f5f2', '#011f5b');
    mark(g, 'penn', W / 2, H * 0.5, W * 0.86, H * 0.84, null);
  },

  // The warehouse's own name, over its own front door. Like Penn's this lockup
  // is already horizontal - 2.79:1 against a 4:1 board - so it is drawn whole
  // and untinted rather than unstacked into two source rectangles, which also
  // keeps it clear of the crop-off-a-rasterised-copy problem entirely.
  //
  // No type anywhere in here, and that is the rule rather than laziness: the
  // wordmark is set in a commissioned face with nothing public behind it, so the
  // file *is* the correct spelling of the name and anything set beside it would
  // be a guess at it and a second copy of it. The plate is white because the
  // artwork's own ground is, so the two meet invisibly; the hairline is the
  // brand's blue and the red comes from the artwork.
  'COSTCO WHOLESALE': (g, W, H) => {
    plate(g, W, H, '#ffffff', '#005daa');
    mark(g, 'costco', W / 2, H * 0.5, W * 0.9, H * 0.86, null);
  },

  // The food court board. Type only, and legitimately so - unlike the four
  // outside brands this is a *price*, not a wordmark, so there is no artwork of
  // it that would be the correct version of it. Same reason `GO BIRDS` is set in
  // type: it is a phrase rather than a mark.
  '$1.50 HOT DOG': (g, W, H) => {
    plate(g, W, H, '#e31837', '#ffffff');
    // The picture on the left, the price stacked over the words on the right.
    // Three things side by side does not work on a 4:1 board: `word` centres on
    // its own x and only squeezes once it overruns `maxW`, so laying the price and
    // the name out as neighbours either overlaps them or leaves each condensed
    // into a strip. Stacked, both lines get the full width of their half.
    hotdog(g, W * 0.135, H * 0.5, H * 0.82);
    word(g, '$1.50', W * 0.60, H * 0.36, W * 0.60,
         { font: '900 ' + (H * 0.46) + 'px "Titillium Web", Impact, sans-serif',
           fill: '#ffffff' });
    word(g, 'HOT DOG + SODA', W * 0.60, H * 0.775, W * 0.62,
         { font: '900 ' + (H * 0.235) + 'px "Titillium Web", Impact, sans-serif',
           fill: '#ffffff', track: H * 0.014 });
  },

  // Bell then wordmark, both the brand's own, unstacked to fill the board.
  // Taco Bell's lettering is a 2016 commission and has never been released as a
  // font, so anything set here in type would be a guess at it - the file is the
  // real thing.
  'TACO BELL': (g, W, H) => {
    plate(g, W, H, '#ffffff', '#702082');
    markPart(g, 'taco', PARTS.tacoBell, H * 0.60, H * 0.5, H * 0.86, H * 0.82, null);
    markPart(g, 'taco', PARTS.tacoWord, W * 0.60, H * 0.52, W * 0.62, H * 0.36, null);
  },

  // The roof and the wordmark, which is the whole of what a Marlboro board is.
  // It was drawn here in paths - five `lineTo`s, with Titillium standing in for
  // Neo Contact - back when the other three marks were too, and it was the last
  // of the four still doing it. The plate is white because the artwork's ground
  // is, so the two meet invisibly and the board reads as one piece.
  'MARLBORO': (g, W, H) => {
    plate(g, W, H, '#ffffff', '#d0d0d0');
    // The roof spans the whole width of its own artwork, so drawn to its own
    // aspect beside the wordmark it reads as a flat red stripe rather than as a
    // roof. Squeezed to 0.6 across it gets the pack's proportions back. This is
    // the only mark on the circuit not drawn to its own shape, and it is safe
    // here because the roof is a plain chevron - no lettering is distorted.
    const cx = W * 0.24;
    g.save();
    g.translate(cx, 0); g.scale(0.6, 1); g.translate(-cx, 0);
    markPart(g, 'marlboro', PARTS.marlRoof, cx, H * 0.5, H * 1.60, H * 0.64, null);
    g.restore();
    markPart(g, 'marlboro', PARTS.marlWord, W * 0.65, H * 0.52, W * 0.50, H * 0.54, null);
  },

  // The one outside board that does need type: the eagle is artwork but "GO
  // BIRDS" is a fan phrase, not a wordmark, so no file anywhere has it. The
  // team's lettering is custom and only unofficial recreations of it exist,
  // which is not something to commit here - Barlow Condensed's heavy italic is
  // the nearest face with a licence, and the head does the recognising anyway.
  // Drawn untinted: the artwork's own midnight green is this board's ground, so
  // it drops out and leaves the silver and white of the head behind.
  'GO BIRDS': (g, W, H) => {
    plate(g, W, H, '#004c54', '#a5acaf');
    mark(g, 'eagles', H * 0.66, H * 0.5, H * 1.05, H * 0.80, null);
    word(g, 'GO BIRDS', W * 0.62, H * 0.52, W * 0.58,
         { font: 'italic 800 ' + (H * 0.56) + 'px "Barlow Condensed", "Titillium Web", '
                 + 'Helvetica, Arial, sans-serif',
           fill: '#ffffff', track: H * 0.02 });
  },

  'DRIVE': (g, W, H) => {
    plate(g, W, H, '#1d1d1f', null);
    // Start-line chequer all the way round, so the board is Drive's and not any
    // board. `H / 8` divides a 4:1 hoarding exactly 32 by 8, so the run closes
    // on a whole cell at every corner instead of a sliver; and the colour comes
    // from the cell's own grid position rather than from a counter per side,
    // which is what keeps the alternation correct as it turns each corner.
    const c = H / 8;
    for (let iy = 0; iy * c < H - 0.5; iy++) {
      for (let ix = 0; ix * c < W - 0.5; ix++) {
        const x = ix * c, y = iy * c;
        if (x >= c && y >= c && x < W - c * 1.5 && y < H - c * 1.5) continue;
        g.fillStyle = (ix + iy) % 2 ? '#faf8f4' : '#1d1d1f';
        g.fillRect(x, y, c, c);
      }
    }
    // The red it uses for a finish line, as a rule inside the chequer.
    g.strokeStyle = '#c0182b';
    g.lineWidth = Math.max(1, H * 0.022);
    g.strokeRect(c + g.lineWidth / 2, c + g.lineWidth / 2,
                 W - 2 * c - g.lineWidth, H - 2 * c - g.lineWidth);
    word(g, 'DRIVE', W * 0.5, H * 0.52, W * 0.60,
         { font: '900 ' + (H * 0.56) + 'px "Titillium Web", Helvetica, Arial, sans-serif',
           fill: '#faf8f4', track: H * 0.09 });
  },
};

/** A sponsor board's texture: its wordmark and its mark, drawn onto a 4:1 canvas.
 *
 * 1024x256 rather than the 512x128 this started at, because the boards carry
 * artwork now: a pyramid or a locomotive at 128 tall is a smudge, and this is
 * ten textures on a track that already ships two hundred thousand triangles.
 *
 * **It draws twice, and the second time is the one you see.** Fonts and logos
 * both arrive asynchronously and the track is built long before either lands,
 * so the first pass is whatever is available - usually the right layout in the
 * wrong typeface with a gap where the mark goes. When the last of them resolves
 * the same canvas is repainted and the texture marked dirty, which three.js
 * uploads on the next frame. Getting this wrong is not loud: you get a
 * perfectly good-looking board set in the wrong font, on a track whose preview
 * picture is taken by a headless browser that owns almost no fonts at all.
 */
function signTexture(text) {
  const W = 1024, H = 256;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const paint = SPONSORS[text] || ((gg, w, h) => {
    plate(gg, w, h, '#12161c', '#c0182b');
    word(gg, text, w / 2, h / 2, w * 0.8,
         { font: '900 ' + (h * 0.45) + 'px "Titillium Web", Helvetica, Arial, sans-serif',
           fill: '#f4f1ea' });
  });
  paint(g, W, H);
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 4;
  const again = () => {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    paint(g, W, H);
    t.needsUpdate = true;
  };
  boardArt().then(again);
  return t;
}

/** An image file on a quad: a painting rather than a word.
 *
 * The sponsor boards are the only textured geometry in this game and they are
 * all lettering, drawn into a 4:1 canvas by `signTexture`. A portrait is the
 * same mechanism and neither of those two facts: it is a *file*, and it is
 * taller than it is wide.
 *
 * **It rides the `signs` list rather than being a mesh of its own** because
 * that list is the only path from a track's `scenery.js` to something with UVs
 * on it - a scenery function is handed mesh buffers that carry vertex colours
 * and no texture coordinates, and no `THREE` to make a material with. Which is
 * the right constraint: it means a picture is batched, culled and disposed
 * exactly as every other textured thing here already is.
 *
 * Nothing about it reaches QuickJS. The whole block is behind `typeof document
 * !== 'undefined'`, so the anti-cheat builds the same track with no canvas, no
 * image and no painting - and a painting is not in the collider, so the two
 * still re-drive a lap identically.
 */
const _pic = {};
function artTexture(src, aspect) {
  if (_pic[src]) return _pic[src].tex;
  const W = 512, H = Math.max(1, Math.round(W / (aspect || 1)));
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  // Something in the frame before the file arrives. A canvas left untouched is
  // transparent black, which on an unlit material is a hole in the wall rather
  // than a picture that has not loaded yet.
  g.fillStyle = '#2a2318';
  g.fillRect(0, 0, W, H);
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  // The canvas is written top-down and three samples bottom-up, so without this
  // every painting hangs upside down - which on a portrait is obvious and on an
  // abstract would not be.
  tex.flipY = true;
  // **Tagged sRGB, or a photograph comes out washed.** Since r152 three treats
  // an untagged texture as linear data and converts it again on the way out, so
  // a picture painted in sRGB is brightened and flattened: the first render of
  // this had a warm dark oil portrait hanging on the wall as a pale grey-green
  // one. It does not show on the sponsor boards - flat brand colours survive the
  // double conversion looking merely a bit off - which is presumably why nothing
  // here set it before.
  if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
  const im = new Image();
  im.onload = () => {
    g.drawImage(im, 0, 0, W, H);
    tex.needsUpdate = true;
  };
  im.src = src;
  const here = new Promise((ok) => { im.addEventListener('load', ok); im.addEventListener('error', ok); });
  _pic[src] = { tex, im, here };
  return tex;
}
/** Resolves once every picture asked for so far has arrived, or failed to. */
// Hung on `buildTrack` and not exported: see `tests/test_untokened_modules.py`.
buildTrack.artReady = (tick) => {
  const all = Object.values(_pic);
  let n = 0;
  return Promise.all(all.map((p) => p.here.then(() => { if (tick) tick(++n / all.length); })));
};

/**
 * Everything beside the road that is not the road: grandstands, the pit
 * building and its wall, the start gantry, the bridge over Kemmel, and the
 * sponsor boards on all of it.
 *
 * Placement is by **fraction of the lap** rather than station index, so it
 * survives the ribbon being re-solved for closure (which changes how many
 * stations there are). Everything stands on `terrain`, so nothing floats or
 * sinks when the hillside moves under it.
 *
 * None of it is in the collider. The armco is the thing that stops a car, and
 * it is between the road and all of this - a grandstand you can hit is a
 * grandstand somebody will spend the lap parked inside.
 */
/**
 * National flags, as tilings.
 *
 * A grid of one-character cells per row, plus what each character means. Stored
 * this way for three reasons: it is a *tiling*, so no two quads overlap and there
 * is nothing for the depth buffer to toss a coin over; it needs no image, no
 * canvas and no network, so it renders identically in the browser, in the headless
 * preview shooter and under QuickJS; and it is legible in the source, which a
 * construction rule expressed as arithmetic is not.
 *
 * Derived once from the real construction and pasted in - `tools/mkflags.py` is
 * the script, kept because the next flag should not be drawn by hand either.
 *
 * The Union flag is the one with a way to be wrong that looks fine: St Patrick's
 * red saltire is **counterchanged** against St Andrew's white one, so the white is
 * broad above the red on the arm running to the top-left and below it on the arm
 * to the top-right, and the whole flag has 2-fold rotational symmetry rather than
 * mirror symmetry. Flip that and you have flown it upside down.
 */
const FLAGS = {
  gb: {
    cols: { B: 0x0d2f6e, W: 0xf4f4f2, R: 0xc3121f },
    rows: [
      'WWWWWWBBBBBBBBBWRRRRWBBBBBBBBBRRRRWW',
      'RRWWWWWWBBBBBBBWRRRRWBBBBBBBRRRRWWWW',
      'RRRRWWWWWWBBBBBWRRRRWBBBBBRRRRWWWWWW',
      'BBRRRRWWWWWWBBBWRRRRWBBBRRRRWWWWWWBB',
      'BBBBRRRRWWWWWWBWRRRRWBRRRRWWWWWWBBBB',
      'BBBBBBRRRRWWWWWWRRRRWRRRWWWWWWBBBBBB',
      'WWWWWWWWWWWWWWWWRRRRWWWWWWWWWWWWWWWW',
      'RRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'RRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'RRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'RRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'WWWWWWWWWWWWWWWWRRRRWWWWWWWWWWWWWWWW',
      'BBBBBBWWWWWWRRRWRRRRWWWWWWRRRRBBBBBB',
      'BBBBWWWWWWRRRRBWRRRRWBWWWWWWRRRRBBBB',
      'BBWWWWWWRRRRBBBWRRRRWBBBWWWWWWRRRRBB',
      'WWWWWWRRRRBBBBBWRRRRWBBBBBWWWWWWRRRR',
      'WWWWRRRRBBBBBBBWRRRRWBBBBBBBWWWWWWRR',
      'WWRRRRBBBBBBBBBWRRRRWBBBBBBBBBWWWWWW',
    ],
  },
  // The tricolore, for Monza. Same construction as `be` - vertical thirds, so
  // it is three columns of one colour each and no two quads overlap - with the
  // flag's own green, white and red.
  it: {
    cols: { G: 0x009246, W: 0xf1f2f1, R: 0xce2b37 },
    rows: [
      'GGGGGGWWWWWWRRRRRR',
      'GGGGGGWWWWWWRRRRRR',
      'GGGGGGWWWWWWRRRRRR',
      'GGGGGGWWWWWWRRRRRR',
      'GGGGGGWWWWWWRRRRRR',
      'GGGGGGWWWWWWRRRRRR',
      'GGGGGGWWWWWWRRRRRR',
      'GGGGGGWWWWWWRRRRRR',
      'GGGGGGWWWWWWRRRRRR',
      'GGGGGGWWWWWWRRRRRR',
      'GGGGGGWWWWWWRRRRRR',
      'GGGGGGWWWWWWRRRRRR',
    ],
  },
  // The Hinomaru. Derived by `tools/mkflags.py` like the rest: the disc is
  // three fifths of the hoist and dead centre, which is the 1999 Act's
  // construction rather than the older off-centre 7/10 most clip art draws.
  jp: {
    cols: { W: 0xf4f4f2, R: 0xbc002d },
    rows: [
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'WWWWWWWWWWWWWWWRRRRRRWWWWWWWWWWWWWWW',
      'WWWWWWWWWWWWWRRRRRRRRRRWWWWWWWWWWWWW',
      'WWWWWWWWWWWWRRRRRRRRRRRRWWWWWWWWWWWW',
      'WWWWWWWWWWWWRRRRRRRRRRRRWWWWWWWWWWWW',
      'WWWWWWWWWWWRRRRRRRRRRRRRRWWWWWWWWWWW',
      'WWWWWWWWWWWRRRRRRRRRRRRRRWWWWWWWWWWW',
      'WWWWWWWWWWWRRRRRRRRRRRRRRWWWWWWWWWWW',
      'WWWWWWWWWWWRRRRRRRRRRRRRRWWWWWWWWWWW',
      'WWWWWWWWWWWRRRRRRRRRRRRRRWWWWWWWWWWW',
      'WWWWWWWWWWWRRRRRRRRRRRRRRWWWWWWWWWWW',
      'WWWWWWWWWWWWRRRRRRRRRRRRWWWWWWWWWWWW',
      'WWWWWWWWWWWWRRRRRRRRRRRRWWWWWWWWWWWW',
      'WWWWWWWWWWWWWRRRRRRRRRRWWWWWWWWWWWWW',
      'WWWWWWWWWWWWWWWRRRRRRWWWWWWWWWWWWWWW',
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
    ],
  },
  // The Jalur Gemilang, for Sepang. Derived by `tools/mkflags.py`: fourteen
  // stripes, red at the top, and a navy canton over the top eight carrying the
  // crescent and the fourteen-point star.
  my: {
    cols: { R: 0xcc0001, W: 0xf4f4f2, B: 0x010066, Y: 0xffcc00 },
    rows: [
      'BBBBBBBBBBBBBBBBBBBBBBBBBBBBRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'BBBBBBBBYYYYBBBBBBBBBBBBBBBBRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'BBBBBBYYYYYYBBBBBBBBBBBBBBBBWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'BBBBBYYYYBBBBBBBBBBYBYBBBBBBWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'BBBBYYYYBBBBBBBBBYBYYYYBBBBBRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'BBBBYYYYBBBBBBBBBYYYYYYBBBBBRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'BBBBYYYBBBBBBBBBYYYYYYYYBBBBWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'BBBYYYYBBBBBBBBBYYYYYYYYBBBBWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'BBBYYYYBBBBBBBBBYYYYYYYYBBBBRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'BBBBYYYBBBBBBBBBYYYYYYYYBBBBRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'BBBBYYYYBBBBBBBBBYYYYYYBBBBBWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'BBBBYYYYBBBBBBBBBYBYYYYBBBBBWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'BBBBBYYYYBBBBBBBBBBYBYBBBBBBRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'BBBBBBYYYYYYBBBBBBBBBBBBBBBBRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'BBBBBBBBYYYYBBBBBBBBBBBBBBBBWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'BBBBBBBBBBBBBBBBBBBBBBBBBBBBWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'RRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'RRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'RRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'RRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'RRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'RRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRR',
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
      'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
    ],
  },
  be: {
    cols: { K: 0x1b1b1b, Y: 0xf2c200, R: 0xc3121f },
    rows: [
      'KKKKKKYYYYYYRRRRRR',
      'KKKKKKYYYYYYRRRRRR',
      'KKKKKKYYYYYYRRRRRR',
      'KKKKKKYYYYYYRRRRRR',
      'KKKKKKYYYYYYRRRRRR',
      'KKKKKKYYYYYYRRRRRR',
      'KKKKKKYYYYYYRRRRRR',
      'KKKKKKYYYYYYRRRRRR',
      'KKKKKKYYYYYYRRRRRR',
      'KKKKKKYYYYYYRRRRRR',
      'KKKKKKYYYYYYRRRRRR',
      'KKKKKKYYYYYYRRRRRR',
    ],
  },
};

function addFurniture(solid, bright, signs, track, pal, terrain, cfg, drop) {
  // Seeded off the slug, so a crowd is the same crowd every time the track is
  // built - the plan view, the cover shooter and the anti-cheat all rebuild the
  // world, and a stand that reshuffles its spectators between them would make
  // `test_scenery.py`'s triangle count a coin flip.
  let _fseed = 7;
  for (let i = 0; i < track.slug.length; i++) _fseed = _fseed * 31 + track.slug.charCodeAt(i);
  const frnd = mulberry(_fseed);
  const line = track.line;
  const n = line.length;
  const at = (f) => Math.max(0, Math.min(n - 1, Math.round(f * (n - 1))));
  const conc = cfg.concrete != null ? cfg.concrete : 0xb9b6ae;
  const dark = shade(conc, -0.45);

  // Where a building ended up, so the hoardings can stay out of it.
  //
  // A stand knows to keep off the *road*, and that is not the same as keeping
  // off the barrier: it stands 31 out and the circuit's own legs pass as close
  // as 43, so a stand can be perfectly clear of every road and still be sat on
  // top of another leg's armco - and a board hung on that armco then comes out
  // of the middle of a grandstand's end wall. One box per segment rather than
  // one round the whole building, because the stand at La Source follows 170
  // degrees of corner and its bounding rectangle is most of the infield.
  const keepOut = [];
  const boxes = (i0, i1, oA, oB, y0, y1) => {
    for (let i = i0; i < i1; i++) {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const j of [i, i + 1]) {
        for (const o of [oA, oB]) {
          const [x, z] = spot(j, o);
          x0 = Math.min(x0, x); x1 = Math.max(x1, x);
          z0 = Math.min(z0, z); z1 = Math.max(z1, z);
        }
      }
      keepOut.push({ x0, x1, z0, z1, y0: y0(i), y1: y1(i) });
    }
  };

  // Every face here is drawn both ways round, and it has to be.
  //
  // The world mesh is `MeshLambertMaterial`, which is FrontSide, so a quad is
  // only visible from the side its winding faces. Furniture is placed by a
  // signed `side`, and flipping that sign mirrors the geometry and therefore
  // reverses the winding - so a stand authored on the left renders and the
  // identical stand on the right is invisible from the track. That is exactly
  // how the pit building came to be an invisible shed with a roof floating in
  // the sky. `wallStrip` solves the same problem the same way.
  const face = (a, b, c, d, col) => {
    solid.quad(a, b, c, d, col);
    solid.quad(a, d, c, b, col);
  };

  // A world point beside station i, `o` units to the road's right, on the deck.
  const spot = (i, o) => {
    const e = line[i];
    const x = e.p[0] + e.lat[0] * o, z = e.p[2] + e.lat[2] * o;
    return [x, z];
  };
  // Ground under a piece of furniture. Inside the apron that is the road's own
  // height less the drop - NOT `terrain.height`, which returns whatever road is
  // nearest and so jumps between legs wherever the circuit folds back on
  // itself. Beyond the apron there is no road to belong to and the field is the
  // only answer.
  const deck = (i, o) => {
    const e = line[i];
    const [x, z] = spot(i, o);
    return Math.abs(o) <= (cfg.apron != null ? cfg.apron : 38)
      ? e.p[1] - drop : terrain.height(x, z);
  };

  /** A grandstand: stepped seating facing the road, under a flat roof. */
  function stand(f0, f1, side, opts) {
    const i0 = at(f0), i1 = at(f1);
    if (i1 - i0 < 3) return;
    const off = (opts.off != null ? opts.off : (cfg.armco || 26) + 5) * side;
    // Refuse to build where another part of the circuit is already. A stand is
    // twenty units deep, so on a track that folds back on itself as tightly as
    // this one it is easy to author one that sits across a corner further round
    // the lap - which is what the stand behind the pits was doing to La Source.
    // Same test the armco and the run-off use: if the nearest road to our
    // footprint is nearer than our own offset, we are standing on someone else.
    const depthOut = Math.abs(off) + (opts.tiers != null ? opts.tiers : 8) * 1.7 + 4;
    for (let i = i0; i <= i1; i++) {
      for (const o of [Math.abs(off), depthOut]) {
        const [cx, cz] = spot(i, side * o);
        if (terrain.toRoad(cx, cz) < o - 3) return;
      }
    }
    const tiers = opts.tiers != null ? opts.tiers : 8;
    // Kept deliberately low. The first pass was 1.5 a row and 2.0 deep, which
    // at ten rows is a fifteen-unit wall standing over a sixteen-unit road -
    // from the car it read as a canyon rather than a circuit.
    const depth = 1.7, riseH = 1.0;
    // Where the roof board stands and how far the roof may wander out from
    // under it. The roof runs from 1.5 out to (tiers+1)*depth, so the shallowest
    // stand in the pool (six tiers) is 10.4 deep: standing the board 4 out with
    // 2.5 of slack keeps it between 1.5 and 6.5, on the roof either way it bows.
    const SET_BACK = 4.0, ROOF_SLACK = 2.5;
    // Level, like a real one. Sat on the highest ground under its footprint so
    // the downhill end is filled in rather than left hanging in the air.
    let base = -Infinity, foot = Infinity;
    for (let i = i0; i <= i1; i++) {
      base = Math.max(base, deck(i, off));
      foot = Math.min(foot, deck(i, off));
    }
    base -= 0.4;
    foot -= 6;                       // where the skirt is carried down to
    // Each stand takes its seating from whatever it is advertising, which is
    // where the colour on an overcast circuit comes from. Rows alternate
    // between the seat colour and a darker version of it, and every few rows
    // there is a band of the trim colour - a solid block of one hue across ten
    // rows reads as a painted ramp rather than as seating.
    const seat = opts.seat != null ? opts.seat : 0x7d8794;
    const trim = opts.trim != null ? opts.trim : shade(seat, 0.3);
    for (let i = i0; i + 1 <= i1; i++) {
      const e0 = line[i], e1 = line[i + 1];
      const lat0 = e0.lat, lat1 = e1.lat;
      const P = (e, lat, o, y) => [e.p[0] + lat[0] * o, y, e.p[2] + lat[2] * o];
      for (let k = 0; k < tiers; k++) {
        const oA = off + side * k * depth, oB = off + side * (k + 1) * depth;
        const y0 = base + k * riseH, y1 = base + (k + 1) * riseH;
        // tread: the row of seats
        face(P(e0, lat0, oA, y0), P(e1, lat1, oA, y0),
                   P(e1, lat1, oB, y0), P(e0, lat0, oB, y0),
                   k % 4 === 2 ? trim : (k % 2 ? seat : shade(seat, -0.22)));
        // riser: the concrete step up to the next row
        face(P(e0, lat0, oB, y0), P(e1, lat1, oB, y0),
                   P(e1, lat1, oB, y1), P(e0, lat0, oB, y1), conc);
      }
      // The front face, carried down to the ground under each end rather than
      // a fixed depth: the stand is level but the hillside is not, so a fixed
      // skirt leaves the downhill end hanging in the air.
      face(P(e0, lat0, off, Math.min(foot, deck(i, off) - 0.5)),
                 P(e1, lat1, off, Math.min(foot, deck(i + 1, off) - 0.5)),
                 P(e1, lat1, off, base), P(e0, lat0, off, base), dark);
      // the roof
      const yR = base + tiers * riseH + 4.2;
      const oBack = off + side * (tiers + 1) * depth;
      face(P(e0, lat0, off + side * 1.5, yR), P(e1, lat1, off + side * 1.5, yR),
                 P(e1, lat1, oBack, yR), P(e0, lat0, oBack, yR), shade(conc, 0.1));
      face(P(e0, lat0, oBack, yR), P(e1, lat1, oBack, yR),
                 P(e1, lat1, oBack, yR - 0.7), P(e0, lat0, oBack, yR - 0.7), dark);
      // the back wall, which is what the stand reads as from behind
      face(P(e0, lat0, oBack, Math.min(foot, deck(i, oBack) - 0.5)),
                 P(e1, lat1, oBack, Math.min(foot, deck(i + 1, oBack) - 0.5)),
                 P(e1, lat1, oBack, yR), P(e0, lat0, oBack, yR), shade(conc, -0.12));
    }
    // The gable ends. Without these a stand is a tube: the treads, the roof and
    // the back wall all run along the road and nothing closes either end, so
    // from anywhere but square on you look straight into it and see the inside
    // of its own roof. It reads as a hollow shell rather than a building, and it
    // is worse than an ordinary missing face because the seating is *lit* in
    // there - the eye reads it as a room you are meant to be looking into.
    //
    // One slab from the ground to the roof, rather than a wall stepped to
    // follow the seating. Stepping it was the first go and it leaves the
    // triangle between the top row and the roof open, which is precisely the
    // hole you look through - a real stand is solid to the roof at its ends for
    // the same reason, and at this polygon count the steps would be invisible
    // behind their own wall anyway.
    const oEndBack = off + side * (tiers + 1) * depth;
    const yRoof = base + tiers * riseH + 4.2;
    boxes(i0, i1, off, oEndBack,
          (i) => Math.min(foot, deck(i, off) - 0.5), () => yRoof);
    for (const j of [i0, i1]) {
      const e = line[j], lat = e.lat;
      const P = (o, y) => [e.p[0] + lat[0] * o, y, e.p[2] + lat[2] * o];
      face(P(off, Math.min(foot, deck(j, off) - 0.5)),
           P(oEndBack, Math.min(foot, deck(j, oEndBack) - 0.5)),
           P(oEndBack, yRoof), P(off, yRoof), shade(conc, -0.18));
    }

    // The crowd, and the reason it is here rather than in a track's own
    // `scenery.js`: the treads are computed above, and a second copy of that
    // arithmetic somewhere else is the drift this file has been bitten by
    // before. So people are laid on the rows the seating already worked out.
    //
    // **One box each.** A torso and a head doubles the triangle count of every
    // stand in the pool for detail that is a couple of pixels from the road,
    // and a crowd at this distance reads as dots of colour whatever it is made
    // of. What makes it read as *people* rather than as a pattern is the gaps:
    // filling every seat is a painted stripe, so a third of them stay empty and
    // the colours are dealt at random from a handful of clothing tones.
    //
    // Stepped two stations at a time with three across each step, which is
    // about a body's width apart at the station spacing the ribbon uses.
    const CROWD = opts.crowd != null ? opts.crowd : 0.66;
    if (CROWD > 0) {
      const shirts = [0xd94f3d, 0xe8e3d6, 0x2f4f7a, 0xf2c94c, 0x3d6b4a,
                      0x8a4fa0, 0xdd7f2e, 0x33383f, 0xb8443a, 0xcfd4d8];
      for (let i = i0; i + 1 <= i1; i += 2) {
        const e0 = line[i], e1 = line[i + 1];
        for (let k = 0; k < tiers; k++) {
          // Standing on the tread of row k, a little back from its front edge.
          const oSeat = off + side * (k * depth + depth * 0.55);
          const y0 = base + k * riseH;
          for (let m = 0; m < 3; m++) {
            if (frnd() > CROWD) continue;
            const u = (m + 0.5) / 3;
            const px = e0.p[0] + (e1.p[0] - e0.p[0]) * u;
            const pz = e0.p[2] + (e1.p[2] - e0.p[2]) * u;
            const lx = e0.lat[0] + (e1.lat[0] - e0.lat[0]) * u;
            const lz = e0.lat[2] + (e1.lat[2] - e0.lat[2]) * u;
            const h = 0.46 + frnd() * 0.20;
            solid.box(px + lx * oSeat, y0 + h, pz + lz * oSeat,
                      0.25, h, 0.21,
                      shirts[(frnd() * shirts.length) | 0]);
          }
        }
      }
    }

    // roof posts, sparse
    for (let i = i0; i <= i1; i += Math.max(3, Math.round((i1 - i0) / 6))) {
      const o = off + side * (tiers + 0.8) * depth;
      const [x, z] = spot(i, o);
      const g = deck(i, o), h = base + tiers * riseH + 4.2;
      solid.box(x, (g + h) / 2, z, 0.4, (h - g) / 2, 0.4, dark);
    }
    // A board standing on the roof, facing the track.
    //
    // It used to hang in front of the roof and 1.7 *below* its lip, which on
    // the three stands that sit on a curve put it straight through the roof and
    // the back rows of seating - the board is one flat quad and a stand round
    // the outside of La Source is not flat. Both halves of that are fixed here:
    // it stands on the roof rather than in front of it, and its width is
    // whatever keeps a straight board on a curved building.
    if (opts.text) {
      const mid = Math.round((i0 + i1) / 2);
      const e = line[mid];
      const oB = off + side * SET_BACK;
      const [x, z] = spot(mid, oB);
      const nx = line[Math.min(n - 1, mid + 1)];
      const along = [nx.p[0] - e.p[0], 0, nx.p[2] - e.p[2]];
      const L = Math.hypot(along[0], along[2]) || 1;
      const r = [along[0] / L, 0, along[2] / L];
      // Walk out from the middle until the roof under the board has wandered
      // off the tangent by more than it can afford, and stop there. On a
      // straight stand that is the whole stand; round La Source it is a shorter
      // board that is still on the building, which is the trade worth making.
      let reach = 0;
      for (let j = 1; j <= Math.max(i1 - mid, mid - i0); j++) {
        let worst = 0;
        for (const s2 of [1, -1]) {
          const jj = mid + s2 * j;
          if (jj < i0 || jj > i1) continue;
          const [px, pz] = spot(jj, oB);
          // perpendicular distance of the roof point from the tangent line
          worst = Math.max(worst, Math.abs((px - x) * r[2] - (pz - z) * r[0]));
        }
        if (worst > ROOF_SLACK) break;
        reach = j;
      }
      const hw = Math.min(12, Math.max(4, reach * 1.6));
      // Sat on the roof with its foot just clear of it.
      signs.push({ text: opts.text, c: [x, base + tiers * riseH + 4.35 + hw / 4, z],
                   r, u: [0, 1, 0], hw, hh: hw / 4,
                   n: [-side * e.lat[0], 0, -side * e.lat[2]] });
    }
  }

  /** The pit building: a long shed with a garage stripe, and the pit wall. */
  function pits(f0, f1, side) {
    const i0 = at(f0);
    const off = ((cfg.armco || 26) + 9) * side;
    const D = 13;
    const oF = off, oB = off + side * D;
    // Truncate where the far wall runs out of infield, rather than trusting the
    // authored end. The building is thirteen units deep and stands 35 out, and
    // La Source doubles the circuit back through 170 degrees a hundred units
    // later - so its back wall was crossing the road down to Eau Rouge and
    // finishing three quarters of a unit off that road's centreline, a shed
    // through the track one corner after the grid.
    //
    // Same signal the armco, the run-off and `stand` all use: `toRoad` is the
    // distance to the *nearest* road centre, so a footprint point that reads
    // back less than its own clearance has some other leg under it. `stand`
    // drops the whole thing; a building down the pit straight wants shortening
    // instead, because most of it is in the right place. CLEAR is twice a road's
    // half width, which keeps it off the tarmac with the run-off still showing
    // between - clearing the armco as well is not affordable here, since the
    // circuit's own legs pass as close as 43 units.
    const CLEAR = 16;
    let i1 = at(f1);
    for (let i = i0; i <= i1; i++) {
      const a = spot(i, oF), b = spot(i, oB);
      if (terrain.toRoad(a[0], a[1]) < CLEAR || terrain.toRoad(b[0], b[1]) < CLEAR) {
        i1 = i - 1;
        break;
      }
    }
    if (i1 - i0 < 3) return;
    // A building has one floor, so it stands on the highest ground under it -
    // and then it has to be carried *down* to the ground everywhere else, which
    // is what a grandstand's skirt does and what this did not. The pit straight
    // climbs eleven units from the grid to La Source, so the whole shed sat at
    // the La Source height with its far end eleven units off the ground: from
    // the grid it was the first thing you saw on your right and it was flying.
    let base = -Infinity, foot = Infinity;
    for (let i = i0; i <= i1; i++) {
      base = Math.max(base, deck(i, oF), deck(i, oB));
      foot = Math.min(foot, deck(i, oF), deck(i, oB));
    }
    foot -= 4;                       // buried, so no gap opens on a rough patch
    const H = 8.5;
    // Ground under the wall at station i, never above the floor it holds up.
    const sole = (i, o) => Math.min(foot, deck(i, o) - 0.5);
    boxes(i0, i1, oF, oB, (i) => sole(i, oF), () => base + H);
    for (let i = i0; i + 1 <= i1; i++) {
      const e0 = line[i], e1 = line[i + 1];
      const P = (e, o, y) => [e.p[0] + e.lat[0] * o, y, e.p[2] + e.lat[2] * o];
      // the plinth: from whatever the ground is doing up to the building's floor
      face(P(e0, oF, sole(i, oF)), P(e1, oF, sole(i + 1, oF)),
                 P(e1, oF, base), P(e0, oF, base), dark);
      face(P(e0, oB, sole(i, oB)), P(e1, oB, sole(i + 1, oB)),
                 P(e1, oB, base), P(e0, oB, base), dark);
      // front wall, with the garage-door band picked out darker
      face(P(e0, oF, base), P(e1, oF, base), P(e1, oF, base + 4.2), P(e0, oF, base + 4.2),
                 (i % 3) ? shade(conc, -0.3) : 0x39404a);
      face(P(e0, oF, base + 4.2), P(e1, oF, base + 4.2),
                 P(e1, oF, base + H), P(e0, oF, base + H), conc);
      face(P(e0, oF, base + H), P(e1, oF, base + H),
                 P(e1, oB, base + H), P(e0, oB, base + H), shade(conc, 0.08));
      face(P(e0, oB, base), P(e1, oB, base), P(e1, oB, base + H), P(e0, oB, base + H),
                 shade(conc, -0.2));
    }
    // The two ends, for the reason a grandstand needs them: an open box is a
    // box you can see the inside of the roof of, and this one is thirteen units
    // deep and right beside the grid.
    for (const j of [i0, i1]) {
      const e = line[j];
      const P = (o, y) => [e.p[0] + e.lat[0] * o, y, e.p[2] + e.lat[2] * o];
      face(P(oF, sole(j, oF)), P(oB, sole(j, oB)), P(oB, base + H), P(oF, base + H),
                 shade(conc, -0.24));
    }
    // the pit wall, low and close in, between the road and the building
    const wOff = ((cfg.armco || 26) - 9) * side;
    for (let i = i0; i + 1 <= i1; i++) {
      const e0 = line[i], e1 = line[i + 1];
      const [x0, z0] = spot(i, wOff), [x1, z1] = spot(i + 1, wOff);
      const y0 = deck(i, wOff), y1 = deck(i + 1, wOff);
      face([x0, y0, z0], [x1, y1, z1], [x1, y1 + 1.15, z1], [x0, y0 + 1.15, z0],
                 i % 4 < 2 ? 0xf0efec : shade(conc, -0.1));
    }
  }

  /** A frame over the road: the start gantry, and the bridge over Kemmel. */
  function span(f, opts) {
    const i = at(f);
    const e = line[i];
    const hw = e.hw + 3.5;
    const clear = opts.clear != null ? opts.clear : 8.5;
    const legs = [];
    for (const s of [-1, 1]) {
      const [x, z] = spot(i, s * hw);
      const g = deck(i, s * hw);
      solid.box(x, (g + e.p[1] + clear) / 2, z, 0.7, (e.p[1] + clear - g) / 2, 0.7,
                opts.color != null ? opts.color : dark);
      legs.push([x, z]);
    }
    const y = e.p[1] + clear;
    const beamH = opts.deck ? 1.9 : 1.1;
    const A = [legs[0][0], y, legs[0][1]], B = [legs[1][0], y, legs[1][1]];
    const f2 = [e.lat[2], 0, -e.lat[0]];       // along the road
    const w = opts.deck ? 3.2 : 1.0;
    const Q = (p, sf, sy) => [p[0] + f2[0] * sf, p[1] + sy, p[2] + f2[2] * sf];
    for (const sf of [-w, w]) {
      face(Q(A, sf, 0), Q(B, sf, 0), Q(B, sf, beamH), Q(A, sf, beamH),
                 opts.color != null ? opts.color : dark);
    }
    face(Q(A, -w, beamH), Q(B, -w, beamH), Q(B, w, beamH), Q(A, w, beamH),
               shade(opts.color != null ? opts.color : dark, 0.15));
    if (opts.deck) {
      face(Q(A, -w, 0), Q(B, -w, 0), Q(B, w, 0), Q(A, w, 0), shade(conc, -0.1));
    }
    // the five red start lights, unlit so they read against a grey sky
    if (opts.lights) {
      for (let k = -2; k <= 2; k++) {
        const t = (k + 2) / 4;
        const p = [A[0] + (B[0] - A[0]) * (0.28 + t * 0.44), y + beamH * 0.5,
                   A[2] + (B[2] - A[2]) * (0.28 + t * 0.44)];
        bright.box(p[0], p[1], p[2], 0.52, 0.52, 0.52, 0xd8202a);
      }
    }
    if (opts.text) {
      const mid = [(A[0] + B[0]) / 2, y + beamH + 1.5, (A[2] + B[2]) / 2];
      const r = [(B[0] - A[0]), 0, (B[2] - A[2])];
      const L = Math.hypot(r[0], r[2]) || 1;
      // Faces back down the road, at the car arriving.
      signs.push({ text: opts.text, c: mid, r: [r[0] / L, 0, r[2] / L], u: [0, 1, 0],
                   hw: L * 0.42, hh: L * 0.42 / 8, n: [-f2[0], 0, -f2[2]] });
    }
  }

  /**
   * A run of national flags on poles down one side of the circuit.
   *
   * The one piece of trackside furniture that says *which country you are in*,
   * which is why it exists: Spa and Silverstone are both a closed lap with
   * terrain, grandstands, hoardings and a pit building, and from inside a corner
   * the two were distinguishable only by their palette.
   *
   * **Geometry, not a texture, and that is deliberate.** The sponsor boards are
   * the only textured thing in the game and the note above `boardTexture` is the
   * reason: a board has to carry *letters*, and letters built out of boxes stop
   * being letters at about forty units. A flag has no letters. Going through the
   * canvas path would buy nothing and cost everything that pipeline costs -
   * artwork arriving after the track is built, a shared promise to get right, and
   * a headless preview browser that would shoot the picture before the image
   * landed. `FLAGS` is a grid of cells and every cell is one quad.
   *
   * **No two quads overlap**, which is why the designs are stored as a tiling
   * rather than as a field with a saltire laid over it. Coplanar quads in one mesh
   * are a depth-buffer coin toss - the same thing that made the Costco's ceiling
   * strobe - and a flag is exactly the case where you would reach for layers.
   * Runs of one colour are merged along each row, so the Union flag is 122 quads
   * rather than 648.
   *
   * The cloth has a shallow fold across it (`FOLD`), which costs nothing: every
   * cell corner is placed by the same function of its horizontal fraction, so
   * adjacent cells stay watertight and the flag stops reading as sheet metal.
   */
  function flagRun(opts) {
    const design = FLAGS[opts.design];
    if (!design) return;
    const rows = design.rows, R = rows.length, C = rows[0].length;
    const side = opts.side || 1;
    const i0 = at(opts.at[0]), i1 = at(opts.at[1]);
    const off = (opts.off != null ? opts.off : (cfg.armco || 26) + 8) * side;
    const every = Math.max(2, Math.round((opts.every != null ? opts.every : 5)));
    const poleH = opts.h != null ? opts.h : 9.5;
    // Sized off the pole so one number changes both, and 1:2 or 2:3 comes from
    // the design's own grid rather than from a second copy of its proportions.
    const fh = poleH * 0.34, fw = fh * (C / R);
    const FOLD = fh * 0.16;
    for (let i = i0; i <= i1; i += every) {
      const e = line[i];
      const [x, z] = spot(i, off);
      // Refuse to stand one on top of another part of the circuit, the same test
      // the armco, the run-off and the grandstands all make.
      if (terrain.toRoad(x, z) < Math.abs(off) - 3) continue;
      const g = deck(i, off);
      solid.box(x, g + poleH / 2, z, 0.22, poleH / 2, 0.22, shade(conc, -0.3));
      // The flag flies along the road, from the top of the pole down.
      const fx = e.lat[2], fz = -e.lat[0];          // along the road
      const nx = e.lat[0], nz = e.lat[2];           // across it - the cloth's normal
      const top = g + poleH - 0.3;
      // `u` runs along the cloth from the pole, `w` down it.
      const P = (u, w) => {
        const t = u / fw;
        const bulge = Math.sin(t * Math.PI * 1.6) * FOLD * (0.35 + 0.65 * t);
        return [x + fx * u + nx * bulge, top - w, z + fz * u + nz * bulge];
      };
      for (let r = 0; r < R; r++) {
        const w0 = (r * fh) / R, w1 = ((r + 1) * fh) / R;
        let c = 0;
        while (c < C) {
          let k = c;
          while (k + 1 < C && rows[r][k + 1] === rows[r][c]) k++;
          const u0 = (c * fw) / C, u1 = ((k + 1) * fw) / C;
          const col = design.cols[rows[r][c]];
          if (col != null) {
            // Both faces, because a flag is seen from both sides of a circuit and
            // the world mesh is FrontSide. The fold means the two are not the same
            // quad wound twice, so this is not merely a winding fix.
            face(P(u0, w0), P(u1, w0), P(u1, w1), P(u0, w1), col);
          }
          c = k + 1;
        }
      }
    }
  }

  for (const s of (cfg.stands || [])) stand(s.at[0], s.at[1], s.side, s);
  if (cfg.pits) pits(cfg.pits.at[0], cfg.pits.at[1], cfg.pits.side);
  for (const s of (cfg.spans || [])) span(s.at, s);
  for (const f of (cfg.flags || [])) flagRun(f);
  return keepOut;
}

/**
 * Sponsor boards along the barrier: one every so often down each armco run,
 * standing just proud of it and facing the road.
 *
 * A board is one flat quad and the ground it stands on is not flat, which is
 * the whole difficulty. Two things follow, and neither was here to begin with:
 * 61 of Spa's 67 boards had their bottom edge underground, by a median of 1.8
 * units and as much as 4.3, which from the car is a row of hoardings sunk to
 * the knee in the grass.
 *
 * **The board leans with the barrier.** `r` is the full 3D chord, slope and
 * all, and `u` is square to it - not world up. A horizontal board on a slope
 * has to pick a height, and whichever it picks one end is buried and the other
 * is flying; Spa falls up to 0.64 a station and these span five of them, so
 * that alone is +/-1.6. The armco beside it has always followed the ground, so
 * a board that does not is also the one thing on the barrier that looks wrong.
 *
 * **And it clears every post under it, not just the two it is hung from.** The
 * chord between the ends cuts *under* the polyline over a crest, so squaring up
 * to it is not enough on its own - the middle of the board is what surfaces.
 * The lift is measured against each post in the run and taken to the worst.
 *
 * Size is the palette's, not the chord's. `hw = L/2, hh = L/8` made the board
 * as wide as whatever five stations happened to span and four times taller than
 * an armco, which is most of how far under they reached; a hoarding is a fixed
 * object and reads as one. The 4:1 is the canvas `signTexture` draws.
 */
/** Does a board's panel land in any of the buildings' keep-out boxes? */
function inside(keepOut, c, hw, hh, r, u) {
  if (!keepOut || !keepOut.length) return false;
  // The four corners and the middle. A board is 10 units across and the boxes
  // are one station long, so a corner test alone can straddle one unseen.
  const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 0]].map(([a, b]) =>
    [c[0] + r[0] * a * hw + u[0] * b * hh, c[1] + r[1] * a * hw + u[1] * b * hh,
     c[2] + r[2] * a * hw + u[2] * b * hh]);
  for (const b of keepOut) {
    for (const p of pts) {
      if (p[0] >= b.x0 && p[0] <= b.x1 && p[2] >= b.z0 && p[2] <= b.z1
          && p[1] >= b.y0 && p[1] <= b.y1) return true;
    }
  }
  return false;
}

function addHoardings(signs, runs, names, every, opts, keepOut) {
  const H = (opts && opts.boardH != null) ? opts.boardH : 2.6;
  const hwMax = H * 2;             // the sign canvas is 4:1, so width is 4 x H/2
  // Clearance over the barrier's *footing*, which is 0.2 under the ground, and
  // the run-off is another 0.15 over that where it is not banked - so anything
  // under 0.35 here is still a board with its bottom edge in the gravel.
  const SIT = 0.45;
  const PROUD = 0.6;               // clear of the rail, on the road side of it
  let k = 0;
  for (const run of runs) {
    for (let i = 2; i + 6 < run.length; i += every) {
      const a = run[i], b = run[i + 5];
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      const flat = Math.hypot(dx, dz);
      if (flat < 8) continue;
      const L = Math.hypot(dx, dy, dz);
      const r = [dx / L, dy / L, dz / L];
      const n = a.n || [dz / flat, 0, -dx / flat];
      // Up, in the board's own plane: n x r, which is world up on the flat and
      // leans with the barrier where it is not.
      //
      // Then forced to actually point up, which is not a formality. `n` faces
      // the road rather than following from `r`, so it is r turned a quarter
      // turn one way down the left-hand barrier and the other way down the
      // right - and n x r comes out pointing at the sky on one side of the
      // circuit and at the ground on the other. Left alone that builds every
      // board on one side upside down and 2.9 units into the earth, printed
      // wrong way up, which is a good deal worse than the sag it replaced.
      let u = [n[1] * r[2] - n[2] * r[1], n[2] * r[0] - n[0] * r[2],
               n[0] * r[1] - n[1] * r[0]];
      const uL = (Math.hypot(u[0], u[1], u[2]) || 1) * (u[1] < 0 ? -1 : 1);
      u = [u[0] / uL, u[1] / uL, u[2] / uL];
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
      // How far the bottom edge has to stand off the chord to clear every post
      // it spans, not merely the two it is measured from.
      let sit = SIT;
      for (let j = i; j <= i + 5; j++) {
        const q = run[j];
        sit = Math.max(sit, (q[0] - mid[0]) * u[0] + (q[1] - mid[1]) * u[1]
                          + (q[2] - mid[2]) * u[2] + SIT);
      }
      const hw = Math.min(hwMax, flat / 2), hh = hw / 4;
      const c = [mid[0] + n[0] * PROUD + u[0] * (sit + hh),
                 mid[1] + n[1] * PROUD + u[1] * (sit + hh),
                 mid[2] + n[2] * PROUD + u[2] * (sit + hh)];
      if (inside(keepOut, c, hw, hh, r, u)) continue;
      signs.push({ text: names[k++ % names.length], c, r, u, hw, hh, n });
    }
  }
}

/**
 * Draw the height field, and put it in the collider as OFFROAD.
 *
 * `drop` is the same trick the flat plate uses: the ground sits a little under
 * the road so the tarmac reads as a raised ribbon and the two surfaces never
 * z-fight or make the ground query a coin toss between them.
 *
 * Cells are painted gravel out to `gravel` units from the road centre and grass
 * past it, which is the whole of the run-off. It is cosmetic: both are one
 * OFFROAD surface at one drag, so nothing in the simulation can tell them
 * apart and no medal time anywhere moved to get it.
 */
function drawTerrain(buf, col, terr, pal, apron, gravelTo) {
  const { nx, nz, x0, z0, CELL, gridH, gridD } = terr;
  const P = (ix, iz) => [x0 + ix * CELL, gridH[ix * nz + iz], z0 + iz * CELL];
  const grit = pal.gravel != null ? pal.gravel : pal.ground;
  // Which cells are run-off. The swept apron draws the *clean* gravel edge on
  // top of this, so the only job here is that whatever the field pokes through
  // with is already the right colour. The test is the cell's *middle* - the
  // mean of its four corners - rather than "any corner inside the band", which
  // was the first go and is wrong in a way you can see: erring a whole cell wide
  // puts an eight-unit ring of grit outside the band, and every place the field
  // stands proud out there is a tan wedge lying in the grass. Centred, the
  // colour can only be wrong within half a cell of a line the apron is drawing
  // over the top of anyway.
  //
  // Painting the ground under the apron as well as the apron itself is belt and
  // braces, and the belt is `buildTerrain` agreeing with the sweep in the first
  // place. It earns its place anyway at distance: the apron's 0.03 lift is
  // below the depth buffer's resolution past about 450 units, and matching
  // colours mean the far side of the infield shimmers between two shades of the
  // same gravel instead of between gravel and grass.
  const gTo = gravelTo != null ? gravelTo : 0;
  // `terrain.ice` paints the field's steep faces as glacier ice (Super-G): the
  // cliffs between switchback legs, banded by height like a serac wall, with
  // the odd cell pulled deep blue for a crevasse. Colour only, never collider.
  const ice = pal.terrain && pal.terrain.ice;
  const BANDS = ice ? [ice, shade(ice, 0.55), shade(ice, -0.1), shade(ice, 0.3)] : null;
  const deep = ice ? shade(ice, -0.45) : 0;
  for (let ix = 0; ix + 1 < nx; ix++) {
    for (let iz = 0; iz + 1 < nz; iz++) {
      // Nothing is skipped near the road, and that is deliberate. Skipping the
      // cells the swept run-off covers looks like the way to avoid drawing the
      // ground twice, and it tore holes: the apron gets clipped back wherever
      // another leg of the circuit is nearer, so the two rules disagreed about
      // who owned that ground and neither drew it. What you see through a hole
      // in the floor is the sky, which is why it read as pale grey shards lying
      // in the infield.
      //
      // Drawing both is safe because they are coplanar where they overlap -
      // inside the apron this field is "nearest road height, less the drop",
      // which is exactly what the apron is - and the apron is lifted a hair so
      // it wins the depth test. Overlap costs a few thousand quads; a hole in
      // the ground costs you the car.
      const a = P(ix, iz), b = P(ix, iz + 1), c = P(ix + 1, iz + 1), d = P(ix + 1, iz);
      const mid = (gridD[ix * nz + iz] + gridD[ix * nz + iz + 1] +
                   gridD[(ix + 1) * nz + iz] + gridD[(ix + 1) * nz + iz + 1]) / 4;
      col.addQuad(a, b, c, d, KIND.OFFROAD);
      if (ice) {
        const lo = Math.min(a[1], b[1], c[1], d[1]), hi = Math.max(a[1], b[1], c[1], d[1]);
        if (hi - lo > CELL * 1.2) {
          // A cliff is one cell of the field, so it is cut into k x k slices of
          // its own bilinear patch to give the strata somewhere to be.
          const k = Math.min(10, Math.ceil((hi - lo) / 5));
          const L = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t,
                                  p[2] + (q[2] - p[2]) * t];
          const at = (u, v) => L(L(a, d, u), L(b, c, u), v);
          for (let i = 0; i < k; i++) {
            for (let j = 0; j < k; j++) {
              const q0 = at(i / k, j / k), q1 = at(i / k, (j + 1) / k);
              const q2 = at((i + 1) / k, (j + 1) / k), q3 = at((i + 1) / k, j / k);
              const y = (q0[1] + q1[1] + q2[1] + q3[1]) / 4;
              const h = ((ix * 73856093) ^ (iz * 19349663) ^ ((i + j) * 83492791)) >>> 0;
              const band = Math.floor(y / 7) + (h % 5 === 0 ? 1 : 0);
              buf.quad(q0, q1, q2, q3, h % 13 === 0 ? deep : BANDS[((band % 4) + 4) % 4]);
            }
          }
          continue;
        }
      }
      buf.quad(a, b, c, d, mid < gTo ? grit : pal.ground);
    }
  }
}

/**
 * The ground a daily's cover photographs: the lap's bbox grown on its short
 * side to the card's 1200x630, plus a fifth for the camera's margin and for
 * perspective, since the ground sits below the road the frame is fitted to.
 * Long side across, as `coverCamera` in game.js turns it.
 */
function coverFrame(b) {
  const ASPECT = 1200 / 630;
  const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2;
  const w = b.x1 - b.x0, d = b.z1 - b.z0;
  const long = Math.max(w, d), short = Math.min(w, d);
  const hl = Math.max(long, short * ASPECT) * 0.6, hs = Math.max(short, long / ASPECT) * 0.6;
  return w >= d ? { x0: cx - hl, x1: cx + hl, z0: cz - hs, z1: cz + hs }
                : { x0: cx - hs, x1: cx + hs, z0: cz - hl, z1: cz + hl };
}

function addScenery(buf, track, pal, bbox, CELL, terrain, world = bbox) {
  let seed = 0;
  for (let i = 0; i < track.slug.length; i++) seed = seed * 31 + track.slug.charCodeAt(i);
  // Cells beyond the usual ring draw from a second stream, so widening `world`
  // adds trees around the old ones without moving a single one of them.
  const rndIn = mulberry(seed), rndOut = mulberry(seed ^ 0x5bd1e995);
  let rnd = rndIn;
  const onGround = track.ground != null;
  const gy = onGround ? track.ground : null;
  // Keep props off the road. A cell counts as occupied if any station's road
  // reaches into it, plus a ring of clearance so nothing overhangs a kerb.
  const occupied = new Set();
  for (const e of track.line) {
    const reach = Math.ceil((e.hw + CELL) / CELL);
    const cx = Math.round(e.p[0] / CELL), cz = Math.round(e.p[2] / CELL);
    for (let dx = -reach; dx <= reach; dx++) {
      for (let dz = -reach; dz <= reach; dz++) occupied.add((cx + dx) + ',' + (cz + dz));
    }
  }
  // A big tree needs more room than a shrub, so it is only allowed where the
  // whole 3x3 block of cells is clear of the road corridor. Without this a
  // fifteen-unit canopy leans over the kerb on the outside of every corner.
  const roomy = (gx, gz) => {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) if (occupied.has((gx + dx) + ',' + (gz + dz))) return false;
    }
    return true;
  };

  // What grows here, as weights. Palettes that say nothing get the old mix.
  const mix = pal.props || { conifer: 0.55, rock: 0.25, block: 0.20 };
  const kinds = Object.keys(mix);
  const total = kinds.reduce((s, k) => s + mix[k], 0);
  const pick = (r) => {
    let acc = 0;
    for (const k of kinds) { acc += mix[k] / total; if (r <= acc) return k; }
    return kinds[kinds.length - 1];
  };

  const x0 = Math.floor(bbox.x0 / CELL) - 4, x1 = Math.ceil(bbox.x1 / CELL) + 4;
  const z0 = Math.floor(bbox.z0 / CELL) - 4, z1 = Math.ceil(bbox.z1 / CELL) + 4;
  const X0 = Math.min(x0, Math.floor(world.x0 / CELL) - 4), X1 = Math.max(x1, Math.ceil(world.x1 / CELL) + 4);
  const Z0 = Math.min(z0, Math.floor(world.z0 / CELL) - 4), Z1 = Math.max(z1, Math.ceil(world.z1 / CELL) + 4);
  for (let gx = X0; gx <= X1; gx++) {
    for (let gz = Z0; gz <= Z1; gz++) {
      rnd = (gx >= x0 && gx <= x1 && gz >= z0 && gz <= z1) ? rndIn : rndOut;
      if (occupied.has(gx + ',' + gz)) continue;
      if (rnd() > (pal.density != null ? pal.density : (onGround ? 0.17 : 0.05))) continue;
      if (!onGround) continue;         // nothing to stand a tree on in the void
      const px = gx * CELL + (rnd() - 0.5) * CELL * 0.6;
      const pz = gz * CELL + (rnd() - 0.5) * CELL * 0.6;
      // The `occupied` ring only clears the road itself. A circuit with real
      // run-off needs the whole apron kept clear too, or pines grow out of the
      // gravel trap and through the barrier.
      if (terrain && pal.terrain && terrain.toRoad(px, pz) < (pal.terrain.clear || 0)) continue;
      // On a hillside the trees stand where the hill is, not on one level.
      const baseY = terrain ? terrain.height(px, pz) - 0.4 : gy;
      let kind = pick(rnd());
      if (kind === 'bigpine' && !roomy(gx, gz)) kind = 'conifer';

      // On a winter track every horizontal surface has snow sitting on it, so
      // foliage gets a thin white slab laid on top of each whorl. It is the
      // cheapest possible version of the effect and the only one that reads at
      // this scale.
      const snow = pal.snow;
      // Thin, inset, and not on every branch. A thick slab the full width of
      // the whorl turns the tree into a wedding cake; snow that misses a third
      // of them is what makes it look settled rather than applied.
      const cap = (cx, cy, cz, hx, hz) => {
        if (!snow || rnd() < 0.32) return;
        buf.box(cx, cy - 0.06, cz, hx * 0.86, 0.16, hz * 0.86, snow);
      };

      if (kind === 'conifer') {
        // trunk + two stacked prisms
        const hgt = 3 + rnd() * 4;
        buf.box(px, baseY + hgt * 0.22, pz, 0.32, hgt * 0.22, 0.32, 0x6b4f2a);
        buf.box(px, baseY + hgt * 0.62, pz, 1.5, hgt * 0.3, 1.5, pal.prop);
        cap(px, baseY + hgt * 0.92 + 0.16, pz, 1.5, 1.5);
        buf.box(px, baseY + hgt * 1.0, pz, 0.95, hgt * 0.22, 0.95, shade(pal.prop, 0.12));
        cap(px, baseY + hgt * 1.22 + 0.16, pz, 0.95, 0.95);
      } else if (kind === 'deadtree') {
        // A bare tree: trunk plus a handful of stubs going out at different
        // heights. Blocky, but at any distance it reads as branches.
        const hgt = 5 + rnd() * 6;
        const tw = 0.26 + rnd() * 0.2;
        buf.box(px, baseY + hgt * 0.5, pz, tw, hgt * 0.5, tw, shade(0x4c3a29, (rnd() - 0.5) * 0.2));
        const n = 3 + Math.floor(rnd() * 3);
        for (let k = 0; k < n; k++) {
          const a = rnd() * Math.PI * 2, len = 1 + rnd() * 2.2;
          const y = baseY + hgt * (0.45 + rnd() * 0.5);
          buf.box(px + Math.cos(a) * len * 0.6, y, pz + Math.sin(a) * len * 0.6,
                  Math.abs(Math.cos(a)) * len * 0.6 + 0.16, 0.16,
                  Math.abs(Math.sin(a)) * len * 0.6 + 0.16, 0x4c3a29);
        }
      } else if (kind === 'bigpine') {
        // A big pine: a trunk that runs most of the way up with four to six
        // whorls of foliage around it, overlapping enough to read as one tree.
        //
        // The point is that it is conical *ish*. A clean taper looks like a
        // Christmas-tree decal, so every whorl gets its width jittered hard
        // enough to break the silhouette, is nudged off the trunk's axis, is a
        // different depth than it is wide, and about half of them grow one
        // heavier branch out to one side. The leader at the top leans too.
        const leaf = pal.prop2 != null ? pal.prop2 : pal.prop;
        const hgt = 11 + rnd() * 9;
        const tw = 0.4 + rnd() * 0.26;
        buf.box(px, baseY + hgt * 0.4, pz, tw, hgt * 0.4, tw, 0x5f4830);
        const tiers = 5 + Math.floor(rnd() * 3);
        const base = 2.8 + rnd() * 1.8;
        const y0 = baseY + hgt * 0.22, step = (hgt * 0.74) / tiers;
        const lean = (rnd() - 0.5) * 0.5;              // the whole crown drifts
        for (let k = 0; k < tiers; k++) {
          const u = k / (tiers - 1);
          const w = base * (1 - u * 0.82) * (0.78 + rnd() * 0.44);
          // Flat whorls, not cubes. A tier as deep as it is wide stacks into a
          // pile of boxes; keeping each one much wider than it is tall, with
          // trunk showing between them, is what makes it read as a pine.
          const th = step * (0.3 + rnd() * 0.22);
          const cy = y0 + step * k + th;
          const ox = (rnd() - 0.5) * base * 0.3 + lean * u * base;
          const oz = (rnd() - 0.5) * base * 0.3 + lean * u * base * 0.6;
          const col = shade(leaf, (rnd() - 0.45) * 0.22);
          const dep = w * (0.68 + rnd() * 0.58);
          buf.box(px + ox, cy, pz + oz, w, th, dep, col);
          cap(px + ox, cy + th + 0.16, pz + oz, w, dep);
          if (rnd() < 0.5) {
            const a = rnd() * Math.PI * 2, d = w * (0.55 + rnd() * 0.45);
            buf.box(px + ox + Math.cos(a) * d, cy - th * 0.25, pz + oz + Math.sin(a) * d,
                    w * 0.5, th * 0.6, w * 0.5, shade(col, -0.06));
          }
        }
        buf.box(px + lean * base * 1.2, y0 + hgt * 0.76, pz + lean * base * 0.7,
                base * 0.2, hgt * 0.07, base * 0.2, shade(leaf, 0.18));
      } else if (kind === 'broadleaf') {
        // An oak or a hornbeam: a bare trunk that forks, carrying one wide
        // irregular crown. **The whole difference from `conifer` is where the
        // foliage starts.** A conifer's is a triangle that reaches most of the
        // way to the ground, and a wood full of them reads as the Ardennes -
        // which is Spa, and was the one thing Monza's wood had to not be. This
        // keeps the bottom third clear and puts everything up top, so from the
        // road you see trunks under a closed canopy.
        //
        // The crown is three to five overlapping boxes at *similar* heights
        // rather than a stack: a stack is a conifer whatever colour it is, and
        // the overlap is what stops five boxes reading as five objects.
        const hgt = 8 + rnd() * 9;
        const tw = 0.34 + rnd() * 0.24;
        const fork = baseY + hgt * (0.34 + rnd() * 0.12);
        buf.box(px, (baseY + fork) / 2, pz, tw, (fork - baseY) / 2, tw,
                shade(0x5a4530, (rnd() - 0.5) * 0.18));
        // Two limbs out of the fork, leaning opposite ways, so the crown has
        // something under it rather than floating on one post.
        const la = rnd() * Math.PI * 2;
        for (const sgn of [1, -1]) {
          const lx = Math.cos(la) * sgn * (0.5 + rnd() * 0.7);
          const lz = Math.sin(la) * sgn * (0.5 + rnd() * 0.7);
          buf.box(px + lx, fork + hgt * 0.10, pz + lz, tw * 0.72,
                  hgt * 0.11, tw * 0.72, 0x5a4530);
        }
        const lobes = 3 + Math.floor(rnd() * 3);
        const spread = 1.9 + rnd() * 1.5;
        const crown = rnd() < 0.5 ? pal.prop
                                  : (pal.prop2 != null ? pal.prop2 : pal.prop);
        for (let k = 0; k < lobes; k++) {
          const a = (k / lobes) * Math.PI * 2 + rnd() * 0.8;
          const d = spread * (0.25 + rnd() * 0.6);
          const w = spread * (0.66 + rnd() * 0.5);
          const cy = fork + hgt * (0.30 + rnd() * 0.22);
          buf.box(px + Math.cos(a) * d, cy, pz + Math.sin(a) * d,
                  w, hgt * (0.12 + rnd() * 0.08), w * (0.8 + rnd() * 0.45),
                  shade(crown, (rnd() - 0.5) * 0.24));
          cap(px + Math.cos(a) * d, cy + hgt * 0.2 + 0.16, pz + Math.sin(a) * d, w, w);
        }
      } else if (kind === 'palm') {
        // A palm is a lean and a splay, and nothing else reads at this scale: a
        // straight trunk with a blob on top is a lollipop. So the trunk is a
        // few stacked segments that drift steadily one way, and the fronds go
        // out from wherever it ended up, each one much longer than it is thick
        // and angled down at the tip.
        const hgt = 7 + rnd() * 6;
        const a = rnd() * Math.PI * 2;
        const lean = (0.1 + rnd() * 0.22) * hgt;
        const segs = 5;
        let tx = px, tz = pz;
        for (let k = 0; k < segs; k++) {
          const u = (k + 0.5) / segs;
          tx = px + Math.cos(a) * lean * u * u;
          tz = pz + Math.sin(a) * lean * u * u;
          buf.box(tx, baseY + hgt * u, tz, 0.3, hgt / segs * 0.62, 0.3,
                  shade(0x8a6a44, (rnd() - 0.5) * 0.2));
        }
        const fronds = 6 + Math.floor(rnd() * 3);
        for (let k = 0; k < fronds; k++) {
          const fa = a + Math.PI + (k / fronds) * Math.PI * 2 + rnd() * 0.3;
          const len = 2.2 + rnd() * 1.9;
          buf.box(tx + Math.cos(fa) * len * 0.55,
                  baseY + hgt - 0.4 - rnd() * 0.7,
                  tz + Math.sin(fa) * len * 0.55,
                  Math.abs(Math.cos(fa)) * len * 0.55 + 0.3, 0.17,
                  Math.abs(Math.sin(fa)) * len * 0.55 + 0.3,
                  shade(pal.prop, (rnd() - 0.4) * 0.3));
        }
        // A couple of coconuts, which is most of what says palm rather than fern.
        if (rnd() < 0.6) {
          buf.box(tx + 0.3, baseY + hgt - 0.9, tz, 0.34, 0.34, 0.34, 0x6b4a2a);
        }
      } else if (kind === 'rock') {
        const s = 1 + rnd() * 1.8;
        buf.box(px, baseY + s * 0.5, pz, s, s * 0.5, s * 0.9, shade(pal.ground, -0.25));
      } else {
        const hgt = 2 + rnd() * 9;
        buf.box(px, baseY + hgt / 2, pz, 1.7, hgt / 2, 1.7, shade(pal.prop, -0.05));
      }
    }
  }
}
