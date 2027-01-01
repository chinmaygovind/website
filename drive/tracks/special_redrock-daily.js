(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY['redrock-daily'] = { props: props };

  const BANDS = [0xb5522c, 0xc9683c, 0xdc8a56, 0xa84424, 0xe8a273, 0xbd5a32, 0x9c3f22, 0xd27645];

  // The lie of the rock, by gate (`DRIVE_FREE`'s k): how far it stays level to
  // the left, then what it does there, and the same to the right. Above zero is
  // a bank that high to ride up; below is the edge, and the lake.
  const LIE = [
    [0.0, 14, 9, 14, 9], [0.35, 13, 9, 13, 9],
    [0.6, 11, 12, 9, -1], [0.95, 13, 9, 11, -1],          // the sweeper: water inside
    [1.1, 12, -1, 11, -1], [1.75, 13, -1, 12, -1],        // the point: no edge at all
    [2.1, 12, -1, 12, -1], [2.55, 13, -1, 13, -1],
    [2.68, 7.5, -1, 7.5, -1], [2.9, 7.5, -1, 7.5, -1],    // the fin
    [3.0, 13, -1, 13, -1], [3.2, 7, 17, 10, -1], [3.7, 7, 17, 10, -1],   // the bowl
    [4.0, 11, 8, 11, 8], [4.2, 6, 21, 6, 21], [4.8, 6, 21, 6, 21],   // the slot
    [5.0, 11, -1, 11, 7], [5.2, 9, -1, 9, -1], [5.65, 9, -1, 10, -1],    // the beach
    [6.0, 12, -1, 12, -1], [6.5, 13, -1, 13, -1],
    [6.7, 9, 14, 11, -1], [7.0, 12, 8, 12, -1],
    [7.15, 9, -1, 9, 13], [7.5, 9, -1, 9, 13],            // the shoulder: water outside, wall inside
    [7.62, 11, -1, 11, -1], [8.0, 12, -1, 12, -1],        // the top: no edge
    [8.2, 9, -1, 8, 15], [8.36, 10, -1, 8, 13], [8.5, 9, -1, 9, -1],
    [8.75, 13, -1, 13, -1], [8.9, 10, -1, 10, 10], [9.0, 14, 8, 14, 8],
  ];

  function props(ctx) {
    const { shade } = ctx;
    const F = globalThis.DRIVE_LEDGE(ctx, { lie: LIE });
    const { S, WY, smooth, noise, hash } = F;

    const color = (m, up, q) => {
      const j = (hash(Math.round(m[0] * 3), Math.round(m[2] * 3)) - 0.5) * 0.05;
      const y = m[1] - WY + (noise(m[0] / 30, m[2] / 30) - 0.5) * 3;
      if (y < 4.2) return shade(y < 0.6 ? 0xb9a78c : 0xefe3cf, j);      // the high-water ring
      if (up < 0.8) return shade(BANDS[((Math.floor(y / 2.4) % 8) + 8) % 8], j);
      const n = noise(m[0] / 26, m[2] / 26 + 5);
      return shade(n > 0.62 ? 0xe59a68 : n < 0.36 ? 0xc4683c : 0xd88050, j);
    };
    F.sheet(3, 54, 0, 0, true, color);

    // Buttes standing out of the lake.
    F.far(20, 520, (x, z, d) => {
      const n = noise(x / 105 + 3, z / 105) * 0.75 + noise(x / 41, z / 41 + 7) * 0.25;
      const up = smooth(0.52, 0.6, n) * 0.45 + smooth(0.62, 0.68, n) * 0.55;
      return -9 + smooth(88, 118, d) * up * (52 + 34 * noise(x / 60, z / 60));
    }, 9, color);

    // The way is painted on the rock, as it is on the real one: white dashes,
    // between the two black lines everybody's tires have left.
    F.trail(0xfffdf4, 0x8f4a2c, 9, 3, 0.32);
    F.banners(0x0f9fb5, 0xe8453c);

    // Hoodoos: solid, and stood where the short way round would be.
    const hoodoo = (k, u, h) => {
      const p = F.spot(S(k), u), y = F.height(p[0], p[1], 60) - 1;
      let v = 0;
      [[3.0, 2.3, 0.4, 0xb05a38], [2.3, 1.7, 0.3, 0xd89468], [2.1, 1.9, 0.14, 0xa85234], [2.9, 2.5, 0.16, 0xe0a680]]
        .forEach((q) => { F.post(p[0], y + v, p[1], q[0], q[1], h * q[2], 7, q[3], true); v += h * q[2]; });
      F.rock(p[0], y + v, p[1], 2.7, 0xe0a680, false, Math.round(k * 10));
    };
    hoodoo(0.448, -11, 13); hoodoo(0.484, -12.5, 17); hoodoo(0.52, -11, 11);
    hoodoo(2.103, -14, 11); hoodoo(2.158, -14.5, 15);
    hoodoo(3.287, 11.5, 14); hoodoo(3.319, 13, 18);
    F.scatter(260, 60, 14, (x, y, z, i) => {
      const r = 0.7 + hash(i, 14) * 0.8;
      F.post(x, y - 0.3, z, r, r * 0.35, r * 1.3, 5, i % 3 ? 0x6f7a45 : 0x8c8a55, false);
    });
  }
})();
