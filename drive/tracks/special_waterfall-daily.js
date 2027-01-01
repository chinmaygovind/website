(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY['waterfall-daily'] = { props: props };

  function props(ctx) {
    // Ground nobody can see is solid and not drawn: the back of the ridge, the bottom of
    // the gorge under the river, and the cliff inside the block over the cave.
    const unseen = (a, b, c) => {
      const y = Math.max(a[1], b[1], c[1]), z = Math.max(a[2], b[2], c[2]), w = Math.min(a[2], b[2], c[2]), x = (a[0] + b[0] + c[0]) / 3;
      return F && (z < -33 && y < 0 && x > 0 && x < EAST + 30 || Math.abs(x - MX) < 30 && z < 33 && y < TOP - 13 || w > 17 && z < Z0 - 18 && x > WEST + 6 && x < EAST - 6 && y < TOP - 10);
    };
    const shown = Object.create(ctx.solid);
    shown.tri = (a, b, c, k) => { if (!unseen(a, b, c)) ctx.solid.tri(a, b, c, k); };
    const { shade, solid, bright, glass, col, KIND } = ctx, flow = ctx.flow || bright;
    const F = globalThis.DRIVE_LEDGE(Object.assign({}, ctx, { solid: shown }), { steep: 4, round: 0.2, shape: shape });
    const { WY, smooth, noise, hash, quad2, clamp } = F;
    // Everything about the falls is placed off the checkpoint behind them: `X` along
    // the cliff the way the ledge is driven, `Z` out from the rock.
    const g = F.gates[2], X0 = g.p[0], Z0 = g.p[2], FLOOR = g.p[1], TOP = F.gates[1].p[1];
    // ponytail: the lap starts along +x, so the cliff is square to the axes.
    const ROCK = [0x4a4038, 0x3a322d, 0x5a4c3f, 0x332d2a], MOSS = [0x5f8f2c, 0x7aa636, 0x4c7a2a, 0x8fb544];
    const WEST = X0 - 70, EAST = X0 + 34, CW = X0 - 67, CE = X0 + 8;      // the block, and the water on it
    // The river, toward +z: its surface, and where it meets the rock either side. It
    // is a cut in the ground that the lap's first gap goes over.
    const gap = F.line.filter((e) => e.air && Math.abs(e.p[2]) < 1 && e.p[0] < F.gates[1].p[0]), MX = (gap[0].p[0] + gap[gap.length - 1].p[0]) / 2, HEAD = -40, SPRING = TOP + 10;
    const level = (z) => TOP - 5.4 - 1.8 * smooth(HEAD, Z0 + 38, z);
    const bankL = (z) => MX - 14 + 3.5 * smooth(-16, HEAD, z) + 1.6 * Math.sin(z / 7) * smooth(10, 24, Math.abs(z)) * (1 - smooth(60, 84, z)) - (MX - 14 - CW) * smooth(14, 66, z);
    const bankR = (z) => MX + 14 - 4 * smooth(-16, HEAD, z) + 1.6 * Math.sin(z / 6 + 2) * smooth(10, 24, Math.abs(z)) * (1 - smooth(60, 84, z)) + (CE - MX - 14) * smooth(14, 70, z);
    // The ground's own unevenness, and the river cut down through it. Nothing within a
    // car's width of the lips is touched, and the bed is a long way down, so a car that
    // misses still goes under and is put back.
    function shape(s, u, x, z) {
      const n = (noise(x / 17, z / 17) - 0.5) * (1.1 + 2.4 * smooth(5, 16, Math.abs(u)));
      if (x < MX - 44 || x > MX + 64 || z > 31 || z < -49 || Math.abs(z) < 11) return n;
      const y = F.where(x, z, 57).y, d = Math.min(x - bankL(z), bankR(z) - x), W = level(z), r = noise(x / 6, z / 6) * 3;
      let h = y + n;
      if (z < 0) {                  // upstream it is a bowl, with the water dropping in at the back
        const up = smooth(-11, -18, z), side = 1 - smooth(22, 40, Math.abs(x - MX));
        h += up * side * (Math.max(h, W + 4 + r + 11 * smooth(1, 13, -d)) - h);
        const head = smooth(HEAD + 2, HEAD - 3, z), notch = smooth(8.5, 5.5, Math.abs(x - MX));
        if (d > 0) h = mixed(W - 30, SPRING - 1.2, head);
        if (z < HEAD - 1) h = mixed(h, notch ? mixed(SPRING + 4 + r, SPRING - 1.2, notch) : Math.max(h, SPRING + 4 + r), head * side);
      } else {
        if (d > 0) h = Math.min(h, W - 30);
        else if (x > WEST + 2) h = mixed(h, Math.max(h, TOP - 1.2 - 0.9 * smooth(16, 21, z)), smooth(11, 15, z));      // solid under the turf
      }
      return h - y;
    }
    function mixed(a, b, t) { return a + (b - a) * t; }
    const front = (x) => Z0 + 38 + 3 * Math.sin((x - X0) / 11) * 0.5 + 2.4 * (noise(x / 9, 4) - 0.5)
      - 10 * smooth(CE, EAST, x);
    const rock = (m, dark) => {      // basalt in beds, moss on whatever holds it
      const bed = Math.floor((m[1] - WY + noise(m[0] / 21, m[2] / 21) * 5) / 4.6);
      const j = (hash(Math.round(m[0]), Math.round(m[2] + m[1])) - 0.5) * 0.06;
      return shade(ROCK[((bed * 7) % 4 + 4) % 4], j - (dark || 0));
    };
    const lit = (m) => (noise(m[0] / 7, m[1] / 5) > 0.6 ? shade(MOSS[2], (hash(Math.round(m[0]), Math.round(m[1])) - 0.5) * 0.06) : rock(m));
    const cave = (x, z) => x > WEST + 2 && x < EAST + 6 && z > Z0 - 30 && z < Z0 + 40;
    const color = (m, up, q) => {
      const y = m[1] - WY, j = (hash(Math.round(m[0] * 3), Math.round(m[2] * 3)) - 0.5) * 0.06;
      if (cave(m[0], m[2]) && y < 40) return shade(noise(m[0] / 5, m[2] / 5) > 0.6 ? 0x3c3c3a : 0x2f2e2d, j);
      if (up < 0.74 && m[2] < 34 && m[1] > level(m[2]) - 9 && m[1] < level(m[2]) + 1.4 && Math.abs(m[0] - MX) < 50) return rock(m, 0.07);
      if (up < 0.74) return noise(m[0] / 6, m[1] / 4 + m[2] / 6) > 0.68 ? shade(MOSS[2], j) : rock(m);
      const a = q ? Math.abs(q.u) + (noise(m[0] / 8, m[2] / 8) - 0.5) * 6 : 20;
      if (y < 24 && m[2] > Z0 + 34) {                       // out on the flat it is black sand, greening over
        return shade(a > 9 && noise(m[0] / 15, m[2] / 15) > 0.5 ? MOSS[Math.floor(noise(m[0] / 7, m[2] / 7) * 3.99)] : y < 3 ? 0x2c2c2e : 0x45444a, j);
      }
      if (a < 4.4) return shade(0x6b5a44, j);               // where the sheep go
      return shade(MOSS[Math.floor(noise(m[0] / 11, m[2] / 11) * 3.99)], j);
    };
    F.sheet(3, 54, 0, 0, true, color);

    // ---- the plateau behind, the plain in front ------------------------------
    F.far(18, 430, (x, z, d) => {
      const n = noise(x / 90 + 3, z / 90), edge = Z0 - 26 + 26 * (noise(x / 60, 9) - 0.5) + 30 * smooth(WEST, WEST - 60, x) * (1 - smooth(WEST - 90, WEST - 190, x)) + Math.max(0, x - X0 - 190) * -0.25;
      const back = 0.5 * smooth(edge + 7, edge - 4, z) + 0.5 * smooth(edge - 15, edge - 27, z);   // in two steps
      const hill = TOP - WY + 8 + 60 * n * smooth(60, 260, edge - z) + 20 * noise(x / 38, z / 38);
      const bar = smooth(0.5, 0.56, noise(x / 52 + 7, z / 30)) * 4.5 + smooth(150, 420, z - Z0) * 6;
      const glen = Math.abs(x - MX) < 9 && z > -130 && z < 0 ? Math.min(hill, SPRING - WY - 3 + 6 * smooth(-70, -130, z)) : hill;
      return -5 + back * smooth(33, 50, d) * (glen + 5) + (1 - back) * smooth(64, 92, d) * (bar + 1.5);
    }, 13, (m, up) => (up < 0.8 ? lit(m) : m[1] - WY > 14 ? color(m, 1, null)
      : shade(noise(m[0] / 30, m[2] / 30) > 0.42 ? MOSS[Math.floor(noise(m[0] / 24, m[2] / 24) * 3.99)] : 0x3f3e43, (hash(Math.round(m[0]), Math.round(m[2])) - 0.5) * 0.05)));

    // ---- the overhang --------------------------------------------------------
    // A patch of rock, `at(i, j)` over nu by nv, roughened but not along its seams.
    const patch = (nu, nv, at, tone, rough, hit) => {
      const P = [];
      for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) {
        const p = at(i / nu, j / nv), r = rough * (i % nu && j % nv ? 1 : 0.3);
        P.push([p[0] + (hash(i * 7 + Math.round(p[1]), j) - 0.5) * r, p[1] + (hash(i, j * 5 + Math.round(p[0])) - 0.5) * r, p[2] + (hash(i * 3, j * 11 + 5) - 0.5) * r]);
      }
      for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        const a = P[i * (nv + 1) + j], b = P[(i + 1) * (nv + 1) + j], c = P[(i + 1) * (nv + 1) + j + 1], d = P[i * (nv + 1) + j + 1];
        quad2(solid, a, b, c, d, tone([0, 1, 2].map((k) => (a[k] + c[k]) / 2)));
        if (hit) { col.addQuad(a, b, c, d, KIND.WALL); col.addQuad(d, c, b, a, KIND.WALL); }
      }
    };
    const mix = (a, b, t) => a + (b - a) * t, dark = (m) => rock(m, 0.1);
    const BACK = Z0 - 16, ROOF = 25, xs = (t) => mix(EAST, WEST, t);
    const roof = (x, z) => FLOOR + ROOF + 3 - 9 * Math.pow(Math.abs((z - Z0 - 10) / 29), 2.2) + 2 * noise(x / 8, z / 8);
    // Back wall, then the roof, then the far end of it.
    patch(20, 6, (u, v) => [xs(u), mix(WY - 2, roof(xs(u), BACK), v), BACK - 3 * Math.sin(v * 3)], dark, 1.6, true);
    patch(20, 8, (u, v) => { const z = mix(BACK, front(xs(u)) - 1, v); return [xs(u), roof(xs(u), z), z]; }, dark, 1.5, false);
    patch(9, 6, (u, v) => { const z = mix(BACK - 8, front(WEST) + 1, u); return [WEST + 2 * Math.sin(u * 5), mix(WY - 2, roof(WEST, z) + 2, v), z]; }, dark, 1.8, true);
    // The brow over the water, and the rock standing either side of it.
    const LIP = level(Z0 + 38), brow = (x) => mix(TOP - 1.2, LIP - 1.5, smooth(CW - 1.6, CW + 1.4, x) * (1 - smooth(CE - 1.4, CE + 1.6, x)));
    // Columns across the top of the block that keep to the river's banks.
    const cols = (z) => {
      const l = bankL(z), r = bankR(z), c = [WEST - 24, WEST - 12, WEST, mix(WEST, l - 1.6, 0.5), l - 1.6, l + 1.4];
      for (let i = 1; i < 8; i++) c.push(mix(l + 1.4, r - 1.4, i / 8));
      return c.concat([r - 1.4, r + 1.6, mix(r + 1.6, EAST, 0.33), mix(r + 1.6, EAST, 0.66), EAST + 1]);
    };
    const NC = cols(0).length - 1, edgeX = cols(Z0 + 38);
    patch(NC - 2, 5, (u, v) => { const x = edgeX[2 + Math.round(u * (NC - 2))]; return [x, mix(roof(x, front(x)) - 2.4, brow(x), v), front(x) - 1.6 * (1 - v) + (x > CW && x < CE ? -0.5 : 1.5 * Math.sin(v * 3.1))]; }, lit, 1.2, false);
    const side = (x0, x1, nu, foot) => patch(nu, 12, (u, v) => {
      const x = mix(x0, x1, u); return [x, mix(WY - 3, roof(x, front(x)), v), front(x) + foot * (1 - v)];
    }, lit, 1.4, false);
    side(WEST - 2, CW, 2, 5);
    // The far flank runs back into the cliff.
    patch(10, 16, (u, v) => {
      const z = mix(front(WEST), Z0 - 34, u); return [WEST - 24 * Math.sin(u * 1.5) - 5 * (1 - v), mix(WY - 3, TOP - 2, v), z];
    }, lit, 1.8, false);
    // The near one has the way in through it: a pillar outside, an arch over.
    const IN = Z0 + 14.5;
    side(CE, EAST, 7, 3);
    patch(6, 8, (u, v) => { const x = mix(CE, EAST, u); return [x, mix(WY - 3, roof(x, IN), v), IN]; }, dark, 1.2, true);
    patch(3, 8, (u, v) => { const z = mix(IN, front(EAST), u); return [EAST + 2 * Math.sin(u * 3), mix(WY - 3, roof(EAST, z), v), z]; }, lit, 1.3, false);
    patch(3, 8, (u, v) => { const z = mix(IN, front(CE), u); return [CE, mix(WY - 3, roof(CE, z), v), z]; }, dark, 1.3, false);
    patch(9, 5, (u, v) => { const z = mix(Z0 - 34, front(EAST), u); return [EAST + 2 * Math.sin(u * 3) - 2 * v, mix(roof(EAST, Math.max(z, BACK)), TOP - 2.3, v), z]; }, lit, 1.5, false);
    // The turf on top of it.
    patch(NC, 9, (u, v) => {
      const z = mix(Z0 - 36, Z0 + 38, v), x = cols(z)[Math.round(u * NC)], d = Math.min(x - bankL(z), bankR(z) - x);
      const y = mix(TOP - 1.2 - 0.4 * (1 - v), level(z) - 1.5, smooth(-1.6, 1.4, d));
      return [x, v === 1 ? brow(x) : y, mix(Z0 - 36, x < WEST ? mix(front(WEST), Z0 - 34, (WEST - x) / 24) : front(x), v)];
    }, (m) => (m[1] < TOP - 2.6 ? rock(m, 0.04) : shade(MOSS[Math.floor(noise(m[0] / 9, m[2] / 9) * 3.99)], (hash(Math.round(m[0]), Math.round(m[2])) - 0.5) * 0.06)), 0.7, false);

    // ---- the water -----------------------------------------------------------
    // Unlit, so these are linear. `tint` runs from deep water through glassy to white.
    const TINT = [0x0c2c33, 0x2c6a7c, 0x80bdd6, 0xc8e8f5, 0xffffff];
    const tint = (t) => {
      const q = clamp(t, 0, 0.9999) * 4, i = Math.floor(q), f = q - i, a = TINT[i], b = TINT[i + 1];
      return [16, 8, 0].reduce((c, s) => c | Math.round(mix((a >> s) & 255, (b >> s) & 255, f)) << s, 0);
    };
    // A sheet of it over `at(i, j)`, toned by `tone(i, j)` at the corners.
    const pour = (nu, nv, at, tone, buf) => {
      for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        (buf || bright).quadV(at(i, j), at(i, j + 1), at(i + 1, j + 1), at(i + 1, j), tone(i, j), tone(i, j + 1), tone(i + 1, j + 1), tone(i + 1, j));
      }
    };
    // A streak of foam: long, thin at both ends, never straight.
    const streak = (at, w, n, t) => pour(2, n, (i, j) => at(j / n, (i - 1) * w * Math.pow(Math.sin(Math.PI * j / n), 0.7)), (i) => tint(i === 1 ? t : t - 0.18));
    // The river runs on into the rock on both sides, so there is no edge to see.
    const ZN = 34, rz = (j) => mix(HEAD - 1, Z0 + 38, j / ZN);
    const wide = (z) => 1.5 + 11 * (1 - smooth(11, 18, Math.abs(z))), rx = (i, z) => mix(bankL(z) - wide(z), bankR(z) + wide(z), i / 12);
    const end = (x, z) => (z > Z0 + 20 ? mix(Z0 + 20, front(x) + 0.5, (z - Z0 - 20) / 18) : z);
    const fast = (x, z) => 0.04 + 0.24 * noise(x / 3.5, z / 13) + 0.27 * smooth(Z0 + 4, Z0 + 38, z) + 0.3 * smooth(HEAD + 12, HEAD, z);
    const run = (t) => Math.round(255 * clamp(t, 0, 1)) << 16 | 0xff00;
    pour(12, ZN, (i, j) => { const z = rz(j), x = rx(i, z); return [x, level(z), end(x, z)]; },
      (i, j) => { const z = rz(j), x = rx(i, z); return run(fast(x, z) + 0.14 * smooth(4, 0, Math.min(x - bankL(z), bankR(z) - x))); }, flow);
    for (let i = 0; i < 80; i += 3) {
      const edge = true, z0 = mix(HEAD + 3, Z0 + 26, hash(i, 31)), len = 4 + 11 * hash(i, 32), a = edge ? (i % 2 ? 0.045 : 0.955) : 0.08 + 0.84 * hash(i, 33);
      streak((t, w) => {
        const z = Math.min(z0 + len * t, Z0 + 37), x = mix(bankL(z), bankR(z), a) + 0.35 * Math.sin(t * 4 + i) + w;
        return [x, level(z) + 0.1, end(x, z)];
      }, 0.09 + 0.3 * hash(i, 34) * hash(i, 35), 4, 0.64 + 0.3 * hash(i, 36));
    }
    // Rocks standing in it, with the water heaped against them and trailing off behind.
    for (let i = 0; i < 15; i++) {
      const z = i < 5 ? -33 + i * 4.5 + 3 * hash(i, 41) : mix(18, Z0 + 28, hash(i, 41)), a = i < 5 ? (i % 2 ? 0.8 : 0.14) + 0.1 * hash(i, 42) : 0.06 + 0.88 * hash(i, 42);
      const r = 0.9 + 1.5 * hash(i, 43), x = mix(bankL(z), bankR(z), a), y = level(z);
      F.rock(x, y - 0.5, z, r, ROCK[i % 4], false, i + 900);
      for (const s of [-1, 1]) streak((t, w) => {
        const q = z - r * 1.15 + t * (r * 3 + 4);
        return [mix(bankL(q), bankR(q), a) + s * r * (0.35 + 0.75 * Math.sin(Math.min(1, t * 2.2) * 1.57)) * (1 - 0.3 * t) + w, y + 0.12, q];
      }, 0.14 + 0.06 * r, 5, 0.9);
    }
    // The water above the cascade, going back up the glen.
    pour(2, 6, (i, j) => [MX - 6.4 + 6.4 * i, SPRING + 0.16 * (6 - j), HEAD - 34 + j * 5.67], (i, j) => run(0.3 + 0.06 * j), flow);

    // A fall from `lip` down to `foot`: two sheets, one behind the other, that the
    // shader tears and runs downward. `open(x, v)` is how ragged.
    const fall = (x0, x1, lip, foot, edge, n, throwOut, open) => {
      const N = 14, V = (j) => Math.pow(j / N, 1.7), X = (c) => mix(x0, x1, c / n);
      for (let L = 1; L >= 0; L--) pour(n, N, (c, j) => {
        const v = V(j), x = X(c), fold = (noise(x / 2.3 + L * 31, v * 2 + L * 7) - 0.5) * 2.6;
        return [x, mix(lip, foot, v) + 0.02 * (L ? -1 : 1), edge(x) + 0.4 + throwOut * Math.sqrt(v) + (fold - L * 1.5) * smooth(0, 0.25, v)];
      }, (c, j) => {
        const v = V(j), b = (q) => Math.round(255 * clamp(q, 0, 0.98));
        return b((lip - foot) * v / 64) << 16 | b(open(X(c), v)) << 8 | b(v);
      }, flow);
    };
    // Something round and low: churned water, or the mist over it.
    const puff = (buf, x, y, z, r, h, lo, hi, seed) => {
      const P = (k, v) => {
        const a = k / 7 * Math.PI * 2, q = v * 1.57, j = 1 + 0.25 * (hash(seed + (k % 7), v * 2 | 0) - 0.5);
        return [x + Math.cos(a) * r * Math.cos(q) * j, y + h * Math.sin(q), z + Math.sin(a) * r * 0.75 * Math.cos(q) * j];
      };
      for (let k = 0; k < 7; k++) for (let m = 0; m < 2; m++) {
        const c = mix(lo, hi, m / 2), d = mix(lo, hi, (m + 1) / 2);
        buf.quadV(P(k + 1, m / 2), P(k, m / 2), P(k, (m + 1) / 2), P(k + 1, (m + 1) / 2), tint(c), tint(c), tint(d), tint(d));
      }
    };
    const splash = (x0, x1, y, edge, n, r) => {
      for (let i = 0; i < n * 2; i++) {     // tall and pale against the fall, low and white in front of it
        const back = i < n, k = i % n, x = mix(x0, x1, (k + hash(i, 71)) / n), q = r * (0.6 + 0.8 * hash(i, 72)) * (back ? 1.25 : 0.85);
        puff(bright, x, y - 0.4, edge(x) + (back ? -0.2 : 0.9) * r + (hash(i, 73) - 0.5) * r, q, q * (back ? 1.1 + 1.1 * hash(i, 74) : 0.3 + 0.25 * hash(i, 74)), back ? 0.92 : 0.7, back ? 0.84 : 1, i);
      }
    };
    const DOOR = X0 - 54.4;                           // where the lap goes through: it is thinner there
    fall(CW + 0.2, CE - 0.2, LIP, WY, front, 34, 5.5, (x, v) => 0.3 + 0.28 * smooth(9, 4, Math.abs(x - DOOR)) * smooth(0.25, 0.5, v) * (1 - smooth(0.8, 0.95, v)));
    splash(CW + 1, CE - 1, WY + 0.9, (x) => front(x) + 6, 30, 3.4);
    fall(MX - 6.5, MX + 6.5, SPRING, level(HEAD), (x) => HEAD + 1.5 + 0.5 * Math.sin(x), 8, 1.8, () => 0.3);
    splash(MX - 6, MX + 6, level(HEAD), () => HEAD + 4, 7, 1.5);
    // And out across the pool in broken rings.
    for (let k = 0; k < 8; k++) for (let i = 0; i < 13; i++) {
      if (hash(i, k + 120) < 0.12 + k * 0.07) continue;
      const a0 = (i + hash(i, k + 130) * 0.6) / 13, span = (0.7 + 0.8 * hash(i, k + 140)) / 13, d = 9 + k * 4.2;
      streak((t, w) => {
        const a = (0.12 + 0.76 * (a0 + span * t)) * Math.PI, e = d + w + 0.5 * Math.sin(a * 9 + k);      // half an ellipse round the foot
        return [(CW + CE) / 2 + Math.cos(a) * (37 + e * 0.5), WY + 1.15, front(MX) + 4 + Math.sin(a) * e];
      }, (0.5 - k * 0.035) * (0.5 + hash(i, k + 150)), 5, 1 - k * 0.045);
    }

    // ---- what is standing about ------------------------------------------------
    F.trail(0xfffdf2, null, 10, 3, 0.3);
    F.banners(0xd8352c, 0x1f5fc0);
    F.scatter(60, 62, 12.5, (x, y, z, i) => {
      if (!cave(x, z) && !(z < -8 && Math.abs(x - MX) < 46)) F.rock(x, y - 0.4, z, 0.6 + hash(i, 14) * 1.2, i % 3 ? ROCK[i % 4] : MOSS[i % 4], false, i);
    });
  }
})();
