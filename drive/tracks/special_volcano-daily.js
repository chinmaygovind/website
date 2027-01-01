(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY['volcano-daily'] = { props: props };

  function props(ctx) {
    const { shade, bright } = ctx;
    const F = globalThis.DRIVE_LEDGE(ctx, { steep: 2.8 });
    const { WY, smooth, noise, hash } = F;
    const ROCK = [0x2c2a2e, 0x38353a, 0x222024, 0x444046];
    const color = (m, up, q) => {
      const j = (hash(Math.round(m[0] * 3), Math.round(m[2] * 3)) - 0.5) * 0.07;
      const y = m[1] - WY + (noise(m[0] / 12, m[2] / 12) - 0.5) * 5;
      if (y < 3.2) return shade(0xb8380e, j);                    // still hot at the foot
      if (y < 6) return shade(0x6a2a18, j);
      if (up < 0.8) return shade(ROCK[Math.floor(hash(Math.round(m[0] / 4), Math.round(m[2] / 4)) * 4)], j);
      const n = noise(m[0] / 24, m[2] / 24 + 5);                 // ash, and rust where it has cooled
      return shade(n > 0.68 ? 0x6a3a2c : n < 0.4 ? 0x38363c : 0x4a474e, j);
    };
    F.sheet(3, 54, 0, 0, true, color);
    F.build(color);
    // The cone all this came out of, and its children, with the flows still lit.
    const L = ctx.track.line, mid = L[L.length >> 1].p;
    const cones = [[mid[0] + 330, mid[2] - 390, 300, 230], [mid[0] - 420, mid[2] + 120, 170, 96],
                   [mid[0] + 60, mid[2] + 430, 210, 120], [mid[0] + 480, mid[2] + 210, 150, 80]];
    const cone = (x, z) => {
      let h = 0;
      for (const [cx, cz, r, t] of cones) {
        const d = Math.hypot(x - cx, z - cz) / r;
        if (d < 1) h = Math.max(h, d < 0.12 ? t * 0.7 : t * Math.pow(1 - d, 1.35) * (0.86 + 0.28 * noise(x / 40, z / 40)));
      }
      return h;
    };
    F.far(20, 640, (x, z, d) => -9 + smooth(88, 118, d)
      * Math.max(cone(x, z), smooth(0.6, 0.72, noise(x / 80 + 3, z / 80)) * 30), 9, (m, up) => {
      const y = m[1] - WY;
      if (y > 26) {                  // rivers running down off the top
        const c = cones.reduce((a, b) => Math.hypot(m[0] - a[0], m[2] - a[1]) < Math.hypot(m[0] - b[0], m[2] - b[1]) ? a : b);
        const a = Math.atan2(m[2] - c[1], m[0] - c[0]), d = Math.hypot(m[0] - c[0], m[2] - c[1]) / c[2];
        if (d < 0.14 || noise(a * 2.4 + 20 + c[2], d * 1.4) > 0.72) return 0xff5a1a;
      }
      return color(m, up, null);
    });
    F.trail(0xffd9a0, 0x2a2424, 9, 3, 0.32);
    F.banners(0xff8a1e, 0xffffff);
    // Basalt columns, broken off at every height.
    F.apexes((x, y, z, r, i) => {
      for (let k = 0; k < 13; k++) {
        const a = k * 2.4, d = 1.55 * Math.sqrt(k), h = 15 - d * 1.5 + hash(i, k) * 5;
        F.post(x + Math.cos(a) * d, y - 12, z + Math.sin(a) * d, 1.35, 1.35, h + 12, 6, ROCK[k % 4], k > 6 || k === 0);
        F.post(x + Math.cos(a) * d, y + h - 0.05, z + Math.sin(a) * d, 1.35, 0.05, 0.3, 6, 0x5c585e, false);
      }
    });
    // Cracks with the light coming up through them, off the line.
    F.scatter(70, 34, 6.5, (x, y, z, i) => {
      let a = hash(i, 21) * 6.28, px = x, pz = z;
      for (let k = 0; k < 5; k++) {
        const nx = px + Math.cos(a) * 1.7, nz = pz + Math.sin(a) * 1.7, w = 0.26 * (1 - k / 6);
        const P = (qx, qz, s) => { const X = qx - Math.sin(a) * w * s, Z = qz + Math.cos(a) * w * s; return [X, F.height(X, Z, 60) + 0.12, Z]; };
        F.quad2(bright, P(px, pz, -1), P(px, pz, 1), P(nx, nz, 1), P(nx, nz, -1), k % 2 ? 0xff7a1e : 0xffb03a);
        px = nx; pz = nz; a += (hash(i, 30 + k) - 0.5) * 1.6;
      }
    });
    F.scatter(140, 60, 14, (x, y, z, i) => F.rock(x, y - 0.3, z, 0.8 + hash(i, 14) * 1.6, ROCK[i % 4], false, i));
  }
})();
