/*
 * Open terrain: a hillside to drive any way you like, instead of a road.
 *
 * Put in front of the scenery.js of every track that declares `free = True`
 * (`tracks.scenery_source`). The ribbon is only the easy way down: the ground
 * passes through it, and `shape(s, u)` says what the ground does either side.
 * `s` is distance along the ribbon and `u` is how far right of it.
 *
 * Places are given as `k`, a gate number and a fraction: 2.5 is halfway from
 * gate 2 to gate 3, where gate 0 is the start.
 *
 * `side(s, u, e, along)`, if given, is asked of every station near a point and blended,
 * so two legs of a lap that pass close together keep a shape each.
 */
globalThis.DRIVE_FREE = function (ctx, o) {
  const { solid, bright, col, KIND, shade } = ctx;
  const line = ctx.track.line, n = line.length;
  const L = [0];
  for (let i = 1; i < n; i++) {
    const a = line[i - 1].p, b = line[i].p;
    L.push(L[i - 1] + Math.hypot(b[0] - a[0], b[2] - a[2]));
  }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const gates = ctx.track.gates.slice().sort((a, b) => a.si - b.si);
  const GS = gates.map((g) => L[g.si]);
  const S = (k) => {
    const i = clamp(Math.floor(k), 0, GS.length - 2);
    return GS[i] + (GS[i + 1] - GS[i]) * (k - i);
  };
  const idx = (s) => { let i = 0; while (i < n - 1 && L[i] < s) i++; return i; };
  const spot = (s, u) => {
    const e = line[idx(s)];
    return [e.p[0] + e.lat[0] * u, e.p[2] + e.lat[2] * u];
  };

  // Value noise, the same everywhere the track is built.
  const hash = (i, j) => {
    let h = Math.imul(i, 374761393) + Math.imul(j, 668265263) | 0;
    h = Math.imul(h ^ h >>> 13, 1274126177);
    return ((h ^ h >>> 16) >>> 0) / 4294967296;
  };
  const noise = (x, z) => {
    const i = Math.floor(x), j = Math.floor(z);
    const f = (t) => t * t * (3 - 2 * t), a = f(x - i), b = f(z - j);
    return (hash(i, j) * (1 - a) + hash(i + 1, j) * a) * (1 - b)
      + (hash(i, j + 1) * (1 - a) + hash(i + 1, j + 1) * a) * b;
  };

  // ---- the height of the ground --------------------------------------------
  const BK = 40, buckets = new Map(), NONE = [];
  for (let i = 0; i < n; i += o.side ? 1 : 2) {
    if (o.skip && o.skip(i)) continue;
    const e = line[i], q = line[Math.min(n - 1, i + 1)], p = line[Math.max(0, i - 1)];
    const d = Math.hypot(q.p[0] - p.p[0], q.p[2] - p.p[2]) || 1;
    const st = { e, slab: o.slab && o.slab(i), x: e.p[0], y: e.p[1], z: e.p[2], s: L[i], rx: e.lat[0], rz: e.lat[2],
                 fx: (q.p[0] - p.p[0]) / d, fz: (q.p[2] - p.p[2]) / d, m: (q.p[1] - p.p[1]) / d };
    const key = Math.floor(st.x / BK) * 4096 + Math.floor(st.z / BK);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(st);
  }
  /** Where a point is along the course: a blend, so the inside of a bend has no crease. */
  function where(x, z, reach) {
    const R = Math.ceil(reach / BK), bx = Math.floor(x / BK), bz = Math.floor(z / BK);
    let w = 0, y = 0, s = 0, u = 0, h = 0, near = Infinity, lim = Infinity;
    if (o.side) {                   // a far station weighs nothing, and asking it is the slow part
      for (let i = -R; i <= R; i++) for (let j = -R; j <= R; j++) {
        for (const e of buckets.get((bx + i) * 4096 + bz + j) || NONE) {
          const dx = x - e.x, dz = z - e.z, d2 = dx * dx + dz * dz;
          if (d2 < near) near = d2;
        }
      }
      if (near > reach * reach * 1.5) return near < Infinity ? { y: NaN, s: 0, u: 0, d: Math.sqrt(near) } : null;
      lim = near * 5 + 60;
    }
    for (let i = -R; i <= R; i++) for (let j = -R; j <= R; j++) {
      const b = buckets.get((bx + i) * 4096 + bz + j);
      if (!b) continue;
      for (const e of b) {
        const dx = x - e.x, dz = z - e.z, d2 = dx * dx + dz * dz;
        if (d2 > lim) continue;
        if (d2 < near) near = d2;
        const t = 1 / (d2 + 6), k = t * t * t, al = clamp(dx * e.fx + dz * e.fz, -5, 5);
        w += k; y += k * (e.y + e.m * al); s += k * (e.s + al); u += k * (dx * e.rx + dz * e.rz);
        if (o.side) h += k * o.side(e.s, dx * e.rx + dz * e.rz, e, dx * e.fx + dz * e.fz);
      }
    }
    return w ? { y: (y + h) / w, s: s / w, u: u / w, d: Math.sqrt(near) } : null;
  }

  // Ramps: up over `len`, then away over `back`. They face the next gate.
  const kicks = (o.kicks || []).map((c) => {
    const j = Math.min(gates.length - 2, Math.floor(c.k)), g = gates[j + 1].p;
    let p = spot(S(c.k), c.u);
    if (c.direct) {                 // on the straight line between two gates, `u` right of it
      const f = gates[j].p, dx = g[0] - f[0], dz = g[2] - f[2], d = Math.hypot(dx, dz), t = c.k - j;
      p = [f[0] + dx * t - dz / d * c.u, f[2] + dz * t + dx / d * c.u];
    }
    const a = Math.atan2(g[2] - p[1], g[0] - p[0]) + (c.turn || 0) * Math.PI / 180;
    return Object.assign({ x: p[0], z: p[1], fx: Math.cos(a), fz: Math.sin(a), back: 7, soft: 6 }, c);
  });
  const kickAt = (c, x, z) => {
    const dx = x - c.x, dz = z - c.z, t = dx * c.fx + dz * c.fz, v = Math.abs(dx * c.fz - dz * c.fx);
    if (t < -c.len || t > c.back || v > c.w + c.soft) return 0;
    const up = t < 0 ? Math.pow(1 + t / c.len, 1.7) : 1 - smooth(0, c.back, t);
    return c.h * up * (1 - smooth(c.w, c.w + c.soft, v));
  };
  // The run-up to a lip is a boost pad: the jump has to be worth the detour.
  const onPad = (x, z) => kicks.some((c) => {
    const dx = x - c.x, dz = z - c.z, t = dx * c.fx + dz * c.fz;
    return c.h > 0 && t > -c.len - 12 && t < -c.len * 0.45 && Math.abs(dx * c.fz - dz * c.fx) < c.w * 0.62;
  });
  const flat = (s, u) => {        // 1 on the level ground each gate stands on
    let f = 0;
    gates.forEach((g, i) => {
      f = Math.max(f, (1 - smooth(12, 34, Math.abs(s - GS[i]))) * (1 - smooth(g.hw + 2, g.hw + 14, Math.abs(u))));
    });
    return f;
  };
  function height(x, z, reach, q) {
    const p = q || where(x, z, reach || 160);
    if (!p) return null;
    let k = 0;
    for (const c of kicks) k = Math.max(k, kickAt(c, x, z));
    return p.y + (o.shape(p.s, p.u, x, z) + k) * (1 - flat(p.s, p.u));
  }

  // ---- the mesh ------------------------------------------------------------
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const e of line) {
    x0 = Math.min(x0, e.p[0]); x1 = Math.max(x1, e.p[0]);
    z0 = Math.min(z0, e.p[2]); z1 = Math.max(z1, e.p[2]);
  }
  function sheet(cell, reach, from, sink, hit, color) {
    const ax = Math.floor((x0 - reach) / cell), bx = Math.ceil((x1 + reach) / cell);
    const az = Math.floor((z0 - reach) / cell), bz = Math.ceil((z1 + reach) / cell);
    const W = bx - ax + 1, V = new Array(W * (bz - az + 1));
    for (let j = az; j <= bz; j++) for (let i = ax; i <= bx; i++) {
      const x = i * cell, z = j * cell, q = where(x, z, reach + cell);
      if (!q || q.d > reach + cell * 1.5) continue;
      V[(j - az) * W + i - ax] = { p: [x, height(x, z, 0, q) - sink, z], q };
    }
    const tri = (a, b, c) => {
      const A = a.p, B = b.p, C = c.p;
      if (Math.max(A[1], B[1], C[1]) < o.floor) return;      // out of sight under water
      const nx = (B[1] - A[1]) * (C[2] - A[2]) - (B[2] - A[2]) * (C[1] - A[1]);
      const ny = (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]);
      const nz = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
      const up = ny / (Math.hypot(nx, ny, nz) || 1);
      const m = [(A[0] + B[0] + C[0]) / 3, (A[1] + B[1] + C[1]) / 3, (A[2] + B[2] + C[2]) / 3];
      solid.tri(A, B, C, color(m, up, a.q));
      if (hit) col.add(A, B, C, onPad(m[0], m[2]) ? KIND.BOOST : o.ice && o.ice(m, a.q) ? KIND.ICE : KIND.ROAD);
    };
    for (let j = 0; j < bz - az; j++) for (let i = 0; i < W - 1; i++) {
      const a = V[j * W + i], b = V[j * W + i + 1], c = V[(j + 1) * W + i + 1], d = V[(j + 1) * W + i];
      if (!a || !b || !c || !d) continue;
      if (Math.min(a.q.d, b.q.d, c.q.d, d.q.d) > reach || Math.max(a.q.d, b.q.d, c.q.d, d.q.d) < from) continue;
      // Cut along whichever diagonal is flatter, so a ridge is not a saw.
      if (Math.abs(a.p[1] - c.p[1]) <= Math.abs(b.p[1] - d.p[1])) { tri(a, d, c); tri(a, c, b); }
      else { tri(a, d, b); tri(d, c, b); }
    }
  }

  // ---- things that stand on it ----------------------------------------------
  const quad2 = (buf, a, b, c, d, k) => { buf.quad(a, b, c, d, k); buf.quad(d, c, b, a, k); };
  /** An upright of `m` sides from [x, y, z], solid if asked. */
  function post(x, y, z, r0, r1, h, m, color, hit, buf) {
    for (let k = 0; k < m; k++) {
      const a = k / m * Math.PI * 2, b = (k + 1) / m * Math.PI * 2;
      const P = (t, r, v) => [x + Math.cos(t) * r, y + v, z + Math.sin(t) * r];
      const q = [P(b, r0, 0), P(a, r0, 0), P(a, r1, h), P(b, r1, h)];
      (buf || solid).quad(q[0], q[1], q[2], q[3], shade(color, Math.cos(a) * 0.07));
      if (hit) col.addQuad(q[0], q[1], q[2], q[3], KIND.WALL);
    }
  }
  function rock(x, y, z, r, color, hit, seed) {
    const top = [], low = [], m = 6;
    for (let k = 0; k < m; k++) {
      const a = k / m * Math.PI * 2, j = 0.72 + hash(seed + k, 7) * 0.5;
      low.push([x + Math.cos(a) * r * j, y - 1.5, z + Math.sin(a) * r * j]);
      const t = 0.45 + hash(seed + k, 9) * 0.25;
      top.push([x + Math.cos(a) * r * t, y + r * (0.65 + hash(seed + k, 3) * 0.35), z + Math.sin(a) * r * t]);
    }
    const c = [x, y + r * 0.95, z];
    for (let k = 0; k < m; k++) {
      const l = (k + 1) % m, tone = shade(color, (hash(seed + k, 5) - 0.5) * 0.14);
      solid.quad(low[l], low[k], top[k], top[l], tone);
      solid.tri(top[l], top[k], c, shade(color, 0.08));
      if (hit) { col.addQuad(low[l], low[k], top[k], top[l], KIND.WALL); }
      if (hit === 'top') col.add(top[l], top[k], c, KIND.WALL);      // one you could land on
    }
  }

  /** Checkpoints you can aim for from a long way off: two masts and a banner. */
  function banners(cp, end) {
    // And a flag either side of every lip, so a line can be picked from above.
    for (const c of kicks) if (c.h > 0) {
      const w = c.w * 0.6, P = (t, v) => {
        const x = c.x + c.fx * t - c.fz * v, z = c.z + c.fz * t + c.fx * v;
        return [x, height(x, z) + 0.22, z];
      };
      for (let t = -c.len - 11; t < -c.len * 0.45 - 4; t += 5) for (let j = -4; j < 4; j++) {
        const a = j / 4 * w, b = (j + 1) / 4 * w, r = (v) => t + 4 * (1 - Math.abs(v) / w);
        quad2(bright, P(r(a), a), P(r(b), b), P(r(b) + 2.4, b), P(r(a) + 2.4, a), cp);
      }
    }
    for (const c of kicks) for (const s of c.h > 0 ? [-1, 1] : []) {
      const x = c.x - c.fz * s * (c.w + 1.5), z = c.z + c.fx * s * (c.w + 1.5), y = height(x, z), h = 9;
      post(x, y - 2, z, 0.2, 0.14, h + 2, 4, 0xf4f4f0, false);
      quad2(bright, [x, y + h, z], [x - c.fx * 1.6, y + h - 0.6, z - c.fz * 1.6],
            [x - c.fx * 1.3, y + 2.6, z - c.fz * 1.3], [x, y + 2.2, z], cp);
    }
    gates.forEach((g) => {
      if (g.kind === 'start') return;
      const c = g.kind === 'finish' ? end : cp, H = o.banner || 13;
      const P = (u, y, f) => [g.p[0] + g.r[0] * u + g.f[0] * (f || 0), g.p[1] + y, g.p[2] + g.r[2] * u + g.f[2] * (f || 0)];
      for (const s of [-1, 1]) {
        const b = P(s * (g.hw + 0.8), -2);
        post(b[0], b[1], b[2], 0.55, 0.4, H + 3, 6, 0xf4f4f0, true);
      }
      const N = 2 * Math.round(g.hw / 5) + 1;
      for (let k = 0; k < N; k++) {
        const a = -g.hw - 0.8 + (2 * g.hw + 1.6) * k / N, b = -g.hw - 0.8 + (2 * g.hw + 1.6) * (k + 1) / N;
        quad2(bright, P(a, H - 3.2), P(b, H - 3.2), P(b, H), P(a, H), k % 2 ? 0xffffff : c);
      }
    });
  }

  return { S, L, GS, gates, idx, spot, line, n, smooth, clamp, hash, noise, where, height, kicks, kickAt,
           sheet, post, rock, banners, quad2 };
};

