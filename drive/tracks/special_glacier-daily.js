(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY['glacier-daily'] = { props: props };

  function props(ctx) {
    const { shade } = ctx;
    const line = ctx.track.line;
    // Bare ice, where the wind has had the snow off it: the ice road's own paint
    // (`mudColor` in trackmesh.js), and as slippery. In gates, so it stays put.
    const BARE = [[1.697, 1.792], [1.822, 1.994], [3.042, 3.406]], WIDE = 9.5;
    let span = null;
    const bare = (s) => (span = span || BARE.map((b) => b.map(F.S))).some((b) => s > b[0] && s < b[1]);
    const ice = (m, q) => bare(q.s) && Math.abs(q.u) < WIDE;
    const F = globalThis.DRIVE_LEDGE(ctx, { ice, steep: 3.2 });
    const { WY, smooth, noise, hash } = F;
    const BLUE = [0x2f8fc4, 0x53aeda, 0x86cbe8, 0xb4e0f0, 0xd6eef6];
    const color = (m, up, q) => {
      const j = (hash(Math.round(m[0] * 3), Math.round(m[2] * 3)) - 0.5) * 0.05, y = m[1] - WY;
      if (up < 0.8) {                 // cut ice, bluer the deeper it goes
        const d = y / 9 + (noise(m[0] / 7, m[2] / 7) - 0.5) * 2.2;
        return shade(BLUE[Math.max(0, Math.min(4, Math.floor(d)))], j);
      }
      return shade(noise(m[0] / 24, m[2] / 24 + 5) > 0.6 ? 0xdcebf4 : 0xf4f8fb, j * 0.6);
    };
    F.sheet(3, 54, 0, 0, true, color);
    F.build(color);
    const mix = (a, b, k) => [16, 8, 0].reduce((v, sh) =>
      v | Math.round((a >> sh & 255) + ((b >> sh & 255) - (a >> sh & 255)) * k) << sh, 0);
    const glaze = (s, u) => {
      const w = s / 3.5, streak = noise(w / 26, u * 2.6 + 11), deep = Math.max(0, noise(w / 12 + 500, u * 0.8 + 3) - 0.5) * 2;
      const edge = Math.max(0, (Math.abs(u) - 0.66) / 0.34);
      return mix(mix(mix(0x5fa9d8, 0xbfe6f8, streak * streak), 0x2f6fa8, deep * 0.8), 0xf4f9fd,
                 Math.min(1, edge * edge * 1.1 + Math.min(0.3, Math.max(0, noise(w / 5 + 70, u * 1.7) - 0.78) * 2.2)));
    };
    for (let i = 1; i < F.n - 2; i++) {
      if (!bare(F.L[i]) || line[i].air || line[i + 1].air || F.slab[i] || F.slab[i + 1]) continue;
      const N = 14, P = (e, u) => {
        const x = e.p[0] + e.lat[0] * u, z = e.p[2] + e.lat[2] * u;
        return [x, F.height(x, z, 40) + 0.09, z];
      };
      for (let k = 0; k < N; k++) {
        const a = (k / N * 2 - 1) * WIDE, b = ((k + 1) / N * 2 - 1) * WIDE;
        F.quad2(ctx.solid, P(line[i], a), P(line[i], b), P(line[i + 1], b), P(line[i + 1], a),
                glaze(F.L[i], (a + b) / 2 / WIDE));
      }
    }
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
