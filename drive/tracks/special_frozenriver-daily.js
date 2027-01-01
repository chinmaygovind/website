(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY['frozenriver-daily'] = { props: props };

  function props(ctx) {
    const { shade, solid, pal } = Object.assign({ pal: ctx.track.pal }, ctx);
    const line = ctx.track.line, N = line.length;
    // `pal.lie` counts from the back of the grid, which scenery's line leaves out.
    const G = ctx.track.gates[0];
    let g0 = 0;
    for (let i = 1; i < 40; i++) {
      const d = (k) => Math.hypot(line[k].p[0] - G.p[0], line[k].p[2] - G.p[2]);
      if (d(i) < d(g0)) g0 = i;
    }
    const off = G.si - g0, rows = pal.lie.map((r) => [Math.max(0, r[0] - off), ...r.slice(1)]);
    // Every hole in the ice: a lead, or the one with a long drop, which is the waterfall.
    const holes = [];
    for (let i = 1; i < N; i++) {
      if (line[i].air && !line[i - 1].air) holes.push([i, i]);
      if (line[i].air) holes[holes.length - 1][1] = i;
    }
    const fall = holes.reduce((a, b) => {
      const d = (h) => line[h[0] - 1].p[1] - line[Math.min(N - 1, h[1] + 1)].p[1];
      return d(b) > d(a) ? b : a;
    });
    const foot = line[fall[1] + 1].p[1];
    const lieAt = line.map((e, i) => {
      let k = 0;
      while (k < rows.length - 2 && rows[k + 1][0] < i) k++;
      const a = rows[k], b = rows[k + 1], t = Math.max(0, Math.min(1, (i - a[0]) / (b[0] - a[0] || 1)));
      return [a, b, t * t * (3 - 2 * t)];
    });
    const ix = new Map(line.map((e, i) => [e, i]));
    const SNOWED = [];
    const SOFT = 13;                                   // the pipe's curve: height is e * e / SOFT

    const F = globalThis.DRIVE_LEDGE(ctx, {
      side, shape: (s, u, x, z) => {
        const a = Math.abs(u);
        return (noise(x / 15, z / 15) - 0.5) * (0.7 * smooth(8, 14, a) + 5 * smooth(25, 34, a)) + (noise(x / 5, z / 5) - 0.5) * 3 * smooth(25, 32, a);
      },
    });
    const { WY, smooth, noise, hash } = F;
    const rim = (x, z) => WY + 74 + 40 * noise(x / 60, z / 60 + 3) + 26 * noise(x / 170 + 5, z / 170);

    /** The cross-section, one side: `w` level, then ice up to `h`, a ledge, and the cliff. */
    function bank(a, w, h, top) {
      const e = a - w;
      if (e <= 0) return 0;
      let y, c;
      if (h < 0) { y = -Math.min(40, e * e * 1.1); c = e - 12; } else {
        const e1 = Math.sqrt(h * SOFT);
        y = e < e1 ? e * e / SOFT : h + (e - e1) * 0.22;
        c = e - e1 - 4.5;
      }
      if (c <= 0) return y;
      const t = Math.min(1, c / 15);
      // Up in two lifts, with a ledge between them for the snow.
      const f = t < 0.42 ? t * 1.28 : t < 0.6 ? 0.54 + (t - 0.42) * 0.25 : 0.585 + (t - 0.6) * 1.04;
      return y + (top - y) * f + Math.max(0, c - 15) * 0.3;
    }
    function side(s, u, e, along) {
      const i = ix.get(e.e), a = Math.abs(u), k = u < 0 ? 1 : 3, L = lieAt[i];
      const top = Math.max(40, rim(e.x + u * e.rx, e.z + u * e.rz) - e.y);
      let y = bank(a, L[0][k], L[0][k + 1], top) * (1 - L[2]) + bank(a, L[1][k], L[1][k + 1], top) * L[2];
      if (e.e.air) {
        const fl = i >= fall[0] && i <= fall[1], w = L[0][k];
        // Off the falls it is a drop; in a lead it is the river.
        y = fl ? Math.max(y - (e.y - foot) * (1 - smooth(w + 10, w + 18, a)), foot - e.y) : y - 42 * (1 - smooth(w + 1, w + 6, a));
      }
      const past = Math.max(s + along - F.L[F.n - 1], -s - along - 24);
      return y + 60 * smooth(20, 38, past);
    }

    const at = (q) => {                                // the station a point belongs to
      let a = 0, b = N - 1;
      while (b - a > 1) { const m = (a + b) >> 1; if (F.L[m] <= q.s) a = m; else b = m; }
      return a;
    };
    const mix = (a, b, t) => [16, 8, 0].reduce((o, h) => o | Math.round(((a >> h) & 255) * (1 - t) + ((b >> h) & 255) * t) << h, 0);
    const seep = (s, k) => noise(s / 13, k * 9) > 0.6;
    const ROCK = [0x96683e, 0xb8844e, 0x825636, 0xc8965a, 0xa0703f, 0xd2a468], SNOW = 0xf0f4f6;
    const rock = (m, rel, j) => {
      const b = (m[1] + m[0] * 0.16 + noise(m[0] / 18, m[2] / 18) * 11) / 4.6;
      const c = ROCK[Math.floor(hash(Math.floor(b), 3) * 6)];
      return shade(mix(mix(c, 0x6a5f6c, 0.34), c, smooth(14, 36, rel)), j);        // the sun only gets so far down
    };
    const color = (m, up, q) => {
      const j = (hash(Math.round(m[0] * 3), Math.round(m[2] * 3)) - 0.5) * 0.06, a = Math.abs(q.u), i = at(q), rel = m[1] - line[i].p[1];
      const L = lieAt[i], k = q.u < 0 ? 1 : 3, h = L[L[2] > 0.5 ? 1 : 0][k + 1], w = L[L[2] > 0.5 ? 1 : 0][k];
      if (h > 0 && a < w + Math.sqrt(h * SOFT) + 1 && rel < h + 1.5) {
        if (rel < 0.9) return shade(0xe6f0f5, j * 0.6);
        return shade(mix(0x7fbcc6, 0xdcebee, Math.min(1, rel / 13) * 0.6 + noise(m[0] / 6, m[1] / 3 + m[2] / 6) * 0.5), j);
      }
      if (h < 0 && a < w + 2 && up > 0.5) return shade(mix(0x9fd0d2, 0xe6f0f2, noise(m[0] / 7, m[2] / 7)), j);
      if (up > 0.74) return shade(SNOW, j * 0.5);
      if (rel < 1) return shade(0x6fb0ba, j);           // cut ice, going down into the water
      const top = Math.max(0, h) + 7 + 17 * noise(q.s / 5, k + 20);        // where a spring has run down and frozen
      if (up < 0.74 && seep(q.s, k) && rel < top) return shade(mix(0x8cc4d2, 0xe4f1f4, noise(q.s / 1.7, m[1] / 9 + k)), j);
      return rock(m, rel, j);
    };
    F.sheet(3, 43, 0, 0, true, color);
    F.sheet(9, 84, 37, 1.5, false, color);
    // The country the gorge is cut through.
    F.far(16, 420, (x, z, d) => {
      const y = rim(x, z) - WY + Math.max(0, d - 44) * 0.3;
      return d < 70 ? -20 : y + 1 + smooth(80, 119, d) * Math.pow(noise(x / 120 + 2, z / 120), 2) * 120;
    }, 15, (m, up) => {
      const j = (hash(Math.round(m[0]), Math.round(m[2])) - 0.5) * 0.06;
      return up < 0.8 || noise(m[0] / 22, m[2] / 22) > 0.62 ? rock(m, 60, j) : shade(SNOW, j);
    });

    // Black water. Each stretch is one level sheet on the ground's own grid, laid over every
    // cell that dips below it, so it always runs on under the ice and the rock.
    const WET = 0x0e3138, CELL = 3, deep = (i) => lieAt[i][0][2] < 0 || lieAt[i][0][4] < 0 || lieAt[i][1][2] < 0 || lieAt[i][1][4] < 0;
    const water = [];
    for (const h of holes) {
      if (h !== fall) water.push([h[0] - 7, h[1] + 7, Math.min(line[h[0] - 1].p[1], line[Math.min(N - 1, h[1] + 1)].p[1]) - 2.6]);
    }
    for (let i = 0; i < N; i++) if (deep(i)) {
      const a = i;
      while (i < N - 1 && deep(i + 1)) i++;
      water.push([a - 4, i + 4, line[a].p[1] - 1.9]);
    }
    for (const [a, b, y] of water) {
      const run = line.slice(Math.max(0, a), b + 1), xs = run.map((e) => e.p[0]), zs = run.map((e) => e.p[2]), low = new Map();
      const dips = (i, j) => {
        const k = i * 4096 + j;
        if (!low.has(k)) low.set(k, F.height(i * CELL, j * CELL, 46) < y + 0.05);
        return low.get(k);
      };
      for (let i = Math.floor((Math.min(...xs) - 36) / CELL); i * CELL < Math.max(...xs) + 36; i++) {
        for (let j = Math.floor((Math.min(...zs) - 36) / CELL); j * CELL < Math.max(...zs) + 36; j++) {
          const x = (i + 0.5) * CELL, z = (j + 0.5) * CELL;
          let near = 0, d = Infinity;
          for (let k = 0; k < N; k++) {
            const q = (line[k].p[0] - x) ** 2 + (line[k].p[2] - z) ** 2;
            if (q < d) { d = q; near = k; }
          }
          if (d > 36 * 36 || near < a || near > b || !(dips(i, j) || dips(i + 1, j) || dips(i, j + 1) || dips(i + 1, j + 1))) continue;
          const P = (m, n) => [(i + m) * CELL, y, (j + n) * CELL];
          F.quad2(solid, P(0, 0), P(0, 1), P(1, 1), P(1, 0), WET);
        }
      }
    }

    // The river: Windy Road's ice (`mudColor` in trackmesh.js), painted on the very
    // quads that are slippery. Where snow lies across it the tires bite again.
    const glass = (s, u) => {
      const streak = noise(s / 26, u * 4.2 + 11), deep = Math.max(0, noise(s / 12 + 500, u * 1.3 + 3) - 0.5) * 2;
      const edge = Math.max(0, (Math.abs(u) - 0.74) / 0.26);
      const snow = Math.min(1, edge * edge * 1.1 + Math.min(0.3, Math.max(0, noise(s / 5 + 70, u * 2.4) - 0.78) * 2.2));
      return shade(mix(mix(mix(0x5fa9d8, 0xbfe6f8, streak * streak), 0x2f6fa8, deep * 0.8), 0xf4f9fd, snow), -0.13 * (1 - snow));
    };
    const wide = (i) => [1, 3].map((k) => { const L = lieAt[i]; return Math.min(12, L[0][k] * (1 - L[2]) + L[1][k] * L[2] + 0.8); });
    const ACROSS = 16, drift = SNOWED.map((q) => q.map((k) => F.idx(F.S(k))));
    for (let i = 0; i < N - 1; i++) {
      if (line[i].air || line[i + 1].air || drift.some((q) => i >= q[0] && i < q[1])) continue;
      const A = wide(i), B = wide(i + 1);
      const P = (f, v) => {                        // v from -1 to 1 across, f along to the next station
        const a = line[i], b = line[i + 1], k = v < 0 ? 0 : 1, u = v * (A[k] * (1 - f) + B[k] * f);
        return [0, 1, 2].map((n) => (a.p[n] + a.lat[n] * u) * (1 - f) + (b.p[n] + b.lat[n] * u) * f + (n === 1 ? 0.12 : 0));
      };
      for (let j = 0; j < ACROSS; j++) {
        const v = j / ACROSS * 2 - 1, w = v + 2 / ACROSS;
        for (const f of [0, 0.5]) solid.quad(P(f, v), P(f, w), P(f + 0.5, w), P(f + 0.5, v), glass(i + f, v + 1 / ACROSS));
      }
      for (const v of [-1, 0]) ctx.col.addQuad(P(0, v), P(0, v + 1), P(1, v + 1), P(1, v), ctx.KIND.ICE);
    }

    // Curtains of ice down the cliffs, and the big one that is the waterfall itself.
    const spike = (x, y, z, r, len, c) => F.post(x, y - len, z, r * 0.05, r, len, 5, c, true, ctx.bright);
    const WATER = [0xb4dbe4, 0x8cc4d2, 0xd3e9ee, 0xa0cfda];
    for (let s = 10, k = 0; s < F.end; s += 1.25, k++) for (const c of [1, 3]) {
      const i = F.idx(s), sg = c < 2 ? -1 : 1, q = lieAt[i][0];
      if (!seep(s, c) || hash(k, 52 + c) > 0.7 || line[i].air) continue;
      const u0 = q[c] + (q[c + 1] < 0 ? 12 : Math.sqrt(q[c + 1] * SOFT) + 4.5)  + 1.2 + hash(k, 54 + c) * 2.6, p = F.spot(s, sg * u0);
      const y = F.height(p[0], p[1], 40), len = 5 + hash(k, 60 + c) * 9;
      spike(p[0], y + 0.4, p[1], 0.8 + hash(k, c + 5) * 0.8, len, WATER[k % 4]);
    }
    {
      const i = fall[0], e = line[i - 1], y = e.p[1];
      for (let n = -12; n <= 12; n++) {
        const x = e.p[0] + e.lat[0] * n * 1.25 , z = e.p[2] + e.lat[2] * n * 1.25, d = 1.6 + hash(n + 40, 8) * 1.6, f = line[i + 1].p;
        const t = Math.hypot(f[0] - e.p[0], f[2] - e.p[2]) || 1, len = (y - foot) * (0.72 + hash(n + 40, 9) * 0.3);
        const up = Math.abs(n) > 9 ? (Math.abs(n) - 9) * 2.4 : -1.5;      // solid, so clear of a car going over
        spike(x + (f[0] - e.p[0]) / t * d, y + up, z + (f[2] - e.p[2]) / t * d, 1.3, len + up, WATER[(n + 40) % 4]);
      }
    }

    // Boulders the river brought down: the squeeze, and one each side of it.
    const stone = (k, u, r, n) => {
      const p = F.spot(F.S(k), u), y = F.height(p[0], p[1], 40);
      F.rock(p[0], y - r * 0.25, p[1], r, [0x6f5a46, 0x7f6850, 0x5f5044][n % 3], 'top', n);
      F.rock(p[0], y + r * 0.36, p[1], r * 0.66, SNOW, 'top', n);
      const q = F.spot(F.S(k) + r, u + Math.sign(u) * r * 0.4);      // the small one lies behind, out of the line
      F.rock(q[0], F.height(q[0], q[1], 40) - 1.6, q[1], r * 0.45, 0x75604a, 'top', n + 9);
    };
    [[1.789, 9, 4.6], [1.805, -10.5, 5], [1.855, -8.6, 4.4], [1.9, 8.8, 4.4], [1.916, -11, 5.2], [1.958, -8.8, 4.2], [1.968, 10.5, 4.8]].forEach((b, n) => stone(b[0], b[1], b[2], n));

    // Strings of flags, rim to rim, where the walkers go in and come out.
    const FLAG = [0x2f6fc0, 0xf2f2ee, 0xc8382e, 0x3a8a4a, 0xe8b428];
    for (const k of [0.323, 1.429, 3.05]) {
      const s = F.S(k), A = F.spot(s, -27), B = F.spot(s + 8, 27), y = line[F.idx(s)].p[1] + 29, m = 34;
      const P = (t) => [A[0] + (B[0] - A[0]) * t, y - Math.sin(t * Math.PI) * 7, A[1] + (B[1] - A[1]) * t];
      for (let n = 0; n < m; n++) {
        const a = P(n / m), b = P((n + 0.72) / m), dn = (p) => [p[0], p[1] - 1.5, p[2]];
        F.quad2(ctx.bright, a, b, dn(b), dn(a), FLAG[n % 5]);
      }
    }
    F.banners(0xe0642c, 0xc8382e);
  }
})();
