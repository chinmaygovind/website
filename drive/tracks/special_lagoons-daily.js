(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY['lagoons-daily'] = { props: props };

  function props(ctx) {
    const { shade } = ctx;
    const F = globalThis.DRIVE_LEDGE(ctx, { steep: 1.15, round: 0.11, bank: 30 });
    const { WY, smooth, noise, hash } = F;
    const color = (m, up, q) => {
      const j = (hash(Math.round(m[0] * 3), Math.round(m[2] * 3)) - 0.5) * 0.02, y = m[1] - WY;
      if (y < 1.6) return shade(0xcbb58c, j);                    // wet
      const rip = Math.sin((m[0] * 0.8 + m[2] * 0.45) * 0.5 + noise(m[0] / 15, m[2] / 15) * 7) * 0.018;
      return shade(up < 0.88 ? 0xe9dcc0 : 0xf7f0de, j + rip);
    };
    F.sheet(3, 54, 0, 0, true, color);
    F.build(color);
    // Dunes to the horizon, each with rain standing behind it.
    F.far(18, 560, (x, z, d) => {
      const w = noise(x / 90, z / 90) * 5, r = 0.5 + 0.5 * Math.sin((x * 0.62 + z * 0.78) / 21 + w * 1.6);
      return -5 + smooth(64, 112, d) * (Math.pow(r, 1.6) * 21 * (0.45 + noise(x / 70 + 8, z / 70)) - 1);
    }, 14, color);
    F.trail(null, 0xd2bd92, 7, 3, 0.3);
    F.trail(0x18a7b4, null, 14, 3, 0.3);
    F.banners(0x18a7b4, 0xf0532e);
    // Grass, where a dune has stood still long enough to grow any.
    F.scatter(90, 60, 13, (x, y, z, i) => {
      for (let k = 0; k < 4; k++) {
        const a = hash(i, k) * 6.28, d = hash(k, i) * 0.8;
        F.post(x + Math.cos(a) * d, y - 0.2, z + Math.sin(a) * d, 0.16, 0.02, 0.9 + hash(i, k + 9) * 0.9, 3, k % 2 ? 0x8fa85a : 0x748f48, false);
      }
    });
  }
})();