/*
 * A daily made of ground: ridges and ledges standing out of water, lava or cloud,
 * with the lap along the top. Each place (`special_*.js`) says how the ground lies
 * and what it looks like; this lays it, and gives back what is needed to dress it.
 *
 * `lie` is rows of [distance, left level, left then, right level, right then]:
 * how far it stays level that side, then a bank that high to ride up, or the edge
 * if it is below zero. Without one it is `pal.lie`, by station
 * (`tracks/open_dailies.py`).
 *
 * `pal.slab` is the stretches that are a slab of the same stuff in the road's own
 * frame: an arch over an earlier part of the lap, or a wall ridden on its side.
 */
globalThis.DRIVE_LEDGE = function (ctx, o) {
  const { shade } = ctx;
  const line = ctx.track.line, pal = ctx.track.pal;
  const WY = Math.min(...line.map((e) => e.p[1])) - (o.deck != null ? o.deck : pal.below.deck);
  const steep = o.steep || 2.4, round = o.round || 0.17, bank = o.bank || 26;
  let rows = null;
  // `pal.lie` and `pal.slab` count the lap's stations from the back of the grid,
  // which is not in the line that scenery is handed.
  const G = ctx.track.gates[0], off = G.si - line.slice(0, 40).reduce((b, e, i, q) =>
    (Math.hypot(e.p[0] - G.p[0], e.p[2] - G.p[2]) < Math.hypot(q[b].p[0] - G.p[0], q[b].p[2] - G.p[2]) ? i : b), 0);
  const slabs = (pal.slab || []).map((q) => [q[0] - off, q[1] - off]), slab = line.map((_, i) => slabs.some((q) => i >= q[0] && i <= q[1]));
  // Over another part of the lap the slab has no say in the ground; anywhere else
  // the ground falls away under it, as it does under a jump.
  const over = line.map((e, i) => slab[i] && line.some((g, j) => !slab[j] && Math.abs(i - j) > 14
    && Math.hypot(g.p[0] - e.p[0], g.p[2] - e.p[2]) < 40));
  const F = globalThis.DRIVE_FREE(ctx, { shape: o.shape || shape, side: o.ground ? (s, u, e, al) => o.ground(side(s, u, e, al), u, e, al) : side, banner: 11, floor: WY - 2, ice: o.ice, skip: (i) => over[i], slab: (i) => slab[i] });
  const { S, smooth, noise, hash } = F;

  function edge(a, w, h) {
    const e = a - w;
    if (e <= 0) return 0;
    const c = 25 * round;
    if (h < 0) return -Math.min(70, e < 5 ? e * e * round : c + (e - 5) * steep);
    // A quarter pipe up to `h`, and off the back of the ridge.
    return Math.min(h, e * e / (h > 17 ? 9 : bank)) - 75 * smooth(20, 36, e);
  }
  function side(s, u, e, along) {
    if (o.side) return o.side(s, u, e, along);      // a place with a cross-section of its own
    if (e.e.air) return -70;
    if (e.slab) {                   // still there under each end, so nobody drops through the join
      let m = 0;
      for (const q of slabs) m = Math.max(m, Math.min(e.s - F.L[q[0]], F.L[q[1]] - e.s));
      return -1.2 * smooth(0, 5, m) - 70 * smooth(12, 40, m) - 70 * smooth(9, 22, Math.abs(u));
    }
    if (!e.lie) {
      if (!rows) rows = o.lie ? o.lie.map((r) => [S(r[0]), ...r.slice(1)])
                              : pal.lie.map((r) => [F.L[Math.max(0, r[0] - off)], ...r.slice(1)]);
      let i = 0;
      while (i < rows.length - 2 && rows[i + 1][0] < s) i++;
      e.lie = [rows[i], rows[i + 1], smooth(rows[i][0], rows[i + 1][0], s)];
    }
    const p = e.lie[0], q = e.lie[1], t = e.lie[2], a = Math.abs(u), k = u < 0 ? 1 : 3;
    const past = Math.max(s + along - F.L[F.n - 1], -s - along);      // off either end of the lap
    return -75 * smooth(18, 36, past) - (o.sink ? o.sink(s) : 0) + edge(a, p[k], p[k + 1]) * (1 - t) + edge(a, q[k], q[k + 1]) * t;
  }
  function shape(s, u, x, z) {
    const off = smooth(5, 16, Math.abs(u));
    let calm = 1;                   // smooth where a slab joins on
    for (const q of slabs) calm = Math.min(calm, smooth(4, 22, Math.max(F.L[q[0]] - s, s - F.L[q[1]])));
    return (noise(x / 17, z / 17) - 0.5) * (1.1 + 2.4 * off) * calm + (o.dig ? o.dig(s, u, x, z) : 0);
  }

  /** The slabs, `color` as the ground's. */
  function build(color) {
    const { solid, col, KIND } = ctx, N = 8;
    for (const [a, b] of slabs) {
      const tipped = line.slice(a, b + 1).some((e) => e.n[1] < 0.7);
      const i0 = Math.max(0, a - 2), i1 = Math.min(F.n - 1, b + 2);
      const P = (i, u, v) => { const e = line[i]; return [0, 1, 2].map((k) => e.p[k] + e.lat[k] * u + e.n[k] * v); };
      const at = (i, j) => {
        const W = line[i].hw + 2, t = j / N * 2 - 1;
        return P(i, t * W, Math.pow(Math.abs(t), 4) * 0.9);
      };
      const tone = (m, up, i, u) => color(m, up, { s: F.L[i], u, d: Math.abs(u) });
      const mid = (p, q) => [0, 1, 2].map((k) => (p[k] + q[k]) / 2);
      for (let i = i0; i < i1; i++) {
        for (let j = 0; j < N; j++) {
          const p = at(i, j), q = at(i, j + 1), r = at(i + 1, j + 1), s = at(i + 1, j);
          const c = tone(mid(p, r), 1, i, (j + 0.5 - N / 2) * 3);
          solid.quad(p, q, r, s, c);
          col.addQuad(p, q, r, s, KIND.ROAD);
        }
        // An arch is thin in the middle; a wall goes all the way down.
        const deep = (k) => 2.6 + 13 * Math.pow(Math.abs((k - a) / (b - a) * 2 - 1), 3);
        const low = (p, k) => [p[0], tipped ? WY - 3 : p[1] - deep(k), p[2]];
        for (const j of [0, N]) {
          const p = at(i, j), q = at(i + 1, j), steps = tipped ? 5 : 1;
          const p1 = low(p, i), q1 = low(q, i + 1);
          for (let k = 0; k < steps; k++) {
            const mix = (g, h, f) => g.map((v, x) => v + (h[x] - v) * f);
            const A = mix(p, p1, k / steps), B = mix(q, q1, k / steps), C = mix(q, q1, (k + 1) / steps), D = mix(p, p1, (k + 1) / steps);
            F.quad2(solid, A, B, C, D, tone(mid(A, C), 0, i, 20));
          }
        }
        if (!tipped) {
          const p = low(at(i, 0), i), q = low(at(i, N), i), r = low(at(i + 1, N), i + 1), s = low(at(i + 1, 0), i + 1);
          solid.quad(p, s, r, q, tone(mid(p, r), 0, i, 20));
        }
      }
    }
  }

  /** What is on the horizon: `rise(x, z, d)` is its height, `d` from the lap. */
  function far(cell, reach, rise, cliff, color) {
    const P = new Map(), at = (i, j) => {
      const k = i + ',' + j;
      if (!P.has(k)) {
        const x = i * cell, z = j * cell, q = F.where(x, z, 120);
        P.set(k, [x, WY + rise(x, z, q ? q.d : 120), z]);
      }
      return P.get(k);
    };
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (const e of line) {
      x0 = Math.min(x0, e.p[0]); x1 = Math.max(x1, e.p[0]); z0 = Math.min(z0, e.p[2]); z1 = Math.max(z1, e.p[2]);
    }
    for (let i = Math.floor((x0 - reach) / cell); i < (x1 + reach) / cell; i++) {
      for (let j = Math.floor((z0 - reach) / cell); j < (z1 + reach) / cell; j++) {
        const A = at(i, j), B = at(i, j + 1), C = at(i + 1, j + 1), D = at(i + 1, j);
        if (Math.max(A[1], B[1], C[1], D[1]) < WY - 1) continue;
        for (const t of [[A, B, C], [A, C, D]]) {
          const m = [0, 1, 2].map((v) => (t[0][v] + t[1][v] + t[2][v]) / 3);
          const lo = Math.min(t[0][1], t[1][1], t[2][1]), hi = Math.max(t[0][1], t[1][1], t[2][1]);
          ctx.solid.tri(t[0], t[1], t[2], color(m, hi - lo > cliff ? 0 : 1));
        }
      }
    }
  }

  /** A stripe laid on the ground along the lap, `u` off the middle of it. */
  function strip(buf, s, len, u, w, col) {
    for (let t = 0; t < len; t += 1.5) {
      const p = [];
      if (slab[Math.min(F.n - 1, F.idx(s + t))]) {      // on a slab, in its own frame
        const i = Math.min(F.n - 2, F.idx(s + t)), f = (q) => [0, 1, 2].map((k) => line[q].p[k] + line[q].n[k] * 0.14);
        const c = f(i), d = f(i + 1), g = (q, v) => q.map((x, k) => x + line[i].lat[k] * v);
        F.quad2(buf, g(c, u - w), g(c, u + w), g(d, u + w), g(d, u - w), col);
        t += 2;
        continue;
      }
      for (const [ds, du] of [[t, -w], [t, w], [t + 1.5, w], [t + 1.5, -w]]) {
        const i = Math.min(F.n - 2, F.idx(s + ds)), a = line[Math.max(0, i - 1)], b = line[i];
        const f = i ? (s + ds - F.L[i - 1]) / (F.L[i] - F.L[i - 1] || 1) : 0;
        const x = a.p[0] + (b.p[0] - a.p[0]) * f + b.lat[0] * (u + du), z = a.p[2] + (b.p[2] - a.p[2]) * f + b.lat[2] * (u + du);
        p.push([x, F.height(x, z, 40) + 0.13, z]);
      }
      F.quad2(buf, p[0], p[1], p[2], p[3], col);
    }
  }
  const end = F.L[F.n - 1] - 12;
  /** The way, marked on the ground: a dash every `gap`, and the ruts beside it. */
  function trail(dash, rut, gap, len, w) {
    for (let s = 8; s < end; s += gap) {
      const i = F.idx(s), j = F.idx(s + gap);
      if (line[i].air || line[j].air || line[Math.max(0, i - 1)].air) continue;
      if (dash != null) strip(ctx.bright, s, len, 0, w, dash);
      if (rut != null && hash(i, 4) > 0.3) for (const u of [-1.9, 1.9]) strip(ctx.solid, s, gap, u, 0.34, rut);
    }
  }
  /** Stand things on level ground out of the way of the line: `put(x, y, z, i, d)`. */
  function scatter(n, wide, off, put) {
    for (let i = 0; i < n; i++) {
      const s = hash(i, 11) * end, u = (hash(i, 12) - 0.5) * wide, p = F.spot(s, u), q = F.where(p[0], p[1], 60);
      if (!q || q.d < off) continue;
      const y = F.height(p[0], p[1], 60, q), y2 = F.height(p[0] + 2, p[1], 60);
      if (y < WY + 6 || Math.abs(y2 - y) > 1.6) continue;
      put(p[0], y, p[1], i, q.d);
    }
  }
  /** The middle of every hairpin, where a landmark goes: `put(x, y, z, r, i)`. */
  function apexes(put) {
    for (let i = 2; i < F.n - 2; i++) {
      const c = line[i].curv || 0;
      if (Math.abs(c) < 1 / 26) continue;
      let j = i;
      while (j < F.n - 2 && (line[j].curv || 0) * c > 0 && Math.abs(line[j].curv) > 1 / 26) j++;
      const r = Math.abs(1 / c);
      if (F.L[j] - F.L[i] > r * 1.6) {
        const m = line[(i + j) >> 1], a = line[((i + j) >> 1) - 2].p, b = line[((i + j) >> 1) + 2].p;
        const mx = (a[0] + b[0]) / 2 - m.p[0], mz = (a[2] + b[2]) / 2 - m.p[2], d = Math.hypot(mx, mz) || 1;
        put(m.p[0] + mx / d * r, m.p[1], m.p[2] + mz / d * r, r, i);
      }
      i = j;
    }
  }
  return Object.assign(F, { WY, end, build, slab, far, strip, trail, scatter, apexes });
};
