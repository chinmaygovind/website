(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY['karst-daily'] = { props: props };

  function props(ctx) {
    const { shade, solid } = ctx;
    const F = globalThis.DRIVE_LEDGE(ctx, { steep: 5, round: 0.2 });
    const { WY, smooth, noise, hash } = F;
    const LIME = [0x9a9c8e, 0xb4b3a2, 0x7f8478, 0xc2bda8], LEAF = [0x3f7a3a, 0x548f3e, 0x2f6636, 0x6aa046];
    const color = (m, up, q) => {
      const j = (hash(Math.round(m[0] * 3), Math.round(m[2] * 3)) - 0.5) * 0.07, y = m[1] - WY;
      if (y < 2.6) return shade(0x4f564c, j);                    // undercut and black at the tide
      if (up < 0.8) {
        const n = noise(m[0] / 5, m[2] / 5);                     // stained in streaks, green on the ledges
        return shade(n > 0.66 ? 0x5a8044 : LIME[Math.floor(hash(Math.round(m[0] / 3), Math.round(m[2] / 3)) * 4)], j);
      }
      const worn = q && Math.abs(q.u) + (noise(m[0] / 8, m[2] / 8) - 0.5) * 6 < 5;
      return shade(worn ? 0xa8966a : LEAF[Math.floor(noise(m[0] / 9, m[2] / 9) * 3.99)], j);
    };
    F.sheet(3, 54, 0, 0, true, color);
    F.build(color);
    F.far(17, 560, (x, z, d) => {
      const n = noise(x / 46 + 3, z / 46) * 0.7 + noise(x / 150, z / 150 + 4) * 0.3;
      return -10 + smooth(76, 104, d) * smooth(0.55, 0.62, n) * (46 + 74 * noise(x / 60 + 2, z / 60));
    }, 26, (m, up) => (up < 0.8 && hash(Math.round(m[0]), Math.round(m[2])) > 0.42 ? color(m, 0, null) : shade(LEAF[Math.floor(noise(m[0] / 30, m[2] / 30) * 3.99)], -0.04)));
    F.trail(0xfffbea, 0x7f6c48, 9, 3, 0.32);
    F.banners(0xe8a21e, 0xd83a30);
    const tree = (x, y, z, h, i) => {
      F.post(x, y - 0.4, z, 0.32, 0.2, h, 4, 0x6a5238, false);
      for (let k = 0; k < 3; k++) F.rock(x + (hash(i, k) - 0.5) * h * 0.5, y + h * (0.75 + k * 0.13), z + (hash(k, i) - 0.5) * h * 0.5, h * (0.42 - k * 0.07), LEAF[(i + k) % 4], false, i + k);
    };
    // A tower in the crook of each hairpin.
    F.apexes((x, y, z, r, i) => {
      let v = -20;
      [[5.6, 4.6, 24], [4.9, 5.2, 7], [4.8, 3.2, 9]].forEach((q, k) => {
        F.post(x, y + v, z, q[0], q[1], q[2], 8, LIME[(k * 2 + 1) % 4], true); v += q[2];
      });
      F.rock(x, y + v - 1.5, z, 4.6, LEAF[1], false, i);
      tree(x + 1, y + v + 2, z, 5, i);
    });
    F.scatter(210, 62, 12.5, (x, y, z, i) => (i % 3 ? F.rock(x, y - 0.4, z, 0.7 + hash(i, 14) * 1.1, LEAF[i % 4], false, i) : tree(x, y, z, 4 + hash(i, 14) * 4, i)));
    // Junks out in the bay, clear of the rock.
    for (let i = 0, put = 0; i < 60 && put < 9; i++) {
      const p = F.spot(hash(i, 41) * F.end, (hash(i, 42) > 0.5 ? 1 : -1) * (62 + hash(i, 43) * 22)), q = F.where(p[0], p[1], 120);
      if (!q || q.d < 58) continue;
      put++;
      const a = hash(i, 44) * 6.28, c = Math.cos(a), s = Math.sin(a), Y = WY + 1;
      const P = (f, u, v) => [p[0] + c * f - s * u, Y + v, p[1] + s * f + c * u];
      const HULL = 0x5a3522, SAIL = 0xb8502a;
      for (const e of [-1, 1]) {
        F.quad2(solid, P(-7, e * 1.6, -1.5), P(6, e * 1.6, -1.5), P(8, e * 0.5, 2.4), P(-8, e * 2.1, 2.8), HULL);
        F.quad2(solid, P(-8, 0, 2.8), P(-8, e * 2.1, 2.8), P(8, e * 0.5, 2.4), P(8, 0, 2.4), 0x8a6238);
      }
      for (const [f, h] of [[2.6, 11], [-3, 13]]) {
        const b = P(f, 0, 0); F.post(b[0], b[1], b[2], 0.2, 0.12, h + 2, 4, 0x4a3020, false);
        for (let k = 0; k < 4; k++) {
          const v0 = 3.4 + (h - 3.4) * k / 4, v1 = 3.4 + (h - 3.4) * (k + 1) / 4 - 0.12, w0 = 3.6 - k * 0.35, w1 = 3.3 - k * 0.45;
          F.quad2(solid, P(f - w0, 0.5, v0), P(f + 1.2, -0.2, v0 + 0.4), P(f + 1.1, -0.2, v1 + 0.4), P(f - w1, 0.5, v1), shade(SAIL, k % 2 * 0.05));
        }
      }
    }
  }
})();
