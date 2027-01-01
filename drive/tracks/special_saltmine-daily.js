(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY['saltmine-daily'] = { props: props };

  function props(ctx) {
    const { shade, solid, bright, col, KIND } = ctx;
    const line = ctx.track.line, N = line.length;
    const F = globalThis.DRIVE_LEDGE(ctx, { steep: 3.4, round: 0.24, deck: 14, shape: (s, u, x, z) => (F.noise(x / 17, z / 17) - 0.5) * (0.5 + 0.9 * F.smooth(6, 18, Math.abs(u))) });
    const { WY, smooth, noise, hash, clamp } = F;

    // ---- where the cavern is -------------------------------------------------
    // The mouth is at the first checkpoint, and the hole at the lip of the last gap.
    const g1 = F.gates[1].p;
    let lip = N - 1;
    while (!line[lip].air) lip--;
    while (line[lip].air) lip--;
    const out = line[lip].p;
    const XA = g1[0] - 16, XB = XA + 34, XD = out[0] - 3, XC = XD - 24;      // cliff, hall, hall, cliff
    let z0 = 1e9, z1 = -1e9, top = -1e9;
    for (const e of line) if (e.p[0] > XB && e.p[0] < XC) {
      z0 = Math.min(z0, e.p[2]); z1 = Math.max(z1, e.p[2]); top = Math.max(top, e.p[1]);
    }
    const Z0 = z0 - 44, Z1 = z1 + 44, ROOF = top + 31;
    const inside = (x) => x > XA + 4.5 && x < XD - 4;
    const near = (x, z) => { let b = 1e9; for (const e of line) b = Math.min(b, (e.p[0] - x) ** 2 + (e.p[2] - z) ** 2); return Math.sqrt(b); };

    // Solid wherever there is floor to reach it from.
    const reached = (...q) => q.every((p) => near(p[0], p[2]) < 49.5);

    // ---- the pillars ---------------------------------------------------------
    // One in the crook of every bend, and the rest of the grid they were cut on.
    const pillars = [], put = (x, z, w) => {
      if (x < XB + w + 4 || x > XC - w - 4 || z < Z0 + w || z > Z1 - w) return;
      if (near(x, z) < 11.5 + w * 1.25) return;
      if (pillars.some((p) => Math.abs(p[0] - x) < p[2] + w + 25 && Math.abs(p[1] - z) < p[2] + w + 25)) return;
      pillars.push([x, z, w]);
    };
    for (let i = 4; i < N - 4; i++) {
      const c = line[i].curv || 0;
      if (Math.abs(c) < 1 / 34) continue;
      let j = i;
      while (j < N - 4 && (line[j].curv || 0) * c > 0) j++;
      const m = (i + j) >> 1, a = line[m - 2].p, b = line[m + 2].p, p = line[m].p, r = Math.abs(1 / c);
      const dx = (a[0] + b[0]) / 2 - p[0], dz = (a[2] + b[2]) / 2 - p[2], d = Math.hypot(dx, dz) || 1;
      if (F.L[j] - F.L[i] > 12) put(p[0] + dx / d * r, p[2] + dz / d * r, r > 29 ? 9 : 8.5);
      i = j;
    }
    for (let i = 0; i * 21 + XB < XC; i++) for (let j = 0; j * 21 + Z0 < Z1; j++) put(XB + 14 + i * 21, Z0 + 12 + j * 21, 8 + 1.5 * hash(i, j));

    // ---- the light -----------------------------------------------------------
    // Nothing in here sees the sky, so it is all painted: sodium lamps on the pillars
    // and day coming in at either end.
    const lamps = [];
    const clear = (x, y, z) => line.every((e, i) => {
      const n = line[Math.min(N - 1, i + 1)].p, b = line[Math.max(0, i - 1)].p, fx = n[0] - b[0], fz = n[2] - b[2], l = Math.hypot(fx, fz) || 1;
      const dx = x - e.p[0], dz = z - e.p[2], go = (dx * fx + dz * fz) / l + 7;
      return go < 9 || go > 42 || Math.abs(dx * fz - dz * fx) / l > go * 0.13 || (y - e.p[1] - 3) > go * 0.5;
    });
    for (let s = F.S(1) + 20, k = 0; s < F.L[lip] - 20; s += 27, k++) {
      const i = F.idx(s), e = line[i];
      if (e.air) continue;
      // On whichever side never swings across the middle of the chase camera's view.
      for (const u of [12.5, -12.5, 15, -15].map((v) => (k % 2 ? v : -v))) {
        const x = e.p[0] + e.lat[0] * u, z = e.p[2] + e.lat[2] * u;
        if (x < XB + 3 || x > XC - 3 || pillars.some((p) => Math.abs(p[0] - x) < p[2] + 1 && Math.abs(p[1] - z) < p[2] + 1)) continue;
        const y = F.height(x, z, 60);
        if (y == null || Math.abs(y - e.p[1]) > 7 || !clear(x, y + 11.5, z)) continue;
        lamps.push([x, y + 11.5, z]);
        break;
      }
    }
    const mouth = [XB - 4, g1[1] + 4, g1[2]], hole = [XC + 8, out[1] + 8, out[2]];
    const mix = (c, r, g, b) => {
      const t = [(c >> 16 & 255) * r, (c >> 8 & 255) * g, (c & 255) * b].map((v) => Math.min(255, Math.round(v)));
      return t[0] << 16 | t[1] << 8 | t[2];
    };
    function lit(c, m, n, k) {
      let w = 0, d = 0;
      for (const q of lamps) {
        const x = q[0] - m[0], y = q[1] - m[1], z = q[2] - m[2], r2 = x * x + y * y + z * z;
        if (r2 > 2600) continue;
        const r = Math.sqrt(r2), f = 0.3 + 0.7 * Math.max(0, (x * n[0] + y * n[1] + z * n[2]) / r);
        w += f * 120 / (r2 + 90) * (1 - r2 / 2600);
      }
      for (const [q, a] of [[mouth, 260], [hole, 1900]]) {
        const x = q[0] - m[0], y = q[1] - m[1], z = q[2] - m[2], r2 = x * x + y * y + z * z, r = Math.sqrt(r2);
        d += (0.3 + 0.7 * Math.max(0, (x * n[0] + y * n[1] + z * n[2]) / r)) * a / (r2 + a * 0.9);
      }
      w = Math.pow(1 - Math.exp(-w * 2.7), 1.7); d = Math.min(1, d);
      return mix(c, k * (0.035 + w * 1.15 + d * 0.84), k * (0.047 + w * 1.04 + d * 0.9), k * (0.07 + w * 0.86 + d));
    }
    const SALT = [0xf4f3ef, 0xe2e3e3, 0xfbfaf6, 0xd6d9dc, 0xecebe7];
    // Salt lies in level beds with a thin dark seam between, the same all round the cavern.
    const LV = [], tone = [];
    for (let y = WY - 2, k = 0; y < ROOF - 0.5; k++) {
      LV.push(y); tone.push(SALT[Math.floor(hash(k, 7) * 5)]); y += 1.5 + 5 * hash(k, 31) ** 2;
      if (y < ROOF - 1.5) { LV.push(y); tone.push([0x565a62, 0x8b8e93, 0xa9acb0, 0x6c7077][Math.floor(hash(k, 5) * 4)]); y += 0.25 + 1.3 * hash(k, 13) ** 2; }
    }
    LV.push(ROOF);
    const bed = (y) => { let i = tone.length - 1; while (i && LV[i] > y) i--; return tone[i]; };
    const glint = (a, b, d, n, h) => {
      const at = (s, t) => [0, 1, 2].map((v) => a[v] + (b[v] - a[v]) * s + (d[v] - a[v]) * t + n[v] * 0.12);
      const W = Math.hypot(...[0, 1, 2].map((v) => b[v] - a[v])), H = Math.hypot(...[0, 1, 2].map((v) => d[v] - a[v]));
      for (let i = 0; i < 2; i++) {
        const s = 0.15 + 0.7 * hash(h * 999, i), t = 0.2 + 0.6 * hash(h * 777, i + 3), r = 0.07 + 0.1 * hash(h * 555, i);
        F.quad2(bright, at(s - r / W, t), at(s, t - r * 1.5 / H), at(s + r / W, t), at(s, t + r * 1.5 / H), 0xfffefa);
      }
    };
    const q2 = (a, b, c, d, n, hit) => {
      const m = [0, 1, 2].map((v) => (a[v] + b[v] + c[v] + d[v]) / 4);
      F.quad2(bright, a, b, c, d, lit(shade(bed(m[1]), (hash(Math.round(m[0] * 2 + m[2] * 3), Math.round(m[1] * 2)) - 0.5) * 0.07), m, n, 1));
      if (hit && reached(a, b, c, d)) col.addQuad(a, b, c, d, KIND.WALL);
      // A crystal face here and there, where a lamp can find it.
      const h = hash(Math.round(m[0] * 5 + m[2] * 7), Math.round(m[1] * 5));
      if (h > 0.72 && lamps.some((q) => Math.hypot(q[0] - m[0], q[1] - m[1], q[2] - m[2]) < 19)) glint(a, b, d, n, h);
    };

    // ---- the ground ----------------------------------------------------------
    const color = (m, up, q) => {
      const j = (hash(Math.round(m[0] * 3), Math.round(m[2] * 3)) - 0.5) * 0.05;
      if (inside(m[0])) {
        const worn = q && Math.abs(q.u) < 5.5 ? 0xd3d6d9 : 0xf3f3f1;
        return lit(shade(up < 0.8 ? SALT[Math.floor(hash(Math.floor(m[1] / 2.6), 7) * 5)] : worn, j), m, [0, 1, 0], 1.08);
      }
      if (up < 0.84) return shade(hash(Math.round(m[1] / 2.2), 3) > 0.55 ? 0xc9b295 : 0xdccbb2, j);
      return shade(noise(m[0] / 15, m[2] / 15) > 0.58 ? 0xf1ede4 : q && Math.abs(q.u) < 5 ? 0xd9c9ae : 0xe3d6c0, j);
    };
    F.sheet(3, 46, 0, 0, true, color);
    lamps.forEach(([x, , z], i) => {
      for (let k = 0; k < 14; k++) {
        const a = hash(i, k) * 6.3, r = 2 + 11 * hash(k, i + 9), X = x + Math.cos(a) * r, Z = z + Math.sin(a) * r, y = F.height(X, Z, 60), s = 0.08 + 0.09 * hash(i + 4, k);
        if (y != null && near(X, Z) > 4) F.quad2(bright, [X - s, y + 0.07, Z], [X, y + 0.07, Z + s], [X + s, y + 0.07, Z], [X, y + 0.07, Z - s], 0xfffefa);
      }
    });

    // ---- the cavern ----------------------------------------------------------
    for (const [x, z, w] of pillars) {
      const lo = LV[0], H = ROOF - lo, rows = LV.map((y) => (y - lo) / H);
      rows[rows.length - 1] += 2 / H;     // on up through the roof, which is not flat
      for (const [ax, az] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
        const P = (t, v) => {           // wider at the foot and the head, as they spall
          const k = w * (1 + 0.16 * Math.pow(Math.min(1, Math.abs(v * 2 - 1)), 5)) + (noise(v * 9 + x, t * 2 + z) - 0.5) * 0.7 * (Math.abs(t) < 1 ? 1 : 0);
          return [x + ax * k - az * t * k, lo + v * H, z + az * k + ax * t * k];
        };
        for (let r = 0; r < rows.length - 1; r++) for (let c = 0; c < 3; c++) {
          const a = c === 0 ? -1 : c / 1.5 - 1, b = c === 2 ? 1 : (c + 1) / 1.5 - 1;      // exactly 1 at the corner, or it splits
          q2(P(a, rows[r]), P(b, rows[r]), P(b, rows[r + 1]), P(a, rows[r + 1]), [ax, 0, az]);
        }
        if (reached(P(-1, 0), P(1, 0))) col.addQuad(P(-1, 0.1), P(1, 0.1), P(1, 0.9), P(-1, 0.9), KIND.WALL);
      }
    }
    const grid = (a, b, c) => { const n = Math.max(1, Math.round((b - a) / c)); return Array.from({ length: n + 1 }, (_, i) => a + (b - a) * i / n); };
    const xs = grid(XB, XC, 13), zs = grid(Z0, Z1, 13), ys = LV;
    const ry = (x, z) => (x <= XB || x >= XC || z <= Z0 || z >= Z1 ? ROOF : ROOF + (noise(x / 20, z / 20) - 0.5) * 2.4);
    for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < zs.length - 1; j++) {
      const P = (a, b) => [xs[a], ry(xs[a], zs[b]), zs[b]], m = [(xs[i] + xs[i + 1]) / 2, ROOF, (zs[j] + zs[j + 1]) / 2];
      F.quad2(bright, P(i, j), P(i, j + 1), P(i + 1, j + 1), P(i + 1, j), lit(shade(0xc9c8c3, (hash(i, j) - 0.5) * 0.1), m, [0, -1, 0], 0.9));
      // The brine: black, and it gives every lamp back.
      const y = WY + 1.2, B = (a, b) => [xs[a], y, zs[b]];
      for (let k = 0; k < 4; k++) {
        const p = (u, v) => [xs[i] + (xs[i + 1] - xs[i]) * u, y, zs[j] + (zs[j + 1] - zs[j]) * v], u = k % 2 / 2, v = (k >> 1) / 2;
        bright.quad(p(u, v), p(u, v + 0.5), p(u + 0.5, v + 0.5), p(u + 0.5, v), lit(0x3f6f72, p(u + 0.25, v + 0.25), [0, 1, 0], 0.9));
      }
    }
    for (const z of [Z0, Z1]) for (let i = 0; i < xs.length - 1; i++) for (let r = 0; r < ys.length - 1; r++) {
      q2([xs[i], ys[r], z], [xs[i + 1], ys[r], z], [xs[i + 1], ys[r + 1], z], [xs[i], ys[r + 1], z], [0, 0, z === Z0 ? 1 : -1], true);
    }

    // ---- the two ends --------------------------------------------------------
    // A wall with a way through it, laid in level rows that stop at the edge of the opening
    // (`half` is how wide that is at a height). Returns the edge, from the foot up each side.
    function holed(px, e, za, zb, rows, yAt, skin) {
      const nl = Math.round((e.zc - za) / 8), nr = Math.round((zb - e.zc) / 8);
      const cols = (y) => {
        const l = e.zc - e.half(y, 0), r = e.zc + e.half(y, 1);
        return [Array.from({ length: nl + 1 }, (_, i) => za + (l - za) * i / nl), Array.from({ length: nr + 1 }, (_, i) => r + (zb - r) * i / nr)];
      };
      for (let r = 0; r < rows.length - 1; r++) {
        const A = cols(rows[r]), B = cols(rows[r + 1]);
        for (const s of [0, 1]) for (let i = 0; i < A[s].length - 1; i++) {
          const V = (z, y) => { y = yAt(z, y); return [px(z, y), y, z]; };
          const a = V(A[s][i], rows[r]), b = V(A[s][i + 1], rows[r]), c = V(B[s][i + 1], rows[r + 1]), d = V(B[s][i], rows[r + 1]);
          if (c[1] - b[1] > 0.01 || d[1] - a[1] > 0.01) skin(a, b, c, d);
        }
      }
    }
    // How high the mountain stands.
    const rise = (x, z) => {
      const o = Math.max(0, Z0 - 8 - z, z - Z1 - 8);
      const ridge = ROOF - WY + 12 + 34 * noise(x / 60 + 4, z / 60) + 46 * smooth(0.35, 0.75, noise(x / 110 + 2, z / 110 + 8));
      return WY - 3 + ridge * (1 - smooth(0, 150, o)) ;
    };
    const ends = [
      { x: XA, wall: XB, way: -1, zc: g1[2], yc: g1[1] + 7.5, rz: 13.5, ry: 14, seed: 3, rough: 0.05 },
      { x: XD, wall: XC, way: 1, zc: out[2], yc: (ROOF - 2 + out[1] - 8) / 2, rz: 19, ry: (ROOF - 2 - out[1] + 8) / 2, seed: 9, rough: 0.2 },
    ];
    const face = (e) => (z, y) => e.x + e.way * ((noise(z / 13, y / 11 + e.seed) - 0.35) * 8 * smooth(1.05, 2.1, Math.hypot((z - e.zc) / e.rz, (y - e.yc) / e.ry)) - (y - WY) * 0.2);
    const rockOf = (m) => shade(hash(Math.floor((m[1] + noise(m[0] / 20, m[2] / 20) * 8) / 3.2), 5) > 0.72 ? 0xf3efe6 : [0xcdb595, 0xbfa684, 0xd8c4a6][Math.floor(hash(Math.floor((m[1] + noise(m[2] / 24, m[0] / 24) * 6) / 5), 12) * 3)], (hash(Math.round(m[2]), Math.round(m[1])) - 0.5) * 0.08);
    for (const e of ends) {
      const fx = face(e), lay = (a, b, c, d) => {
        const m = [0, 1, 2].map((v) => (a[v] + b[v] + c[v] + d[v]) / 4);
        F.quad2(solid, a, b, c, d, rockOf(m));
        if (Math.hypot(m[2] - e.zc, m[1] - e.yc) < 40 && reached(a, b, c, d)) col.addQuad(a, b, c, d, KIND.WALL);
      };
      e.half = (y, s) => {
        const t = Math.abs(y - e.yc) / e.ry;
        return t > 0.9999 ? 0 : e.rz * Math.cbrt(1 - t * t * t) * (1 + (noise(y / 3.5, e.seed + s * 7) - 0.5) * e.rough);
      };
      const arch = [-1, -0.985, -0.93, -0.8, 0.8, 0.93, 0.985, 1].map((t) => e.yc + e.ry * t);
      const rows = LV.concat(arch.filter((y) => y > LV[0] && y < ROOF)).sort((a, b) => a - b);
      const tall = [1, 2, 3, 4, 5, 6].map((k) => ROOF + k);          // the rest of the way up, in sixths
      holed(fx, e, Z0 - 150, Z1 + 150, rows.concat(tall), (z, y) => { const h = rise(e.x, z) + 0.4; return y <= ROOF ? Math.min(y, h) : h > ROOF ? ROOF + (h - ROOF) * (y - ROOF) / 6 : h; }, lay);
      holed(() => e.wall, e, Z0, Z1, rows, (z, y) => y, (a, b, c, d) => q2(a, b, c, d, [-e.way, 0, 0], true));
      // And the way through between the two.
      for (let r = 0; r < rows.length - 1; r++) for (const s of [0, 1]) {
        const y0 = rows[r], y1 = rows[r + 1], w0 = e.half(y0, s), w1 = e.half(y1, s), g = s ? 1 : -1;
        if (w0 + w1 === 0) continue;
        const ny = -(w0 - w1), nz = -g * (y1 - y0), l = Math.hypot(ny, nz);
        for (let t = 0; t < 4; t++) {
          const P = (y, w, f) => { const z = e.zc + g * w; return [e.wall + (fx(z, y) - e.wall) * f, y, z]; };
          q2(P(y0, w0, t / 4), P(y1, w1, t / 4), P(y1, w1, (t + 1) / 4), P(y0, w0, (t + 1) / 4), [0, ny / l, nz / l], true);
        }
      }
    }
    // Under the way out, the spoil they tipped: to look at only, and below the floor you drive.
    {
      const at = (x) => { let b = line[lip]; for (let i = 0; i <= lip; i++) if (Math.abs(line[i].p[2] - out[2]) < 12 && Math.abs(line[i].p[0] - x) < Math.abs(b.p[0] - x)) b = line[i]; return b.p[1]; };
      const gx = grid(XD - 14, XD + 62, 3.6), gz = grid(out[2] - 75, out[2] + 75, 4);
      const H = gx.map((x, i) => gz.map((z, j) => at(x) - 1.7 - 0.92 * Math.max(0, x - out[0] - 2 - 5 * noise(z / 9, 3)) - 0.85 * Math.max(0, Math.abs(z - out[2]) - 17 - 6 * noise(x / 9, z / 30)) - 2.2 * noise(x / 6, z / 6) * smooth(8, 16, Math.hypot(Math.max(0, x - out[0] + 4) * 2, z - out[2]))));
      for (let i = 0; i < gx.length - 1; i++) for (let j = 0; j < gz.length - 1; j++) {
        const V = (a, b) => [gx[a], H[a][b], gz[b]];
        if (Math.max(H[i][j], H[i + 1][j], H[i][j + 1], H[i + 1][j + 1]) < WY - 1) continue;
        F.quad2(solid, V(i, j), V(i, j + 1), V(i + 1, j + 1), V(i + 1, j), shade(hash(i, j) > 0.6 ? 0xf0ece3 : 0xddd2bf, (hash(j, i) - 0.5) * 0.09));
      }
    }
    // The mountain over the top of it, from cliff to cliff.
    const mx = grid(XA, XD, 17), mz = grid(Z0 - 150, Z1 + 150, 15), fa = face(ends[0]), fd = face(ends[1]);
    const M = (i, j) => { const y = rise(mx[i], mz[j]); return [i === 0 ? fa(mz[j], y) : i === mx.length - 1 ? fd(mz[j], y) : mx[i], y, mz[j]]; };
    for (let i = 0; i < mx.length - 1; i++) for (let j = 0; j < mz.length - 1; j++) {
      for (const t of [[M(i, j), M(i, j + 1), M(i + 1, j + 1)], [M(i, j), M(i + 1, j + 1), M(i + 1, j)]]) solid.tri(t[0], t[1], t[2], rockOf([0, 1, 2].map((v) => (t[0][v] + t[1][v] + t[2][v]) / 3)));
    }

    // ---- outdoors ------------------------------------------------------------
    // A white flat, and more hills like this one a long way over it.
    F.far(30, 700, (x, z, d) => {
      if (x > XA - 30 && x < XD + 30 && z > Z0 - 175 && z < Z1 + 175) return -3;
      const n = noise(x / 90 + 6, z / 90) * 0.65 + noise(x / 38, z / 38 + 2) * 0.35;
      return -0.9 + smooth(90, 220, d) * smooth(0.5, 0.82, n) * 120;
    }, 20, (m, up) => (m[1] < WY + 2 ? shade(0xf4f1ea, (noise(m[0] / 40, m[2] / 40) - 0.5) * 0.08) : rockOf(m)));
    for (const [a, b] of [[XA - 700, XA + 4], [XD - 4, XD + 700]]) {
      const gx = grid(a, b, 60), gz = grid(Z0 - 700, Z1 + 700, 60);
      for (let i = 0; i < gx.length - 1; i++) for (let j = 0; j < gz.length - 1; j++) {
        solid.quad([gx[i], WY - 1, gz[j]], [gx[i], WY - 1, gz[j + 1]], [gx[i + 1], WY - 1, gz[j + 1]], [gx[i + 1], WY - 1, gz[j]], shade(0xf3f0e9, (hash(i, j) - 0.5) * 0.03));
      }
    }

    // ---- what the miners left ------------------------------------------------
    F.trail(0xffb648, null, 9, 3.4, 0.34);
    F.banners(0xe2641e, 0x2f78c8);
    lamps.forEach(([x, y, z]) => {
      F.post(x, y + 1, z, 0.07, 0.07, ROOF - y, 3, 0x2a2622, false, bright);
      F.post(x, y - 0.2, z, 0.34, 0.62, 0.8, 6, 0xffe6a8, false, bright);
      F.post(x, y + 0.6, z, 0.95, 0.12, 0.5, 6, 0x3a342c, false, bright);
    });
    F.scatter(70, 60, 14, (x, y, z, i) => { if (!inside(x)) F.rock(x, y - 0.3, z, 0.7 + hash(i, 14) * 1.5, i % 3 ? 0xcdb595 : 0xf3efe6, false, i); });
  }
})();
