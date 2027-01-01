(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY['glacier-daily'] = { props: props };

  function props(ctx) {
    const { shade } = ctx;
    const line = ctx.track.line;
    // Bare ice in the hard corners, where the wind has had the snow off it. It
    // is bluer than the rest and it is as slippery as it looks.
    let bend = null;
    const ice = (m, q) => {
      if (!bend) bend = line.map((e, i) => Math.abs(e.curv || 0) > 1 / 36 && !F.slab[i]);
      const i = Math.max(0, Math.min(F.n - 1, Math.round(q.s / F.L[F.n - 1] * (F.n - 1))));
      return bend[i] && Math.abs(q.u) < 12 && F.noise(m[0] / 9, m[2] / 9 + 40) > 0.58;
    };
    const F = globalThis.DRIVE_LEDGE(ctx, { ice, steep: 3.2 });
    const { WY, smooth, noise, hash } = F;
    const BLUE = [0x2f8fc4, 0x53aeda, 0x86cbe8, 0xb4e0f0, 0xd6eef6];
    const color = (m, up, q) => {
      const j = (hash(Math.round(m[0] * 3), Math.round(m[2] * 3)) - 0.5) * 0.05, y = m[1] - WY;
      if (up < 0.8) {                 // cut ice, bluer the deeper it goes
        const d = y / 9 + (noise(m[0] / 7, m[2] / 7) - 0.5) * 2.2;
        return shade(BLUE[Math.max(0, Math.min(4, Math.floor(d)))], j);
      }
      if (q && ice(m, q)) return shade(0x5cc0dc, j * 1.6);
      return shade(noise(m[0] / 24, m[2] / 24 + 5) > 0.6 ? 0xdcebf4 : 0xf4f8fb, j * 0.6);
    };
    F.sheet(3, 54, 0, 0, true, color);
    F.build(color);
    // Bergs with flat tops, and beyond them the mountains.
    F.far(22, 620, (x, z, d) => {
      const n = noise(x / 74 + 3, z / 74), peak = noise(x / 170 + 9, z / 170) * 0.7 + noise(x / 52, z / 52) * 0.3;
      const berg = smooth(0.6, 0.66, n) * (16 + 22 * noise(x / 40, z / 40));
      return -8 + smooth(84, 112, d) * Math.max(berg, d > 119 ? smooth(0.5, 0.85, peak) * 150 : 0);
    }, 9, (m, up) => {
      const y = m[1] - WY;
      return y > 44 ? (up < 0.8 && hash(Math.round(m[0]), Math.round(m[2])) > 0.55 ? 0x6d7f92 : 0xeaf2f8) : color(m, up, null);
    });
    F.trail(0xf2622a, 0xc2d8e6, 10, 3, 0.3);
    F.banners(0xf2622a, 0x1f5fc0);
    // Seracs: blocks of ice left leaning in the middle of the hairpins.
    F.apexes((x, y, z, r, i) => {
      for (let k = 0; k < 5; k++) {
        const a = k * 1.3 + i, d = k ? 3.6 : 0, w = 2.1 + hash(i, k) * 1.3, h = (k ? 11 : 19) + hash(k, i) * 5;
        F.post(x + Math.cos(a) * d, y - 12, z + Math.sin(a) * d, w * 1.3, w * 0.55, h + 12, 5, BLUE[1 + k % 4], true);
      }
    });
    F.scatter(110, 60, 14, (x, y, z, i) => F.rock(x, y - 0.3, z, 0.9 + hash(i, 14) * 1.5, i % 3 ? 0xeaf4fa : 0x9ad2ea, false, i));
  }
})();
