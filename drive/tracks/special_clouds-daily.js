(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY['clouds-daily'] = { props: props };

  function props(ctx) {
    const { shade, bright } = ctx;
    const F = globalThis.DRIVE_LEDGE(ctx, { steep: 5.5, round: 0.2, deck: 12 });
    const { WY, smooth, noise, hash } = F;
    const ROCK = [0x9c9488, 0xb0a698, 0x857f78, 0xc2b7a4], PINE = [0x2f5a3c, 0x3c6a42, 0x274c36];
    const color = (m, up, q) => {
      const j = (hash(Math.round(m[0] * 3), Math.round(m[2] * 3)) - 0.5) * 0.06;
      // Granite splits upright, so the faces are streaked and not banded.
      if (up < 0.8) return shade(ROCK[Math.floor(hash(Math.round(m[0] / 3.2), Math.round(m[2] / 3.2)) * 4)], j);
      const n = noise(m[0] / 14, m[2] / 14 + 5), worn = q && Math.abs(q.u) < 5;
      return shade(!worn && n > 0.56 ? 0x7f9266 : n < 0.36 ? 0xa79c8c : 0xb9ae9c, j);
    };
    F.sheet(3, 54, 0, 0, true, color);
    F.build(color);
    F.far(17, 600, (x, z, d) => {
      const n = noise(x / 52 + 3, z / 52) * 0.6 + noise(x / 170, z / 170 + 4) * 0.4;
      return -14 + smooth(80, 112, d) * smooth(0.54, 0.68, n) * (54 + 96 * noise(x / 44 + 2, z / 44));
    }, 24, (m, up) => (up < 0.8 ? color(m, 0, null) : PINE[Math.floor(noise(m[0] / 30, m[2] / 30) * 2.99)]));
    // The cloud: a slow swell of it, all the way out.
    const L = ctx.track.line, xs = L.map((e) => e.p[0]), zs = L.map((e) => e.p[2]), C = 26, r = 900;
    const cy = (i, j) => WY + (noise(i / 2.6, j / 2.6) - 0.5) * 11 + (noise(i / 1.1 + 7, j / 1.1) - 0.5) * 5;
    for (let i = Math.floor((Math.min(...xs) - r) / C); i < (Math.max(...xs) + r) / C; i++) {
      for (let j = Math.floor((Math.min(...zs) - r) / C); j < (Math.max(...zs) + r) / C; j++) {
        const P = (a, b) => [a * C, cy(a, b), b * C];
        bright.quad(P(i, j), P(i, j + 1), P(i + 1, j + 1), P(i + 1, j), shade(0xdde8f4, Math.max(-0.12, Math.min(0.1, (cy(i, j) - WY) * 0.013 + (cy(i, j) - cy(i + 1, j)) * 0.012))));
      }
    }
    // Paving, the way the paths up there are laid.
    F.trail(0xeae4d6, null, 5, 3, 1.05);
    F.banners(0xd8402e, 0xe8a21e);
    const pine = (x, y, z, h, i) => {
      const a = hash(i, 5) * 6.28, lx = Math.cos(a) * h * 0.16, lz = Math.sin(a) * h * 0.16;
      F.post(x, y - 0.5, z, 0.34, 0.22, h * 0.62, 4, 0x5a4434, false);
      F.post(x + lx * 0.5, y + h * 0.5, z + lz * 0.5, 0.24, 0.1, h * 0.45, 4, 0x5a4434, false);
      for (let k = 0; k < 3; k++) {     // flat tiers, leaning out over the drop
        const w = h * (0.52 - k * 0.12), v = y + h * (0.56 + k * 0.17);
        F.post(x + lx * (k + 0.6), v, z + lz * (k + 0.6), w, w * 0.55, h * 0.08, 7, PINE[(i + k) % 3], false);
        F.post(x + lx * (k + 0.6), v + h * 0.08, z + lz * (k + 0.6), w * 0.55, 0.05, h * 0.05, 7, shade(PINE[(i + k) % 3], 0.05), false);
      }
    };
    F.apexes((x, y, z, r, i) => {
      const R = Math.min(4.6, r - 12.5);
      F.post(x, y - 24, z, R * 1.15, R, 30, 7, ROCK[0], true);
      F.post(x, y + 6, z, R * 0.92, R * 0.5, 9, 6, ROCK[3], true);
      F.rock(x, y + 14, z, R * 0.6, ROCK[1], false, i);
      pine(x + R * 0.55, y + 6, z, 6, i);
    });
    F.scatter(200, 60, 11, (x, y, z, i) => (i % 2 ? pine(x, y, z, 4.5 + hash(i, 14) * 4, i) : F.rock(x, y - 0.4, z, 0.7 + hash(i, 14) * 1.2, ROCK[i % 4], false, i)));
  }
})();
