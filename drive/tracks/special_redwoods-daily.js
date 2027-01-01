(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY['redwoods-daily'] = { props: props };

  const BARK = [0x8a4a2c, 0x7a3f26, 0x9a5734, 0x6a3522], DUFF = [0x8a5f3a, 0x7c5433, 0x966a42];
  const MOSS = [0x5f7d38, 0x4e6e34, 0x6f8c42], LEAF = [0x3f6a3c, 0x335a36, 0x4c7a42, 0x2c4f33];
  const HEART = 0xdfa565, CHAR = [0x4a3326, 0x3d2a20, 0x5a3e2c];
  // The logs: how thick, and how much of the circle under the line is the line's.
  const TOP = 9.5, BORE = 9.5, SHELL = 12.8, UP = 5.6;

  function props(ctx) {
    const { solid, bright, col, KIND, shade } = ctx, line = ctx.track.line, pal = ctx.track.pal;
    const G = ctx.track.gates[0], off = G.si - line.slice(0, 40).reduce((b, e, i, q) =>
      (Math.hypot(e.p[0] - G.p[0], e.p[2] - G.p[2]) < Math.hypot(q[b].p[0] - G.p[0], q[b].p[2] - G.p[2]) ? i : b), 0);
    const logs = pal.slab.map((q) => [q[0] - off, q[1] - off]);
    const of = line.map((_, i) => logs.findIndex((q) => i >= q[0] && i <= q[1]));
    const LOW = Math.min(...line.map((e) => e.p[1]));
    let rows = null;
    const F = globalThis.DRIVE_FREE(ctx, {
      shape, side, banner: 11, floor: LOW - 24,
      // Out over the creek a log has no say in the ground.
      skip: (i) => of[i] === 0 && Math.min(i - logs[0][0], logs[0][1] - i) > 2,
      slab: (i) => of[i] + 1,
    });
    const { L, n, smooth, noise, hash, clamp } = F;
    const quad2 = F.quad2, pick = (a, v) => a[Math.min(a.length - 1, Math.floor(v * a.length))];

    // ---- the forest floor -----------------------------------------------------
    function side(s, u, e, along) {
      const a = Math.abs(u), k = e.slab - 1, out = 15 * smooth(33, 52, a);
      if (e.e.air || k === 2 || k === 3) {       // what the snapped one fell across
        const m = e.e.air ? 99 : k === 2 ? e.s - L[logs[2][0]] : L[logs[3][1]] - e.s;
        return -1.3 - 20 * smooth(3, 18, m) * (1 - smooth(18, 42, a)) + out;
      }
      if (k === 0) return -1.3 + out;
      if (k === 1) {                             // half buried in its own litter
        const m = Math.min(e.s - L[logs[1][0]], L[logs[1][1]] - e.s);
        return -1.4 - 3 * smooth(0, 14, m) + (6 + 3 * smooth(0, 14, m)) * smooth(9, 18, a) + out;
      }
      if (!e.lie) {
        if (!rows) rows = pal.lie.map((r) => [L[Math.max(0, r[0] - off)], ...(r.length > 5 ? r.slice(1) : [12, 7, 9, 12, 7, 9])]);
        let i = 0;
        while (i < rows.length - 2 && rows[i + 1][0] < s) i++;
        const t = smooth(rows[i][0], rows[i + 1][0], s);
        e.lie = rows[i].map((v, j) => v * (1 - t) + rows[i + 1][j] * t);
      }
      const j = u < 0 ? 1 : 4, q = e.lie, past = Math.max(s + along - L[n - 1], -s - along);
      const brook = q[2] + q[5] > 48 ? 2.3 * smooth(4.6, 1.6, Math.abs(u - 12.2)) * smooth(48, 58, q[2] + q[5]) : 0;
      return -brook + q[j + 1] * smooth(q[j], q[j] + q[j + 2], a) + out + 12 * smooth(16, 32, past);
    }
    function shape(s, u, x, z) {
      return (noise(x / 15, z / 15) - 0.5) * (0.7 + 2.6 * smooth(6, 18, Math.abs(u)));
    }
    const hump = line.map((e, i) => i > 3 && i < n - 4 && !e.air && of[i] < 0 && e.p[1] - (line[i - 3].p[1] + line[i + 3].p[1]) / 2 > 0.5 && i > logs[3][1]);
    const wet = (q) => LOW + 3.5;
    const ground = (m, up, q) => {
      const j = (hash(Math.round(m[0] * 3), Math.round(m[2] * 3)) - 0.5) * 0.08;
      const i = q ? Math.min(n - 1, F.idx(q.s)) : 0, a = q ? Math.abs(q.u) : 30;
      if (q && hump[i] && a < 11) return shade(BARK[1], j);
      if (up < 0.72) return shade(pick([0x6b4a30, 0x5c4630, 0x76563a], noise(m[0] / 5, m[2] / 5)), j);
      if (m[1] < wet() && a > 6.5) return shade(pick([0x77776a, 0x8a8878, 0x666a5e], hash(Math.round(m[0]), Math.round(m[2]))), j);
      if (a < 5 + 2 * noise(m[0] / 6, m[2] / 6)) return shade(0xa67d52, j * 0.7);          // worn to dust
      return shade(noise(m[0] / 10, m[2] / 10) > 0.5 ? pick(MOSS, noise(m[0] / 7 + 9, m[2] / 7)) : pick(DUFF, noise(m[0] / 7, m[2] / 7)), j);
    };
    F.sheet(3, 43, 0, 0, true, ground);

    // Nearest the lap comes to a point, logs and all.
    const near = (x, z) => {
      let d = 1e9, k = 0;
      for (let i = 0; i < n; i += 2) {
        const p = line[i].p, v = (p[0] - x) * (p[0] - x) + (p[2] - z) * (p[2] - z);
        if (v < d) { d = v; k = i; }
      }
      return [Math.sqrt(d), k];
    };
    // And beyond: the same floor, coarser, and only to look at.
    const C = 15, far = new Map();
    const fy = (x, z) => {
      const q = near(x, z), w = q[0] < 62 ? F.where(x, z, 62) : null;
      const a = w && w.y === w.y ? F.height(x, z, 0, w) : NaN;
      const b = Math.max(line[q[1]].p[1], LOW + 16) + 17 + (noise(x / 50, z / 50) - 0.5) * 22 * smooth(50, 110, q[0]);
      const t = smooth(40, 62, q[0]);
      return [a === a ? a * (1 - t) + b * t - 3.4 * (1 - smooth(36, 50, q[0])) : b, q[0]];
    };
    const at = (i, j) => { const k = i + ',' + j; if (!far.has(k)) far.set(k, fy(i * C, j * C)); return far.get(k); };
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (const e of line) { x0 = Math.min(x0, e.p[0]); x1 = Math.max(x1, e.p[0]); z0 = Math.min(z0, e.p[2]); z1 = Math.max(z1, e.p[2]); }
    for (let i = Math.floor((x0 - 300) / C); i < (x1 + 300) / C; i++) for (let j = Math.floor((z0 - 300) / C); j < (z1 + 300) / C; j++) {
      const A = at(i, j), B = at(i, j + 1), D = at(i + 1, j), E = at(i + 1, j + 1);
      if (Math.min(A[1], B[1], D[1], E[1]) < 26 || Math.min(A[1], B[1], D[1], E[1]) > 270) continue;
      const P = (a, b, q) => [a * C, q[0], b * C], c = shade(pick([MOSS[1], DUFF[1], MOSS[0], DUFF[0]], noise(i / 2, j / 2)), (hash(i, j) - 0.5) * 0.06);
      solid.tri(P(i, j, A), P(i, j + 1, B), P(i + 1, j + 1, E), c);
      solid.tri(P(i, j, A), P(i + 1, j + 1, E), P(i + 1, j, D), shade(c, 0.03));
    }

    // The ground as it is drawn, flat between the corners of its triangles.
    const fine = new Map();
    const low = (i, j) => { const k = i + ',' + j; if (!fine.has(k)) fine.set(k, F.height(i * 3, j * 3, 46)); return fine.get(k); };
    const facet = (x, z, c, f, either) => {
      const i = Math.floor(x / c), j = Math.floor(z / c), u = x / c - i, v = z / c - j;
      const a = f(i, j), b = f(i + 1, j), e = f(i + 1, j + 1), d = f(i, j + 1);
      if (!either || Math.abs(a - e) <= Math.abs(b - d)) return u > v ? a + (b - a) * u + (e - b) * v : a + (d - a) * v + (e - d) * u;
      return u + v < 1 ? a + (b - a) * u + (d - a) * v : e + (d - e) * (1 - u) + (b - e) * (1 - v);
    };
    const under = (x, z) => {
      const w = F.where(x, z, 46), d = w ? w.d : 99, s = d < 48 ? facet(x, z, 3, low, true) : NaN;
      if (d < 38 && s === s) return s;
      const b = facet(x, z, C, (i, j) => at(i, j)[0], false);
      return s === s ? Math.min(s, b) : b;
    };
    const lowest = (x, z, r, m) => Math.min(...Array.from({ length: m }, (_, k) => under(x + Math.cos(k / m * 6.283) * r, z + Math.sin(k / m * 6.283) * r)));

    // ---- standing trees -------------------------------------------------------
    const ring = (x, y, z, r, m, turn, flute) => Array.from({ length: m }, (_, k) => {
      const a = turn + k / m * Math.PI * 2, q = r * (k % 2 ? 1 - flute : 1);
      return [x + Math.cos(a) * q, y, z + Math.sin(a) * q];
    });
    const skin = (A, B, c, hit) => {
      for (let k = 0; k < A.length; k++) {
        const l = (k + 1) % A.length;
        solid.quad(A[l], A[k], B[k], B[l], shade(c, (k % 2 ? 0.05 : -0.05)));
        if (hit) col.addQuad(A[l], A[k], B[k], B[l], KIND.WALL);
      }
    };
    const crown = (x, y, z, r, h, c, i) => {     // a ragged cone, cut off at the bottom
      const a = ring(x, y, z, r, 7, hash(i, 1) * 6, 0.3), b = ring(x, y + h * 0.45, z, r * 0.72, 7, hash(i, 2) * 6, 0.3), t = [x, y + h, z];
      skin(a, b, c, false);
      for (let k = 0; k < 7; k++) { solid.tri(b[(k + 1) % 7], b[k], t, shade(c, 0.06)); solid.tri(a[k], a[(k + 1) % 7], [x, y + h * 0.1, z], shade(c, -0.12)); }
    };
    // The rings of a trunk, [height, radius, flute] each, every root of the lowest
    // run into the ground below it, or drawn in to where there is some.
    const foot = (x, y, z, R, m, t) => {
      const P = R.map((q) => ring(x, y + q[0], z, q[1], m, t, q[2])), from = R.length - 1;
      const far2 = (p) => Math.hypot(p[0] - x, p[2] - z), A = P[0];
      for (let k = 0; k < m; k++) {
        const c = A[k], a = far2(c), b = Math.min(a, far2(P[from][k]));
        let f = a;
        for (let g = 0; g < 6 && under(x + (c[0] - x) * f / a, z + (c[2] - z) * f / a) < c[1] - 2; g++) f = a + (b - a) * (g + 1) / 6;
        for (const r of P) {
          const q = far2(r[k]);
          if (q > f) { r[k][0] = x + (r[k][0] - x) * f / q; r[k][2] = z + (r[k][2] - z) * f / q; }
        }
      }
      const g = A.map((p, k) => { const q = A[(k + 1) % m]; return [under(p[0], p[2]), under((p[0] + q[0]) / 2, (p[2] + q[2]) / 2)]; });
      A.forEach((p, k) => { p[1] = Math.min(p[1], g[k][0] - 0.8, g[k][1] - 0.8, g[(k + m - 1) % m][1] - 0.8); });
      return P;
    };
    function tree(x, y, z, r, i, close, hit) {
      const c = pick(BARK, hash(i, 21)), t = hash(i, 22) * 6, H = 120 + hash(i, 23) * 60;
      if (close) {
        // Buttressed at the foot, then fluted all the way up.
        const R = [[-4, 1.75, 0.3], [1, 1.5, 0.28], [5, 1.18, 0.2], [13, 1, 0.13], [50, 0.88, 0.1], [H, 0.5, 0.1]];
        const P = foot(x, y, z, R.slice(0, 4).map((q) => [q[0], r * q[1], q[2]]), 14, t).concat(R.slice(4).map((q) => ring(x, y + q[0], z, r * q[1], 14, t, q[2])));
        for (let k = 0; k < 5; k++) skin(P[k], P[k + 1], shade(c, k < 2 ? -0.05 : 0), hit && k < 4);
      } else {
        const P = foot(x, y, z, [[-3, r * 1.5, 0.1], [9, r, 0.1]], 6, t);
        skin(P[0], P[1], shade(c, -0.05), false);
        skin(ring(x, y + 9, z, r, 6, t, 0.1), ring(x, y + H, z, r * 0.5, 6, t, 0.1), c, false);
      }
      for (let k = 0; k < (close ? 3 : 2); k++) crown(x + (hash(i, k) - 0.5) * r, y + H * (0.55 + k * 0.2), z + (hash(k, i) - 0.5) * r, r * (3.1 - k * 0.7), H * 0.3, pick(LEAF, hash(i, k + 30)), i * 5 + k);
    }
    const stood = [];
    const fits = (x, z, gap) => stood.every((q) => Math.hypot(q[0] - x, q[1] - z) > gap);

    // In the crook of each bend of the slalom, and the stump in the biggest.
    const gates = ctx.track.gates.slice().sort((a, b) => a.si - b.si).map((g) => g.si - off);
    const bends = [];
    for (let i = 4; i < n - 4; i++) {
      const c = line[i].curv || 0;
      if (Math.abs(c) < 1 / 36) continue;
      let j = i;
      while (j < n - 4 && (line[j].curv || 0) * c > 0 && Math.abs(line[j].curv) > 1 / 36) j++;
      const m = (i + j) >> 1, a = line[m - 2].p, b = line[m + 2].p, p = line[m].p;
      const mx = (a[0] + b[0]) / 2 - p[0], mz = (a[2] + b[2]) / 2 - p[2], d = Math.hypot(mx, mz) || 1, r = Math.abs(1 / c);
      bends.push({ i, j, m, r, x: p[0] + mx / d * r, z: p[2] + mz / d * r, y: p[1], stump: m > logs[0][1] && m < logs[1][0] && (j - i) * 3.5 > 70 });
      i = j;
    }
    let did = false;
    for (const b of bends) {
      const g = F.where(b.x, b.z, 60), y = g && g.y === g.y ? F.height(b.x, b.z, 60, g) : b.y;
      stood.push([b.x, b.z]);
      if (b.stump && !did) { did = true; stump(b.x, Math.min(y, b.y), z_(b), b.y); continue; }
      tree(b.x, y - 1, b.z, Math.min(9, (b.r - 9) / 1.8), b.i, true, true);
    }
    function z_(b) { return b.z; }

    /** Cut a hundred years ago: springboard notches, a flat top with its rings. */
    function stump(x, y, z, road) {
      const top = road + 15, R = [[y - 6, 21, 0.3], [road + 1, 17.5, 0.26], [road + 5, 14.5, 0.16], [top, 13.4, 0.1]];
      const Q = foot(x, 0, z, R, 20, 0);
      for (let k = 0; k < 3; k++) skin(Q[k], Q[k + 1], k ? BARK[2] : BARK[1], true);
      for (let k = 0; k < 7; k++) {
        const a = ring(x, top, z, 13.4 * (1 - k / 7), 20, 0, k ? 0 : 0.1), b = ring(x, top, z, 13.4 * (1 - (k + 1) / 7), 20, 0, 0);
        for (let q = 0; q < 20; q++) solid.quad(a[(q + 1) % 20], a[q], b[q], b[(q + 1) % 20], shade(k ? HEART : BARK[0], k % 2 ? -0.07 : 0.02));
      }
      for (let k = 0; k < 5; k++) {
        const i = k * 4 + 1, j = (i + 1) % 20;     // let into the bark, not stood off it
        const P = (u, v) => [0, 1, 2].map((w) => {
          const a = Q[2][i][w] * (1 - u) + Q[2][j][w] * u, b = Q[3][i][w] * (1 - u) + Q[3][j][w] * u;
          return (a + (b - a) * v - [x, 0, z][w]) * (w === 1 ? 1 : 1.012) + [x, 0, z][w];
        });
        quad2(solid, P(0.25, 0.15), P(0.75, 0.15), P(0.75, 0.3), P(0.25, 0.3), CHAR[1]);
      }
    }

    // The ones that stand about.
    for (let i = Math.floor((x0 - 230) / 31); i < (x1 + 230) / 31; i++) for (let j = Math.floor((z0 - 230) / 31); j < (z1 + 230) / 31; j++) {
      const x = (i + 0.15 + hash(i, j) * 0.7) * 31, z = (j + 0.15 + hash(j, i + 7) * 0.7) * 31, q = near(x, z), r = 4.5 + hash(i + 3, j) * 4.5;
      if (q[0] < 14 + r * 1.75 || q[0] > 225 || !fits(x, z, 27)) continue;
      const y = q[0] < 44 ? F.height(x, z, 60) : fy(x, z)[0];
      if (y !== y || (q[0] < 44 && y < LOW + 5)) continue;
      // As low as the ground is anywhere round the trunk, so the uphill side is the buried one.
      tree(x, Math.min(y, lowest(x, z, r * 1.2, 8)) - 1, z, r, i * 97 + j, q[0] < 58, q[0] + r * 1.75 < 48);
    }

    // ---- the one left standing, with a way cut through it ---------------------
    {
      const s = (L[gates[0]] * 0.25 + L[gates[1]] * 0.75) - 6, i = F.idx(s), e = line[i], f = line[i + 1];
      const l = Math.hypot(f.p[0] - e.p[0], f.p[2] - e.p[2]), fx = (f.p[0] - e.p[0]) / l, fz = (f.p[2] - e.p[2]) / l;
      const P = (u, v, t) => [e.p[0] + e.lat[0] * u + fx * t, e.p[1] + v, e.p[2] + e.lat[2] * u + fz * t];
      // [height, radius, half the gap]: it narrows upward, like a tent.
      const R = [[-4, 23, 7.6], [1, 20.5, 7.4], [5, 17.6, 7], [10, 16, 5.6], [14.5, 15.2, 3.2], [16.5, 15, 0.02]];
      const half = (g, sg) => {
        const [v, r, w] = g, a0 = Math.asin(w / r), out = [];
        for (let k = 0; k <= 9; k++) {
          const a = a0 + (Math.PI - 2 * a0) * k / 9, q = r * (k % 2 ? 0.9 : 1);
          out.push(P(sg * Math.max(w, Math.sin(a) * q), v, Math.cos(a) * q * (k === 0 || k === 9 ? r / q : 1)));
        }
        return out;
      };
      for (const sg of [-1, 1]) for (let k = 0; k < R.length - 1; k++) {
        const A = half(R[k], sg), B = half(R[k + 1], sg);
        for (let q = 0; q < 10; q++) {
          const cut = q === 9, a = A[q], b = A[(q + 1) % 10], c = B[(q + 1) % 10], d = B[q];
          quad2(solid, a, b, c, d, cut ? pick([0x7a4a2c, 0x6a3e26, 0x8a5834], hash(k, q)) : shade(k < 2 ? BARK[1] : BARK[0], q % 2 ? 0.05 : -0.05));
          col.addQuad(a, b, c, d, KIND.WALL); col.addQuad(d, c, b, a, KIND.WALL);
        }
      }
      const c = P(0, 0, 0), up = [[16.5, 15], [55, 13], [170, 7.5]], t = Math.atan2(fz, fx);
      for (let k = 0; k < 2; k++) skin(ring(c[0], c[1] + up[k][0], c[2], up[k][1], 18, t, 0.1), ring(c[0], c[1] + up[k + 1][0], c[2], up[k + 1][1], 18, t, 0.1), BARK[0], false);
      for (let k = 0; k < 3; k++) crown(c[0], c[1] + 95 + k * 32, c[2], 34 - k * 8, 46, LEAF[k], k + 50);
    }

    // ---- the fallen ones -------------------------------------------------------
    const frame = (i) => {
      const a = line[Math.max(0, i - 1)], b = line[Math.min(n - 1, i + 1)], e = line[i];
      return (u, v, t) => [0, 1, 2].map((k) => e.p[k] + e.lat[k] * u + e.n[k] * v + (t || 0) * (b.p[k] - a.p[k]) / 7);
    };
    /** A trunk lying down with the line along its crown. */
    function onTop([a, b], from, to) {
      const N = 18, rows = [];
      const e0 = frame(a), e1 = frame(b), st = [];
      if (from) st.push([e0, -from]);
      for (let i = a; i <= b; i++) st.push([frame(i), 0]);
      if (to) st.push([e1, to]);
      st.forEach(([P, t], i) => rows.push(Array.from({ length: N }, (_, k) => {
        const th = (k + 0.5) / N * Math.PI * 2, r = TOP * (k % 2 ? 1 : 0.985) * (1 + 0.012 * Math.sin(i * 0.7 + k));
        // Worn flat enough at the very top to stand on, and round from there.
        return P(Math.sin(th) * TOP * 1.04, Math.min(0, Math.cos(th) * r - TOP + 0.12), t);
      })));
      for (let i = 0; i < rows.length - 1; i++) for (let k = 0; k < N; k++) {
        const l = (k + 1) % N, p = rows[i][k], q = rows[i][l], r = rows[i + 1][l], s = rows[i + 1][k];
        const w = Math.min(k + 0.5, N - k - 0.5) / N * 2, m = noise(p[0] / 9 + k, p[2] / 9);
        const top = k === N - 1;
        solid.quad(p, q, r, s, shade(top ? 0xa9683f : m > 0.62 && w < 0.4 ? pick(MOSS, hash(i, k)) : BARK[(k + (i >> 2)) % 4], (k % 2 ? 0.03 : -0.04) + (hash(i, k) - 0.5) * 0.05));
        col.addQuad(p, q, r, s, KIND.ROAD);
      }
      return rows;
    }
    /** The sawn or broken end of one: rings, or splinters. */
    function end(r, P, t, splinter) {
      const c = [0, 1, 2].map((k) => r.reduce((v, p) => v + p[k], 0) / r.length), m = (p, f) => p.map((v, k) => c[k] + (v - c[k]) * f);
      for (let k = 0; k < r.length; k++) {
        const l = (k + 1) % r.length;
        for (let g = 0; g < 4; g++) quad2(solid, m(r[k], 1 - g / 4), m(r[l], 1 - g / 4), m(r[l], 0.75 - g / 4), m(r[k], 0.75 - g / 4), shade(HEART, g % 2 ? -0.08 : 0.02));
        if (t < 0) col.add(m(r[k], 0.88), m(r[l], 0.88), c, KIND.WALL);
        if (splinter && k > 2 && k < r.length - 3) {
          const o = P(0, 0, 0), q = P(0, 0, 1), d = [0, 1, 2].map((v) => (q[v] - o[v]) * t * (2 + 4 * hash(k, 6)));
          const a = m(r[k], 0.95), b = m(r[l], 0.95), f = m(r[k], 0.55);
          solid.tri(a, b, a.map((v, x) => (v + b[x]) / 2 + d[x]), HEART); solid.tri(b, a, a.map((v, x) => (v + b[x]) / 2 + d[x]), BARK[2]);
          solid.tri(a, f, a.map((v, x) => v + d[x]), shade(HEART, -0.1)); solid.tri(f, a, a.map((v, x) => v + d[x]), shade(HEART, -0.1));
        }
      }
    }
    onTop(logs[0], 7, 7);
    const s1 = onTop(logs[2], 7, 0), s2 = onTop(logs[3], 0, 7);
    end(s1[s1.length - 1], frame(logs[2][1]), 1, true);
    end(s2[0], frame(logs[3][0]), -1, true);

    /** A trunk lying down with the line along the inside of it. */
    {
      const [a, b] = logs[1], N = 20, IN = [], OUT = [];
      const fl = Math.acos(UP / BORE);           // where the litter on the floor meets the wall
      for (let i = a; i <= b; i++) {
        const P = frame(i), t = i === a ? -2 : 0;
        IN.push(Array.from({ length: N }, (_, k) => {
          const th = fl + (Math.PI * 2 - 2 * fl) * k / (N - 1), r = BORE * (k > 1 && k < N - 2 ? 0.97 + 0.06 * hash(i, k) : 1);
          return P(Math.sin(th) * r, UP - Math.cos(th) * r, t);
        }));
        OUT.push(Array.from({ length: N }, (_, k) => {
          const th = fl + (Math.PI * 2 - 2 * fl) * k / (N - 1), r = SHELL * (k % 2 ? 1 : 0.95);
          return P(Math.sin(th) * r, UP - Math.cos(th) * r, t);
        }));
      }
      const M = IN.length, hole = (i, k) => k > 8 && k < 12 && i > 3 && i < M - 4 && i % 9 > 4;
      for (let i = 0; i < M - 1; i++) {
        const P = IN[i], Q = IN[i + 1], j = (hash(i, 3) - 0.5) * 0.06;
        for (let f = 0; f < 4; f++) {
          const mix = (r, t) => r[0].map((v, k) => v + (r[N - 1][k] - v) * t), p = mix(P, f / 4), q = mix(P, (f + 1) / 4), r = mix(Q, (f + 1) / 4), s = mix(Q, f / 4);
          solid.quad(p, s, r, q, shade((f === 1 || f === 2) ? (hole(i, 10) ? 0xb98a58 : 0x9a7048) : 0x7a5838, j));
          col.addQuad(p, s, r, q, KIND.ROAD);
        }
        for (let k = 0; k < N - 1; k++) {
          if (hole(i, k)) {                      // the thickness of it, round each hole
            for (const [di, dk, e] of [[0, -1, 0], [0, 1, 1], [-1, 0, 2], [1, 0, 3]]) if (!hole(i + di, k + dk)) {
              const g = e === 0 ? [[i, k], [i + 1, k]] : e === 1 ? [[i, k + 1], [i + 1, k + 1]] : e === 2 ? [[i, k], [i, k + 1]] : [[i + 1, k], [i + 1, k + 1]];
              quad2(solid, IN[g[0][0]][g[0][1]], IN[g[1][0]][g[1][1]], OUT[g[1][0]][g[1][1]], OUT[g[0][0]][g[0][1]], HEART);
            }
            continue;
          }
          solid.quad(P[k], Q[k], Q[k + 1], P[k + 1], shade(pick(CHAR, hash(k, i >> 1)), 0.05 + (k % 2 ? 0.04 : 0)));
          solid.quad(P[k + 1], Q[k + 1], Q[k], P[k], shade(pick(CHAR, hash(k, i >> 1)), 0.05 + (k % 2 ? 0.04 : 0)));
          col.addQuad(P[k], P[k + 1], Q[k + 1], Q[k], k < 4 || k > N - 6 ? KIND.ROAD : KIND.WALL);
          const A = OUT[i], B = OUT[i + 1];
          solid.quad(A[k], B[k], B[k + 1], A[k + 1], shade(noise(A[k][0] / 8, A[k][2] / 8 + k) > 0.6 && k > 5 && k < 14 ? pick(MOSS, hash(i, k)) : BARK[(k + (i >> 2)) % 4], k % 2 ? 0.04 : -0.04));
          col.addQuad(A[k], B[k], B[k + 1], A[k + 1], KIND.WALL);
        }
      }
      for (const i of [0, M - 1]) for (let k = 0; k < N - 1; k++) {
        quad2(solid, IN[i][k], IN[i][k + 1], OUT[i][k + 1], OUT[i][k], shade(HEART, k % 2 ? -0.06 : 0.02));
        col.addQuad(IN[i][k], IN[i][k + 1], OUT[i][k + 1], OUT[i][k], KIND.WALL);
      }
      // Under the mouth it leaves by, so nobody looks at the edge of a sheet.
      const q = frame(b), z = q(0, -7, -4);
      quad2(solid, IN[M - 1][0], IN[M - 1][N - 1], OUT[M - 1][N - 1], OUT[M - 1][0], BARK[1]);
    }

    // ---- what grows under them -------------------------------------------------
    const fern = (x, y, z, h, i) => {
      for (let k = 0; k < 8; k++) {
        const a = k * 0.785 + hash(i, 2) * 6, c = Math.cos(a), s = Math.sin(a), w = h * 0.12, t = shade(pick(MOSS, hash(i, k)), (hash(k, i) - 0.5) * 0.12);
        const P = (r, v, b) => [x + c * r * h - s * b, y + v * h, z + s * r * h + c * b];
        quad2(solid, P(0.05, 0, -0.1), P(0.05, 0, 0.1), P(0.55, 0.72, w), P(0.55, 0.72, -w), t);
        solid.tri(P(0.55, 0.72, -w), P(0.55, 0.72, w), P(1.15, 0.5, 0), t); solid.tri(P(0.55, 0.72, w), P(0.55, 0.72, -w), P(1.15, 0.5, 0), t);
      }
    };
    const put = (count, wide, clear, salt, fn) => {
      for (let i = 0; i < count; i++) {
        const s = hash(i, salt) * L[n - 1], u = (hash(i, salt + 1) - 0.5) * wide, k = F.idx(s), e = line[k];
        if (of[k] >= 0 || e.air) continue;
        const x = e.p[0] + e.lat[0] * u, z = e.p[2] + e.lat[2] * u, q = near(x, z);
        if (q[0] < clear || q[0] > 41 || !fits(x, z, 17)) continue;
        const y = F.height(x, z, 60);
        if (y === y) fn(x, y, z, i, q[0]);
      }
    };
    put(620, 64, 9.5, 41, (x, y, z, i) => { if (y > LOW + 2) fern(x, lowest(x, z, 0.25, 4) - 0.08, z, 1.7 + hash(i, 5) * 1.9, i); });
    put(150, 60, 10, 51, (x, y, z, i) => F.rock(x, Math.min(y - 0.3, lowest(x, z, 0.7 + hash(i, 5) * 1.5, 6) + 1), z, 0.7 + hash(i, 5) * 1.5, y < LOW + 5 ? 0x85857a : pick(MOSS, hash(i, 6)), false, i));
    // Dead limbs, where they came down.
    put(90, 54, 11, 61, (x, y, z, i) => {
      const a = hash(i, 7) * 6.3, l = 3 + hash(i, 8) * 5, x2 = x + Math.cos(a) * l, z2 = z + Math.sin(a) * l;
      let y2 = under(x2, z2), sink = 0;
      if (y2 !== y2) return;
      for (let k = 0; k < 7; k++) sink = Math.max(sink, y + (y2 - y) * k / 6 + 0.35 - under(x + (x2 - x) * k / 6, z + (z2 - z) * k / 6));
      if (sink > 0.9) return;
      y -= sink; y2 -= sink;
      const w = 0.28, nx = -Math.sin(a) * w, nz = Math.cos(a) * w;
      quad2(solid, [x + nx, y + 0.1, z + nz], [x2 + nx * 0.5, y2 + 0.3, z2 + nz * 0.5], [x2, y2 + 0.8, z2], [x, y + 0.8, z], BARK[3]);
      quad2(solid, [x - nx, y + 0.1, z - nz], [x2 - nx * 0.5, y2 + 0.3, z2 - nz * 0.5], [x2, y2 + 0.8, z2], [x, y + 0.8, z], BARK[1]);
    });
    // The creek, beside the way and never across it.
    for (let i = logs[0][1]; i < logs[1][0] && i < n - 1; i++) {
      const w = (k) => { const e = line[k], y = F.height(e.p[0] + e.lat[0] * 12.2, e.p[2] + e.lat[2] * 12.2, 40); return e.p[1] < LOW + 3 && y < e.p[1] - 1; };
      if (of[i] >= 0 || of[i + 1] >= 0 || !w(i) || !w(i + 1)) continue;
      const P = (e, u) => [e.p[0] + e.lat[0] * u, e.p[1] - 0.95, e.p[2] + e.lat[2] * u];
      for (let k = 0; k < 3; k++) quad2(solid, P(line[i], 8 + k * 2.8), P(line[i], 10.8 + k * 2.8), P(line[i + 1], 10.8 + k * 2.8), P(line[i + 1], 8 + k * 2.8), shade([0x4f9a92, 0x63aea2, 0x458a86][k], (hash(i, k) - 0.5) * 0.16));
    }
    F.banners(0xf0a22a, 0xe2472e);
    // A stone at the foot of a mast that stands in the creek.
    for (const g of ctx.track.gates) for (const sg of [-1, 1]) {
      const u = sg * (g.hw + 0.8), x = g.p[0] + g.r[0] * u, z = g.p[2] + g.r[2] * u, y = g.kind === 'start' ? 1e9 : lowest(x, z, 0.6, 6);
      if (y < g.p[1] - 1.6) F.rock(x, y + 0.8, z, 1.7, 0x85857a, false, g.si + sg);
    }
    // The way, as a dash on the ground.
    for (let s = 10; s < L[n - 1] - 12; s += 10) {
      const i = F.idx(s), e = line[i], f = line[Math.min(n - 1, i + 1)];
      if (e.air || f.air) continue;
      const on = of[i] >= 0, P = (q, u) => { const x = q.p[0] + q.lat[0] * u, z = q.p[2] + q.lat[2] * u; return [x, on ? q.p[1] + q.n[1] * 0.16 : F.height(x, z, 40) + 0.16, z]; };
      quad2(bright, P(e, -0.28), P(e, 0.28), P(f, 0.28), P(f, -0.28), 0xffe9b0);
    }
  }
})();
