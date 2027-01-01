(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY['terraces-daily'] = { props: props };

  function props(ctx) {
    const { shade, solid, bright, col, KIND } = ctx;
    const line = ctx.track.line, D = [0];
    for (let i = 1; i < line.length; i++) D.push(D[i - 1] + Math.hypot(line[i].p[0] - line[i - 1].p[0], line[i].p[2] - line[i - 1].p[2]));
    // Where the parts of the lap meet, as distances along it: the spring, the face, the
    // hairpin, the channel wall, the falls, the rims, the finish.
    const gi = [14, 157, 447, 588.5, 743.7, 957, 1122.5, 1309].map((d) => D.findIndex((q) => q >= d));
    const A = gi[1] + 1, B = gi[2] - 1;                  // the face, from one checkpoint to the next
    const sm = (a, b, v) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
    const sink = (s) => { const m = Math.min(s - D[A], D[B] - s); return 1.4 * sm(0, 5, m) + 90 * sm(9, 24, m); };
    const F = globalThis.DRIVE_LEDGE(ctx, { steep: 1.9, round: 0.16, deck: 22, sink, ground: shelf });
    const { WY, smooth, noise, hash } = F, seen = typeof document !== 'undefined';
    // Under every edge a shelf wide enough to hold a pool, and then the long drop.
    function shelf(h, u, e) {
      if (!e.lie || h > -0.01 || h < -68) return h;
      const k = u < 0 ? 1 : 3, p = e.lie[0], q = e.lie[1], t = e.lie[2];
      if (p[k + 1] >= 0 || q[k + 1] >= 0) return h;
      const x = Math.abs(u) - p[k] * (1 - t) - q[k] * t, was = x < 5 ? x * x * 0.16 : 4 + (x - 5) * 1.9;
      return x < 0 ? h : h + Math.min(70, was) - Math.min(70, 2.3 * smooth(0, 2.6, x) + 1.9 * Math.max(0, x - 7.6));
    }

    const mix = (a, b, t) => {
      t = Math.max(0, Math.min(1, t));
      const m = (s) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t) << s;
      return m(16) | m(8) | m(0);
    };
    const CHALK = 0xfffcf6, CREAM = 0xf8dfb4, RUST = 0xd6934a, GOLD = 0xedb868, WET = 0xf3f7f8;
    const SHALLOW = 0xbfe9ee, MILK = 0x7fcbe3, DEEP = 0x2f8fc6;
    const water = (t) => (t < 0.35 ? mix(SHALLOW, MILK, t / 0.35) : mix(MILK, DEEP, (t - 0.35) / 0.65));
    // Stone that water has hung down: white, warming to cream, a thread of rust where it spills.
    const drape = (x, z, f) => {
      const n = noise(x / 1.9, z / 1.9), v = noise(x / 7 + 40, z / 7);
      const k = mix(CHALK, CREAM, 0.3 + 0.8 * n * (1 - 0.3 * f));
      return n > 0.62 && v > 0.45 ? mix(k, v > 0.62 ? RUST : GOLD, (n - 0.62) * 3.4 * (1 - 0.3 * f)) : k;
    };
    const stone = (x, z) => mix(CHALK, CREAM, 1.0 * noise(x / 9, z / 9 + 5) * noise(x / 31 + 7, z / 31));
    // Every pool is a cell: how far in from its wall a point is, and which it is.
    const cell = (x, z, C) => {
      const i = Math.floor(x / C), j = Math.floor(z / C);
      let a = 1e9, b = 1e9, id = 0;
      for (let p = i - 1; p <= i + 1; p++) for (let q = j - 1; q <= j + 1; q++) {
        const d = Math.hypot((p + 0.05 + 0.9 * hash(p, q + 500)) * C - x, (q + 0.05 + 0.9 * hash(p + 500, q)) * C - z);
        if (d < a) { b = a; a = d; id = p * 1000 + q; } else if (d < b) b = d;
      }
      return { in: (b - a) / 2, c: a / C, id };
    };
    const dry = (id) => id !== -1 && hash(id, 88) > 0.84;

    // ---- the face -----------------------------------------------------------
    const a0 = line[A].p, b0 = line[B].p, T = Math.hypot(b0[0] - a0[0], b0[2] - a0[2]);
    const dx = (b0[0] - a0[0]) / T, dz = (b0[2] - a0[2]) / T, HALF = 38.5;
    const As = line.slice(A, B + 1).map((e) => (e.p[2] - a0[2]) * dx - (e.p[0] - a0[0]) * dz), off = (Math.min(...As) + Math.max(...As)) / 2;
    const world = (a, t) => {        // a little narrower at the top
      const v = a * (0.9 + 0.1 * sm(0, 26, t)) + off;
      return [a0[0] + dx * t - dz * v, a0[2] + dz * t + dx * v];
    };
    const way = (x, z) => {        // the lap's line from here: how far off, and how high it is
      let d = 1e9, y = 0;
      for (let i = A - 3; i < B + 3; i++) {
        const p = line[i].p, q = line[i + 1].p, ux = q[0] - p[0], uz = q[2] - p[2];
        const f = Math.max(0, Math.min(1, ((x - p[0]) * ux + (z - p[2]) * uz) / (ux * ux + uz * uz || 1)));
        const e = Math.hypot(x - p[0] - ux * f, z - p[2] - uz * f);
        if (e < d) { d = e; y = p[1] + (q[1] - p[1]) * f; }
      }
      return { d, y };
    };
    // A shelf is level wherever the line is, and its edge is halfway down each ramp.
    const level = [a0[1]], lip = [];
    for (let i = A + 1, top = a0[1], going = false, i0 = A; i <= B; i++) {
      const fall = line[i - 1].p[1] - line[i].p[1] > 0.02;
      if (fall && !going) { i0 = i - 1; going = true; }
      if (!fall && going) {
        going = false; top = line[i].p[1]; level.push(top);
        const m = line[(i0 + i) >> 1].p; lip.push((m[0] - a0[0]) * dx + (m[2] - a0[2]) * dz);
      }
    }
    // Each edge bows uphill in the middle, so the shelves above stand round you on
    // both sides with their faces showing, and is cut into bays of all sizes.
    const K = lip.length, per = [25, 31, 22, 28], phase = [0.3, 0.62, 0.15, 0.8];
    const bays = (k, a) => (a + 6 * Math.sin(a / 11 + k * 2.1)) / per[k % 4] + phase[k % 4];
    const lobe = (k, a) => Math.pow(Math.abs(Math.sin(Math.PI * bays(k, a))), 0.9);
    const edge = (k, a) => (k < 0 ? -3 : k >= K ? T + 3
      : Math.min(T - 6 - 7 * (K - 1 - k), lip[k] - 7 + 0.0165 * (a + off * 0.6) * (a + off * 0.6) + (9 + 5 * hash(Math.floor(bays(k, a)), k + 30)) * lobe(k, a)));
    const lean = (k, a) => { const g = (edge(k, a + 0.5) - edge(k, a - 0.5)); return 1 / Math.sqrt(1 + Math.min(9, g * g)); };
    const fu = (x, z) => (x - a0[0]) * dx + (z - a0[2]) * dz, fv = (x, z) => (z - a0[2]) * dx - (x - a0[0]) * dz - off;
    const wide = (t) => HALF * (0.9 + 0.1 * sm(0, 26, t));

    // ---- the face: each shelf level, its edge in bays, a draped drop to the next
    const COLS = Math.round(HALF * 2 / 1.9), rows = [];
    // [out from the edge, how far down]
    const FALL = [[0.3, 0.03], [0.62, 0.16], [0.85, 0.42], [1.15, 0.76], [1.7, 1]];
    for (let k = 0; k <= K; k++) {
      const n = k === K ? 8 : Math.max(8, Math.round((lip[k] - (k ? lip[k - 1] : 0)) / 2.3)), list = [];
      for (let r = 0; r <= n; r++) list.push([r, null]);
      if (k < K) for (const f of FALL) list.push([n, f]);
      for (const [r, f] of list) {
        const row = [];
        for (let c = 0; c <= COLS; c++) {
          const a = (c / COLS * 2 - 1) * HALF, from = edge(k - 1, a) + (k ? 1.8 : 0), to = edge(k, a) - (k < K ? 0.2 : 0);
          const flute = f ? (0.5 * Math.sin(c * 1.3 + 2.2 * Math.sin(c * 0.37 + k)) + 0.5 * (hash(c, k + 50) - 0.5)) * Math.sin(Math.PI * Math.min(1, f[1] + 0.1)) : 0;
          const t = f ? to + f[0] + flute : from + (to - from) * r / n;
          const [x, z] = world(a, t), w = way(x, z), on = 1 - smooth(7, 12.5, w.d);
          const front = k < K ? (edge(k, a) - t) * lean(k, a) : 99, back = (t - from) * (k ? lean(k - 1, a) : 1), pit = cell(x, z, 12);
          const wet = f || k === K ? -1 : Math.min(front - 2.4, back - 1.4, pit.in - 0.75, HALF - Math.abs(a) - 2, w.d - 6) - 5 * on * Math.abs(w.y - level[k]);
          const cusp = k < K ? 1 - lobe(k, a) : 0, rim = k === K ? 0 : front < 4 ? 0.75 + 1.1 * cusp * cusp : back < 1.5 ? 0.2 : 0.5;
          const y = f ? level[k] + 0.75 * (1 - f[1]) - f[1] * (level[k] - level[k + 1]) : level[k] - 0.15 + (rim + 0.15) * (1 - smooth(-2.2, 0.6, Math.min(front - 2.4, back - 1.4, HALF - Math.abs(a) - 2)));
          row.push({ p: [x, y * (1 - on) + w.y * on, z], on, wet, k, c, f: f ? f[1] : 0, id: pit.id, d: w.d });
        }
        rows.push(row);
      }
    }
    const clip = (poly, v, at, sign) => poly.flatMap((a, n) => {
      const b = poly[(n + 1) % poly.length], p = (a[v] - at) * sign, q = (b[v] - at) * sign, out = p >= 0 ? [a] : [];
      if ((p >= 0) !== (q >= 0)) out.push(a.map((w, m) => w + (b[m] - w) * p / (p - q)));
      return out;
    });
    const fan = (poly, col) => {
      if (poly.length < 3) return;
      const c = poly.map(col);
      for (let n = 1; n < poly.length - 1; n++) solid.triV(poly[0].slice(0, 3), poly[n].slice(0, 3), poly[n + 1].slice(0, 3), c[0], c[n], c[n + 1]);
    };
    // Little dams of stone across the way, where a film of water dried in arcs.
    const ripple = (o) => (o[0] * 0.34 + o[2] * 0.94) / 16 + 4.2 * noise(o[0] / 13 + 3, o[2] / 13);
    const floor = (poly, out) => {
      if (poly.length < 3) return;
      if (Math.min(...poly.map((o) => o[4])) > 6.5) return fan(poly, out);
      const Q = poly.map((o) => [...o, ripple(o)]), v = Q[0].length - 1, r = Q.map((o) => o[v]), hi = Math.max(...r);
      for (let k = Math.floor(Math.min(...r)); k < hi; k++) {
        fan(clip(clip(Q, v, k, 1), v, k + 0.06, -1), (o) => mix(out(o), GOLD, 0.3));
        fan(clip(clip(Q, v, k + 0.06, 1), v, k + 1, -1), (o) => mix(0xffffff, mix(out(o), CREAM, 0.25 * (o[v] - k)), 0.2 + 1.3 * (o[v] - k)));
      }
    };
    // A pool on level ground: a thin bright rim stood up round it, and the water inside.
    const pool = (tri, wet, out, id, lift) => {
      const Q = tri.map((o, n) => [o[0], o[1] - lift, o[2], wet[n], o[6]]), up = (o, h) => [o[0], o[1] + h, ...o.slice(2)];
      if (Math.max(...wet) < -0.8) return floor(Q, out);
      floor(clip(Q, 3, -0.75, -1), out);
      fan(clip(clip(Q, 3, -0.75, 1), 3, -0.3, -1).map((o) => up(o, 0.3 * (o[3] + 0.75) / 0.45)), (o) => mix(CREAM, CHALK, (o[3] + 0.75) / 0.3));
      fan(clip(clip(Q, 3, -0.3, 1), 3, 0.05, -1).map((o) => up(o, 0.3 - 0.36 * (o[3] + 0.3) / 0.35)), (o) => mix(0xffffff, 0xd8e6e6, (o[3] + 0.3) / 0.35));
      fan(clip(Q, 3, 0.05, 1).map((o) => up(o, -0.06)), (o) => (dry(id) ? mix(0xf3efe6, CREAM, o[3] / 5) : water(o[3] / (3 + 2.4 * hash(id, 3)))));
    };
    const path = (x, z, d) => mix(WET, stone(x, z), smooth(2.2, 5.6, d + 2 * (noise(x / 5, z / 5) - 0.5)));
    const paint = (tri, riser) => {
      if (riser) return fan(tri.map((o) => [...o.p, o.f, o.on, o.d]), (o) => mix(drape(o[0], o[2], o[3]), path(o[0], o[2], o[5]), o[4] * 1.4));
      const id = tri.reduce((a, b) => (a.wet > b.wet ? a : b)).id;
      pool(tri.map((o) => [...o.p, 0, 0, 0, o.d]), tri.map((o) => o.wet), (o) => path(o[0], o[2], o[4]), id, 0);
    };
    for (let i = 0; i < rows.length - 1; i++) for (let c = 0; c < COLS; c++) {
      const p = rows[i][c], q = rows[i][c + 1], r = rows[i + 1][c + 1], s = rows[i + 1][c], riser = p.k === s.k && s.f;
      for (const f of Math.abs(p.p[1] - r.p[1]) <= Math.abs(q.p[1] - s.p[1]) ? [[p, r, s], [p, q, r]] : [[p, q, s], [s, q, r]]) {
        col.add(f[0].p, f[1].p, f[2].p, KIND.ROAD);
        if (seen) paint(f, riser);
      }
    }

    // Its sides, down to the hill it stands on.
    const hang = (u, v, nx, nz) => {
      const P = (q, d, o) => [q.p[0] + nx * o, q.p[1] - d, q.p[2] + nz * o], tone = (q, f) => drape(q.p[0], q.p[2], f);
      for (const [a, b, o0, o1] of [[0, 1.2, 0, 0.9], [1.2, 9, 0.9, 1.6], [9, 22, 1.6, 4]]) for (const w of [[u, v], [v, u]])
        solid.quadV(P(w[0], a, o0), P(w[1], a, o0), P(w[1], b, o1), P(w[0], b, o1), tone(w[0], a / 22), tone(w[1], a / 22), tone(w[1], b / 22), tone(w[0], b / 22));
    };
    if (seen) for (let i = 0; i < rows.length - 1; i++) { hang(rows[i][0], rows[i + 1][0], dz, -dx); hang(rows[i][COLS], rows[i + 1][COLS], -dz, dx); }
    if (seen) for (let c = 0; c < COLS; c++) { hang(rows[0][c], rows[0][c + 1], -dx, -dz); hang(rows[rows.length - 1][c], rows[rows.length - 1][c + 1], dx, dz); }

    // ---- everything else: one hill ---------------------------------------------
    // Pools held in the bends of the rims, a step down from the way round them.
    const held = [];
    for (let i = gi[5] + 2; i < gi[6] - 2; i++) {
      const c = line[i].curv || 0;
      if (Math.abs(c) < 1 / 30) continue;
      let j = i;
      while (j < gi[6] && (line[j].curv || 0) * c > 0) j++;
      const r = Math.abs(1 / c), m = (i + j) >> 1, e = line[m], f = line[m - 1].p, g = line[m + 1].p;
      let nx = (f[0] + g[0]) / 2 - e.p[0], nz = (f[2] + g[2]) / 2 - e.p[2]; const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
      held.push([e.p[0] + nx * r, e.p[1] - 1.1, e.p[2] + nz * r, r - 5]);
      i = j;
    }
    const ground = (x, z, q) => {
      let y = F.height(x, z, 60, q);
      for (const h of held) { const d = Math.hypot(x - h[0], z - h[2]) - h[3]; if (d < 14) y = Math.max(y, h[1] - (d > 0 ? d * 1.9 : 0)); }
      return y;
    };
    // The country under it: never closer than a long drop, and falling away outward.
    const few = line.filter((_, i) => i % 4 === 0).map((e) => [...e.p, line.some((g) => g.air && Math.hypot(g.p[0] - e.p[0], g.p[2] - e.p[2]) < 9) ? 1 : 0]), VALE = WY - 62;
    const under = (x, z) => {
      let y = 1e9, d = 1e9;
      for (const p of few) { const q = Math.hypot(p[0] - x, p[2] - z); if (q < d) d = q; y = Math.min(y, p[1] - 15 + 0.22 * Math.max(0, q - 14)); }
      const t = fu(x, z), v = Math.abs(fv(x, z)), o = Math.hypot(Math.max(0, v - wide(t)), Math.max(0, -t, t - T));
      if (o < 40) {                        // what the face stands on
        let k = 0; while (k < K && t > lip[k] - 2) k++;
        y = Math.max(y, level[k] - 1.2 - 1.15 * o);
      }
      d = Math.min(d, o + 12);
      return { y: Math.max(VALE - 3, y - 0.62 * Math.max(0, d - 34) - 9 * smooth(30, 80, d) * noise(x / 46, z / 46)), d, o, t };
    };
    const STEP = 5;
    // [how far through a step, its height, what it is]
    const NEAR = [[0, 0], [0.06, 0.5], [0.2, 1.05], [0.31, 0.985], [1, 0.985]];
    const AWAY = [[0, 0], [0.2, 1.03], [0.31, 0.985], [1, 0.985]];
    const vert = (x, z, hit) => {
      const q = F.where(x, z, 63), y = q && q.d < 60 ? ground(x, z, q) : NaN, lo = seen ? under(x, z) : null;
      const r = { x, z, y, q: q ? q.d : 999 };
      if (!lo) return r;
      const top = y === y ? y : -1e9, v = Math.max(top, lo.y), near = q && q.d < 30 ? q : null, c = cell(x, z, 15);
      for (const h of held) { const m = h[3] - Math.hypot(x - h[0], z - h[2]); if (m > -1.5 && top > h[1] - 1) { c.in = m + 0.2; c.id = -1; } }
      let drop = 9;
      if (near && top >= lo.y) { let b = 1e9; for (const p of few) { const m = Math.hypot(p[0] - x, p[2] - z); if (m < b) { b = m; drop = p[3] ? 0 : p[1] - v; } } }
      const on = smooth(2.9, 4.6, drop) * (lo.o < 6 ? smooth(0.5, 6, lo.o) : 1);
      r.o = lo.o; r.t = lo.t; r.d = lo.d; r.id = c.id;
      r.v = [x, v, z, v / STEP - 3.2 * Math.min(0.4, c.c * c.c) + 0.7 * (noise(x / 24, z / 24) - 1), c.in, on, r.q, 4 * smooth(0.25, 0.5, drop) * (1 - smooth(1.9, 2.2, drop))];
      return r;
    };
    const inside = (r) => r.t > 1.5 && r.t < T - 1.5 && r.o === 0;
    const hill = (tri, drop) => {
      const RISE = tri[0].d < 19 ? NEAR : AWAY, N = RISE.length - 2, far = tri[0].d > 50;
      const P = tri.map((r) => r.v), on = Math.max(P[0][5], P[1][5], P[2][5]);
      const id = tri.reduce((a, b) => (a.v[4] > b.v[4] ? a : b)).id, arid = dry(id), deep = 3 + 2.4 * hash(id, 3);
      const [A, B, C] = P, ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
      const ny = uz * vx - ux * vz, steep = ny / Math.hypot(uy * vz - uz * vy, ny, ux * vy - uy * vx) < 0.62;
      if (on < 0.02 && steep) return fan(P.map((o) => [o[0], o[1] - drop, ...o.slice(2)]), (o) => drape(o[0], o[2], 0.4));
      if (on < 0.02) {                     // the tops, where the way goes, with the pools beside it
        return pool(P, P.map((o) => Math.min(o[4] - 0.7, o[6] - 5.3) - o[7]), (o) => path(o[0], o[2], o[4]), id, drop);
      }
      const c = P.map((o) => o[3]), a = Math.floor(Math.min(...c)), b = Math.floor(Math.max(...c));
      for (let k = a; k <= b; k++) for (let i = 0; i < RISE.length - 1; i++) {
        const [f0, h0] = RISE[i], [f1, h1] = RISE[i + 1];
        if (k + f1 <= Math.min(...c) || k + f0 >= Math.max(...c)) continue;
        let poly = clip(clip(P, 3, k + f0, 1), 3, k + f1, -1);
        if (poly.length < 3) continue;
        const green = (o) => smooth(VALE + 16, VALE + 3, o[1] + 9 * noise(o[0] / 17, o[2] / 17));
        const at = (o) => {
          const f = (o[3] - k - f0) / (f1 - f0), y = (k - 0.6 + h0 + (h1 - h0) * f) * STEP;
          return [o[0], o[1] + (y - o[1]) * o[5] - drop, o[2], (k + f0 + (f1 - f0) * f) - k, ...o.slice(4)];
        };
        poly = poly.map(at);
        if (i < N - 1) fan(poly, (o) => mix(mix(drape(o[0], o[2], 1 - o[3] * 4), path(o[0], o[2], o[6]), 1 - o[5]), 0x9aa36c, green(o)));
        else if (i === N - 1 || steep || (far && arid)) fan(poly, (o) => mix(stone(o[0], o[2]), 0xb3ad7c, green(o)));
        else {
          const wet = poly.map((o) => [...o, Math.min(o[4] - 0.6, (o[3] - 0.31) * 9, (1 - o[3]) * 12 + 0.01)]);
          fan(clip(wet, 8, 0, -1), (o) => mix(stone(o[0], o[2]), 0xb3ad7c, green(o)));
          fan(clip(wet, 8, 0, 1), (o) => mix(arid ? mix(CHALK, CREAM, o[8] / 4) : water(o[8] / deep * 1.5), 0x8f9c5e, green(o)));
        }
      }
    };
    const X = line.map((e) => e.p[0]), Z = line.map((e) => e.p[2]), x0 = Math.min(...X), x1 = Math.max(...X), z0 = Math.min(...Z), z1 = Math.max(...Z);
    const lay = (C, reach, from, hit, drop) => {
      const i0 = Math.floor((x0 - reach) / C), j0 = Math.floor((z0 - reach) / C), W = Math.ceil((x1 + reach) / C) - i0 + 1, H = Math.ceil((z1 + reach) / C) - j0 + 1, V = [];
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) V.push(vert((i + i0) * C, (j + j0) * C, hit));
      for (let j = 0; j < H - 1; j++) for (let i = 0; i < W - 1; i++) {
        const a = V[j * W + i], b = V[j * W + i + 1], c = V[(j + 1) * W + i + 1], d = V[(j + 1) * W + i], all = [a, b, c, d];
        if (hit && all.every((r) => r.y === r.y && r.q < 56) && Math.min(a.q, b.q, c.q, d.q) <= 54) {
          for (const t of Math.abs(a.y - c.y) <= Math.abs(b.y - d.y) ? [[a, d, c], [a, c, b]] : [[a, d, b], [d, c, b]])
            if (Math.max(t[0].y, t[1].y, t[2].y) > WY - 2) col.add([t[0].x, t[0].y, t[0].z], [t[1].x, t[1].y, t[1].z], [t[2].x, t[2].y, t[2].z], KIND.ROAD);
        }
        if (!seen) continue;
        const near = Math.min(a.d, b.d, c.d, d.d);
        if (near > (hit ? 18 : reach) || Math.max(a.d, b.d, c.d, d.d) < from || all.every(inside)) continue;
        for (const t of Math.abs(a.v[1] - c.v[1]) <= Math.abs(b.v[1] - d.v[1]) ? [[a, d, c], [a, c, b]] : [[a, d, b], [d, c, b]]) hill(t, drop);
      }
    };
    lay(3, 57, 0, true, 0);
    if (seen) { lay(8, 52, 14, false, 0.6); lay(14, 108, 45, false, 1.6); }
    F.banners(0x2b7fa8, 0xd8642c);
    dress();

    function dress() {
      // Columns of the old baths along the hairpin under the face, and cypresses.
      const column = (x, y, z, h, i) => {
        F.post(x, y - 1, z, 1.15, 1.15, 1.5, 8, 0xefe2c6, true);
        F.post(x, y + 0.5, z, 0.82, 0.7, h, 10, 0xf3e6cc, true);
        const P = (a) => [x + Math.cos(a) * 0.7, y + 0.5 + h + (h < 7 ? 0.5 * Math.cos(a + i) : 0), z + Math.sin(a) * 0.7];
        for (let q = 0; q < 10; q++) solid.tri([x, y + 0.5 + h, z], P((q + 1) * 0.6283), P(q * 0.6283), 0xe9d8b8);
        if (h >= 7) ctx.solid.box(x, y + h + 0.85, z, 1.05, 0.35, 1.05, 0xf3e6cc);
      };
      const tree = (x, y, z, h, i, hit) => {
        F.post(x, y - 1, z, 0.28, 0.2, 2.4, 5, 0x6b5a48, hit);
        const R = h * 0.13;
        for (const [a, b, r, s] of [[0.1, 0.45, 0.75, 1], [0.45, 0.78, 1, 0.68], [0.78, 1.04, 0.68, 0.03]]) F.post(x, y + h * a, z, R * r, R * s, h * (b - a), 6, i % 2 ? 0x2f4a38 : 0x38553d, false);
      };
      const on = (s, u) => { const [x, z] = F.spot(s, u); return [x, ground(x, z, F.where(x, z, 60)), z]; };
      let was = null;
      const s0 = D[gi[2]] + 14;
      for (let n = 0; n < 9; n++) {
        const s = s0 + n * 10, e = line[F.idx(s)], out = 9.6, p = on(s, -out), h = [9, 9, 9, 4.2, 9, 9, 2.6, 6, 9][n];
        column(p[0], p[1], p[2], h, n);
        if (was && h === 9 && was.h === 9) {      // still carrying its beam
          const a = was.p, v = e.lat, B = (q, w, k) => [q[0] + v[0] * w, q[1] + 10.2 + k, q[2] + v[2] * w];
          for (const [w, k, w2, k2] of [[-0.8, 0, -0.8, 1.3], [-0.8, 1.3, 0.8, 1.3], [0.8, 1.3, 0.8, 0], [0.8, 0, -0.8, 0]]) F.quad2(solid, B(a, w, k), B(p, w, k), B(p, w2, k2), B(a, w2, k2), 0xf1e3c8);
        }
        was = { p, h };
      }
      for (let n = 0; n < 34; n++) {
        const s = hash(n, 21) * F.end, i = F.idx(s), v = hash(n, 22) < 0.5 ? -1 : 1, u = v * (48 + hash(n, 23) * 60), e = line[i];
        const x = e.p[0] + e.lat[0] * u, z = e.p[2] + e.lat[2] * u;
        if (!seen) break;
        const lo = under(x, z);
        if (lo.o < 14 || lo.d < 40) continue;
        for (let m = 0; m < 3; m++) tree(x + m * 3.4 * Math.cos(n), lo.y - 1.5, z + m * 3.4 * Math.sin(n), 9 + hash(n, m + 30) * 8, n + m, false);
      }
      if (!seen) return;
      // Where the face spills: thin sheets over the lip, and stone hung from it.
      for (let k = 0; k < K; k++) for (let c = 2; c < COLS - 2; c++) {
        const i = rows.findIndex((r) => r[0].k === k && r[0].f), a = rows[i][c], b = rows[i][c + 1];
        if (a.on > 0.3 || b.on > 0.3) continue;
        const h = hash(c, k + 70);
        if (noise(c / 3.2, k * 9 + 3) > 0.62 && ctx.flow) {
          for (let r = 0; r < FALL.length - 1; r++) {
            const G = (q, m) => { const w = rows[i + q][m].p; return [w[0] + dx * 0.16, w[1] + 0.06, w[2] + dz * 0.16]; };
            const tone = (q) => { const f = rows[i + q][c].f; return (Math.round(f * 7 / 64 * 255) << 16) | (120 << 8) | Math.round(f * 255); };
            ctx.flow.quadV(G(r, c), G(r, c + 1), G(r + 1, c + 1), G(r + 1, c), tone(r), tone(r), tone(r + 1), tone(r + 1));
          }
        } else if (h > 0.35) {
          const p = rows[i + 1][c].p, w = 0.2 + 0.2 * h, l = 0.9 + 2.2 * hash(c, k + 71), t = [p[0] + dx * 0.1, p[1] - l, p[2] + dz * 0.1];
          const L = [p[0] - dz * w, p[1] + 0.2, p[2] + dx * w], R = [p[0] + dz * w, p[1] + 0.2, p[2] - dx * w], M = [p[0] + dx * 0.45, p[1] + 0.1, p[2] + dz * 0.45];
          solid.tri(L, M, t, CHALK); solid.tri(M, L, t, CHALK); solid.tri(M, R, t, CREAM); solid.tri(R, M, t, CREAM);
        }
      }
      // The green valley it stands over, and the mountains past it.
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      const C = 34, R = 1150, G = new Map(), at = (i, j) => {
        const key = i * 4096 + j;
        if (!G.has(key)) {
          const x = i * C, z = j * C, r = Math.hypot(x - cx, z - cz), n = noise(x / 260 + 2, z / 260), m = 1 - Math.abs(2 * noise(x / 190 + 9, z / 190) - 1);
          G.set(key, [x, VALE + 6 * noise(x / 80, z / 80) + smooth(560, 1000, r) * (30 + 110 * n + 90 * m) + smooth(300, 560, r) * 40 * noise(x / 120, z / 120 + 8), z]);
        }
        return G.get(key);
      };
      for (let i = Math.floor((cx - R) / C); i < (cx + R) / C; i++) for (let j = Math.floor((cz - R) / C); j < (cz + R) / C; j++) {
        const a = at(i, j), b = at(i, j + 1), c = at(i + 1, j + 1), d = at(i + 1, j);
        if (Math.hypot(a[0] - cx, a[2] - cz) > R) continue;
        for (const q of [[a, b, c], [a, c, d]]) {
          const y = (q[0][1] + q[1][1] + q[2][1]) / 3 - VALE, v = (hash(i * 2 + (q[1] === c), j) - 0.5) * 0.05;
          const low = [0x71904c, 0x86a055, 0x5f8045, 0xa9ac62, 0x789550][Math.floor(hash(i >> 1, j) * 5)];
          solid.tri(q[0], q[1], q[2], shade(y > 120 ? 0xa3adb8 : mix(low, 0x7d8f80, (y - 20) / 50), v));
        }
      }
    }
  }
})();
