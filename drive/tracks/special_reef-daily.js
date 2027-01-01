(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY['reef-daily'] = { props: props };

  function props(ctx) {
    const { shade, solid, bright } = ctx;
    const F = globalThis.DRIVE_LEDGE(ctx, { steep: 3, deck: 24 });
    const { S, WY, smooth, noise, hash } = F;
    const CORAL = [0xff6f7d, 0xffa24a, 0xc66be0, 0xffd45a, 0xff5a9c, 0x5ad0b0];
    const color = (m, up, q) => {
      const j = (hash(Math.round(m[0] * 3), Math.round(m[2] * 3)) - 0.5) * 0.08;
      const n = noise(m[0] / 6, m[2] / 6);
      if (up < 0.8) return shade(n > 0.62 ? CORAL[Math.floor(hash(Math.round(m[0] / 5), Math.round(m[2] / 5)) * 6)] : n < 0.4 ? 0x4f6f8c : 0x7a7f9a, j);
      const sand = q && Math.abs(q.u) + (n - 0.5) * 7 < 8;
      return shade(sand ? 0xf4e2b6 : n > 0.55 ? 0xc98a94 : 0x9a94a8, j * 0.7);
    };
    F.sheet(3, 54, 0, 0, true, color);
    F.build(color);
    F.far(16, 260, (x, z, d) => {
      const n = noise(x / 50 + 3, z / 50);
      return -40 + smooth(70, 100, d) * smooth(0.5, 0.66, n) * (66 + 40 * noise(x / 40, z / 40));
    }, 12, color);
    F.trail(0xfff04a, null, 9, 3, 0.45);
    F.banners(0xffd23a, 0xff5a4a);
    const fan = (x, y, z, h, c, i) => {           // a sea fan: flat, and branching
      const a = hash(i, 7) * 3.14, dx = Math.cos(a), dz = Math.sin(a);
      for (let k = -3; k <= 3; k++) {
        const t = k * 0.27, X = Math.sin(t) * h, Y = Math.cos(t) * h, w = h * 0.1;
        F.quad2(bright, [x, y - 0.3, z], [x + dx * 0.15, y - 0.3, z + dz * 0.15],
                [x + dx * (X + w), y + Y, z + dz * (X + w)], [x + dx * (X - w), y + Y, z + dz * (X - w)], shade(c, k % 2 * 0.06));
      }
    };
    const tubes = (x, y, z, h, c, i) => {
      for (let k = 0; k < 5; k++) {
        const a = k * 1.4 + i, d = k ? h * 0.24 : 0, t = h * (0.6 + hash(i, k) * 0.5);
        F.post(x + Math.cos(a) * d, y - 0.4, z + Math.sin(a) * d, h * 0.09, h * 0.14, t, 6, c, false, bright);
      }
    };
    const brain = (x, y, z, h, c, i) => { F.rock(x, y - 0.4, z, h * 0.6, c, false, i); };
    F.scatter(640, 56, 10.5, (x, y, z, i) => {
      const h = 1.6 + hash(i, 14) * 3.2, c = CORAL[Math.floor(hash(i, 15) * 6)];
      (i % 3 === 0 ? fan : i % 3 === 1 ? brain : tubes)(x, y, z, h, c, i);
    });
    F.apexes((x, y, z, r, i) => {                 // a coral head as big as a house
      F.post(x, y - 16, z, 4, 3, 22, 8, 0x7a7f9a, true);
      F.post(x, y + 6, z, 3, 5.6, 2.4, 9, 0xc98a94, true);
      F.post(x, y + 8.4, z, 5.6, 1.2, 1.4, 9, 0xff8a7a, false);
      for (let k = 0; k < 6; k++) tubes(x + Math.cos(k) * 3, y + 9, z + Math.sin(k) * 3, 3, CORAL[k], k + i);
    });
    // A whale fell here once: its ribs still stand either side of the way.
    const ribs = (k0, n) => {
      for (let k = 0; k < n; k++) {
        const e = F.line[F.idx(S(k0) + k * 6)], big = 1 - Math.pow(k / (n - 1) * 1.6 - 0.7, 2) * 0.5;
        for (const s of [-1, 1]) {
          let last = null;
          for (let v = 0; v <= 7; v++) {
            const a = v / 7 * 1.36, u = s * (4 + 7.6 * Math.cos(a)) * big, y = -1 + 14 * Math.sin(a) * big;
            const p = [e.p[0] + e.lat[0] * u, e.p[1] + y, e.p[2] + e.lat[2] * u], w = 0.62 - v * 0.06;
            const f = [e.lat[2] * w, 0, -e.lat[0] * w];
            if (last) {
              F.quad2(solid, last[0], last[1], p.map((q, i) => q + f[i]), p.map((q, i) => q - f[i]), v % 2 ? 0xf2ecd8 : 0xe4dcc4);
              const o = (q) => [q[0] + e.lat[0] * s * 0.7, q[1] + 0.35, q[2] + e.lat[2] * s * 0.7];
              F.quad2(solid, last[1], o(last[2]), o(p), p.map((q, i) => q + f[i]), 0xd6ccb0);
              F.quad2(solid, last[0], o(last[2]), o(p), p.map((q, i) => q - f[i]), 0xcabf9f);
            }
            last = [p.map((q, i) => q - f[i]), p.map((q, i) => q + f[i]), p];
          }
        }
      }
    };
    ribs(3.043, 8);
  }
})();
