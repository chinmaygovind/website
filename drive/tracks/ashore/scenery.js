(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY.ashore = { props: props, movers: movers };

  const SEA = 0.0;

  // Land
  const GRASS = 0x5f9a3c, GRASS_DRY = 0x8cae4c, SCRUB = 0x3f6e2e;
  const CLIFF = 0xb9ad96, CLIFF_DARK = 0x948a78, BEACH = 0xe8d6a4;
  const BED_SAND = 0xdcc791, BED_ROCK = 0x857f72, WEED = 0x6f8a4a;
  // Lighthouse
  const WHITE = 0xf3f0e9, BAND = 0xb8342b, STONE = 0x9a958b, STONE_DARK = 0x77736b;
  const TRIM = 0x3a3d42, LANTERN = 0x2a3234, GLOW = 0xffeaa0, PLASTER = 0xe9e4da;
  // Timber
  const WOOD = 0x8a6440, WOOD_DARK = 0x5e4229, WOOD_WET = 0x4c3a2a;
  // Sea
  const KELP = 0x4a8a3c, KELP2 = 0x356f32, ROCK = 0x8a857a, ROCK_DARK = 0x6c675d;
  const CORAL = [0xff6a4f, 0xff9a2a, 0xf04a8e, 0xa85cf0, 0xffcc2a];

  // Fish: schools circling and cruising in the background of the seabed.
  // Movers so they actually swim, `ghost` so nothing about them is solid, and
  // kept off the road so they never pass through a car.
  function movers(ctx) {
    const { track, mulberry, shade } = ctx;
    const line = track.line, n = line.length;
    const rnd = mulberry(5150);
    const under = [];
    for (let i = 0; i < n; i++) if (!line[i].air && line[i].p[1] < SEA - 6) under.push(i);
    if (!under.length) return [];
    const COLS = [0xdfe8ee, 0xf2c84a, 0x7fc2e8, 0xff8a4a, 0xbfd0d8];
    const out = [];
    const school = (count, size, col, R, spread) => {
      const parts = [];
      for (let m = 0; m < count; m++) {
        const x = (rnd() - 0.5) * spread * 2, y = (rnd() - 0.5) * spread * 0.6, z = R + (rnd() - 0.5) * spread;
        const c = shade(col, (rnd() - 0.5) * 0.1);
        parts.push([x, y, z, size, size * 0.38, size * 0.3, c]);
        parts.push([x - size * 1.2, y, z, size * 0.25, size * 0.45, size * 0.08, shade(col, -0.12)]);
      }
      return parts;
    };
    for (let k = 0; k < 22; k++) {
      const e = line[under[Math.floor(rnd() * under.length)]];
      const side = rnd() < 0.5 ? -1 : 1;
      const off = e.hw + 14 + rnd() * 40;
      const cx = e.p[0] + e.lat[0] * side * off, cz = e.p[2] + e.lat[2] * side * off;
      const y = Math.min(SEA - 2.5, e.p[1] + 3 + rnd() * 9);
      const col = COLS[Math.floor(rnd() * COLS.length)];
      const R = 5 + rnd() * 9;
      const dir = rnd() < 0.5 ? 1 : -1;
      out.push({ ax: cx, az: cz, bx: cx, bz: cz, y, hx: 0.01, hy: 0.01, hz: 0.01,
                 period: 240, phase: 0, ghost: true,
                 spin: dir * (2.5 + rnd() * 2.5) / R / 120,
                 parts: school(8 + Math.floor(rnd() * 10), 0.3 + rnd() * 0.15, col, dir * R, 2.2) });
    }
    // A few bigger fish cruising up and down past the road.
    for (let k = 0; k < 6; k++) {
      const e = line[under[Math.floor(rnd() * under.length)]];
      const side = rnd() < 0.5 ? -1 : 1, off = e.hw + 18 + rnd() * 25;
      const cx = e.p[0] + e.lat[0] * side * off, cz = e.p[2] + e.lat[2] * side * off;
      const a = rnd() * Math.PI * 2, L = 30 + rnd() * 30;
      const c = rnd() < 0.5 ? 0x8fa4b0 : 0x6f7f8a;
      out.push({ ax: cx - Math.cos(a) * L, az: cz - Math.sin(a) * L, bx: cx + Math.cos(a) * L, bz: cz + Math.sin(a) * L,
                 y: Math.min(SEA - 4, e.p[1] + 6 + rnd() * 6), hx: 0.01, hy: 0.01, hz: 0.01,
                 period: 2400 + Math.floor(rnd() * 1200), phase: Math.floor(rnd() * 2000), ghost: true,
                 parts: [[0, 0, 0, 0.5, 0.55, 1.6, c], [0, 0.05, 1.5, 0.35, 0.4, 0.4, shade(c, 0.05)],
                         [0, 0, -1.9, 0.08, 0.7, 0.4, shade(c, -0.1)], [0, 0.7, 0, 0.06, 0.4, 0.5, shade(c, -0.1)],
                         [0, -0.15, 0.2, 0.52, 0.2, 1.3, 0xe8eef0]] });
    }
    // Reef fish by the road itself: bright, small, close enough to drive
    // through the edge of a school (they are ghosts, so nothing happens).
    const REEF = [0xff7a1a, 0xffd21f, 0x2f7dff, 0xe84aa8, 0x4fe3c1, 0xb46cff, 0xff4a4a];
    const striped = (count, size, col, R, spread) => {
      const parts = [];
      for (let m = 0; m < count; m++) {
        const x = (rnd() - 0.5) * spread * 2, y = (rnd() - 0.5) * spread * 0.5, z = R + (rnd() - 0.5) * spread;
        parts.push([x, y, z, size, size * 0.5, size * 0.22, shade(col, (rnd() - 0.5) * 0.1)]);
        parts.push([x + size * 0.2, y, z, size * 0.12, size * 0.52, size * 0.24, 0xf6f2ea]);
        parts.push([x - size * 1.15, y, z, size * 0.25, size * 0.5, size * 0.06, shade(col, -0.15)]);
      }
      return parts;
    };
    for (let k = 0; k < 44; k++) {
      const e = line[under[Math.floor(rnd() * under.length)]];
      const side = rnd() < 0.5 ? -1 : 1;
      const off = e.hw + 3.5 + rnd() * 10;
      const cx = e.p[0] + e.lat[0] * side * off, cz = e.p[2] + e.lat[2] * side * off;
      const col = REEF[Math.floor(rnd() * REEF.length)];
      const R = 2.5 + rnd() * 4, dir = rnd() < 0.5 ? 1 : -1;
      out.push({ ax: cx, az: cz, bx: cx, bz: cz, y: Math.min(SEA - 2, e.p[1] + 1.5 + rnd() * 4), hx: 0.01, hy: 0.01, hz: 0.01,
                 period: 240, phase: 0, ghost: true,
                 spin: dir * (3 + rnd() * 3) / R / 120,
                 parts: striped(5 + Math.floor(rnd() * 8), 0.65 + rnd() * 0.3, col, dir * R, 2.0) });
    }
    // Gulls wheeling far out over the sea.
    let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
    for (const e of line) { bx0 = Math.min(bx0, e.p[0]); bx1 = Math.max(bx1, e.p[0]); bz0 = Math.min(bz0, e.p[2]); bz1 = Math.max(bz1, e.p[2]); }
    const farFromRoad = (x, z) => { for (let i = 0; i < n; i += 4) if (Math.hypot(line[i].p[0] - x, line[i].p[2] - z) < 220) return false; return true; };
    for (let k = 0, tries = 0; k < 16 && tries < 2000; tries++) {
      // Only far off: specks over the horizon, never over the road.
      const cx = bx0 - 650 + rnd() * (bx1 - bx0 + 1300), cz = bz0 - 650 + rnd() * (bz1 - bz0 + 1300);
      if (!farFromRoad(cx, cz)) continue;
      k++;
      const R = 10 + rnd() * 14, dir = rnd() < 0.5 ? 1 : -1;
      const parts = [];
      for (let m = 0; m < 1 + Math.floor(rnd() * 3); m++) {
        const z = dir * (R + m * 3), x = m * 2.5, y = m * 0.8;
        parts.push([x, y, z, 0.45, 0.22, 0.18, 0xf4f4f0]);
        parts.push([x, y + 0.12, z + 0.9, 0.18, 0.04, 0.8, 0xe8e8e4]);
        parts.push([x, y + 0.12, z - 0.9, 0.18, 0.04, 0.8, 0xe8e8e4]);
        parts.push([x + 0.45, y, z, 0.1, 0.08, 0.08, 0xf0b030]);
      }
      out.push({ ax: cx, az: cz, bx: cx, bz: cz, y: SEA + 22 + rnd() * 16, hx: 0.01, hy: 0.01, hz: 0.01,
                 period: 240, phase: 0, ghost: true, spin: dir * (6 + rnd() * 3) / R / 120, parts });
    }
    return out;
  }

  function props(ctx) {
    const { solid, bright, col, KIND, shade, mulberry, track, groundY, bbox, face, glass, signs } = ctx;
    const line = track.line, n = line.length;
    const rnd = mulberry(77031);
    const BED = groundY;
    const add = (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
    const flat = (v) => { const l = Math.hypot(v[0], v[2]) || 1; return [v[0] / l, 0, v[2] / l]; };
    const lerp = (a, b, t) => a + (b - a) * t;
    const mix = (c1, c2, t) => {
      t = Math.max(0, Math.min(1, t));
      const r = lerp((c1 >> 16) & 255, (c2 >> 16) & 255, t), g = lerp((c1 >> 8) & 255, (c2 >> 8) & 255, t),
            b = lerp(c1 & 255, c2 & 255, t);
      return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b);
    };
    // Smooth value noise, for coastlines and colour.
    const hash = (x, z) => {
      let h = (x * 374761393 + z * 668265263) | 0;
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    };
    const vnoise = (x, z) => {
      const xi = Math.floor(x), zi = Math.floor(z), xf = x - xi, zf = z - zi;
      const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
      return lerp(lerp(hash(xi, zi), hash(xi + 1, zi), u), lerp(hash(xi, zi + 1), hash(xi + 1, zi + 1), u), v);
    };
    const fbm = (x, z) => vnoise(x, z) * 0.6 + vnoise(x * 2.1 + 7, z * 2.1 + 3) * 0.28 + vnoise(x * 4.3 + 1, z * 4.3 + 9) * 0.12;

    // ------------------------------------------------------------ the parts
    // The spiral is the run of profiled stations; its centre is the
    // circumcentre of three from the middle of it.
    const prof = [];
    for (let i = 0; i < n; i++) if (line[i].pf) prof.push(i);
    const mid = prof[prof.length >> 1];
    const [cx, cz] = (() => {
      const A = line[mid - 9].p, B = line[mid].p, Q = line[mid + 9].p;
      const ax = A[0], az = A[2], bx = B[0], bz = B[2], qx = Q[0], qz = Q[2];
      const d = 2 * (ax * (bz - qz) + bx * (qz - az) + qx * (az - bz));
      const a2 = ax * ax + az * az, b2 = bx * bx + bz * bz, q2 = qx * qx + qz * qz;
      return [(a2 * (bz - qz) + b2 * (qz - az) + q2 * (az - bz)) / d,
              (a2 * (qx - bx) + b2 * (ax - qx) + q2 * (bx - ax)) / d];
    })();
    const RAD = Math.hypot(line[mid].p[0] - cx, line[mid].p[2] - cz);
    const tower = prof.filter(i => Math.abs(Math.hypot(line[i].p[0] - cx, line[i].p[2] - cz) - RAD) < 1.0);
    const t0 = tower[0], t1 = tower[tower.length - 1];
    let dive0 = -1, dive1 = -1;
    for (let i = t1; i < n; i++) if (line[i].air) { if (dive0 < 0) dive0 = i; dive1 = i; } else if (dive0 >= 0) break;
    const HW = line[t0].hw;
    const BASE = line[t0].p[1];
    const EXIT = line[t1].p[1];
    const distT = (p) => Math.hypot(p[0] - cx, p[2] - cz);

    const under = [];
    for (let i = 0; i < n; i++) if (!line[i].air && line[i].p[1] < SEA - 1) under.push(i);
    let sx = 0, sz = 0;
    for (const i of under) { sx += line[i].p[0]; sz += line[i].p[2]; }
    const seaC = [sx / under.length, sz / under.length];
    const wreckEnd = Math.max(-1, ...under.filter(i => line[i].skin));
    const reef = [];
    for (const i of under) {
      if (i <= wreckEnd + 4) continue;
      if (line[i].bp) break;
      reef.push(i);
    }
    const reefSet = new Set(reef);
    // The tower and everything after it until the water is not on the land.
    const aloft = (i) => i > t0 && i < dive0 && line[i].p[1] > BASE + 1.5;
    const climbing = (i) => i > dive1;

    // ------------------------------------------------------------ the land
    // A height field over the whole coast, derived from the road and nothing
    // else. Land is an upper envelope of cones falling away from the road
    // (`D`: a plateau then a cliff), cut by a lower envelope of cones rising
    // away from it (`U`), so it cannot come up through any road anywhere.
    // Both are chamfer sweeps.
    const CELL = 5, PAD = 380;
    const gx0 = Math.floor((bbox.x0 - PAD) / CELL) * CELL, gz0 = Math.floor((bbox.z0 - PAD) / CELL) * CELL;
    const NX = Math.ceil((bbox.x1 + PAD - gx0) / CELL) + 1, NZ = Math.ceil((bbox.z1 + PAD - gz0) / CELL) + 1;
    const NN = NX * NZ;
    const id = (ix, iz) => iz * NX + ix;
    const NEG = -1e9, POS = 1e9;
    const Dc = new Float32Array(NN).fill(NEG);   // cliffs: steep
    const Db = new Float32Array(NN).fill(NEG);   // beaches and berms: gentle
    const U = new Float32Array(NN).fill(POS);
    const near = new Float32Array(NN).fill(POS); // distance to the road
    const nearY = new Float32Array(NN).fill(NEG); // ...and the height of the road there
    const bankM = new Float32Array(NN).fill(NEG); // under the reef's banks
    const disc = (arr, x, z, r, v, op) => {
      const i0 = Math.max(0, Math.floor((x - r - gx0) / CELL)), i1 = Math.min(NX - 1, Math.ceil((x + r - gx0) / CELL));
      const k0 = Math.max(0, Math.floor((z - r - gz0) / CELL)), k1 = Math.min(NZ - 1, Math.ceil((z + r - gz0) / CELL));
      for (let iz = k0; iz <= k1; iz++) {
        for (let ix = i0; ix <= i1; ix++) {
          const px = gx0 + ix * CELL, pz = gz0 + iz * CELL;
          const d = Math.hypot(px - x, pz - z);
          if (d > r) continue;
          const j = id(ix, iz);
          if (op === 'max') { if (v > arr[j]) arr[j] = v; }
          else if (op === 'min') { if (v < arr[j]) arr[j] = v; }
          else if (d < arr[j]) { arr[j] = d; if (arr === near) nearY[j] = v; }
        }
      }
    };
    const DROP = 1.0;
    for (let i = 0; i < n; i++) {
      const e = line[i], p = e.p, y = p[1];
      if (e.air) {
        // Under a flight there is water: the inlet the cliff road jumps, and
        // the sea under the dive.
        const deep = i >= dive0 && i <= dive1;
        if (y < SEA - 4 && !deep) disc(U, p[0], p[2], 15, y - 11, 'min');   // a trench on the seabed
        else disc(U, p[0], p[2], deep ? 26 : 13, deep ? SEA - 9 : SEA - 5, 'min');
        continue;
      }
      disc(near, p[0], p[2], 140, y, 'dist');
      if (!aloft(i)) disc(U, p[0], p[2], e.hw + 1.5, y - DROP, 'min');
      if (aloft(i)) continue;
      const k = 0.5 + fbm(i * 0.05, 3.1) ;
      if (y > SEA - 0.5 && !climbing(i)) {
        // Clifftop: a narrow verge on the sea side, then the cliff, so the
        // sea is in view from the road; the mainland on the other side.
        disc(Dc, p[0], p[2], e.hw + 3 + 9 * k, y - DROP, 'max');
        const r = flat(e.lat);
        const toSea = (seaC[0] - p[0]) * r[0] + (seaC[1] - p[2]) * r[2];
        const s = toSea > 0 ? -1 : 1;
        const c = add(p, r, s * 52);
        disc(Dc, c[0], c[2], 50, y - DROP - 0.5, 'max');
      } else if (y > SEA - 0.5) {
        // Up the beach: wide and gentle, and land behind it.
        disc(Db, p[0], p[2], e.hw + 10, y - DROP, 'max');
        const r = flat(e.lat);
        const toSea = (seaC[0] - p[0]) * r[0] + (seaC[1] - p[2]) * r[2];
        const s = toSea > 0 ? -1 : 1;
        const c = add(p, r, s * 70);
        disc(Dc, c[0], c[2], 55, Math.max(y, 6) + 3, 'max');
      } else {
        // On the seabed: a low bank of sand under the road.
        disc(Db, p[0], p[2], e.hw + 2.5, y - DROP, 'max');
        // The reef canyon: walls up either side, held off the road by `U`.
        if (reefSet.has(i)) {
          // The canyon: its sides are built banks (see "the reef"), so the
          // ground keeps out from under them and rises behind them.
          disc(Dc, p[0], p[2], e.hw + 14, y + 10, 'max');
          disc(U, p[0], p[2], e.hw + 10, y - 1.2, 'min');
          disc(bankM, p[0], p[2], e.hw + 21, 1, 'max');
        }
      }
    }
    // The point the lighthouse stands on.
    disc(Dc, cx, cz, RAD + HW + 26, BASE - DROP, 'max');
    disc(U, cx, cz, RAD + HW + 6, BASE - DROP, 'min');
    // Nothing of the hill inside the tower: its floor is the ground there.
    disc(U, cx, cz, RAD + HW + 1.4, BASE - 4.5, 'min');

    const sweep = (arr, slope, isMax) => {
      const d1 = CELL * slope, d2 = CELL * Math.SQRT2 * slope;
      const relax = (j, o, d) => {
        if (isMax) { const v = arr[o] - d; if (v > arr[j]) arr[j] = v; }
        else { const v = arr[o] + d; if (v < arr[j]) arr[j] = v; }
      };
      for (let iz = 0; iz < NZ; iz++) for (let ix = 0; ix < NX; ix++) {
        const j = id(ix, iz);
        if (ix > 0) relax(j, j - 1, d1);
        if (iz > 0) { relax(j, j - NX, d1); if (ix > 0) relax(j, j - NX - 1, d2); if (ix < NX - 1) relax(j, j - NX + 1, d2); }
      }
      for (let iz = NZ - 1; iz >= 0; iz--) for (let ix = NX - 1; ix >= 0; ix--) {
        const j = id(ix, iz);
        if (ix < NX - 1) relax(j, j + 1, d1);
        if (iz < NZ - 1) { relax(j, j + NX, d1); if (ix < NX - 1) relax(j, j + NX + 1, d2); if (ix > 0) relax(j, j + NX - 1, d2); }
      }
    };
    sweep(Dc, 1.9, true);
    sweep(Db, 0.28, true);
    sweep(U, 1.1, false);
    sweep(near, 1.0, false);

    const H = new Float32Array(NN);
    for (let iz = 0; iz < NZ; iz++) for (let ix = 0; ix < NX; ix++) {
      const j = id(ix, iz);
      const x = gx0 + ix * CELL, z = gz0 + iz * CELL;
      let h = Math.max(Dc[j], Db[j]);
      // Relief: rolling on the tops, rough on the faces, ripples on the bed.
      const nz = fbm(x * 0.012, z * 0.012);
      if (h > SEA + 3) h += (nz - 0.5) * 6 * Math.min(1, (near[j] - 8) / 30 > 0 ? (near[j] - 8) / 30 : 0);
      h = Math.min(h, U[j]);
      const bed = BED + 0.15 + 0.9 * fbm(x * 0.03 + 5, z * 0.03) * Math.min(1, Math.max(0, (near[j] - 10) / 20));
      H[j] = Math.max(h, Math.min(bed, U[j]));
    }
    const hAt = (x, z) => {
      const fx = (x - gx0) / CELL, fz = (z - gz0) / CELL;
      const ix = Math.max(0, Math.min(NX - 2, Math.floor(fx))), iz = Math.max(0, Math.min(NZ - 2, Math.floor(fz)));
      const u = Math.max(0, Math.min(1, fx - ix)), v = Math.max(0, Math.min(1, fz - iz));
      return lerp(lerp(H[id(ix, iz)], H[id(ix + 1, iz)], u), lerp(H[id(ix, iz + 1)], H[id(ix + 1, iz + 1)], u), v);
    };
    const bankAt = (x, z) => {
      const ix = Math.max(0, Math.min(NX - 1, Math.round((x - gx0) / CELL))), iz = Math.max(0, Math.min(NZ - 1, Math.round((z - gz0) / CELL)));
      return bankM[id(ix, iz)] > 0;
    };
    const nearAt = (x, z) => {
      const ix = Math.max(0, Math.min(NX - 1, Math.round((x - gx0) / CELL))), iz = Math.max(0, Math.min(NZ - 1, Math.round((z - gz0) / CELL)));
      return near[id(ix, iz)];
    };

    // Colour by height and slope. Per vertex, so it grades rather than tiles.
    const VC = new Int32Array(NN);
    const slopeAt = (ix, iz) => {
      const h = H[id(ix, iz)];
      let s = 0;
      if (ix > 0) s = Math.max(s, Math.abs(h - H[id(ix - 1, iz)]));
      if (ix < NX - 1) s = Math.max(s, Math.abs(h - H[id(ix + 1, iz)]));
      if (iz > 0) s = Math.max(s, Math.abs(h - H[id(ix, iz - 1)]));
      if (iz < NZ - 1) s = Math.max(s, Math.abs(h - H[id(ix, iz + 1)]));
      return s / CELL;
    };
    for (let iz = 0; iz < NZ; iz++) for (let ix = 0; ix < NX; ix++) {
      const j = id(ix, iz), h = H[j], s = slopeAt(ix, iz);
      const x = gx0 + ix * CELL, z = gz0 + iz * CELL;
      const nz = fbm(x * 0.05, z * 0.05);
      let c;
      if (h < SEA - 0.6) {
        c = mix(BED_SAND, s > 0.7 ? BED_ROCK : WEED, s > 0.7 ? Math.min(1, (s - 0.7) * 2) : (nz > 0.68 ? 0.35 : 0));
      } else if (s > 0.75) {
        // Cliff faces, banded with strata.
        const band = Math.floor(h / 2.6) % 2 ? 0.04 : -0.03;
        c = shade(mix(CLIFF, CLIFF_DARK, nz), band);
      } else if (h < SEA + 2.4) {
        c = mix(BEACH, CLIFF, s > 0.4 ? (s - 0.4) * 2.5 : 0);
      } else {
        c = mix(mix(GRASS, GRASS_DRY, (fbm(x * 0.012 + 40, z * 0.012) - 0.35) * 1.6), CLIFF, s > 0.45 ? (s - 0.45) * 3.3 : 0);
      }
      VC[j] = c;
    }
    for (let iz = 0; iz + 1 < NZ; iz++) for (let ix = 0; ix + 1 < NX; ix++) {
      const a = id(ix, iz), b = id(ix, iz + 1), c = id(ix + 1, iz + 1), d = id(ix + 1, iz);
      const x0 = gx0 + ix * CELL, x1 = x0 + CELL, z0 = gz0 + iz * CELL, z1 = z0 + CELL;
      const A = [x0, H[a], z0], B = [x0, H[b], z1], C = [x1, H[c], z1], D = [x1, H[d], z0];
      solid.quadV(A, B, C, D, VC[a], VC[b], VC[c], VC[d]);
      // The ground is its own collider, and a steep triangle is rock: where it
      // rises out of the ground at the road's own height, a sheer face goes up
      // along exactly that line, so the car stops at the rock you can see.
      // Only that face - a sloped wall pushes a car up it, and a wall under
      // the road's edge throws it in the air.
      if (Math.min(near[a], near[c]) < 110) {
        col.addQuad(A, B, C, D, KIND.OFFROAD);
        const ry = Math.max(nearY[a], nearY[b], nearY[c], nearY[d]) + 0.5;
        const banked = Math.max(bankM[a], bankM[b], bankM[c], bankM[d]) > 0;
        for (const [P, Q, R] of [[A, B, C], [A, C, D]]) {
          const ux = Q[0] - P[0], uy = Q[1] - P[1], uz = Q[2] - P[2], vx = R[0] - P[0], vy = R[1] - P[1], vz = R[2] - P[2];
          const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
          if (banked || Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1) > 0.8) continue;
          // The contour at height `ry` across this triangle.
          const cut = [];
          for (const [U, V] of [[P, Q], [Q, R], [R, P]]) {
            if ((U[1] - ry) * (V[1] - ry) < 0) {
              const t = (ry - U[1]) / (V[1] - U[1]);
              cut.push([lerp(U[0], V[0], t), ry, lerp(U[2], V[2], t)]);
            }
          }
          if (cut.length !== 2) continue;
          const [E, F] = cut;
          const e0 = [E[0], ry - 1.5, E[2]], f0 = [F[0], ry - 1.5, F[2]], e1 = [E[0], ry + 8, E[2]], f1 = [F[0], ry + 8, F[2]];
          col.addQuad(e0, f0, f1, e1, KIND.WALL);
          col.addQuad(e0, e1, f1, f0, KIND.WALL);
        }
      }
      // Surf where the land meets the sea.
      const lo = Math.min(H[a], H[b], H[c], H[d]), hi = Math.max(H[a], H[b], H[c], H[d]);
      if (lo < SEA - 0.3 && hi > SEA + 0.3) {
        const y = SEA + 0.12;
        bright.quad([x0, y, z0], [x0, y, z1], [x1, y, z1], [x1, y, z0], 0xf2fbfc);
      }
    }
    // The sand carries on under the sea past the grid, out to the fog.
    {
      const R = 1800, y = BED + 0.05;
      const x0 = gx0 - R, x1 = gx0 + NX * CELL + R, z0 = gz0 - R, z1 = gz0 + NZ * CELL + R;
      const gx1 = gx0 + (NX - 1) * CELL, gz1 = gz0 + (NZ - 1) * CELL;
      solid.quad([x0, y, z0], [x0, y, z1], [gx0, y, z1], [gx0, y, z0], BED_SAND);
      solid.quad([gx1, y, z0], [gx1, y, z1], [x1, y, z1], [x1, y, z0], BED_SAND);
      solid.quad([gx0, y, z0], [gx0, y, gz0], [gx1, y, gz0], [gx1, y, z0], BED_SAND);
      solid.quad([gx0, y, gz1], [gx0, y, z1], [gx1, y, z1], [gx1, y, gz1], BED_SAND);
    }

    // ------------------------------------------------------------ helpers
    // A rough rock: a box with its top corners jittered, both faces drawn.
    const rockMesh = (x, y, z, sx, sy, sz, c, collide) => {
      const j = () => 0.75 + rnd() * 0.5;
      const a = rnd() * Math.PI;
      const ca = Math.cos(a), sa = Math.sin(a);
      const P = (u, v, w) => [x + (u * sx * ca - w * sz * sa), y + v, z + (u * sx * sa + w * sz * ca)];
      const b = [P(-1, 0, -1), P(1, 0, -1), P(1, 0, 1), P(-1, 0, 1)];
      const tp = [P(-j() * 0.8, sy * j(), -j() * 0.8), P(j() * 0.8, sy * j(), -j() * 0.8),
                  P(j() * 0.8, sy * j(), j() * 0.8), P(-j() * 0.8, sy * j(), j() * 0.8)];
      const cc = (k) => shade(c, (rnd() - 0.5) * 0.16 + k);
      face(tp[0], tp[3], tp[2], tp[1], cc(0.06));
      for (let k = 0; k < 4; k++) {
        const k2 = (k + 1) % 4;
        face(b[k], b[k2], tp[k2], tp[k], cc(-0.02));
        if (collide) {
          // Collided as a straight-sided block on the footprint: a sloped
          // face is a ramp, and the car climbs onto the rock.
          const u0 = [b[k][0], b[k][1] + sy + 2, b[k][2]], u1 = [b[k2][0], b[k2][1] + sy + 2, b[k2][2]];
          col.addQuad(b[k], b[k2], u1, u0, KIND.WALL);
          col.addQuad(b[k], u0, u1, b[k2], KIND.WALL);
        }
      }
    };
    const bush = (x, y, z, s) => {
      const k = 3 + Math.floor(rnd() * 3);
      for (let i = 0; i < k; i++) {
        const a = rnd() * Math.PI * 2, d = rnd() * s * 0.7;
        const w = s * (0.45 + rnd() * 0.35);
        rockMesh(x + Math.cos(a) * d, y - 0.2, z + Math.sin(a) * d, w, w * (0.9 + rnd() * 0.6), w,
                 shade(SCRUB, (rnd() - 0.5) * 0.2), false);
      }
    };
    const pine = (x, y, z) => {
      // A stone pine: a bare leaning trunk and a flat umbrella crown.
      const hgt = 9 + rnd() * 5, a = rnd() * Math.PI * 2, lean = 1 + rnd() * 2;
      const tx = x + Math.cos(a) * lean, tz = z + Math.sin(a) * lean;
      for (let k = 0; k < 5; k++) {
        const u = (k + 0.5) / 5;
        solid.box(lerp(x, tx, u), y + hgt * u * 0.9, lerp(z, tz, u), 0.38, hgt * 0.12, 0.38, 0x6a5038);
      }
      for (let k = 0; k < 6; k++) {
        const b = rnd() * Math.PI * 2, d = rnd() * 2.5;
        rockMesh(tx + Math.cos(b) * d, y + hgt * 0.88 - 0.4 + rnd() * 0.6, tz + Math.sin(b) * d, 2.6 + rnd() * 1.5, 1.6, 2.4,
                 shade(0x3f6a2c, (rnd() - 0.5) * 0.15), false);
      }
    };

    // Scrub, pines and boulders on the land, clear of the road.
    for (let k = 0; k < 900; k++) {
      const x = gx0 + rnd() * (NX - 1) * CELL, z = gz0 + rnd() * (NZ - 1) * CELL;
      const h = hAt(x, z), d = nearAt(x, z);
      if (h < SEA + 3 || d < 14 || d > 220 || distT([x, 0, z]) < RAD + HW + 16) continue;
      const fx = Math.floor((x - gx0) / CELL), fz = Math.floor((z - gz0) / CELL);
      const s = slopeAt(fx, fz);
      if (s > 0.5) continue;
      const r = rnd();
      if (r < 0.55) bush(x, h, z, 1.4 + rnd() * 1.6);
      else if (r < 0.9 && d > 22) { pine(x, h, z); if (rnd() < 0.6) pine(x + (rnd() - 0.5) * 12, hAt(x, z), z + (rnd() - 0.5) * 12); }
      else rockMesh(x, h - 0.3, z, 1 + rnd() * 1.6, 0.8 + rnd(), 1 + rnd(), CLIFF_DARK, true);
    }
    // Boulders where the cliffs meet the water, and stacks offshore.
    for (let k = 0; k < 1400; k++) {
      const x = gx0 + rnd() * (NX - 1) * CELL, z = gz0 + rnd() * (NZ - 1) * CELL;
      const h = hAt(x, z);
      if (h < SEA - 6 || h > SEA + 2 || nearAt(x, z) < 12 || distT([x, 0, z]) < RAD + HW + 16) continue;
      const fx = Math.floor((x - gx0) / CELL), fz = Math.floor((z - gz0) / CELL);
      if (slopeAt(fx, fz) < 0.5) continue;
      const s = 1.5 + rnd() * 3;
      rockMesh(x, h - 1, z, s, s * (0.8 + rnd() * 0.7), s * (0.7 + rnd() * 0.5), ROCK, true);
    }

    // ------------------------------------------------------------ lighthouse
    // Found, not authored: a cylinder round the spiral, the doorways wherever
    // the road crosses its wall. Above the spiral it tapers into a proper
    // lighthouse top: gallery, lantern, dome.
    const SEG = 96, ROWH = 1.5;
    const WIN = RAD + HW + 1.4;                 // inside face over the spiral
    const base = BASE - 3.0;
    const ceil = EXIT + 12;                     // the ceiling over the top floor
    const gallery = ceil + 70;
    // One straight cone from the plinth to the gallery: no flare, no waist.
    const RG = 14.5;
    const slope = (WIN + 0.9 - RG) / (gallery - ceil);
    const rOut = (y) => WIN + 0.9 + slope * (ceil - y);
    const at = (r, a, y) => [cx + Math.cos(a) * r, y, cz + Math.sin(a) * r];
    const ang = (x, z) => ((Math.atan2(z - cz, x - cx) / (Math.PI * 2)) + 1) % 1 * SEG;
    // Doors: exactly the panels the road's own surface passes through, from
    // the inside face to the outside one, and a car's height above it.
    const holes = new Set();
    for (let i = 0; i + 1 < n; i++) {
      const e = line[i], f = line[i + 1];
      if (e.air || f.air) continue;
      for (let t = 0; t < 1; t += 0.2) {
        const p = [lerp(e.p[0], f.p[0], t), lerp(e.p[1], f.p[1], t), lerp(e.p[2], f.p[2], t)];
        const r = flat(e.lat);
        for (let u = -1; u <= 1.001; u += 0.1) {
          const x = p[0] + r[0] * u * e.hw, z = p[2] + r[2] * u * e.hw;
          const d = Math.hypot(x - cx, z - cz);
          if (d < WIN - 0.3 || d > rOut(p[1]) + 0.3) continue;
          const k = Math.floor(ang(x, z));
          const r0 = Math.floor((p[1] - 0.6 - base) / ROWH), r1 = Math.floor((p[1] + 8.5 - base) / ROWH);
          for (let rr = r0; rr <= r1; rr++) holes.add(rr + ',' + k);
        }
      }
    }
    const isHole = (r, k) => holes.has(r + ',' + ((k + SEG) % SEG));
    // The gallery of windows: a band facing the sea that follows the spiral
    // up, so from the road you look out over the water the whole way.
    const seaDir = ang(line[dive1].p[0], line[dive1].p[2]);
    // The spiral's height as a function of angle, one value per turn.
    const segs = [];
    for (let q = 0; q + 1 < tower.length; q++) {
      const A = line[tower[q]].p, B = line[tower[q + 1]].p;
      segs.push([ang(A[0], A[2]), ang(B[0], B[2]), A[1], B[1]]);
    }
    const roadYs = (k) => {
      const out = [];
      for (const [a0, a1, y0, y1] of segs) {
        let span = a1 - a0; if (span > SEG / 2) span -= SEG; if (span < -SEG / 2) span += SEG;
        let off = k - a0; if (off > SEG / 2) off -= SEG; if (off < -SEG / 2) off += SEG;
        const t = off / span;
        if (t >= 0 && t <= 1) out.push(lerp(y0, y1, t));
      }
      return out;
    };
    // One plain rectangular window per pass of the spiral past the sea side,
    // 120 degrees wide: sill just over the road where the pass enters it, head
    // well over the road where it leaves.
    const inSector = (k) => Math.abs(((k - seaDir) % SEG + SEG * 1.5) % SEG - SEG / 2) <= SEG / 6;
    const passes = [];
    {
      let cur = null;
      for (const i of tower) {
        const on = inSector(ang(line[i].p[0], line[i].p[2]));
        if (on) { if (!cur) { cur = [Infinity, -Infinity]; passes.push(cur); } cur[0] = Math.min(cur[0], line[i].p[1]); cur[1] = Math.max(cur[1], line[i].p[1]); }
        else cur = null;
      }
    }
    // Only the top pass gets one: a single tall rectangle, sill just over the
    // road, head up near the ceiling.
    const top = passes.length ? passes[passes.length - 1] : null;
    // A pier of wall over the top door, so the door and the glass either side
    // of it read as a door between two windows.
    let iDoor = t1;
    while (iDoor < dive0 && distT(line[iDoor].p) < WIN) iDoor++;
    const kDoor = ang(line[iDoor].p[0], line[iDoor].p[2]);
    // A ring of windows right round the top floor, each the door's width with
    // the same pier of wall between them as either side of the door: eight
    // bays, the door in one of them.
    const BAY = SEG / 8;
    const bay = (k) => {
      const d = ((k + 0.5 - kDoor) % SEG + SEG * 1.5) % SEG - SEG / 2;
      const j = Math.round(d / BAY);
      return { j: ((j % 8) + 8) % 8, o: d - j * BAY };
    };
    const isWin = (r, k) => {
      if (!top) return false;
      const { j, o } = bay(k);
      if (j === 0 || Math.abs(o) >= 4.5) return false;
      const y0 = base + r * ROWH, y1 = y0 + ROWH;
      return y0 >= top[0] + 1.5 && y1 <= Math.min(top[1] + 11, ceil - 1);
    };
    const H0 = gallery - base;
    const bandAt = (y) => { const t = (y - base) / H0; return (t > 0.33 && t < 0.41) || (t > 0.70 && t < 0.78); };
    const rows = Math.ceil((gallery - base) / ROWH);
    const W = new Uint8Array(rows * SEG);
    for (let r = 0; r < rows; r++) for (let k = 0; k < SEG; k++) W[r * SEG + k] = isWin(r, k) ? 1 : 0;
    const win = (r, k) => r >= 0 && r < rows && W[r * SEG + ((k + SEG) % SEG)] === 1;
    for (let r = 0; r < rows; r++) {
      const y0 = base + r * ROWH, y1 = Math.min(gallery, y0 + ROWH);
      const ro0 = rOut(y0), ro1 = rOut(y1);
      const c = bandAt((y0 + y1) / 2) ? BAND : WHITE;
      for (let k = 0; k < SEG; k++) {
        const a0 = k / SEG * Math.PI * 2, a1 = (k + 1) / SEG * Math.PI * 2;
        if (isHole(r, k)) continue;
        const open = win(r, k);
        if (!open) {
          const lit = shade(c, Math.cos(a0 * 3) * 0.01);
          solid.quad(at(ro0, a0, y0), at(ro0, a1, y0), at(ro1, a1, y1), at(ro1, a0, y1), lit);
          solid.quad(at(ro0, a0, y0), at(ro1, a0, y1), at(ro1, a1, y1), at(ro0, a1, y0), lit);
        }
        // Reveals: the thickness of the wall round every door and window.
        const rev = (aa, ya, yb, w) => {
          const A = at(rOut(ya), aa, ya), B = at(rOut(yb), aa, yb), C = at(WIN, aa, yb), D = at(WIN, aa, ya);
          if (w) { bright.quad(A, B, C, D, shade(PLASTER, -0.1)); bright.quad(A, D, C, B, shade(PLASTER, -0.1)); }
          else face(A, B, C, D, STONE);
        };
        if (!open && (isHole(r, k - 1) || win(r, k - 1))) rev(a0, y0, y1, win(r, k - 1));
        if (!open && (isHole(r, k + 1) || win(r, k + 1))) rev(a1, y0, y1, win(r, k + 1));
        if (!open && (isHole(r - 1, k) || win(r - 1, k))) (win(r - 1, k) ? (A, B, C, D) => { bright.quad(A, B, C, D, shade(PLASTER, -0.06)); bright.quad(A, D, C, B, shade(PLASTER, -0.06)); } : (A, B, C, D) => face(A, B, C, D, STONE))(at(ro0, a0, y0), at(ro0, a1, y0), at(WIN, a1, y0), at(WIN, a0, y0));
        if (!open && (isHole(r + 1, k) || win(r + 1, k))) (win(r + 1, k) ? (A, B, C, D) => { bright.quad(A, B, C, D, shade(PLASTER, -0.16)); bright.quad(A, D, C, B, shade(PLASTER, -0.16)); } : (A, B, C, D) => face(A, B, C, D, STONE_DARK))(at(ro1, a0, y1), at(ro1, a1, y1), at(WIN, a1, y1), at(WIN, a0, y1));
        // Mullions across the window band.
        if (y1 <= ceil + 0.01) {
          if (!open) {
            // Whitewashed stone blocks laid in courses, and a red stripe that
            // runs up the wall just over the road, all the way round.
            const ym = (y0 + y1) / 2;
            const stripe = false;
            const blk = Math.floor((k + (r % 2) * 1.5) / 3);
            const jit = (((blk * 73856093) ^ (r * 19349663)) >>> 0) % 7 / 7 - 0.5;
            const inner = stripe ? shade(BAND, -0.12) : shade(PLASTER, -0.15 + jit * 0.025 + ((k + (r % 2) * 1.5) % 3 < 0.5 ? -0.03 : 0));
            const q = [at(WIN, a0, y0), at(WIN, a1, y0), at(WIN, a1, y1), at(WIN, a0, y1)];
            bright.quad(q[0], q[1], q[2], q[3], inner);
            bright.quad(q[0], q[3], q[2], q[1], inner);
          }
          // Solid to a car whether or not there is glass: a window is above
          // the road, but a car thrown up the wall still meets the tower.
          const q = [at(WIN, a0, y0), at(WIN, a1, y0), at(WIN, a1, y1), at(WIN, a0, y1)];
          col.addQuad(q[0], q[3], q[2], q[1], KIND.WALL);
          col.addQuad(q[0], q[1], q[2], q[3], KIND.WALL);
        }
        // Small windows outside, climbing the tower in a spiral.
        const wk = (k + r * 3) % SEG;
        if (!open && r % 8 === 0 && wk % 32 === 5 && !bandAt(y0 + 1) && !isHole(r, k) && !win(r, k + 1) && !win(r, k - 1)) {
          const m0 = lerp(a0, a1, -0.6), m1 = lerp(a0, a1, 1.6);
          const wy0 = y0 + 0.4, wy1 = y0 + 3.2;
          face(at(rOut(wy0) + 0.08, m0, wy0), at(rOut(wy0) + 0.08, m1, wy0),
               at(rOut(wy1) + 0.08, m1, wy1), at(rOut(wy1) + 0.08, m0, wy1), 0x2b333b);
        }
      }
    }
    // The red stripe up the inside, laid along the spiral itself so it is a
    // smooth line, broken only where a window or a door is.
    for (let q = 0; q + 1 < tower.length; q++) {
      const A = line[tower[q]].p, B = line[tower[q + 1]].p;
      const aA = ang(A[0], A[2]) / SEG * Math.PI * 2, aB0 = ang(B[0], B[2]) / SEG * Math.PI * 2;
      let aB = aB0; if (aB - aA > Math.PI) aB -= Math.PI * 2; if (aA - aB > Math.PI) aB += Math.PI * 2;
      const km = Math.floor(ang((A[0] + B[0]) / 2, (A[2] + B[2]) / 2));
      const rm = Math.floor(((A[1] + B[1]) / 2 + 1.6 - base) / ROWH);
      if (win(rm, km) || isHole(rm, km)) continue;
      const P = [at(WIN - 0.05, aA, A[1] + 1.1), at(WIN - 0.05, aB, B[1] + 1.1), at(WIN - 0.05, aB, B[1] + 2.1), at(WIN - 0.05, aA, A[1] + 2.1)];
      bright.quad(P[0], P[1], P[2], P[3], shade(BAND, -0.1));
      bright.quad(P[0], P[3], P[2], P[1], shade(BAND, -0.1));
    }
    // Window frames: each window is a rectangle in angle and height, framed
    // inside and out, with glazing bars dividing it into tall panes.
    {
      const seen = new Set();
      for (let r = 0; r < rows; r++) for (let k = 0; k < SEG; k++) {
        if (!win(r, k) || seen.has(r * SEG + k)) continue;
        // Flood the rectangle this panel belongs to.
        let k1 = k; while (win(r, k1 + 1) && k1 - k < SEG) k1++;
        let r1 = r; while (win(r1 + 1, k)) r1++;
        for (let rr = r; rr <= r1; rr++) for (let kk = k; kk <= k1; kk++) seen.add(rr * SEG + ((kk + SEG) % SEG));
        const a0 = k / SEG * Math.PI * 2, a1 = (k1 + 1) / SEG * Math.PI * 2;
        const y0 = base + r * ROWH, y1 = base + (r1 + 1) * ROWH;
        const FR = 0x47555c, FT = 0.45;
        // The pane: blue tinted glass across the opening, set in the middle of
        // the wall's thickness. Old engines have no glass buffer; skip it there.
        if (glass) {
          const NG = Math.max(2, Math.round((a1 - a0) * WIN / 1.8));
          const gy = (yy) => (WIN + rOut(yy)) / 2;
          for (let jg = 0; jg < NG; jg++) {
            const b0 = lerp(a0, a1, jg / NG), b1 = lerp(a0, a1, (jg + 1) / NG);
            glass.quad(at(gy(y0), b0, y0), at(gy(y0), b1, y0), at(gy(y1), b1, y1), at(gy(y1), b0, y1), 0x6fb8e6);
          }
        }
        for (const [rad, out] of [[WIN - 0.15, -1], [null, 1]]) {
          const R = (y) => rad != null ? rad : rOut(y) + 0.12;
          const dA = FT / WIN;
          const N = Math.max(2, Math.round((a1 - a0) * WIN / 1.8));
          // Head and sill, as bands following the curve.
          for (let j = 0; j < N; j++) {
            const b0 = lerp(a0, a1, j / N), b1 = lerp(a0, a1, (j + 1) / N);
            face(at(R(y0), b0, y0), at(R(y0), b1, y0), at(R(y0), b1, y0 + FT), at(R(y0), b0, y0 + FT), FR);
            face(at(R(y1), b0, y1 - FT), at(R(y1), b1, y1 - FT), at(R(y1), b1, y1), at(R(y1), b0, y1), FR);
            face(at(R(y0) + out * 0.5, b0, y0 + FT), at(R(y0) + out * 0.5, b1, y0 + FT), at(R(y0), b1, y0 + FT), at(R(y0), b0, y0 + FT), shade(FR, 0.08));
          }
          // Jambs, and glazing bars every few metres, plus one transom.
          const bars = Math.max(2, Math.round((a1 - a0) * WIN / 5.5));
          for (let j = 0; j <= bars; j++) {
            const b = lerp(a0, a1, j / bars);
            const w = (j === 0 || j === bars) ? dA : dA * 0.4;
            face(at(R(y0), b - w, y0), at(R(y0), b + w, y0), at(R(y1), b + w, y1), at(R(y1), b - w, y1), FR);
          }
          const ym = lerp(y0, y1, 0.62);
          for (let j = 0; j < N; j++) {
            const b0 = lerp(a0, a1, j / N), b1 = lerp(a0, a1, (j + 1) / N);
            face(at(R(ym), b0, ym - 0.1), at(R(ym), b1, ym - 0.1), at(R(ym), b1, ym + 0.1), at(R(ym), b0, ym + 0.1), FR);
          }
        }
      }
    }
    // Stone plinth round the foot.
    for (let k = 0; k < 16; k++) {
      const a0 = k / 16 * Math.PI * 2, a1 = (k + 1) / 16 * Math.PI * 2;
      const R = rOut(base) + 1.6;
      let cut = false;
      for (let kk = Math.floor(k * SEG / 16) - 1; kk <= Math.ceil((k + 1) * SEG / 16); kk++) for (let rr = 0; rr < 6; rr++) if (isHole(rr, kk)) cut = true;
      if (cut) continue;
      face(at(R, a0, base - 4), at(R, a1, base - 4), at(R, a1, base + 2.4), at(R, a0, base + 2.4), STONE);
      face(at(R, a0, base + 2.4), at(R, a1, base + 2.4), at(rOut(base), a1, base + 2.4), at(rOut(base), a0, base + 2.4), STONE_DARK);
    }
    // The column up the middle, and the floor and ceiling of the stair.
    // Flush with the road's inner edge, so there is no slot to see down.
    const CR = RAD - HW;
    for (let k = 0; k < SEG; k++) {
      const a0 = k / SEG * Math.PI * 2, a1 = (k + 1) / SEG * Math.PI * 2;
      for (let y0 = base; y0 < ceil; y0 += ROWH) {
        const y1 = Math.min(ceil, y0 + ROWH);
        const q = [at(CR, a0, y0), at(CR, a1, y0), at(CR, a1, y1), at(CR, a0, y1)];
        const c = shade(STONE, -0.05 + ((k + Math.floor(y0 / ROWH)) % 2 ? 0.03 : 0));
        bright.quad(q[0], q[1], q[2], q[3], c);
        bright.quad(q[0], q[3], q[2], q[1], c);
        col.addQuad(q[0], q[1], q[2], q[3], KIND.WALL);
        col.addQuad(q[0], q[3], q[2], q[1], KIND.WALL);
      }
      bright.quad([cx, ceil, cz], at(WIN, a1, ceil), at(WIN, a0, ceil), [cx, ceil, cz], shade(PLASTER, -0.12));
      solid.quad([cx, base + 0.3, cz], at(WIN, a0, base + 0.3), at(WIN, a1, base + 0.3), [cx, base + 0.3, cz], STONE_DARK);
    }
    let ladderAt = null;                                     // set once the ladder has a side
    // Gallery, railing, lantern, dome.
    {
      const GR = RG + 3, LR = RG * 0.58, L0 = gallery + 0.9, L1 = L0 + 11;
      // ---------------------------------------------------------- easter egg
      // A ladder up the outside of the tower, off the lap: drive at it across
      // the grass and it curls up the wall, near vertical, and pops you off
      // the top onto the gallery - where there is a sign.
      //
      // The engine (62) out-pulls gravity (30), so a car can drive straight up.
      // The top is near vertical, and the car leaves it rising.
      const FLOOR = gallery + 0.9;
      // Flat against the wall, like a real one: it follows the tower's own
      // taper 0.4 out from the stone, with only a small bent foot at the
      // bottom for a car to climb onto, and goes up through a hatch in the
      // gallery floor. In the air a car keeps drifting in at about six units
      // a second, so the last few units of ladder drag (`SLOW`): it leaves
      // slower, pops a few units clear, and comes down on the gallery.
      const SLOW = 10, FOOT = 3, OFF = 0.4;
      const STEEL = 0x5d6268, STEEL_D = 0x4a4f55;
      const AW = Math.atan2(1, slope);                       // the wall's own lean
      const profile = (yb) => {
        const yc = yb + FOOT * (1 - Math.cos(AW));
        const rs = rOut(yc) + OFF + FOOT * Math.sin(AW);
        const pts = [];
        for (let k = 0; k <= 8; k++) { const a = AW * k / 8; pts.push([rs - FOOT * Math.sin(a), yb + FOOT * (1 - Math.cos(a)), a]); }
        const N = Math.ceil((FLOOR - yc) / 5);
        for (let k = 1; k <= N; k++) { const y = yc + (FLOOR - yc) * k / N; pts.push([rOut(y) + OFF, y, AW]); }
        return pts;
      };
      const rb = profile(BASE - 1)[0][0];
      // Which side: on land, off every road, clear of the cottage, with level
      // ground to run up on. The widest clearance wins.
      let egg = null;
      for (let k = 0; k < 48; k++) {
        const phi = k / 48 * Math.PI * 2, cphi = Math.cos(phi), sphi = Math.sin(phi);
        let worst = Infinity, ok = true;
        const yb = hAt(cx + cphi * rb, cz + sphi * rb);
        for (let r = rOut(base) + 3; r < rb + 28 && ok; r += 2) {
          for (const u of [-5, 0, 5]) {
            const x = cx + cphi * r - sphi * u, z = cz + sphi * r + cphi * u;
            const h = hAt(x, z);
            if (h < SEA + 2 || (r > rb - 2 && Math.abs(h - yb) > 2.5)) { ok = false; break; }
            worst = Math.min(worst, nearAt(x, z));
          }
        }
        if (ok && worst > 9 && (!egg || worst > egg.worst)) egg = { phi, worst, yb };
      }
      // The hatch the ladder comes up through: no floor, no corbels there.
      const HATCH = egg ? (3.4 / 15) : 0;
      const inHatch = (a) => egg && Math.abs(((a - egg.phi) % (Math.PI * 2) + Math.PI * 3) % (Math.PI * 2) - Math.PI) < HATCH;
      const HR = 12.6;                                       // inner edge of the hatch
      if (egg) ladderAt = (a, r) => Math.abs(((a - egg.phi) % (Math.PI * 2) + Math.PI * 3) % (Math.PI * 2) - Math.PI) < (1.8 + 1.6) / r;
      for (let k = 0; k < SEG; k++) {
        const a0 = k / SEG * Math.PI * 2, a1 = (k + 1) / SEG * Math.PI * 2;
        const hatch = inHatch((a0 + a1) / 2);
        const FR = hatch ? HR : GR;
        solid.quad([cx, gallery + 0.9, cz], at(FR, a0, gallery + 0.9), at(FR, a1, gallery + 0.9), [cx, gallery + 0.9, cz], TRIM);
        face(at(GR, a0, gallery), at(GR, a1, gallery), at(GR, a1, gallery + 0.9), at(GR, a0, gallery + 0.9), TRIM);
        solid.quad([cx, gallery - 0.01, cz], at(FR, a1, gallery), at(FR, a0, gallery), [cx, gallery - 0.01, cz], TRIM);
        if (hatch) face(at(HR, a0, gallery), at(HR, a1, gallery), at(HR, a1, gallery + 0.9), at(HR, a0, gallery + 0.9), STEEL_D);
        // Corbels under the gallery.
        if (hatch) { /* the ladder comes up here */ }
        else if (k % 2 === 0) face(at(rOut(gallery - 3), a0, gallery - 3), at(rOut(gallery - 3), a1, gallery - 3), at(GR, a1, gallery), at(GR, a0, gallery), STONE_DARK);
        else face(at(rOut(gallery - 3), a0, gallery - 3), at(rOut(gallery - 3), a1, gallery - 3), at(GR, a1, gallery), at(GR, a0, gallery), shade(STONE_DARK, -0.06));
        // Railing.
        face(at(GR - 0.2, a0, gallery + 3.2), at(GR - 0.2, a1, gallery + 3.2), at(GR - 0.2, a1, gallery + 3.5), at(GR - 0.2, a0, gallery + 3.5), TRIM);
        face(at(GR - 0.2, a0, gallery + 1.9), at(GR - 0.2, a1, gallery + 1.9), at(GR - 0.2, a1, gallery + 2.05), at(GR - 0.2, a0, gallery + 2.05), TRIM);
        if (k % 2 === 0) { const p = at(GR - 0.2, a0, 0); solid.box(p[0], gallery + 2.2, p[2], 0.1, 1.3, 0.1, TRIM); }
        // Lantern: a ring of lit glass between black mullions, on a low wall.
        face(at(LR + 0.4, a0, L0), at(LR + 0.4, a1, L0), at(LR + 0.4, a1, L0 + 2), at(LR + 0.4, a0, L0 + 2), WHITE);
        const g = [at(LR, a0, L0 + 2), at(LR, a1, L0 + 2), at(LR, a1, L1), at(LR, a0, L1)];
        bright.quad(g[0], g[1], g[2], g[3], k % 6 === 0 ? 0x30383a : shade(GLOW, (k % 3) * -0.04));
        bright.quad(g[0], g[3], g[2], g[1], k % 6 === 0 ? 0x30383a : shade(GLOW, (k % 3) * -0.04));
        face(at(LR, a0, L0 + 5.6), at(LR, a1, L0 + 5.6), at(LR, a1, L0 + 5.9), at(LR, a0, L0 + 5.9), 0x30383a);
        // Dome.
        const dr = (t) => (LR + 0.6) * Math.cos(t * Math.PI / 2), dy = (t) => L1 + 5 * Math.sin(t * Math.PI / 2);
        for (let s = 0; s < 4; s++) {
          const ta = s / 4, tb = (s + 1) / 4;
          face(at(dr(ta), a0, dy(ta)), at(dr(ta), a1, dy(ta)), at(Math.max(0.01, dr(tb)), a1, dy(tb)), at(Math.max(0.01, dr(tb)), a0, dy(tb)), shade(LANTERN, s * 0.03));
        }
        face(at(LR + 1.2, a0, L1), at(LR + 1.2, a1, L1), at(LR + 0.4, a1, L1 + 0.5), at(LR + 0.4, a0, L1 + 0.5), LANTERN);
      }
      solid.box(cx, L1 + 5.6, cz, 0.9, 0.9, 0.9, LANTERN);
      solid.box(cx, L1 + 8, cz, 0.12, 2, 0.12, TRIM);
      // The lamp itself, seen through the glass.
      bright.box(cx, L0 + 5, cz, 2.2, 2.6, 2.2, 0xfff6d0);

      if (egg) {
        const { phi, yb } = egg;
        const fx = Math.cos(phi), fz = Math.sin(phi), tx = -fz, tz = fx;
        const P = (r, y, u) => [cx + fx * r + tx * u, y, cz + fz * r + tz * u];
        const pts = profile(yb);
        const HWL = 1.8;
        const nrm = (a) => [Math.sin(a), Math.cos(a)];            // outward, in (r, y)
        const off = (pt, h, u) => { const [nr, ny] = nrm(pt[2]); return P(pt[0] + nr * h, pt[1] + ny * h, u); };
        let along0 = 0;
        for (let q = 0; q + 1 < pts.length; q++) {
          const A = pts[q], B = pts[q + 1];
          // What the car runs on is the plane of the rungs: solid, not drawn.
          const a0 = off(A, 0, -HWL), a1 = off(A, 0, HWL), b0 = off(B, 0, -HWL), b1 = off(B, 0, HWL);
          const kd = A[1] > FLOOR - SLOW ? KIND.OFFROAD : KIND.ROAD;
          col.addQuad(a0, b0, b1, a1, kd);
          col.addQuad(a0, a1, b1, b0, kd);
          // Two thin stiles, and the edge kept by a wall the stile's height.
          for (const sd of [-1, 1]) {
            const u0 = sd * HWL, u1 = sd * (HWL + 0.18);
            face(off(A, 0.25, u0), off(B, 0.25, u0), off(B, 0.25, u1), off(A, 0.25, u1), STEEL);
            face(off(A, -0.1, u1), off(B, -0.1, u1), off(B, 0.25, u1), off(A, 0.25, u1), STEEL_D);
            face(off(A, -0.1, u0), off(B, -0.1, u0), off(B, 0.25, u0), off(A, 0.25, u0), STEEL_D);
            col.addQuad(off(A, -0.5, u0), off(B, -0.5, u0), off(B, 1.6, u0), off(A, 1.6, u0), KIND.WALL);
            col.addQuad(off(A, -0.5, u0), off(A, 1.6, u0), off(B, 1.6, u0), off(B, -0.5, u0), KIND.WALL);
          }
          // Round rungs, a foot apart, and nothing between them.
          const len = Math.hypot(B[0] - A[0], B[1] - A[1]);
          for (let t = (0.9 - along0 % 0.9) % 0.9; t < len; t += 0.9) {
            const m = [lerp(A[0], B[0], t / len), lerp(A[1], B[1], t / len), A[2]];
            const m2 = [lerp(A[0], B[0], (t + 0.12) / len), lerp(A[1], B[1], (t + 0.12) / len), A[2]];
            face(off(m, 0.12, -HWL), off(m2, 0.12, -HWL), off(m2, 0.12, HWL), off(m, 0.12, HWL), STEEL);
            face(off(m, 0, -HWL), off(m, 0.12, -HWL), off(m, 0.12, HWL), off(m, 0, HWL), STEEL_D);
          }
          along0 += len;
        }
        // Small brackets into the wall.
        for (let q = 16; q < pts.length - 4; q += 3) {
          const A = pts[q];
          for (const sd of [-1, 1]) {
            const B0 = P(A[0], A[1], sd * HWL), B1 = P(rOut(A[1]) - 0.2, A[1], sd * HWL);
            face(B0, B1, [B1[0], B1[1] + 0.15, B1[2]], [B0[0], B0[1] + 0.15, B0[2]], STEEL_D);
          }
        }
        // The gallery is somewhere to land: its floor (open over the hatch),
        // its railing and the lantern are solid.
        for (let k = 0; k < SEG; k++) {
          const a0 = k / SEG * Math.PI * 2, a1 = (k + 1) / SEG * Math.PI * 2;
          const FR = inHatch((a0 + a1) / 2) ? HR : GR;
          col.addQuad(at(LR, a0, FLOOR), at(LR, a1, FLOOR), at(FR, a1, FLOOR), at(FR, a0, FLOOR), KIND.ROAD);
          col.addQuad(at(LR, a0, FLOOR), at(FR, a0, FLOOR), at(FR, a1, FLOOR), at(LR, a1, FLOOR), KIND.ROAD);
          {
            col.addQuad(at(GR - 0.2, a0, FLOOR - 0.3), at(GR - 0.2, a1, FLOOR - 0.3), at(GR - 0.2, a1, gallery + 3.5), at(GR - 0.2, a0, gallery + 3.5), KIND.WALL);
            col.addQuad(at(GR - 0.2, a0, FLOOR - 0.3), at(GR - 0.2, a0, gallery + 3.5), at(GR - 0.2, a1, gallery + 3.5), at(GR - 0.2, a1, FLOOR - 0.3), KIND.WALL);
          }
          col.addQuad(at(LR + 0.4, a0, FLOOR - 0.3), at(LR + 0.4, a1, FLOOR - 0.3), at(LR + 0.4, a1, L1), at(LR + 0.4, a0, L1), KIND.WALL);
          col.addQuad(at(LR + 0.4, a0, FLOOR - 0.3), at(LR + 0.4, a0, L1), at(LR + 0.4, a1, L1), at(LR + 0.4, a1, FLOOR - 0.3), KIND.WALL);
          col.add([cx, L1 + 0.5, cz], at(LR + 1.2, a0, L1 + 0.5), at(LR + 1.2, a1, L1 + 0.5), KIND.ROAD);
          col.add([cx, L1 + 0.5, cz], at(LR + 1.2, a1, L1 + 0.5), at(LR + 1.2, a0, L1 + 0.5), KIND.ROAD);
        }
        // The sign: on the gallery a quarter turn round from the ladder, so it
        // is the first thing in front of you once you land.
        {
          const sa = phi + 0.5;
          const rr = (LR + GR) / 2 + 1.5;
          const base0 = at(rr, sa, FLOOR);
          const fwdT = [-Math.sin(sa), 0, Math.cos(sa)], out = [Math.cos(sa), 0, Math.sin(sa)];
          // Facing back toward where you land: along the gallery, against the
          // way round from the ladder.
          const n = [-fwdT[0], 0, -fwdT[2]], right = [out[0], 0, out[2]];
          solid.box(base0[0], FLOOR + 1.1, base0[2], 0.2, 1.1, 0.2, 0x6b4b2e);
          const c = [base0[0], FLOOR + 3.1, base0[2]];
          signs.push({ art: '/static/img/art/ashore/zoo-sign.png', aspect: 2, c, r: right, u: [0, 1, 0], hw: 2.2, hh: 1.1, n });
          col.addQuad([base0[0] - 0.3, FLOOR, base0[2] - 0.3], [base0[0] + 0.3, FLOOR, base0[2] + 0.3], [base0[0] + 0.3, FLOOR + 4.3, base0[2] + 0.3], [base0[0] - 0.3, FLOOR + 4.3, base0[2] - 0.3], KIND.WALL);
          col.addQuad([base0[0] - 0.3, FLOOR, base0[2] - 0.3], [base0[0] - 0.3, FLOOR + 4.3, base0[2] - 0.3], [base0[0] + 0.3, FLOOR + 4.3, base0[2] + 0.3], [base0[0] + 0.3, FLOOR, base0[2] + 0.3], KIND.WALL);
        }
      }
    }

    // The outside of the tower is solid: a car that runs into it stops on the
    // stone. Open where a road goes through a doorway, and behind the ladder,
    // where a car climbing it rides closer to the stone than its own radius.
    {
      for (let r = 0; r < rows; r++) {
        const y0 = base + r * ROWH, y1 = Math.min(gallery, y0 + ROWH);
        for (let k = 0; k < SEG; k++) {
          if (isHole(r, k)) continue;
          const a0 = k / SEG * Math.PI * 2, a1 = (k + 1) / SEG * Math.PI * 2;
          if (ladderAt && ladderAt((a0 + a1) / 2, rOut(y0))) continue;
          const q = [at(rOut(y0), a0, y0), at(rOut(y0), a1, y0), at(rOut(y1), a1, y1), at(rOut(y1), a0, y1)];
          col.addQuad(q[0], q[1], q[2], q[3], KIND.WALL);
          col.addQuad(q[0], q[3], q[2], q[1], KIND.WALL);
        }
      }
    }

    // ------------------------------------------------------------ cottage
    // The keeper's cottage, on the point beside the tower, clear of the road.
    {
      let best = null;
      for (let k = 0; k < 24; k++) {
        const a = k / 24 * Math.PI * 2;
        const p = at(rOut(base) + 22, a, 0);
        if (nearAt(p[0], p[2]) < 18) continue;
        const h = hAt(p[0], p[2]);
        if (h < BASE - 3) continue;
        if (!best || nearAt(p[0], p[2]) > best.d) best = { p, a, d: nearAt(p[0], p[2]), h };
      }
      if (best) {
        const { p, a } = best, y = best.h;
        const f = [Math.cos(a), 0, Math.sin(a)], r = [-Math.sin(a), 0, Math.cos(a)];
        const P = (u, v, w) => [p[0] + r[0] * u + f[0] * w, y + v, p[2] + r[2] * u + f[2] * w];
        const L = 8, Wd = 5, Hh = 5.5, R = 3.6;
        const wall = (a1, b1, c1, d1) => face(a1, b1, c1, d1, WHITE);
        wall(P(-L, -2, -Wd), P(L, -2, -Wd), P(L, Hh, -Wd), P(-L, Hh, -Wd));
        wall(P(-L, -2, Wd), P(L, -2, Wd), P(L, Hh, Wd), P(-L, Hh, Wd));
        wall(P(-L, -2, -Wd), P(-L, -2, Wd), P(-L, Hh, Wd), P(-L, Hh, -Wd));
        wall(P(L, -2, -Wd), P(L, -2, Wd), P(L, Hh, Wd), P(L, Hh, -Wd));
        face(P(-L, Hh, -Wd), P(-L, Hh, Wd), P(-L, Hh + R, 0), P(-L, Hh + R, 0), WHITE);
        face(P(L, Hh, -Wd), P(L, Hh, Wd), P(L, Hh + R, 0), P(L, Hh + R, 0), WHITE);
        face(P(-L - 0.8, Hh - 0.4, -Wd - 1), P(L + 0.8, Hh - 0.4, -Wd - 1), P(L + 0.8, Hh + R, 0), P(-L - 0.8, Hh + R, 0), 0xb5502e);
        face(P(-L - 0.8, Hh - 0.4, Wd + 1), P(L + 0.8, Hh - 0.4, Wd + 1), P(L + 0.8, Hh + R, 0), P(-L - 0.8, Hh + R, 0), shade(0xb5502e, -0.06));
        const ch = P(L * 0.55, Hh + R * 0.5, 1.5);
        solid.box(ch[0], ch[1] + 1.5, ch[2], 0.8, 2.4, 0.8, STONE);
        for (const s of [-1, 1]) for (const u of [-L * 0.55, 0, L * 0.55]) {
          if (u === 0 && s === -1) {
            face(P(-1, -0.5, s * (Wd + 0.06)), P(1, -0.5, s * (Wd + 0.06)), P(1, 3.2, s * (Wd + 0.06)), P(-1, 3.2, s * (Wd + 0.06)), 0x3d5a6e);
            continue;
          }
          face(P(u - 1, 1.2, s * (Wd + 0.06)), P(u + 1, 1.2, s * (Wd + 0.06)), P(u + 1, 3.4, s * (Wd + 0.06)), P(u - 1, 3.4, s * (Wd + 0.06)), 0x2b333b);
        }
      }
    }

    // ------------------------------------------------------------ launch ramp
    // A stone pier out of the top door: the road on top, masonry walls down
    // to the rock and into the sea under it, the same stone as the plinth.
    // Where a vertical wall dropped from P meets the tower's flared side, so
    // the pier rests on the tower instead of hanging down through it.
    const onTower = (P) => { const d = distT(P); return d < rOut(base) ? ceil - (d - WIN - 0.9) / slope + 0.5 : -1e9; };
    const deck = [];
    for (let i = t1 + 1; i < dive0; i++) if (distT(line[i].p) > rOut(line[i].p[1]) - 0.5) deck.push(i);
    {
      for (let q = 0; q + 1 < deck.length; q++) {
        const e = line[deck[q]], f = line[deck[q + 1]];
        const re = flat(e.lat), rf = flat(f.lat);
        for (const sd of [-1, 1]) {
          const A = add(e.p, re, sd * (e.hw + 0.6)), B = add(f.p, rf, sd * (f.hw + 0.6));
          const gA = Math.min(hAt(A[0], A[2]), SEA - 2), gB = Math.min(hAt(B[0], B[2]), SEA - 2);
          const lo = (P, g) => [P[0], Math.max(g, BED, onTower(P)) - 0.5, P[2]];
          const band = (deck[q] >> 1) % 2 ? 0.03 : -0.02;
          face(add(A, [0, 1, 0], -0.9), add(B, [0, 1, 0], -0.9), lo(B, Math.min(gB, hAt(B[0], B[2]))), lo(A, Math.min(gA, hAt(A[0], A[2]))), shade(STONE, band));
          // A string course under the deck edge.
          face(add(A, [0, 1, 0], -0.9), add(B, [0, 1, 0], -0.9), add(add(B, rf, sd * 0.4), [0, 1, 0], -1.5), add(add(A, re, sd * 0.4), [0, 1, 0], -1.5), STONE_DARK);
        }
      }
      // The end of the pier, where the road stops.
      const e = line[deck[deck.length - 1]], re = flat(e.lat);
      const L = add(e.p, re, -(e.hw + 0.6)), R = add(e.p, re, e.hw + 0.6);
      const g = Math.max(BED, onTower(e.p), Math.min(hAt(e.p[0], e.p[2]), SEA - 2)) - 0.5;
      face(add(L, [0, 1, 0], -0.9), add(R, [0, 1, 0], -0.9), [R[0], g, R[2]], [L[0], g, L[2]], STONE_DARK);
    }

    // Arrows across the whole width of the ramp, so it reads as a ramp from
    // the top of the stair: cyan over the pad, yellow up the kicker.
    {
      for (let q = 0; q + 2 < deck.length; q += 2) {
        if (!line[deck[q]].bp || !line[deck[q + 2]].bp) continue;
        const e = line[deck[q]], f = line[deck[q + 2]];
        const re = flat(e.lat), rf = flat(f.lat);
        const c = 0x6af6ff;
        // Road-coloured deck over the engine's dark pad panel, so the ramp is
        // one surface with the arrows on it.
        for (let h = 0; h < 2; h++) {
          const g0 = line[deck[q + h]], g1 = line[deck[q + h + 1]];
          const r0 = flat(g0.lat), r1 = flat(g1.lat);
          const P = (g, r, u) => [g.p[0] + r[0] * u * g.hw, g.p[1] + 0.07, g.p[2] + r[2] * u * g.hw];
          bright.quad(P(g0, r0, -0.97), P(g1, r1, -0.97), P(g1, r1, 0.97), P(g0, r0, 0.97), 0x6a717c);
          bright.quad(P(g0, r0, -0.97), P(g0, r0, 0.97), P(g1, r1, 0.97), P(g1, r1, -0.97), 0x6a717c);
        }
        const lift = (p, k) => [p[0], p[1] + k, p[2]];
        const L0 = lift(add(e.p, re, -e.hw * 0.95), 0.09), R0 = lift(add(e.p, re, e.hw * 0.95), 0.09);
        const M = [lerp(e.p[0], f.p[0], 0.55), lerp(e.p[1], f.p[1], 0.55) + 0.09, lerp(e.p[2], f.p[2], 0.55)];
        const M2 = [lerp(e.p[0], f.p[0], 0.95), lerp(e.p[1], f.p[1], 0.95) + 0.09, lerp(e.p[2], f.p[2], 0.95)];
        const L1 = lift(add([lerp(e.p[0], f.p[0], 0.4), lerp(e.p[1], f.p[1], 0.4), lerp(e.p[2], f.p[2], 0.4)], re, -e.hw * 0.95), 0.09);
        const R1 = lift(add([lerp(e.p[0], f.p[0], 0.4), lerp(e.p[1], f.p[1], 0.4), lerp(e.p[2], f.p[2], 0.4)], re, e.hw * 0.95), 0.09);
        bright.quad(L0, L1, M2, M, c);
        bright.quad(L0, M, M2, L1, c);
        bright.quad(M, M2, R1, R0, c);
        bright.quad(M, R0, R1, M2, c);
      }
    }

    // Railings from the top doorway to the pad, so running wide out of the
    // door is a scrape on timber and not a fall back down beside the tower.
    {
      // Back along the top of the stair as far as there is a drop beside the
      // road: a side up against the column or the outer wall needs none.
      const r0 = t1 - 12;
      const r1 = dive0 - 1;
      const CR = RAD - HW;
      for (let i = r0; i < r1; i++) {
        const e = line[i], f = line[i + 1];
        const re = flat(e.lat), rf = flat(f.lat);
        for (const sd of [-1, 1]) {
          const A = add(e.p, re, sd * (e.hw + 0.5)), B = add(f.p, rf, sd * (f.hw + 0.5));
          const walled = (P) => distT(P) < CR + 1.6 || (distT(P) > WIN - 0.4 && distT(P) < rOut(P[1]) + 0.2);
          // The outer (window) side starts where it always did, at the top of
          // the stair; only the inner side runs back down it.
          if (distT(A) > distT(e.p) ? i <= t1 : walled(A) && walled(B)) continue;
          face(add(A, [0, 1, 0], 1.0), add(B, [0, 1, 0], 1.0), add(B, [0, 1, 0], 1.25), add(A, [0, 1, 0], 1.25), WOOD);
          face(add(A, [0, 1, 0], 0.45), add(B, [0, 1, 0], 0.45), add(B, [0, 1, 0], 0.6), add(A, [0, 1, 0], 0.6), WOOD);
          if ((i - r0) % 2 === 0) solid.box(A[0], A[1] + 0.6, A[2], 0.16, 0.7, 0.16, WOOD_DARK);
          col.addQuad(add(A, [0, 1, 0], -0.5), add(B, [0, 1, 0], -0.5), add(B, [0, 1, 0], 1.3), add(A, [0, 1, 0], 1.3), KIND.WALL);
          col.addQuad(add(A, [0, 1, 0], -0.5), add(A, [0, 1, 0], 1.3), add(B, [0, 1, 0], 1.3), add(B, [0, 1, 0], -0.5), KIND.WALL);
        }
      }
    }

    // ------------------------------------------------------------ out at sea
    // Life on the water all over the map: sailing boats, buoys and rocky
    // islets. Found by the height field, so always on water.
    {
      const spots = (want, dMin, dMax, depth, gap = 60) => {
        const got = [];
        for (let t = 0; t < 8000 && got.length < want; t++) {
          const x = gx0 + rnd() * (NX - 1) * CELL, z = gz0 + rnd() * (NZ - 1) * CELL;
          const d = nearAt(x, z);
          if (d < dMin || d > dMax || hAt(x, z) > SEA - depth) continue;
          if (got.some(g => Math.hypot(g[0] - x, g[1] - z) < gap)) continue;
          got.push([x, z]);
        }
        return got;
      };
      const HULLS = [0xf3f0e9, 0x23395d, 0xb8342b, 0x2e6b5a];
      // Spread over the whole sea, not bunched by the coast.
      for (const [x, z] of spots(18, 50, Infinity, 5, 170)) {
        const a = rnd() * Math.PI * 2, f = [Math.cos(a), 0, Math.sin(a)], r = [-f[2], 0, f[0]];
        const L = 5 + rnd() * 4, B = L * 0.32, y = SEA;
        const P = (s1, u, v) => [x + f[0] * s1 + r[0] * u, y + v, z + f[2] * s1 + r[2] * u];
        const hc = HULLS[Math.floor(rnd() * HULLS.length)];
        // Hull: pointed bow, square stern, a deck on top.
        face(P(-L, -B, 0.9), P(L * 0.55, -B, 0.9), P(L * 0.45, -B * 0.8, -0.7), P(-L, -B * 0.85, -0.7), hc);
        face(P(-L, B, 0.9), P(L * 0.55, B, 0.9), P(L * 0.45, B * 0.8, -0.7), P(-L, B * 0.85, -0.7), hc);
        face(P(L * 0.55, -B, 0.9), P(L, 0, 1.1), P(L * 0.9, 0, -0.7), P(L * 0.45, -B * 0.8, -0.7), shade(hc, -0.06));
        face(P(L * 0.55, B, 0.9), P(L, 0, 1.1), P(L * 0.9, 0, -0.7), P(L * 0.45, B * 0.8, -0.7), shade(hc, -0.06));
        face(P(-L, -B, 0.9), P(-L, B, 0.9), P(-L, B * 0.85, -0.7), P(-L, -B * 0.85, -0.7), shade(hc, -0.1));
        face(P(-L, -B, 0.9), P(L * 0.55, -B, 0.9), P(L * 0.55, B, 0.9), P(-L, B, 0.9), 0xc9a978);
        face(P(L * 0.55, -B, 0.9), P(L, 0, 1.1), P(L * 0.55, B, 0.9), P(L * 0.55, B, 0.9), 0xc9a978);
        // Mast, and a mainsail and jib.
        const mh = L * 1.7;
        solid.box(...P(0.1 * L, 0, 0.9 + mh / 2), 0.12, mh / 2, 0.12, 0xdedad2);
        face(P(0.1 * L, 0.05, 1.8), P(0.1 * L, 0.05, 0.9 + mh), P(-L * 0.75, 0.05, 1.8), P(-L * 0.75, 0.05, 1.8), 0xfbfaf6);
        face(P(0.1 * L + 0.2, 0, 1.4), P(0.1 * L + 0.2, 0, 0.9 + mh * 0.85), P(L * 0.95, 0, 1.3), P(L * 0.95, 0, 1.3), 0xf0ede4);
      }
      for (const [x, z] of spots(18, 30, Infinity, 3, 130)) {
        const c = rnd() < 0.5 ? 0xd23f36 : 0x2f8a4a;
        solid.box(x, SEA + 0.5, z, 0.7, 0.9, 0.7, c);
        solid.box(x, SEA + 1.8, z, 0.25, 0.5, 0.25, shade(c, -0.1));
        solid.box(x, SEA + 2.4, z, 0.4, 0.12, 0.4, 0x30343a);
      }
      // Sea stacks: tall rock pillars standing up out of the water, the same
      // build as the slalom's, all over the sea. Solid where a car could reach.
      for (const [x, z] of spots(26, 35, Infinity, 6, 110)) {
        const g = hAt(x, z), top = SEA + 12 + rnd() * 18;
        let w = 4.5 + rnd() * 3;
        const reach = nearAt(x, z) < 60;
        const tone = (rnd() - 0.5) * 0.1;
        for (let y = g - 1; y < top; y += 3.4) {
          rockMesh(x + (rnd() - 0.5) * 1.2, y, z + (rnd() - 0.5) * 1.2, w, 3.6, w * (0.8 + rnd() * 0.3), shade(CLIFF, -0.12 + tone + (rnd() - 0.5) * 0.08), reach && y < SEA);
          w *= 0.9 + rnd() * 0.06;
        }
        if (rnd() < 0.35) bush(x, top + 1.2, z, 1.6 + rnd());
      }
      for (const [x, z] of spots(11, 120, Infinity, 8, 230)) {
        const n0 = 4 + Math.floor(rnd() * 5), R = 8 + rnd() * 10;
        for (let m = 0; m < n0; m++) {
          const a = rnd() * Math.PI * 2, d = rnd() * R * 0.6, w = R * (0.3 + rnd() * 0.35);
          rockMesh(x + Math.cos(a) * d, SEA - 6, z + Math.sin(a) * d, w, 6 + rnd() * R * 0.6, w * (0.7 + rnd() * 0.5), shade(CLIFF, (rnd() - 0.5) * 0.15), false);
        }
        if (rnd() < 0.7) pine(x, SEA + 3 + rnd() * 2, z);
        // A ring of surf round the base.
        for (let k = 0; k < 16; k++) {
          const a0 = k / 16 * Math.PI * 2, a1 = (k + 1) / 16 * Math.PI * 2;
          face([x + Math.cos(a0) * R, SEA + 0.12, z + Math.sin(a0) * R], [x + Math.cos(a1) * R, SEA + 0.12, z + Math.sin(a1) * R],
               [x + Math.cos(a1) * R * 1.12, SEA + 0.12, z + Math.sin(a1) * R * 1.12], [x + Math.cos(a0) * R * 1.12, SEA + 0.12, z + Math.sin(a0) * R * 1.12], 0xf2f8f8);
        }
      }
    }

    // ------------------------------------------------------------ the seabed
    const tooClose = (x, z, pad) => {
      for (let i = 0; i < n; i += 2) {
        const e = line[i];
        if (e.air) continue;
        if (Math.hypot(e.p[0] - x, e.p[2] - z) < e.hw + pad) return true;
      }
      return false;
    };
    // Kelp: tall blades in clumps, the forest thickest beside the road.
    const kelp = (x, z) => {
      const y0 = hAt(x, z);
      const strands = 3 + Math.floor(rnd() * 4);
      for (let k = 0; k < strands; k++) {
        const hgt = Math.min(SEA - 1 - y0, 7 + rnd() * 9);
        if (hgt < 3) return;
        const bx = x + (rnd() - 0.5) * 3, bz = z + (rnd() - 0.5) * 3;
        const a = rnd() * Math.PI * 2, sway = 0.8 + rnd() * 1.5;
        let px = bx, pz = bz, py = y0;
        const segs = 6;
        for (let j = 1; j <= segs; j++) {
          const u = j / segs;
          const nx = bx + Math.cos(a) * sway * Math.sin(u * 2.6), nz = bz + Math.sin(a) * sway * Math.sin(u * 2.6);
          const ny = y0 + hgt * u;
          const w = 0.55 * (1 - u * 0.5);
          const c = j % 2 ? KELP : KELP2;
          face([px - w, py, pz], [px + w, py, pz], [nx + w, ny, nz], [nx - w, ny, nz], c);
          face([px, py, pz - w], [px, py, pz + w], [nx, ny, nz + w], [nx, ny, nz - w], shade(c, -0.05));
          px = nx; pz = nz; py = ny;
        }
      }
    };
    for (let s = 0; s < under.length; s += 2) {
      const e = line[under[s]], r = flat(e.lat);
      if (e.skin) continue;
      for (let k = 0; k < 3; k++) {
        const side = rnd() < 0.5 ? -1 : 1;
        const off = e.hw + 4 + Math.pow(rnd(), 1.4) * 50;
        const along = (rnd() - 0.5) * 7;
        const x = e.p[0] + r[0] * side * off + r[2] * along, z = e.p[2] + r[2] * side * off - r[0] * along;
        if (tooClose(x, z, 3.5)) continue;
        if (bankAt(x, z)) continue;
        const pick = rnd();
        if (pick < 0.55) kelp(x, z);
        else if (pick < 0.85) rockMesh(x, hAt(x, z) - 0.4, z, 1.2 + rnd() * 2, 1 + rnd() * 1.5, 1 + rnd() * 1.5, ROCK, true);
        else coral(x, z);
      }
    }
    function coral(x, z) {
      // Rounded heads and flat fans, not blocks.
      const y0 = hAt(x, z), c = CORAL[Math.floor(rnd() * CORAL.length)];
      const lumps = 2 + Math.floor(rnd() * 3);
      for (let k = 0; k < lumps; k++) {
        const a = rnd() * Math.PI * 2, d = rnd() * 1.8;
        const w = 0.6 + rnd() * 0.8;
        rockMesh(x + Math.cos(a) * d, y0 - 0.2, z + Math.sin(a) * d, w, w * (0.7 + rnd() * 0.6), w, shade(c, (rnd() - 0.5) * 0.12), true);
      }
      if (rnd() < 0.6) {
        const a = rnd() * Math.PI, h = 1.6 + rnd() * 1.8, w = 1.2 + rnd();
        const ux = Math.cos(a), uz = Math.sin(a);
        face([x - ux * 0.2, y0, z - uz * 0.2], [x + ux * 0.2, y0, z + uz * 0.2],
             [x + ux * w, y0 + h, z + uz * w], [x - ux * w, y0 + h, z - uz * w], shade(CORAL[2 + Math.floor(rnd() * 2)], 0.05));
      }
    }
    // Fish: small schools hanging in the water.
    for (let k = 0; k < 14; k++) {
      const e = line[under[Math.floor(rnd() * under.length)]];
      const a = rnd() * Math.PI * 2, d = 12 + rnd() * 30;
      const fx = e.p[0] + Math.cos(a) * d, fz = e.p[2] + Math.sin(a) * d;
      const fy = Math.min(SEA - 3, e.p[1] + 5 + rnd() * 6);
      const c = rnd() < 0.5 ? 0xd8e4ea : 0xf2c84a, dir = rnd() * Math.PI * 2;
      for (let m = 0; m < 14; m++) {
        const x = fx + (rnd() - 0.5) * 7, y = fy + (rnd() - 0.5) * 3, z = fz + (rnd() - 0.5) * 7;
        const ux = Math.cos(dir) * 0.45, uz = Math.sin(dir) * 0.45;
        face([x - ux, y, z - uz], [x + ux, y + 0.18, z + uz], [x + ux, y - 0.18, z + uz], [x - ux, y, z - uz], c);
        face([x - ux, y, z - uz], [x - ux * 1.6, y + 0.2, z - uz * 1.6], [x - ux * 1.6, y - 0.2, z - uz * 1.6], [x - ux, y, z - uz], shade(c, -0.1));
      }
    }

    // The slalom's rock stacks: tall, collided, on the inside of each bend,
    // rising out of the water so you see them from the cliff.
    {
      let lastStack = -99;
      for (const i of under) {
        if (i < dive1 + 20 || i - lastStack < 9) continue;
        const e = line[i], f = line[Math.min(n - 1, i + 2)];
        const r = flat(e.lat);
        const turn = (f.p[0] - e.p[0]) * r[0] + (f.p[2] - e.p[2]) * r[2];
        const ahead = Math.hypot(f.p[0] - e.p[0], f.p[2] - e.p[2]) || 1;
        if (Math.abs(turn / ahead) < 0.04 || e.skin) continue;
        if (i > dive1 + 70) break;
        const side = turn > 0 ? 1 : -1;
        const p = add(e.p, r, side * (e.hw + 7));
        const g = hAt(p[0], p[2]);
        let w = 5 + rnd() * 2;
        for (let y = g - 1; y < SEA + 14 + rnd() * 8; y += 3.4) {
          rockMesh(p[0] + (rnd() - 0.5), y, p[2] + (rnd() - 0.5), w, 3.6, w * (0.8 + rnd() * 0.3), shade(CLIFF, -0.12 + (rnd() - 0.5) * 0.08), y < e.p[1] + 8);
          w *= 0.93;
        }
        lastStack = i;
      }
    }

    // ------------------------------------------------------------ the wreck
    // A merchant ship on the bottom with the road through her: in at the
    // broken bow, along the hold, out where the stern has gone.
    {
      // The narrow skinned run on the seabed: the road there is her deck.
      const best = under.filter(i => line[i].skin && line[i].hw < 12);
      if (best && best.length > 12) {
        const a = best[0], b = best[best.length - 1];
        const A = line[a].p, Bp = line[b].p, r = flat(line[a].lat);
        const f = flat([Bp[0] - A[0], 0, Bp[2] - A[2]]);
        const len = Math.hypot(Bp[0] - A[0], Bp[2] - A[2]);
        const y = A[1];
        // How far the road weaves off her centreline, so the beam holds it.
        const along = (p) => (p[0] - A[0]) * f[0] + (p[2] - A[2]) * f[2];
        const side = (p) => (p[0] - A[0]) * r[0] + (p[2] - A[2]) * r[2];
        const hw0 = line[a].hw;
        let wob = 0;
        for (const i of best) wob = Math.max(wob, Math.abs(side(line[i].p)));
        const HB = wob + hw0 + 2.5, HH = 10;
        const P = (s, u, v) => [A[0] + f[0] * s + r[0] * u, y + v, A[2] + f[2] * s + r[2] * u];
        const ST = Math.round(len / 3.5);
        // Her deck across the full beam, straight down her length; the road
        // weaves over it, and all of it is floor.
        const W = HB * 0.9;
        for (let q = 0; q < ST; q++) {
          const s0 = q / ST * len, s1 = (q + 1) / ST * len;
          const c = shade(WOOD, ((q % 3) - 1) * 0.05 - 0.05);
          face(P(s0, -W, 0.02), P(s1, -W, 0.02), P(s1, W, 0.02), P(s0, W, 0.02), c);
          if (q % 2 === 0) face(P(s0, -W, 0.04), P(s0 + 0.3, -W, 0.04), P(s0 + 0.3, W, 0.04), P(s0, W, 0.04), WOOD_DARK);
          col.addQuad(P(s0, -W, 0), P(s0, W, 0), P(s1, W, 0), P(s1, -W, 0), KIND.ROAD);
          col.addQuad(P(s0, -W, 0), P(s1, -W, 0), P(s1, W, 0), P(s0, W, 0), KIND.ROAD);
        }
        // Where the road is at each point down her length.
        const pts = best.map(i => [along(line[i].p), side(line[i].p)]).sort((p1, p2) => p1[0] - p2[0]);
        const lane = (s0) => {
          for (let k = 0; k + 1 < pts.length; k++) {
            const [s1, u1] = pts[k], [s2, u2] = pts[k + 1];
            if (s0 >= s1 && s0 <= s2) return lerp(u1, u2, (s0 - s1) / Math.max(1e-6, s2 - s1));
          }
          return s0 < pts[0][0] ? pts[0][1] : pts[pts.length - 1][1];
        };
        const crate = (sAlong, u, sz, h) => {
          const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a1, b1]) => P(sAlong + a1 * sz, u + b1 * sz, 0));
          const tops = corners.map(cc => [cc[0], cc[1] + h, cc[2]]);
          const tone = (rnd() - 0.5) * 0.12;
          face(tops[0], tops[1], tops[2], tops[3], shade(0x9a7448, tone - 0.05));
          for (let m = 0; m < 4; m++) {
            const m2 = (m + 1) % 4;
            face(corners[m], corners[m2], tops[m2], tops[m], shade(0x9a7448, tone + (m % 2 ? 0 : -0.1)));
            col.addQuad(corners[m], corners[m2], tops[m2], tops[m], KIND.WALL);
            col.addQuad(corners[m], tops[m], tops[m2], corners[m2], KIND.WALL);
            face(add(corners[m], [0, 1, 0], h * 0.3), add(corners[m2], [0, 1, 0], h * 0.3), add(corners[m2], [0, 1, 0], h * 0.38), add(corners[m], [0, 1, 0], h * 0.38), WOOD_DARK);
          }
        };
        // Cargo spilled across the whole hold except the lane the road takes,
        // so straight down the middle is crates and the way through weaves.
        for (let s0 = len * 0.1; s0 < len * 0.9; s0 += 3.1) {
          const Ls = [-1.9, -0.95, 0, 0.95, 1.9].map(d => lane(s0 + d));
          for (let u = -W + 1.4; u < W - 1.2; u += 3.0) {
            if (Ls.some(L => Math.abs(u - L) < hw0 + 3.6)) continue;
            const sz = 1.25 + rnd() * 0.3;
            crate(s0 + (rnd() - 0.5) * 0.5, u + (rnd() - 0.5) * 0.4, sz, 2 * sz + (rnd() < 0.3 ? 2.2 : 0));
          }
        }
        // Ribs and planking. The hull is U-shaped round the road.
        const prof = [[-1, 11.5], [-1.08, 7], [-1.02, 2.5], [-0.85, -1.5], [-0.5, -3.2]];
        const hullPt = (s, k, side) => P(s, side * HB * prof[k][0], prof[k][1]);
        for (let q = 0; q < ST; q++) {
          const s0 = q / ST * len, s1 = (q + 1) / ST * len;
          for (const side of [-1, 1]) {
            for (let k = 0; k + 1 < prof.length; k++) {
              const broken = (side > 0 && k === 0 && (q % 5 === 2 || q % 7 === 3)) || (side < 0 && k === 1 && q % 6 === 4);
              if (broken) continue;
              const c = shade(k < 2 ? WOOD_WET : WOOD_DARK, ((q + k) % 3 - 1) * 0.04);
              face(hullPt(s0, k, side), hullPt(s1, k, side), hullPt(s1, k + 1, side), hullPt(s0, k + 1, side), c);
            }
            // Algae along the waterline she used to have.
            face(hullPt(s0, 1, side), hullPt(s1, 1, side), add(hullPt(s1, 1, side), [0, 1, 0], 0.6), add(hullPt(s0, 1, side), [0, 1, 0], 0.6), 0x55703c);
            if (q % 2 === 0) {
              const rib = [hullPt(s0, 0, side), hullPt(s0, 1, side), hullPt(s0, 2, side), hullPt(s0, 3, side)];
              for (let k = 0; k < 3; k++) face(add(rib[k], r, -side * 0.5), add(rib[k + 1], r, -side * 0.5), rib[k + 1], rib[k], WOOD_WET);
            }
            // Solid along the hold but not at the mouths, so the way in and
            // the way out never catch a car on the line.
            if (q >= 3 && q < ST - 3) {
              col.addQuad(P(s0, side * (HB - 0.3), -1), P(s1, side * (HB - 0.3), -1), P(s1, side * (HB - 0.3), 10), P(s0, side * (HB - 0.3), 10), KIND.WALL);
              col.addQuad(P(s0, side * (HB - 0.3), -1), P(s0, side * (HB - 0.3), 10), P(s1, side * (HB - 0.3), 10), P(s1, side * (HB - 0.3), -1), KIND.WALL);
            }
          }
          // The deck overhead, holed so light comes down into the hold.
          if (q % 4 !== 1 && q % 9 !== 6) {
            const c = shade(WOOD, -0.12 + (q % 2) * 0.04);
            face(P(s0, -HB, HH + 1.5), P(s1, -HB, HH + 1.5), P(s1, HB, HH + 1.5), P(s0, HB, HH + 1.5), c);
          } else {
            for (const u of [-0.6, 0.2]) face(P(s0, u * HB, HH + 1.5), P(s1, (u + 0.3) * HB, HH + 1.5), P(s1, (u + 0.45) * HB, HH + 1.5), P(s0, (u + 0.15) * HB, HH + 1.5), WOOD_DARK);
          }
        }
        // Bow and stern opened clean: a heavy frame round each mouth.
        for (const s0 of [0, len]) {
          for (const side of [-1, 1]) {
            for (let k = 0; k + 1 < prof.length; k++) {
              const A = hullPt(s0, k, side), B = hullPt(s0, k + 1, side);
              face(A, B, add(B, r, -side * 1.2), add(A, r, -side * 1.2), WOOD_DARK);
              face(add(A, f, 0.6), add(B, f, 0.6), add(add(B, f, 0.6), r, -side * 1.2), add(add(A, f, 0.6), r, -side * 1.2), WOOD_DARK);
            }
          }
          face(P(s0, -HB, HH + 1.5), P(s0, HB, HH + 1.5), P(s0, HB, HH + 0.3), P(s0, -HB, HH + 0.3), WOOD_DARK);
        }
        // Masts: one standing at a lean up through the water, one fallen.
        const m = P(len * 0.35, HB + 3, HH + 1.5);
        for (let k = 0; k < 9; k++) solid.box(m[0] + k * 0.25 * r[0], m[1] + k * 2.2, m[2] + k * 0.25 * r[2], 0.45, 1.1, 0.45, WOOD_WET);
        const fm0 = P(len * 0.7, HB, HH), fm1 = P(len * 0.7 + 6, HB + 22, -1);
        for (let k = 0; k < 10; k++) {
          const u = (k + 0.5) / 10;
          solid.box(lerp(fm0[0], fm1[0], u), lerp(fm0[1], fm1[1], u), lerp(fm0[2], fm1[2], u), 0.45, 0.45, 0.45, WOOD_WET);
        }
      }
    }

    // ------------------------------------------------------------ hairpins
    // Where the climb doubles back on itself, a rock face either side of the
    // road so the bank between two legs is a wall, not a shortcut.
    {
      const pins = [];
      for (let i = dive1 + 1; i < n; i++) {
        const e = line[i];
        if (e.p[1] < SEA + 2) continue;
        let close = false;
        for (let j = dive1 + 1; j < n && !close; j += 2) {
          if (Math.abs(j - i) < 25) continue;
          if (Math.hypot(line[j].p[0] - e.p[0], line[j].p[2] - e.p[2]) < 45) close = true;
        }
        if (close) pins.push(i);
      }
      // A dry-stone wall each side: a solid block, so it reads as a wall
      // from the road and from the field behind it.
      for (let q = 0; q + 1 < pins.length; q++) {
        if (pins[q + 1] !== pins[q] + 1) continue;
        const e = line[pins[q]], f = line[pins[q + 1]];
        const re = flat(e.lat), rf = flat(f.lat);
        for (const sd of [-1, 1]) {
          const P = (g, r, u, h) => { const Q = add(g.p, r, sd * (g.hw + u)); return [Q[0], g.p[1] + h, Q[2]]; };
          const c = shade(STONE, ((pins[q] >> 1) % 3 - 1) * 0.03);
          const i0 = P(e, re, 0.6, -0.8), i1 = P(f, rf, 0.6, -0.8), o0 = P(e, re, 1.6, -2.5), o1 = P(f, rf, 1.6, -2.5);
          const it0 = P(e, re, 0.6, 1.3), it1 = P(f, rf, 0.6, 1.3), ot0 = P(e, re, 1.6, 1.3), ot1 = P(f, rf, 1.6, 1.3);
          face(i0, i1, it1, it0, c);
          face(o0, o1, ot1, ot0, shade(c, -0.05));
          face(it0, it1, ot1, ot0, shade(STONE, 0.06));
          const ci0 = P(e, re, 0.6, -0.8), ci1 = P(f, rf, 0.6, -0.8), cu0 = P(e, re, 0.6, 3.5), cu1 = P(f, rf, 0.6, 3.5);
          col.addQuad(ci0, ci1, cu1, cu0, KIND.WALL);
          col.addQuad(ci0, cu0, cu1, ci1, KIND.WALL);
        }
      }
    }

    // ------------------------------------------------------------ the reef
    // The S after the wreck runs down a canyon: quarter-pipe banks either side
    // to ride up, two rock arches over it from rim to rim, coral and kelp
    // along the rims.
    if (reef.length > 8) {
      for (const t of [0.3, 0.72]) {
        const e = line[reef[Math.floor(reef.length * t)]], r = flat(e.lat);
        // Standing on the rims, clear of the banks, and high enough that a car
        // thrown up a bank passes under.
        const top = e.p[1] + 17;
        for (const side of [-1, 1]) {
          const p = add(e.p, r, side * (e.hw + 15.5));
          for (let y = e.p[1] + 9; y < top; y += 2.6) rockMesh(p[0] + (rnd() - 0.5) * 0.6, y, p[2] + (rnd() - 0.5) * 0.6, 4.2, 2.8, 4.2, shade(CLIFF, -0.15 + (rnd() - 0.5) * 0.08), true);
        }
        for (let u = -1; u <= 1.001; u += 0.125) {
          const p = add(e.p, r, u * (e.hw + 15.5));
          rockMesh(p[0], top + Math.cos(u * 1.4) * 1.5 - 0.6, p[2], 4.6, 3.0, 4.4, shade(CLIFF, -0.1 + (rnd() - 0.5) * 0.1), true);
        }
      }
      // Banks: a quarter-pipe each side, flush with the road at the foot and
      // curling up toward the top, solid ground all the way - run wide and it
      // throws you up, and under water you hang there.
      const PROF = [[0, 0], [1.5, 0.15], [4, 1.1], [7, 3.2], [10, 6.2], [13, 10], [20, 10.4]];
      const bankPt = (e, r, sd, k) => { const Q = add(e.p, r, sd * (e.hw + PROF[k][0])); return [Q[0], e.p[1] + PROF[k][1], Q[2]]; };
      for (let q = 0; q + 1 < reef.length; q++) {
        if (reef[q + 1] !== reef[q] + 1) continue;
        const e = line[reef[q]], f = line[reef[q + 1]];
        const re = flat(e.lat), rf = flat(f.lat);
        for (const sd of [-1, 1]) {
          for (let k = 0; k + 1 < PROF.length; k++) {
            const A1 = bankPt(e, re, sd, k), B1 = bankPt(f, rf, sd, k), B2 = bankPt(f, rf, sd, k + 1), A2 = bankPt(e, re, sd, k + 1);
            const t = k / (PROF.length - 2);
            const c = shade(mix(BED_SAND, CLIFF, Math.min(1, t * 1.4)), (fbm(reef[q] * 0.3, k + sd * 3) - 0.5) * 0.12);
            face(A1, B1, B2, A2, c);
            col.addQuad(A1, B1, B2, A2, KIND.ROAD);
            col.addQuad(A1, A2, B2, B1, KIND.ROAD);
          }
        }
      }
      // Close the ends of each bank down to the seabed.
      for (const [qi, dir] of [[0, -1], [reef.length - 1, 1]]) {
        const e = line[reef[qi]], re = flat(e.lat);
        for (const sd of [-1, 1]) {
          for (let k = 0; k + 1 < PROF.length; k++) {
            const A1 = bankPt(e, re, sd, k), A2 = bankPt(e, re, sd, k + 1);
            face(A1, A2, [A2[0], e.p[1] - 1.5, A2[2]], [A1[0], e.p[1] - 1.5, A1[2]], shade(CLIFF, -0.12));
          }
        }
      }
      for (let q = 0; q < reef.length; q += 2) {
        const e = line[reef[q]], re = flat(e.lat);
        for (const side of [-1, 1]) {
          const p = add(e.p, re, side * (e.hw + 23 + rnd() * 8));
          if (rnd() < 0.6) coral(p[0], p[2]); else kelp(p[0], p[2]);
        }
      }
    }
  }
})();
