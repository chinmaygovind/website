(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY['sinkhole-daily'] = { props: props };

  function props(ctx) {
    const { shade, bright, solid } = ctx;
    const line = ctx.track.line, pal = ctx.track.pal;
    // The ledge is everything between the hop off the rim and the leap: the middle
    // of it is the middle of the pit.
    const airs = line.map((e, i) => (e.air && !line[i - 1].air ? i : -1)).filter((i) => i > 0);
    const led = line.slice(airs[0] + 14, airs[1] - 26).map((e) => e.p);
    const mid = (k) => (Math.min(...led.map((p) => p[k])) + Math.max(...led.map((p) => p[k]))) / 2;
    const CX = mid(0), CZ = mid(2), TOP = line[0].p[1];
    let F = null;
    const sm = (a, b, v) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
    const low = Math.min(...line.map((e) => e.p[1])) - pal.below.deck - 4;
    // The hill with nobody on it: a green top, the pit, and the drop to the valley.
    const hill = (x, z) => {
      const r = Math.hypot(x - CX, z - CZ), a = Math.atan2(z - CZ, x - CX);
      const wob = Math.sin(a * 3 + 1) * 2 + Math.sin(a * 7) * 1.4;
      const bumps = F ? (F.noise(x / 26, z / 26) - 0.4) * 9 * sm(128, 150, r) : 0;
      const out = 1 - sm(146, 196, r + wob * 3);
      const y = low + (TOP + 1 + bumps - low) * out;
      return r < 85 + wob ? low : y;
    };
    const ground = (h, u, e, al) => {
      const a = Math.abs(u), want = hill(e.x + e.rx * u + e.fx * al, e.z + e.rz * u + e.fz * al) - e.y - e.m * al;
      if (e.e.air) return a < 15 ? Math.min(want, -13) : want;
      if (e.slab) return u < 0 && a > 12 ? want : h;
      const wide = u < 0 ? e.lie && e.lie[0][1] : e.lie && e.lie[0][3];
      const k = Math.max(0, a - (wide || 9));
      const cut = k < 4 ? k * k * 0.3 : 4.8 + (k - 4) * 6;
      return Math.max(Math.max(-cut, Math.min(cut, want)), h > 0 ? h : -999);
    };
    F = globalThis.DRIVE_LEDGE(ctx, { steep: 6, round: 0.2, ground });
    const { WY, smooth, noise, hash } = F;
    const LIME = [0xc9c6b8, 0xb4b1a3, 0xd8d6ca, 0x9b9a8f], LEAF = [0x3f6e35, 0x4f8040, 0x335c30, 0x648f47];
    const color = (m, up, q) => {
      const j = (hash(Math.round(m[0] * 3), Math.round(m[2] * 3)) - 0.5) * 0.05;
      const r = Math.hypot(m[0] - CX, m[2] - CZ), a = Math.atan2(m[2] - CZ, m[0] - CX);
      if (up < 0.72) {
        // Limestone: streaked top to bottom where the rain runs, darker going down.
        const s = noise(a * 26 + 40, r / 9) * 0.6 + noise(m[0] / 3.4, m[2] / 3.4) * 0.4;
        const dim = r < 100 ? -0.34 * smooth(TOP - 18, WY, m[1]) : 0;
        if (noise(m[0] / 13, m[2] / 13 + m[1] / 9) > 0.7) return shade(LEAF[2], j + dim * 0.6);
        return shade(LIME[Math.min(3, Math.floor(s * 4.6))], j + dim);
      }
      const n = noise(m[0] / 15, m[2] / 15 + 5), worn = q && q.d < 9 && Math.abs(q.u) < 4.5 + n * 3;
      if (worn) return shade(r < 90 && m[1] < TOP - 3 ? 0xb9b39c : 0xb2a077, j);
      return shade(n > 0.6 ? 0x86a552 : n < 0.34 ? 0x56823f : 0x6b9448, j);
    };
    F.sheet(3, 46, 0, 0, true, color);
    F.build(color);
    // Karst all round, and the pit's floor: forest a long way down, going to mist.
    F.far(19, 560, (x, z, d) => {
      const r = Math.hypot(x - CX, z - CZ);
      if (r < 92) return -9;
      const body = hill(x, z) - WY - 1.5, n = noise(x / 58 + 3, z / 58) * 0.65 + noise(x / 190, z / 190 + 4) * 0.35;
      const peak = smooth(70, 118, d) * smooth(0.5, 0.7, n) * (38 + 84 * noise(x / 47 + 2, z / 47));
      return d > 42 ? Math.max(body, -4 + peak) : -9;
    }, 21, (m, up) => (up < 0.8 ? color(m, 0, null) : shade(LEAF[Math.floor(noise(m[0] / 23, m[2] / 23) * 3.99)], (hash(Math.round(m[0]), Math.round(m[2])) - 0.5) * 0.05)));
    const mist = (i, j, C) => WY - 1 + (noise(i / 2.6, j / 2.6) - 0.5) * 6;
    const C = 24, span = 760;
    for (let i = Math.floor((CX - span) / C); i < (CX + span) / C; i++) for (let j = Math.floor((CZ - span) / C); j < (CZ + span) / C; j++) {
      const x = (i + 0.5) * C - CX, z = (j + 0.5) * C - CZ, r = Math.hypot(x, z);
      if (r < 130) continue;
      const P = (a, b) => [a * C, mist(a, b), b * C];
      bright.quad(P(i, j), P(i, j + 1), P(i + 1, j + 1), P(i + 1, j), shade(0xc6d8d6, (mist(i, j) - mist(i + 1, j)) * 0.014));
    }
    for (let k = 0; k < 11; k++) for (let w = 0; w < 30; w++) {      // the bottom of the pit
      const P = (kk, ww) => { const r = kk * 10, a = ww / 30 * Math.PI * 2; return [CX + Math.cos(a) * r, WY - 2 + (kk ? hash(kk, ww % 30) * 5 : 2), CZ + Math.sin(a) * r]; };
      const t = hash(k + 3, w), c = k > 7 ? 0x2b4a3a : t > 0.6 ? 0x5d7f6c : t > 0.3 ? 0x496b58 : 0x3a5a49;
      solid.quad(P(k, w), P(k, w + 1), P(k + 1, w + 1), P(k + 1, w), c);
    }
    F.trail(null, 0x94845f, 7, 3, 0.3);
    F.trail(0xf2f0e4, null, 11, 3, 0.3);
    F.banners(0xe2572e, 0x1f6fc0);
    const tree = (x, y, z, h, i, hit) => {
      const c = LEAF[i % 4], w = h * (0.34 + hash(i, 6) * 0.1);
      F.post(x, y - 0.6, z, h * 0.05, h * 0.035, h * 0.5, 4, 0x6a5a44, hit);
      F.post(x, y + h * 0.34, z, w * 0.55, w, h * 0.24, 6, shade(c, -0.05), false);
      F.post(x, y + h * 0.58, z, w, w * 0.34, h * 0.32, 6, shade(c, 0.03), false);
      F.post(x, y + h * 0.9, z, w * 0.34, 0.05, h * 0.08, 6, shade(c, 0.07), false);
    };
    const inside = (x, z, q) => q.s < F.L[airs[0]] && Math.hypot(x - CX, z - CZ) < 104;
    // Forest on the hill, thick along the lip of the pit but never over the view in.
    for (let i = 0; i < 620; i++) {
      const a = hash(i, 21) * Math.PI * 2, r = 90 + Math.sqrt(hash(i, 22)) * 92, x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r;
      const q = F.where(x, z, 80);
      if (q && (q.d < 15.5 || inside(x, z, q))) continue;
      const y = q && q.d < 46 ? F.height(x, z, 80, q) : hill(x, z), y2 = q && q.d < 46 ? F.height(x + 2, z, 80) : hill(x + 2, z);
      if (y < TOP - 14 || Math.abs(y2 - y) > 2.4) continue;
      tree(x, y, z, 5 + hash(i, 23) * 4.5, i, q && q.d < 46);
    }
    F.scatter(150, 56, 12.5, (x, y, z, i) => (y > TOP - 30 ? 0 : i % 3 ? tree(x, y, z, 4 + hash(i, 14) * 3.5, i, true) : F.rock(x, y - 0.4, z, 0.8 + hash(i, 14) * 1.3, LIME[i % 4], false, i)));
  }
})();
