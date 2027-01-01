(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY['shipwreck-daily'] = { props: props };

  function props(ctx) {
    const { shade, solid, col, KIND } = ctx;
    const line = ctx.track.line;
    // Pools: on the inside of each of the long bends after the first gate, down to the sea.
    const pools = [];
    const F = globalThis.DRIVE_LEDGE(ctx, { steep: 1.3, round: 0.12, bank: 30, dig });
    const { WY, smooth, clamp, noise, hash, quad2 } = F;
    function dig(s, u, x, z) {
      let h = 0;
      for (const p of pools) {
        const d = Math.hypot(x - p[0], z - p[1]) + (noise(x / 5, z / 5) - 0.5) * 4;
        h = Math.min(h, -11 * (1 - smooth(p[2] - 3, p[2] + 1.5, d)) + 0.7 * smooth(p[2] + 7, p[2] + 2, d) * smooth(p[2] - 1, p[2] + 2, d));
      }
      return h;
    }
    // The tide pools are the bends between the first checkpoint and the first jump.
    const gs = F.gates.map((g) => g.si); gs[2] = line.findIndex((e, i) => i > gs[1] && e.air) - 12;
    for (let i = gs[1] + 3; i < gs[2] - 4; i++) {
      const c = line[i].curv || 0;
      let j = i;
      while (j < gs[2] && (line[j].curv || 0) * c > 0) j++;
      if (Math.abs(c) < 1 / 36 || F.L[j] - F.L[i] < 18) { i = Math.max(i, j); continue; }
      const k = (i + j) >> 1, e = line[k], a = line[k - 2].p, b = line[k + 2].p;
      const in_ = Math.sign(((a[0] + b[0]) / 2 - e.p[0]) * e.lat[0] + ((a[2] + b[2]) / 2 - e.p[2]) * e.lat[2]);
      pools.push([e.p[0] + e.lat[0] * in_ * 18, e.p[2] + e.lat[2] * in_ * 18, 9.5]);
      pools.push([e.p[0] - e.lat[0] * in_ * 17, e.p[2] - e.lat[2] * in_ * 17, 5.5]);
      i = j;
    }

    // ---- where she lies ------------------------------------------------------
    const on = line.map((_, i) => i).filter((i) => F.slab[i]), i0 = on[0], i9 = on[on.length - 1];
    let end = i9;
    while (line[end].air) end--;                    // the lip on the bow
    const A = line[i0].p, B = line[end].p, len = Math.hypot(B[0] - A[0], B[2] - A[2]);
    const fx = (B[0] - A[0]) / len, fz = (B[2] - A[2]) / len;
    const sg = Math.sign(-fz * line[i0].lat[0] + fx * line[i0].lat[2]) || 1, rx = -fz * sg, rz = fx * sg;
    const into = (x, z) => [(x - A[0]) * fx + (z - A[2]) * fz, (x - A[0]) * rx + (z - A[2]) * rz];
    const st = on.filter((i) => i <= end).map((i) => ({ x: into(line[i].p[0], line[i].p[2])[0], u: into(line[i].p[0], line[i].p[2])[1], y: line[i].p[1], air: !!line[i].air }));
    const lineY = (x) => {
      let k = 0;
      while (k < st.length - 2 && st[k + 1].x < x) k++;
      return st[k].y + (st[k + 1].y - st[k].y) * clamp((x - st[k].x) / (st[k + 1].x - st[k].x || 1), 0, 1);
    };
    const brk = st.filter((q) => q.air).map((q) => q.x), xa = Math.min(...brk) - 2, xb = Math.max(...brk) + 1;
    const DECK = st[0].y, HOLD = lineY(xb + 14), xr = xb + 66, tip = len + 15;   // xr: the fallen deck starts up
    const BEAM = 21, KEEL = WY - 4;
    const ROLL = { stern: 0.17, bow: -0.1 };
    // x along her, u across, h above her deck, in a half that has rolled its own way.
    const at = (half, x, u, h) => {
      const r = ROLL[half], y0 = half === 'stern' ? DECK : DECK + 1, U = u * Math.cos(r) - h * Math.sin(r);
      return [A[0] + fx * x + rx * U, y0 + u * Math.sin(r) + h * Math.cos(r), A[2] + fz * x + rz * U];
    };
    // Half her width at x, `v` up from the keel to the deck.
    const DEEP = DECK - KEEL;
    const stem = (v) => tip - 17 * Math.pow(1 - v, 1.3);
    const half = (x, v) => {
      const bilge = Math.pow(clamp(v / 0.22, 0, 1), 0.5) * 0.3 + 0.7;
      let w = BEAM * (v < 0.02 ? 0.72 : bilge);
      const aft = clamp((x + 12) / 46, 0, 1);
      w *= 1 - (1 - aft) * (1 - aft) * (0.25 + 0.7 * (1 - v));
      const nose = 84, t = clamp((x - (stem(v) - nose)) / nose, 0, 1);
      return w * (1 - Math.pow(t, 1.5 + 2.1 * v));
    };

    // ---- what she is made of ---------------------------------------------------
    const RUST = [0x7f4025, 0x8a4727, 0x96502b, 0xa35a30, 0xb06637];
    const rust = (x, y) => RUST[Math.floor(clamp(noise(x / 11, y / 13) * 1.1 + (hash(Math.round(x / 4), Math.round(y / 5)) - 0.5) * 0.25 - 0.05, 0, 0.999) * 5)];
    const mix = (a, b, f) => [16, 8, 0].reduce((c, k) => c | Math.round((a >> k & 255) + ((b >> k & 255) - (a >> k & 255)) * f) << k, 0);
    const paint = (x, v, side) => {
      // Rust comes through in clouds, and worst along the deck edge and the waterline.
      const big = noise(x / 19 + side * 9, v * 1.7 + 4), run = noise(x / 5 + side * 31, v * 1.3), j = (hash(Math.round(x * 2), Math.round(v * 40)) - 0.5) * 0.035;
      const gone = smooth(0.42, 0.9, big * 0.75 + run * 0.35 + 0.12 * Math.abs(v - 0.65));
      const coat = v < 0.3 ? 0x7d332c : v < 0.345 ? 0xbdb5a6 : v > 0.93 ? 0x93a0a3 : 0x35454f;
      return shade(mix(coat, rust(x, v * 20), 0.12 + 0.88 * gone), j);
    };
    const PLATE = 4;
    /** One side of a half of her, torn where it broke and holed where the sea got in. */
    function hull(name, x0, x1, torn, wall) {
      const rows = [0, 0.1, 0.22, 0.3, 0.345, 0.5, 0.66, 0.8, 0.93, 1];
      const n = Math.round((x1 - x0) / PLATE);
      for (const sd of [-1, 1]) {
        const X = (i, v) => {
          let x = x0 + (x1 - x0) * i / n;
          if (torn === 'fore' && i >= n - 1) x += (hash(Math.round(v * 30), sd + 5) - 0.7) * 11 + (i === n ? 2 : 0);
          if (torn === 'aft' && i <= 1) x += (hash(Math.round(v * 30), sd + 15) - 0.3) * 11 - (i ? 0 : 2);
          if (name === 'bow') x = Math.min(x, stem(v) - (n - i) * 0.02);
          return x;
        };
        const P = (i, v) => at(name, X(i, v), sd * half(X(i, v), v), (v - 1) * DEEP);
        for (let i = 0; i < n; i++) {
          const x = x0 + (x1 - x0) * (i + 0.5) / n;
          for (let k = 0; k < rows.length - 1; k++) {
            const v = (rows[k] + rows[k + 1]) / 2;
            const hole = k > 1 && k < 8 && x < tip - 40 && x > 12 && noise(x / 9 + sd * 17, v * 4.2) > 0.69;
            if (hole) continue;
            const a = P(i, rows[k]), b = P(i + 1, rows[k]), c = P(i + 1, rows[k + 1]), d = P(i, rows[k + 1]);
            // The same plate from inside is bare and dark.
            const out = paint(x, v, sd), inn = shade(rust(x + 40, v * 20), -0.16);
            const face = (p, q, r, s, k1, k2) => { solid.quad(p, q, r, s, k1); solid.quad(s, r, q, p, k2); };
            if (sd * sg > 0) face(a, b, c, d, out, inn); else face(a, b, c, d, inn, out);
            if (wall && rows[k + 1] > 0.3) col.addQuad(a, b, c, d, KIND.WALL);
          }
          // Her frames, which are what is left where the plate has gone.
          if (i % 2 === 0 && x < tip - 26) {
            for (let k = 1; k < rows.length - 1; k++) {
              const q = (v, d, dx) => at(name, x + dx, sd * (half(x, v) - d), (v - 1) * DEEP);
              const v0 = rows[k], v1 = rows[k + 1], tone = shade(0x5a2f1e, (hash(i, k) - 0.5) * 0.06);
              quad2(solid, q(v0, 0.1, 0), q(v0, 1.3, 0), q(v1, 1.3, 0), q(v1, 0.1, 0), tone);
              solid.quad(q(v0, 1.3, -0.35), q(v0, 1.3, 0.35), q(v1, 1.3, 0.35), q(v1, 1.3, -0.35), tone);
              solid.quad(q(v0, 1.3, 0.35), q(v0, 1.3, -0.35), q(v1, 1.3, -0.35), q(v1, 1.3, 0.35), tone);
            }
          }
        }
      }
    }
    hull('stern', -12, xa + 3, 'fore', false);
    hull('bow', xb - 3, tip, 'aft', true);
    // Runs of rust down from the scuppers.
    for (const name of ['stern', 'bow']) for (const sd of [-1, 1]) for (let k = 0; k < 42; k++) {
      const x = name === 'stern' ? -6 + hash(k, sd + 21) * (xa - 2) : xb + 12 + hash(k, sd + 23) * (tip - xb - 44);
      const v1 = hash(k, 25) > 0.4 ? 0.93 : 0.36 + hash(k, 26) * 0.5, v0 = Math.max(0.06, v1 - 0.2 - hash(k, sd + 27) * 0.4), w = 0.35 + hash(k, 28) * 0.8;
      const p = (dx, v) => at(name, x + dx, sd * (half(x + dx, v) + 0.09), (v - 1) * DEEP), vm = (v0 + v1) / 2, tone = [0x6e331c, 0x9c522a, 0xb5683a][k % 3];
      if ([v0, vm, v1].some((v) => noise(x / 9 + sd * 17, v * 4.2) > 0.6)) continue;            // not across a hole
      quad2(solid, p(-w * 0.6, vm), p(w * 0.6, vm), p(w, v1), p(-w, v1), tone);
      quad2(solid, p(-0.06, v0), p(0.06, v0), p(w * 0.6, vm), p(-w * 0.6, vm), tone);
    }
    // The transom.
    for (let k = 0; k < 6; k++) for (let j = 0; j < 6; j++) {
      const P = (a, b) => at('stern', -12 - 3 * b, (a / 3 - 1) * half(-12, b), (b - 1) * DEEP - 2.6);
      quad2(solid, P(j, k / 6), P(j + 1, k / 6), P(j + 1, (k + 1) / 6), P(j, (k + 1) / 6), paint(j * 7, (k + 0.5) / 6, 3));
    }

    // ---- what is driven on -------------------------------------------------------
    const WORN = [0x86654d, 0x8d6a4f, 0x7e5e49];
    const deckTone = (x, u) => {
      const n = noise(x / 13, u / 7), j = (hash(Math.round(x), Math.round(u)) - 0.5) * 0.05;
      return shade(n > 0.68 ? 0x7a7264 : n > 0.34 ? WORN[Math.floor(hash(Math.round(x / 4), Math.round(u / 4)) * 3)] : 0x8a5235, j);
    };
    function floor(x0, x1, wide, high, roll, tone) {
      const n = Math.ceil((x1 - x0) / PLATE), M = 10;
      const P = (i, j) => {
        const x = x0 + (x1 - x0) * i / n, u = (j / M * 2 - 1) * wide(x);
        return [A[0] + fx * x + rx * u, high(x) + u * Math.tan(roll(x)), A[2] + fz * x + rz * u];
      };
      for (let i = 0; i < n; i++) for (let j = 0; j < M; j++) {
        const a = P(i, j), b = P(i, j + 1), c = P(i + 1, j + 1), d = P(i + 1, j), x = x0 + (x1 - x0) * (i + 0.5) / n;
        quad2(solid, a, b, c, d, tone(x, ((j + 0.5) / M * 2 - 1) * wide(x)));
        col.addQuad(a, b, c, d, KIND.ROAD);
      }
    }
    const level = (r) => () => r;
    floor(-6, xa, (x) => half(x, 1) - 0.1, lineY, (x) => ROLL.stern * smooth(-6, 16, x), deckTone);
    floor(xb, xr, (x) => half(x, 0.5) - 0.6, lineY, level(ROLL.bow), (x, u) => shade(rust(x, u + 50), -0.05 - 0.06 * noise(x / 4, u / 4)));
    floor(xr, len, (x) => Math.min(half(x, 0.75), 9 + 14 * smooth(xr + 10, xr + 40, x)) - 0.5, lineY, level(ROLL.bow), deckTone);
    // The forepeak beyond the lip, under anybody who has jumped.
    for (let i = 0; i < 4; i++) {
      const a = len + (tip - len) * i / 4, b = len + (tip - len) * (i + 1) / 4;
      quad2(solid, at('bow', a, -half(a, 1), 0), at('bow', a, half(a, 1), 0), at('bow', b, half(b, 1), 0), at('bow', b, -half(b, 1), 0), deckTone(a, 3));
    }
    // What is left of the deck over the hold: a strip down each side, and beams between.
    for (let x = xb + 2, k = 0; x < xr + 22; x += PLATE, k++) {
      for (const sd of [-1, 1]) {
        const e = (xx, kk) => half(xx, 1) - 3.2 - 3.4 * hash(kk, sd + 3);
        if (x < xr + 22) quad2(solid, at('bow', x, sd * half(x, 1), 0), at('bow', x, sd * e(x, k), -0.4), at('bow', x + PLATE, sd * e(x + PLATE, k + 1), -0.4), at('bow', x + PLATE, sd * half(x + PLATE, 1), 0), deckTone(x, sd * 15));
      }
      const gate = F.gates.find((g) => g.kind === 'cp' && F.slab[g.si]), gx = gate ? into(gate.p[0], gate.p[2])[0] : -99;
      if (k % 3 || x < xb + 16 || x > xr - 4 || Math.abs(x - gx) < 7) continue;
      const w = half(x, 1), sag = hash(k, 77) > 0.72 ? 0 : 1, cut = sag ? 1 : 0.35;
      for (let j = 0; j < 6; j++) {
        const u0 = -w + 2 * w * cut * j / 6, u1 = -w + 2 * w * cut * (j + 1) / 6, y = (u) => 1.6 * (1 - (u / w) * (u / w)) + 0.4;
        for (const dx of [-0.45, 0.45]) quad2(solid, at('bow', x + dx, u0, y(u0) - 1.5), at('bow', x + dx, u1, y(u1) - 1.5), at('bow', x + dx, u1, y(u1)), at('bow', x + dx, u0, y(u0)), shade(0x6a3822, dx * 0.05));
        quad2(solid, at('bow', x - 0.45, u0, y(u0) - 1.5), at('bow', x + 0.45, u0, y(u0) - 1.5), at('bow', x + 0.45, u1, y(u1) - 1.5), at('bow', x - 0.45, u1, y(u1) - 1.5), 0x4c2818);
      }
    }
    // Bulwarks, where they have not gone over the side.
    function bulwark(name, x0, x1, gone) {
      for (let x = x0; x < x1; x += PLATE) for (const sd of [-1, 1]) {
        if (gone(x, sd)) continue;
        const b = Math.min(x1, x + PLATE), H = name === 'bow' ? 2.6 : 1.9, p = (xx, h) => at(name, xx, sd * (half(xx, 1) + (name === 'bow' ? h * 0.25 : 0)), h);
        quad2(solid, p(x, 0), p(b, 0), p(b, H), p(x, H), paint(x, 0.95, sd));
        col.addQuad(p(x, 0), p(b, 0), p(b, H), p(x, H), KIND.WALL);
      }
    }
    bulwark('stern', -8, xa - 6, (x, sd) => noise(x / 9 + sd * 5, 3) > 0.62);
    bulwark('bow', xr + 22, tip - 9, () => false);

    // A box in her frame: [x0, x1, u0, u1, h0, h1].
    const box = (name, b, tone, hit) => {
      const P = (i, j, k) => at(name, b[i], b[2 + j], b[4 + k]);
      const faces = [[P(0, 0, 0), P(0, 1, 0), P(0, 1, 1), P(0, 0, 1)], [P(1, 1, 0), P(1, 0, 0), P(1, 0, 1), P(1, 1, 1)],
        [P(1, 0, 0), P(0, 0, 0), P(0, 0, 1), P(1, 0, 1)], [P(0, 1, 0), P(1, 1, 0), P(1, 1, 1), P(0, 1, 1)],
        [P(0, 0, 1), P(0, 1, 1), P(1, 1, 1), P(1, 0, 1)], [P(0, 1, 0), P(0, 0, 0), P(1, 0, 0), P(1, 1, 0)]];
      faces.forEach((f, k) => {
        quad2(solid, f[0], f[1], f[2], f[3], typeof tone === 'function' ? tone(k) : shade(tone, (k - 2) * 0.012));
        if (hit && k < 5) col.addQuad(f[0], f[1], f[2], f[3], KIND.WALL);
      });
    };
    // The hatches she is slalomed round, each on the inside of the line's own bend.
    const deck = st.filter((q) => q.x < xa), far = (s) => deck.reduce((m, q) => (q.u * s > m.u * s ? q : m));
    for (const s of [1, -1]) {
      const q = far(s), u1 = q.u - s * 7, u0 = u1 - s * 15, x0 = q.x - 10, x1 = q.x + 10, a = Math.max(-18, Math.min(u0, u1)), b = Math.min(18, Math.max(u0, u1));
      box('stern', [x0, x1, a, b, -1, 2.1], (k) => shade(k > 3 ? 0x2a1c16 : 0xa4603a, (k - 2) * 0.02), true);
      for (let k = 0; k < 5; k++) if (hash(k, s + 8) > 0.35) box('stern', [x0 + k * 4, x0 + k * 4 + 3.7, a - 0.3, b + 0.3, 2.1, 2.5], shade(0x86705a, (hash(k, 4) - 0.5) * 0.1), false);
    }
    // The bridge, gutted at deck level so that the deck runs through it.
    const cream = (x, h, k) => shade(noise(x / 2 + k * 7, h / 5) > 0.6 ? rust(x + k, h) : 0xcfc6b2, (k - 2) * 0.015);
    const BX = 9, BY = 27, GAP = 11.5;
    for (const sd of [-1, 1]) {
      const a = Math.min(sd * GAP, sd * 18.5), b = Math.max(sd * GAP, sd * 18.5);
      for (let k = 0; k < 4; k++) box('stern', [BX + k * 4.5, BX + k * 4.5 + 4.5, a, b, 0, 12], (f) => cream(k * 5 + sd, 3, f), true);
    }
    for (let d = 0; d < 3; d++) {
      const h0 = 12 + d * 5, w = 18.5 - d * 2.6, x0 = BX + d * 2.2, x1 = BY - d * 1.2;
      for (let k = 0; k < 8; k++) {
        const u0 = -w + 2 * w * k / 8, u1 = -w + 2 * w * (k + 1) / 8;
        box('stern', [x0, x1, u0, u1, h0, h0 + 5], (f) => cream(u0 * 2 + d * 9, h0, f), false);
        // Windows, fore and aft; the glass has been gone for years.
        for (const [xx] of [[x0 - 0.06], [x1 + 0.06]]) quad2(solid, at('stern', xx, u0 + 1, h0 + 1.9), at('stern', xx, u1 - 1, h0 + 1.9), at('stern', xx, u1 - 1, h0 + 3.9), at('stern', xx, u0 + 1, h0 + 3.9), 0x1d1a19);
      }
      box('stern', [x0 - 1.4, x1 + 1.4, -w - 1.4, w + 1.4, h0 + 4.8, h0 + 5.2], 0x9a6244, false);
      for (const sd of [-1, 1]) for (let k = 0; k < 3; k++) quad2(solid, at('stern', x0 + 2 + k * 4, sd * (w + 0.06), h0 + 1.9), at('stern', x0 + 4 + k * 4, sd * (w + 0.06), h0 + 1.9), at('stern', x0 + 4 + k * 4, sd * (w + 0.06), h0 + 3.7), at('stern', x0 + 2 + k * 4, sd * (w + 0.06), h0 + 3.7), 0x1d1a19);
    }
    // A tube in her frame, for the funnel, the masts and the booms.
    const tube = (name, p, q, r0, r1, m, tone) => {
      const a = at(name, ...p), b = at(name, ...q), d = [0, 1, 2].map((k) => b[k] - a[k]), L = Math.hypot(...d).valueOf();
      const w = d.map((v) => v / L), s = Math.abs(w[1]) > 0.8 ? [1, 0, 0] : [0, 1, 0];
      const c = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      let e = c(w, s); const le = Math.hypot(...e); e = e.map((v) => v / le); const g = c(w, e);
      const P = (o, r, k) => { const t = k / m * Math.PI * 2; return [0, 1, 2].map((i) => o[i] + r * (Math.cos(t) * e[i] + Math.sin(t) * g[i])); };
      for (let k = 0; k < m; k++) quad2(solid, P(a, r0, k), P(a, r0, k + 1), P(b, r1, k + 1), P(b, r1, k), shade(tone, Math.cos(k / m * 6.28) * 0.06));
    };
    tube('stern', [15, 0, 27], [13.5, 0, 33], 3.2, 3, 10, 0x8d3a28); tube('stern', [13.5, 0, 33], [13, 0, 35.4], 3, 2.9, 10, 0xc9c0ac); tube('stern', [13, 0, 35.4], [12.2, 0, 39], 2.9, 2.8, 10, 0x26211f);
    tube('stern', [22, 0, 27], [22, 0, 45], 0.45, 0.25, 5, 0x8a5234); tube('stern', [22, -5, 39], [22, 5, 39], 0.2, 0.2, 4, 0x8a5234);
    const mx = (far(1).x + far(-1).x) / 2;           // cargo mast between the hatches, off the line of both
    for (const sd of [-1, 1]) {
      tube('stern', [mx, sd * 17, 0], [mx, sd * 15.4, 27], 0.8, 0.5, 6, 0x94532f);
      tube('stern', [mx, sd * 16.6, 5], [mx + 24 * sd, sd * 17, 17], 0.35, 0.2, 5, 0x7c452b);
    }
    tube('stern', [mx, -15.6, 24], [mx, 15.6, 24], 0.45, 0.45, 5, 0x94532f);
    tube('bow', [xr + 34, -14, 0], [xr + 30, -12, 25], 0.7, 0.35, 6, 0x94532f);
    tube('bow', [xr + 32, -12.6, 17], [xr + 32, -4, 19.5], 0.2, 0.2, 4, 0x94532f);
    for (const sd of [-1, 1]) {                       // anchors, run down out of the hawse
      const x = tip - 24, w = half(x, 0.72) + 0.4, h = -0.28 * DEEP;
      box('bow', [x - 0.5, x + 0.5, sd * w - 0.5, sd * w + 0.5, h - 6, h], 0x4a2c20, false);
      box('bow', [x - 2.8, x + 2.8, sd * w - 0.7, sd * w + 0.7, h - 7, h - 5.4], 0x4a2c20, false);
    }

    // ---- the beach -----------------------------------------------------------------
    const shore = Math.sign(into(F.gates[1].p[0], F.gates[1].p[2])[1]) || 1;
    const color = (m, up) => {
      const j = (hash(Math.round(m[0] * 3), Math.round(m[2] * 3)) - 0.5) * 0.025, y = m[1] - WY;
      let pool = 99;
      for (const p of pools) pool = Math.min(pool, Math.hypot(m[0] - p[0], m[2] - p[1]) - p[2]);
      if (pool < 4) return shade(pool < 1 ? 0x4b4a3c : hash(Math.round(m[0]), Math.round(m[2])) > 0.5 ? 0x6b6450 : 0x566046, j * 2);   // rock and weed
      if (y < 2.2) return shade(0x8a7350, j);                     // wet
      if (y < 4.4) return shade(0xa98d62, j);
      return shade((up < 0.86 ? 0xbf9c66 : 0xd4b480), j + Math.sin((m[0] * 0.5 + m[2]) * 0.6 + noise(m[0] / 12, m[2] / 12) * 6) * 0.014);
    };
    F.sheet(3, 54, 0, 0, true, color);
    // Dunes behind the beach, high and close to the sea; nothing but water the other way.
    F.far(20, 620, (x, z, d) => {
      const [along, u] = into(x, z), in_ = u * shore;
      const ridge = 0.5 + 0.5 * Math.sin((x * 0.5 + z * 0.86) / 30 + noise(x / 95, z / 95) * 7);
      const dune = smooth(150, 320, in_) * (26 + 66 * ridge * noise(x / 130 + 4, z / 130)) + 1.5 + smooth(70, 150, in_) * 6;
      const beach = smooth(40, 70, in_ + (noise(along / 60, 3) - 0.5) * 40);
      return -7 + smooth(34, 62, d) * beach * (7 + dune) - (1 - beach) * 3;
    }, 24, (m, up) => shade(m[1] < WY + 3 ? 0xa98d62 : up < 1 ? 0xb98f58 : 0xd9b680, (noise(m[0] / 24, m[2] / 24) - 0.5) * 0.09));
    // The bank of sand the sea has heaped against her.
    for (const sd of [-1, 1]) for (let x = -24; x < tip - 30; x += 8) {
      const w = (xx, k) => half(clamp(xx, -12, tip - 20), 0.2) * smooth(tip + 22, tip - 10, xx) + k * (13 + 9 * noise(xx / 17, sd + 8)) - (k ? 0 : 3);
      const P = (xx, k) => { const u = sd * w(xx, k) + 2; return [A[0] + fx * xx + rx * u, WY + (k ? -1.6 : 1.5 + noise(xx / 12, sd) * 1.3), A[2] + fz * xx + rz * u]; };
      quad2(solid, P(x, 0), P(x + 8, 0), P(x + 8, 1), P(x, 1), shade(0xa48a60, (hash(x, sd) - 0.5) * 0.03));
    }
    // Ruts in the sand and none on the plate.
    for (const i of on) if (!line[i].air) line[i].air = 'plate';
    F.trail(null, 0xa98a5c, 7, 3, 0.3);
    for (const i of on) if (line[i].air === 'plate') delete line[i].air;
    F.trail(0xf6f0dc, null, 13, 3, 0.3);
    F.banners(0xe0662a, 0x1f6f9c);
    // A stack in the crook of the tight one, in courses and undercut by the tide.
    F.apexes((x, y, z, r, i) => {
      let v = -10;
      [[4.6, 4.2, 12], [5.4, 5.6, 5], [5.2, 4.6, 6], [5, 3.6, 7], [3.9, 2, 4]].forEach((q, k) => {
        F.post(x + (hash(i, k) - 0.5), y + v, z + (hash(k, i) - 0.5), q[0], q[1], q[2], 9, k % 2 ? 0x6e5c48 : 0x574a3c, true); v += q[2];
      });
      for (let k = 0; k < 7; k++) { const a = k * 0.9 + i; F.rock(x + Math.cos(a) * 7.4, y - 0.8, z + Math.sin(a) * 7.4, 1.1 + hash(i, k + 3), 0x5a4e40, false, i + k); }
    });
    F.scatter(150, 60, 12.5, (x, y, z, i) => {
      if (i % 5) return F.rock(x, y - 0.5, z, 0.6 + hash(i, 14) * 1.3, i % 3 ? 0x5f5343 : 0x7a6a52, false, i);
      // Plates and frames of her that have washed up.
      const a = hash(i, 15) * 6.28, c = Math.cos(a), s = Math.sin(a), w = 1.6 + hash(i, 16) * 1.8, P = (p, q, v) => [x + c * p - s * q, y + v, z + s * p + c * q];
      quad2(solid, P(-w, -1, -0.3), P(w, -1.2, -0.3), P(w * 0.8, 0.8, 1.3), P(-w, 0.6, 0.9), rust(i, i));
    });
  }
})();
