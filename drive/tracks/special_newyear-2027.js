/*
 * The New Year's daily: a stunt course over Marina Bay at midnight, whose road
 * spells 2027 from above (`special_dailies.NEWYEAR_MOVES`).
 *
 *  * the hotel it starts on the roof of, the drum it bounces off, and the edges
 *    of light and the legs under the rest;
 *  * the year again, standing on a barge to the north, where you can see it;
 *  * the city round the bay, in Singapore's own manner (`singapore/scenery.js`),
 *    cut down to what is seen from the middle of the water.
 *
 * Only the drum and the railing's outer side are solid. The drum is a `skin`
 * bounce: the ribbon's cap is a
 * rectangle, and the round one drawn here is what a car lands on.
 */
(function () {
  if (!globalThis.DRIVE_SCENERY) globalThis.DRIVE_SCENERY = {};
  globalThis.DRIVE_SCENERY['newyear-2027'] = { props: props };

  const TAU = Math.PI * 2;

  function props(ctx) {
    const { solid, bright, col, pal, KIND, shade, mulberry } = ctx;
    const line = ctx.track.line, n = line.length;
    const rnd = mulberry(0x2027);
    let low = Infinity;
    for (const e of line) low = Math.min(low, e.p[1]);
    const SEA = low - pal.below.deck;

    const quad2 = (buf, a, b, c, d, k) => { buf.quad(a, b, c, d, k); buf.quad(d, c, b, a, k); };
    const tri2 = (buf, a, b, c, k) => { buf.tri(a, b, c, k); buf.tri(c, b, a, k); };
    const rod = (buf, a, b, w, k) => {
      const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], m = Math.hypot(d[0], d[1], d[2]) || 1;
      const up = Math.abs(d[1] / m) > 0.9 ? [1, 0, 0] : [0, 1, 0];
      let s = [d[1] * up[2] - d[2] * up[1], d[2] * up[0] - d[0] * up[2], d[0] * up[1] - d[1] * up[0]];
      const sm = Math.hypot(s[0], s[1], s[2]) || 1; s = s.map((v) => v / sm * w);
      const t = [(d[1] * s[2] - d[2] * s[1]) / m, (d[2] * s[0] - d[0] * s[2]) / m, (d[0] * s[1] - d[1] * s[0]) / m];
      for (const v of [s, t]) {
        const P = (p, k2) => [p[0] + v[0] * k2, p[1] + v[1] * k2, p[2] + v[2] * k2];
        quad2(buf, P(a, -1), P(b, -1), P(b, 1), P(a, 1), k);
      }
    };

    hotel();
    drum();
    year();
    decks();
    bay();
    city();

    // ---- the set pieces ------------------------------------------------------
    /** Under the start, as far as the first drop. */
    function hotel() {
      const a = line[0], m = line.findIndex((e) => e.air) - 1, b = line[m];
      const d = [b.p[0] - a.p[0], b.p[2] - a.p[2]], L = Math.hypot(d[0], d[1]), f = [d[0] / L, d[1] / L], W = b.hw + 1, y1 = a.p[1] - 0.9;
      const P = (u, v, y) => [a.p[0] + f[0] * u - f[1] * v, y, a.p[2] + f[1] * u + f[0] * v];
      const c = [[-3, -W], [L, -W], [L, W], [-3, W]];
      for (let k = 0; k < 4; k++) {
        const [u0, v0] = c[k], [u1, v1] = c[(k + 1) % 4], len = Math.hypot(u1 - u0, v1 - v0), o = [(v1 - v0) / len, -(u1 - u0) / len];
        quad2(solid, P(u0, v0, SEA - 2), P(u1, v1, SEA - 2), P(u1, v1, y1), P(u0, v0, y1), k % 2 ? 0x1c2736 : 0x223044);
        const w = (t0, t1, y, h, col2) => { const q = (t, yy) => P(u0 + (u1 - u0) * t + o[0] * 0.15, v0 + (v1 - v0) * t + o[1] * 0.15, yy); quad2(bright, q(t0, y), q(t1, y), q(t1, y + h), q(t0, y + h), col2); };
        w(0, 1, y1 - 1.6, 1.2, 0xe8961c);
        const cols = Math.round(len / 3.2);
        for (let y = SEA + 4; y < y1 - 5; y += 4.2) for (let j = 0; j < cols; j++) {
          if (rnd() < 0.68) w((j + 0.18) / cols, (j + 0.82) / cols, y, 2.3, shade(rnd() < 0.75 ? 0xa07434 : 0x5a6a80, -rnd() * 0.35));
        }
      }
    }

    /** The bounce: a festival drum, lit round the rim. */
    function drum() {
      const cap = line.filter((e) => e.bn);
      if (!cap.length) return;
      const a = cap[0].p, b = cap[cap.length - 1].p, x = (a[0] + b[0]) / 2, z = (a[2] + b[2]) / 2, y = a[1], N = 32;
      // Out to the corners of the rectangle the ribbon collides.
      const r = Math.hypot(Math.hypot(b[0] - a[0], b[2] - a[2]) / 2 + 2, cap[0].hw);
      const P = (k, q, h) => [x + Math.cos(k / N * TAU) * q, h, z + Math.sin(k / N * TAU) * q];
      const ring = (k, r0, y0, r1, y2, c, buf) => quad2(buf || solid, P(k, r0, y0), P(k + 1, r0, y0), P(k + 1, r1, y2), P(k, r1, y2), c);
      for (let k = 0; k < N; k++) {
        col.add(P(k + 1, r, y), P(k, r, y), [x, y, z], KIND.BOUNCE);
        tri2(solid, P(k, r, y), P(k + 1, r, y), [x, y, z], k % 2 ? 0xe6d9b8 : 0xddceaa);
        // A red sun in the middle of the skin, ringed in gold.
        tri2(solid, P(k, r * 0.42, y + 0.06), P(k + 1, r * 0.42, y + 0.06), [x, y + 0.06, z], 0xb01c2c);
        ring(k, r * 0.47, y + 0.07, r * 0.52, y + 0.07, 0xe8961c, bright);
        ring(k, r - 2.4, y + 0.07, r, y + 0.07, 0x96202c);
        ring(k, r + 0.1, y, r + 0.1, y - 1.3, 0xe8961c, bright);
        ring(k, r, y - 1.3, r + 2, y - 7.5, k % 2 ? 0x96202c : 0xac2a36);
        ring(k, r + 2, y - 7.5, r, y - 14, k % 2 ? 0x8a1c26 : 0xa02430);
        ring(k, r + 0.1, y - 14, r + 0.1, y - 15.3, 0xe8961c, bright);
        const m = P(k + 0.5, r + 0.9, y - 3.4); bright.box(m[0], m[1], m[2], 0.7, 0.7, 0.7, 0xfff2cc);
        tri2(solid, P(k, r, y - 15.3), P(k + 1, r, y - 15.3), [x, y - 15.3, z], 0x2a1014);
      }
      for (let k = 0; k < 4; k++) { const q = P(k * N / 4 + 3, r * 0.7, 0); rod(solid, [q[0], SEA - 2, q[2]], [q[0], y - 15, q[2]], 1.1, 0x4a5470); }
    }

    /** The year, on a barge up the bay, in bulbs. */
    function year() {
      const X = 300, Z = -262, K = 1.5, W = 15 * K, H = 42 * K, T = 6 * K, D = 3, Y = SEA + 5;
      const box = (cx, u0, u1, y0, y1) => {
        const x0 = X + cx + u0, x1 = X + cx + u1, F = [[x0, Z - D], [x1, Z - D], [x1, Z + D], [x0, Z + D]];
        for (let k = 0; k < 4; k++) {
          const a = F[k], b = F[(k + 1) % 4], face = k % 2 === 0;
          quad2(face ? bright : solid, [a[0], Y + y0, a[1]], [b[0], Y + y0, b[1]], [b[0], Y + y1, b[1]], [a[0], Y + y1, a[1]], face ? 0xd8850c : 0x8a5a18);
        }
        for (const y of [y0, y1]) quad2(solid, [x0, Y + y, Z - D], [x1, Y + y, Z - D], [x1, Y + y, Z + D], [x0, Y + y, Z + D], 0x7a5018);
        const wide = u1 - u0 > y1 - y0, k = Math.max(2, Math.round((wide ? u1 - u0 : y1 - y0) / 4));
        for (let b = 0; b < k; b++) {
          const t = (b + 0.5) / k, u = wide ? x0 + (x1 - x0) * t : (x0 + x1) / 2, y = wide ? (y0 + y1) / 2 : y0 + (y1 - y0) * t;
          bright.box(u, Y + y, Z + D + 0.2, 1, 1, 0.25, 0xfff2cc);
        }
      };
      const m = H / 2, SEG = { a: [-W, W, H - T, H], g: [-W, W, m - T / 2, m + T / 2], d: [-W, W, 0, T],
        b: [W - T, W, m + T / 2, H - T], c: [W - T, W, T, m - T / 2], e: [-W, -W + T, T, m - T / 2],
        l: [-W, -W + T, T, H - T], r: [W - T, W, T, H - T], s: [W - T, W, 0, H - T] };
      const FIG = { 2: 'abged', 0: 'alrd', 7: 'as' };
      [2, 0, 2, 7].forEach((d, k) => { for (const q of FIG[d]) box((k - 1.5) * 62, ...SEG[q]); });
      solid.box(X, SEA + 1.8, Z, 134, 3.2, 13, 0x2a3048);
      for (const s of [-13.2, 13.2]) bright.box(X, SEA + 3.6, Z + s, 133, 0.35, 0.2, 0xe8961c);
    }

    // ---- what the rest of the course stands on -------------------------------
    function decks() {
      const BACK = 2.6;    // how far the railing's outer side reaches
      const f = (i) => { const a = line[Math.max(0, i - 1)].p, b = line[Math.min(n - 1, i + 1)].p, m = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1; return [(b[0] - a[0]) / m, (b[2] - a[2]) / m]; };
      const at = (i, o, y) => { const e = line[i], d = f(i); return [e.p[0] - d[1] * o, y, e.p[2] + d[0] * o]; };
      const isDeck = (i) => i >= 0 && i < n && !line[i].air && !line[i].skin;
      const tilted = (e) => e.n[1] < 0.85;
      // Legs would come down through a stretch of road lower than this one.
      const over = (x, z, y) => line.some((q) => !q.air && q.p[1] < y - 6 && Math.hypot(q.p[0] - x, q.p[2] - z) < q.hw + 3);
      const roof = line.findIndex((e) => e.air);
      let run = 0;
      for (let i = 0; i < n; i++) {
        const e = line[i];
        if (!isDeck(i)) { run = 0; continue; }
        const y = e.p[1] - 0.6, tall = y - SEA;
        if (isDeck(i + 1)) paint(e, line[i + 1], i);
        if (isDeck(i + 1)) {
          const g = line[i + 1];
          // A strip of light down each edge.
          for (const s of [-1, 1]) {
            const p = (q, u, up) => [q.p[0] + q.lat[0] * s * (q.hw + u) + q.n[0] * up, q.p[1] + q.lat[1] * s * (q.hw + u) + q.n[1] * up, q.p[2] + q.lat[2] * s * (q.hw + u) + q.n[2] * up];
            const wall = s < 0 ? e.wl && g.wl : e.wr && g.wr, lip = (q) => (q.pf ? q.pf[s < 0 ? 0 : q.pf.length - 1][1] : 0);
            const strip = (h, t, u) => quad2(bright, p(e, u, lip(e) + h), p(g, u, lip(g) + h), p(g, u, lip(g) + h - t), p(e, u, lip(e) + h - t), 0xffa820);
            strip(0, 0.7, 0.08);
            // A railing is lit along its top, on both faces, or it is black on black.
            if (wall) {
              strip(1.2, 0.45, 0.1); strip(1.2, 0.45, -0.1);
              // The ground search holds a car up 2.6 units past the edge of a
              // road and a wall only pushes it 1.25, so there is a ledge behind
              // any plain railing. This one is as thick as the ledge. Upright at the
              // back: a slope there throws a car over it onto the road.
              const S = [[0, 1.15], [BACK, 1.15], [BACK, -3.2]];
              for (let k = 0; k < 2; k++) {
                const q = [p(e, S[k][0], S[k][1]), p(g, S[k][0], S[k][1]), p(g, S[k + 1][0], S[k + 1][1]), p(e, S[k + 1][0], S[k + 1][1])];
                quad2(solid, q[0], q[1], q[2], q[3], 0x2a334d);
                col.addQuad(q[0], q[1], q[2], q[3], KIND.WALL);
              }
              const cap = (q) => { const c = [p(q, 0, 1.15), p(q, BACK, 1.15), p(q, BACK, -3.2), p(q, 0, -3.2)]; quad2(solid, c[0], c[1], c[2], c[3], 0x2a334d); col.addQuad(c[0], c[1], c[2], c[3], KIND.WALL); };
              const on = (q) => q && !q.air && (s < 0 ? q.wl : q.wr);
              if (!on(line[i - 1])) cap(e);
              if (!on(line[i + 2])) cap(g);
            }
          }
          // Low decks float on a hull.
          if (tall < 16 && !tilted(e)) {
            const w = Math.min(e.hw, g.hw) - 0.6, y1 = g.p[1] - 0.6;
            for (const s of [-1, 1]) {
              quad2(solid, at(i, s * w, y), at(i + 1, s * w, y1), at(i + 1, s * (w - 2.5), SEA - 1.5), at(i, s * (w - 2.5), SEA - 1.5), 0x1e2538);
              if (i % 2 === 0) quad2(bright, at(i, s * (w - 0.35), y - 1.2), at(i + 1, s * (w - 0.35), y1 - 1.2), at(i + 1, s * (w - 0.6), y1 - 1.8), at(i, s * (w - 0.6), y - 1.8), 0x3a74c8);
            }
          }
        }
        if (tall < 16 && !tilted(e) && (!isDeck(i - 1) || !isDeck(i + 1))) {
          const w = e.hw - 0.6;
          quad2(solid, at(i, -w, y), at(i, w, y), at(i, w - 2.5, SEA - 1.5), at(i, -w + 2.5, SEA - 1.5), 0x1a2032);
        }
        // Tall ones stand on trussed legs.
        if ((tall >= 16 || tilted(e)) && i > roof && !e.bn) {
          if (run++ % 8 === 0) {
            const w = tilted(e) ? 4 : e.hw * 0.72;
            // Behind the wall, never on the side that is driven.
            const out = tilted(e) ? (e.lat[1] < 0 ? -1 : 1) : 0;
            const o = out * 7, top = tilted(e) ? e.p[1] - 3 : y;
            const L = at(i, o - w, SEA - 2), Rr = at(i, o + w, SEA - 2);
            if (over(L[0], L[2], top) || over(Rr[0], Rr[2], top)) continue;
            const lift = tilted(e) ? 0 : w * Math.hypot(e.lat[0], e.lat[2]) * e.lat[1];
            rod(solid, L, [L[0], top - lift, L[2]], 0.8, 0x4a5470);
            rod(solid, Rr, [Rr[0], top + lift, Rr[2]], 0.8, 0x4a5470);
            for (let h = SEA + 1; h + 7 < top - Math.abs(lift); h += 8) {
              rod(solid, [L[0], h, L[2]], [Rr[0], h + 7, Rr[2]], 0.3, 0x3c4560);
              rod(solid, [Rr[0], h, Rr[2]], [L[0], h + 7, L[2]], 0.3, 0x3c4560);
            }
          }
        } else run = 0;
      }
    }

    /** Red margins, a dashed middle, and lines of light round the wall. */
    function paint(e, g, i) {
      if (e.bp || g.bp || e.bn || g.bn) return;
      const at = (q, u) => {
        let r = 0;
        if (q.pf) for (let k = 0; k + 1 < q.pf.length; k++) if (u >= q.pf[k][0] && u <= q.pf[k + 1][0]) r = q.pf[k][1];
        return [0, 1, 2].map((k) => q.p[k] + q.lat[k] * u * q.hw + q.n[k] * (r + 0.06));
      };
      const band = (buf, u0, u1, c) => { const q = [at(e, u0), at(g, u0), at(g, u1), at(e, u1)]; quad2(buf, q[0], q[1], q[2], q[3], c); };
      const w = 2.6 / e.hw;
      // A curled edge is red to the lip; a flat one has a margin, but not round
      // the inside of a corner so tight that its stations meet there.
      const curl = (q, k) => q.p.map((v, m) => v + q.lat[m] * q.pf[k][0] * q.hw + q.n[m] * (q.pf[k][1] + 0.1));
      const same = e.pf && g.pf && e.pf.length === g.pf.length && !e.wrad;
      if (same) for (let k = 0; k + 1 < e.pf.length; k++) {
        if (Math.max(e.pf[k][1], e.pf[k + 1][1]) < 0.4) continue;
        // Split on the road's own diagonal: a twisted panel split on the other
        // one goes under the tarmac.
        const c = shade(i % 8 < 4 ? 0x7e1734 : 0x96203f, Math.min(k, e.pf.length - 2 - k) * -0.02);
        tri2(solid, curl(e, k), curl(e, k + 1), curl(g, k + 1), c);
        tri2(solid, curl(e, k), curl(g, k + 1), curl(g, k), c);
      }
      for (const s of [-1, 1]) {
        const step = Math.hypot(...[0, 1, 2].map((k) => (g.p[k] + g.lat[k] * s * g.hw) - (e.p[k] + e.lat[k] * s * e.hw)));
        if (step < 1.2 || (same && e.pf[s < 0 ? 0 : e.pf.length - 1][1] > 0.4)) continue;
        band(solid, s < 0 ? -0.98 : 0.98 - w, s < 0 ? -0.98 + w : 0.98, 0x96203f);
      }
      if (e.wrad) {
        // The back of the wall is what is seen of the 0 from everywhere else.
        const back = (q, u, o) => [0, 1, 2].map((k) => q.p[k] + q.lat[k] * u * q.hw - q.n[k] * o);
        const strip = (buf, u0, u1, o, c) => quad2(buf, back(e, u0, o), back(g, u0, o), back(g, u1, o), back(e, u1, o), c);
        strip(solid, -1, 1, 1.5, i % 2 ? 0x232b42 : 0x2a334d);
        for (const u of [-0.82, 0.74]) strip(bright, u, u + 0.08, 1.6, 0xffa820);
        if (i % 4) strip(bright, -0.5, 0.5, 1.6, i % 8 < 4 ? 0x7a1a30 : 0x5c1024);
      }
      if (e.wrad) for (const u of [-0.45, 0, 0.45]) band(bright, u - 0.012, u + 0.012, u ? 0xd8901c : 0x3a74c8);
      else if (i % 4 < 2) band(solid, -0.018, 0.018, 0xe8e4d8);
    }

    // ---- on the water --------------------------------------------------------
    function bay() {
      const spots = (pal.fireworks && pal.fireworks.spots) || [];
      for (const s of spots) {
        if (s.land) continue;
        const e = line[Math.round(s.at * (n - 1))];
        const x = e.p[0] + e.lat[0] * s.off, z = e.p[2] + e.lat[2] * s.off;
        solid.box(x, SEA + 0.9, z, 10, 1.9, 5, 0x6a2a26);
        solid.box(x, SEA + 2.9, z, 9.5, 0.12, 4.6, 0x4d525c);
        for (let u = -3; u <= 3; u++) solid.box(x + u * 2.4, SEA + 3.9, z, 0.8, 1, 3, 0x23262c);
        for (const u of [-9, 9]) bright.box(x + u, SEA + 4, z, 0.35, 0.35, 0.35, 0xff5030);
      }
      // Bumboats, watching.
      for (let k = 0; k < 16; k++) {
        const a = k / 16 * TAU + 0.2, r = 345 + rnd() * 40, x = 270 + Math.cos(a) * r, z = -20 + Math.sin(a) * r, t = rnd() * TAU;
        const p = (u, v, y) => [x + Math.cos(t) * u - Math.sin(t) * v, SEA + y, z + Math.sin(t) * u + Math.cos(t) * v];
        const h = [[-7, 1.6, 1.8], [-3, 2.2, 1.5], [3, 2.2, 1.6], [8, 0.1, 2.9]];
        for (let j = 0; j < 3; j++) for (const s of [-1, 1]) {
          quad2(solid, p(h[j][0], s * h[j][1], h[j][2]), p(h[j + 1][0], s * h[j + 1][1], h[j + 1][2]), p(h[j + 1][0] * 0.9, s * h[j + 1][1] * 0.6, -0.5), p(h[j][0] * 0.9, s * h[j][1] * 0.6, -0.5), [0x7a2a22, 0x22507a, 0x2f6a4a][k % 3]);
        }
        quad2(bright, p(-5.5, -1.9, 2.2), p(3.5, -1.9, 2.2), p(3.5, -1.9, 3.6), p(-5.5, -1.9, 3.6), 0x9a6420);
        quad2(bright, p(-5.5, 1.9, 2.2), p(3.5, 1.9, 2.2), p(3.5, 1.9, 3.6), p(-5.5, 1.9, 3.6), 0x9a6420);
        quad2(solid, p(-6.2, -2.3, 3.8), p(4.2, -2.3, 3.8), p(4.2, 2.3, 3.8), p(-6.2, 2.3, 3.8), 0x8a3426);
        for (let u = -6; u <= 4; u += 2) { const q = p(u, 2.2, 3.5); bright.box(q[0], q[1], q[2], 0.2, 0.2, 0.2, 0xffd070); }
      }
    }

    // ---- the city --------------------------------------------------------------
    function city() {
      const CX = 270, CZ = -20, LAND = SEA + 3.4;
      // The shore: straight quays, meeting at corners, never nearer than 425.
      const M = 28, shoreR = [];
      for (let k = 0; k < M; k++) shoreR.push(425 + [0, 16, 6, 24, 10, 30, 4][k % 7]);
      const S = (k, o) => { const a = k / M * TAU, r = shoreR[((k % M) + M) % M] + o; return [CX + Math.cos(a) * r, CZ + Math.sin(a) * r]; };
      /** A place on the shore: `a` in turns, clockwise from east, `o` inland. */
      const place = (a, o) => {
        const v = ((a % 1) + 1) % 1 * M, k = Math.floor(v), t = v - k, p = S(k, o), q = S(k + 1, o);
        const x = p[0] + (q[0] - p[0]) * t, z = p[1] + (q[1] - p[1]) * t, m = Math.hypot(q[0] - p[0], q[1] - p[1]);
        const u = [(q[0] - p[0]) / m, (q[1] - p[1]) / m];
        return { x, z, u, v: [u[1], -u[0]] };          // u along the shore, v inland
      };
      const v3 = (p, y) => [p[0], y, p[1]];
      for (let k = 0; k < M; k++) {
        const a = S(k, 0), b = S(k + 1, 0), a2 = S(k, 20), b2 = S(k + 1, 20), a3 = S(k, 640), b3 = S(k + 1, 640);
        quad2(solid, v3(a, LAND), v3(b, LAND), v3(b2, LAND), v3(a2, LAND), 0x6a6862);
        quad2(solid, v3(a2, LAND), v3(b2, LAND), v3(b3, LAND), v3(a3, LAND), 0x23262e);
        quad2(solid, v3(a, LAND), v3(b, LAND), v3(b, SEA - 2), v3(a, SEA - 2), 0x34363c);
        quad2(bright, v3(S(k, -0.2), LAND - 0.5), v3(S(k + 1, -0.2), LAND - 0.5), v3(S(k + 1, -0.2), LAND - 1), v3(S(k, -0.2), LAND - 1), 0x6a4414);
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]), c = Math.round(L / 13);
        for (let j = 0; j < c; j++) {
          const t = (j + 0.5) / c, p = place((k + t) / M, 4), q = place((k + t) / M, 15);
          solid.box(p.x, LAND + 2.4, p.z, 0.16, 2.4, 0.16, 0x4a4e58);
          bright.box(p.x, LAND + 5, p.z, 0.6, 0.45, 0.6, 0xffcf80);
          if (rnd() < 0.7) tree(q.x + rnd() * 3, q.z + rnd() * 3, 6 + rnd() * 4);
        }
      }

      const pane = (a, b, nx, nz, t0, t1, y0, y1, c, o) => {
        const s = o || 0.15, P = (t, y) => [a[0] + (b[0] - a[0]) * t + nx * s, y, a[1] + (b[1] - a[1]) * t + nz * s];
        quad2(bright, P(t0, y0), P(t1, y0), P(t1, y1), P(t0, y1), c);
      };

      // Clockwise in turns from east. The start looks at 0.86, the big jump at
      // 0.81 and the finish at 0.5, where the hotel is.
      const taken = [];
      const claim = (a, w) => taken.push([a, w]);
      const free = (a, w) => !taken.some(([b, u]) => { let d = Math.abs(((a - b) % 1 + 1) % 1); d = Math.min(d, 1 - d); return d < w + u; });
      sands(0.52);
      wheel(0.665);
      shells(0.33);
      trees(0.42);

      // Towers in ranks, tallest ahead of the start, each rank showing over the
      // one in front of it.
      const crowd = (a) => { let d = Math.abs(((a % 1) + 1) % 1 - 0.85); d = Math.min(d, 1 - d); return Math.max(0, 1 - d / 0.17); };
      const ranks = [[34, 0.0205, 0], [84, 0.0175, 1], [140, 0.0165, 2]];
      for (const [o, step, rank] of ranks) for (let a = rank * 0.007; a < 1 - step * 0.5; a += step) {
        const j = a + (rnd() - 0.5) * step * 0.3, cr = crowd(j), out = o + rnd() * 16;
        if (!free(j, rank ? 0.004 : 0.012)) continue;
        if (rank === 2 && cr < 0.05 && rnd() < 0.35) continue;
        const p = place(j, out);
        const w = 11 + rnd() * 8, d = 10 + rnd() * 6;
        // Low and cream on the old waterfront, to the north.
        if (rank === 0 && j > 0.96 || rank === 0 && j < 0.12) { heritage(p, 17 + rnd() * 6, 9, 13 + rnd() * 8, rnd() < 0.6); continue; }
        if (rank === 0 && cr < 0.3) { block(p, w * 1.35, d, 16 + rnd() * 24); continue; }
        tower(p, w * 0.86, d, (38 + rnd() * 44) + cr * (54 + rnd() * 74) + rank * 14 * (0.4 + cr), rnd());
      }

      /** An upright's corners: a box, a chamfered box or a round one. */
      function plan(p, w, d, kind) {
        const pts = [];
        if (kind === 0) for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) pts.push([u * w, v * d]);
        else if (kind === 1) for (const [u, v] of [[-0.6, -1], [0.6, -1], [1, -0.5], [1, 1], [-1, 1], [-1, -0.5]]) pts.push([u * w, v * d]);
        else for (let k = 0; k < 10; k++) pts.push([Math.cos(k / 10 * TAU) * w * 0.9, Math.sin(k / 10 * TAU) * w * 0.9]);
        return pts.map(([u, v]) => [p.x + p.u[0] * u + p.v[0] * v, p.z + p.u[1] * u + p.v[1] * v]);
      }
      /** The sides of `P` that can be seen from the water. */
      function sides(P, fn) {
        let cx = 0, cz = 0;
        for (const q of P) { cx += q[0] / P.length; cz += q[1] / P.length; }
        for (let k = 0; k < P.length; k++) {
          const a = P[k], b = P[(k + 1) % P.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
          let nx = (b[1] - a[1]) / L, nz = -(b[0] - a[0]) / L;
          const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
          if (nx * (mx - cx) + nz * (mz - cz) < 0) { nx = -nx; nz = -nz; }
          const dx = CX - mx, dz = CZ - mz, dm = Math.hypot(dx, dz);
          if ((nx * dx + nz * dz) / dm < -0.45) continue;
          fn(a, b, nx, nz, L);
        }
      }
      function shell(P, y0, y1, c, buf) {
        sides(P, (a, b, nx) => quad2(buf || solid, v3(a, y0), v3(b, y0), v3(b, y1), v3(a, y1), shade(c, nx * 0.05)));
        for (let k = 1; k + 1 < P.length; k++) tri2(solid, v3(P[0], y1), v3(P[k], y1), v3(P[k + 1], y1), 0x20242c);
      }

      function tower(p, w, d, h, r) {
        const P = plan(p, w, d, Math.floor(r * 7.99) % 3), y1 = LAND + h, face = Math.floor(rnd() * 3);
        shell(P, LAND, y1, [0x1a2a36, 0x1d2632, 0x223040, 0x181f2a][Math.floor(rnd() * 4)]);
        const lamp = [[0x4a5f78, 0x8a6a34], [0x7a5a2c, 0x55647a], [0x5a7088, 0x4a5a6c]][Math.floor(rnd() * 3)];
        if (face === 0) {
          // Offices: whole floors lit or dark.
          const f = 4.4, lit = [];
          for (let y = LAND + 5; y < y1 - 5; y += f) lit.push([y, rnd() < 0.62, shade(lamp[rnd() < 0.8 ? 0 : 1], -rnd() * 0.35)]);
          sides(P, (a, b, nx, nz) => lit.forEach(([y, on, c]) => { if (on) pane(a, b, nx, nz, 0.04, 0.96, y, y + 2.5, c); }));
        } else if (face === 1) {
          // A shaft drawn in vertical lines of light.
          const c = [0x8a96a8, 0x9a8458, 0x5a7aa8][Math.floor(rnd() * 3)];
          sides(P, (a, b, nx, nz, L) => {
            const k = Math.max(1, Math.round(L / 3.6));
            for (let s = 0; s <= k; s++) pane(a, b, nx, nz, Math.max(0, s / k - 0.03), Math.min(1, s / k + 0.03), LAND + 4, y1 - 1, shade(c, -0.25 - (s % 2) * 0.25));
            for (let y = LAND + 6; y < y1 - 4; y += 6.5) if (rnd() < 0.3) pane(a, b, nx, nz, 0.1, 0.35 + rnd() * 0.55, y, y + 2, shade(lamp[1], -0.3), 0.1);
          });
        } else {
          // A hotel: a grid of warm rooms.
          sides(P, (a, b, nx, nz, L) => {
            const k = Math.max(2, Math.round(L / 3.2));
            for (let y = LAND + 5; y < y1 - 5; y += 5) {
              let from = -1;
              for (let s = 0; s <= k; s++) {
                const on = s < k && rnd() < 0.6;
                if (on && from < 0) from = s;
                if (!on && from >= 0) { pane(a, b, nx, nz, (from + 0.15) / k, (s - 0.15) / k, y, y + 2.2, shade(lamp[rnd() < 0.6 ? 1 : 0], -rnd() * 0.3)); from = -1; }
              }
            }
          });
        }
        const crown = rnd();
        if (crown < 0.5) {
          const c = [0x5a8ab0, 0xb08a40, 0x9a9aa0, 0x3a5ab8, 0x6a3a9a, 0x2a9a8a][Math.floor(rnd() * 6)];
          sides(P, (a, b, nx, nz) => pane(a, b, nx, nz, 0, 1, y1 - 4, y1 - 0.6, c, 0.2));
        } else if (crown < 0.75 && h > 60) {
          const Q = P.map((q) => [p.x + (q[0] - p.x) * 0.62, p.z + (q[1] - p.z) * 0.62]);
          shell(Q, y1, y1 + h * 0.13, 0x232c3a);
          sides(Q, (a, b, nx, nz) => pane(a, b, nx, nz, 0, 1, y1 + h * 0.13 - 3, y1 + h * 0.13 - 0.5, 0x9a8a5a, 0.2));
        } else if (h > 90) {
          rod(solid, [p.x, y1, p.z], [p.x, y1 + h * 0.18, p.z], 0.5, 0x8a8e94);
          bright.box(p.x, y1 + h * 0.18, p.z, 0.8, 0.8, 0.8, 0xc01010);
        }
      }

      function block(p, w, d, h) {
        const P = plan(p, w, d, 0), c = [0x34363b, 0x3b3a38, 0x2f3236, 0x403c36, 0x3a3e44][Math.floor(rnd() * 5)];
        shell(P, LAND, LAND + h, c);
        sides(P, (a, b, nx, nz, L) => {
          pane(a, b, nx, nz, 0.03, 0.97, LAND + 0.4, LAND + 3.4, shade(0x8a5a1c, -rnd() * 0.3));
          const k = Math.max(2, Math.round(L / 3));
          for (let y = LAND + 5.4; y < LAND + h - 2.6; y += 4.4) for (let s = 0; s < k; s++) {
            if (rnd() < 0.42) pane(a, b, nx, nz, (s + 0.2) / k, (s + 0.8) / k, y, y + 2, shade(rnd() < 0.6 ? 0x7a5a2c : 0x55647a, -rnd() * 0.3));
          }
        });
        solid.box(p.x, LAND + h + 1, p.z, 3, 1, 2.4, 0x3a3c40);
      }

      /** Floodlit cream stone: a colonnade, two cornices and a tiled roof. */
      function heritage(p, w, d, h, tiled) {
        const P = plan(p, w, d, 0), y1 = LAND + h, hc = LAND + h * 0.6;
        shell(P, LAND, y1, 0x5c4a2c, bright);
        sides(P, (a, b, nx, nz, L) => {
          const k = Math.max(3, Math.round(L / 3.4));
          for (let s = 0; s < k; s++) {
            pane(a, b, nx, nz, (s + 0.3) / k, (s + 0.7) / k, LAND + 0.4, hc - 1.4, 0x1c140c, 0.1);
            pane(a, b, nx, nz, (s + 0.32) / k, (s + 0.68) / k, hc + 1.2, y1 - 1.6, 0x241a0e, 0.1);
          }
          for (let s = 0; s <= k; s++) {
            const t = s / k;
            bright.box(a[0] + (b[0] - a[0]) * t + nx, (LAND + hc) / 2, a[1] + (b[1] - a[1]) * t + nz, 0.42, (hc - LAND) / 2, 0.42, 0x9a8458);
          }
          for (const [y, o] of [[hc, 1.5], [y1 - 0.5, 0.9]]) {
            const q = [[a[0] + nx * o, y, a[1] + nz * o], [b[0] + nx * o, y, b[1] + nz * o]];
            quad2(bright, q[0], q[1], [q[1][0], y + 0.8, q[1][2]], [q[0][0], y + 0.8, q[0][2]], 0xa8946a);
            quad2(bright, q[0], q[1], v3(b, y), v3(a, y), 0x6a5a3a);
          }
        });
        if (!tiled) { dome(bright, p.x, y1, p.z, 6, 7, 0x4a6048); return; }
        const Q = (s, t) => [p.x + p.u[0] * s * w * 0.6, y1 + 5.5, p.z + p.u[1] * s * w * 0.6];
        const E = P.map((q) => [p.x + (q[0] - p.x) * 1.05, y1, p.z + (q[1] - p.z) * 1.05]);
        quad2(solid, E[0], E[1], Q(1), Q(-1), 0xa84a30); quad2(solid, E[2], E[3], Q(-1), Q(1), 0x8a3a26);
        tri2(solid, E[1], E[2], Q(1), 0x94402a); tri2(solid, E[3], E[0], Q(-1), 0x94402a);
      }

      function dome(buf, x, y, z, r, h, c) {
        const N = 12;
        for (let k = 0; k < N; k++) for (let l = 0; l < 4; l++) {
          const q = (i, j) => { const a = i / N * TAU, t = j / 4 * Math.PI / 2; return [x + Math.cos(a) * r * Math.cos(t), y + h * Math.sin(t), z + Math.sin(a) * r * Math.cos(t)]; };
          quad2(buf, q(k, l), q(k + 1, l), q(k + 1, l + 1), q(k, l + 1), shade(c, l * 0.06 + (k % 2) * 0.04));
        }
      }

      function tree(x, z, h) {
        solid.box(x, LAND + h * 0.3, z, 0.4, h * 0.3, 0.4, 0x4a3a2a);
        const g = shade(0x2f6a34, -rnd() * 0.3), r = h * 0.42, N = 6, y = LAND + h * 0.72;
        for (let k = 0; k < N; k++) {
          const q = (i, l) => { const a = i / N * TAU, t = [-1.2, -0.35, 0.5, 1.45][l]; return [x + Math.cos(a) * r * Math.cos(t), y + Math.sin(t) * r * 0.75, z + Math.sin(a) * r * Math.cos(t)]; };
          for (let l = 0; l < 3; l++) quad2(solid, q(k, l), q(k + 1, l), q(k + 1, l + 1), q(k, l + 1), shade(g, l * 0.08 - 0.06));
        }
      }

      /** Marina Bay Sands: three towers, the ship across them, the lotus. */
      function sands(a) {
        claim(a, 0.062);
        const c = place(a, 46), H = 128, U = (s, o, y) => [c.x + c.u[0] * s + c.v[0] * o, LAND + y, c.z + c.u[1] * s + c.v[1] * o];
        for (const s of [-54, 0, 54]) {
          // Each splays out toward the water at its foot.
          const W = 17, prof = (t) => -9 - 15 * Math.pow(1 - t, 2.4), N = 10;
          for (let k = 0; k < N; k++) {
            const t0 = k / N, t1 = (k + 1) / N, y0 = t0 * H, y1 = t1 * H;
            quad2(solid, U(s - W, prof(t0), y0), U(s + W, prof(t0), y0), U(s + W, prof(t1), y1), U(s - W, prof(t1), y1), 0x263444);
            for (const m of [-W, W]) quad2(solid, U(s + m, prof(t0), y0), U(s + m, 10, y0), U(s + m, 10, y1), U(s + m, prof(t1), y1), 0x1c2632);
          }
          for (let y = 5; y < H - 3; y += 3.9) {
            const o = prof(y / H) - 0.3, o1 = prof((y + 1.9) / H) - 0.3;
            for (let k = 0; k < 11; k++) if (rnd() < 0.8) {
              const u0 = s - W + 1 + k * 2.95;
              quad2(bright, U(u0, o, y), U(u0 + 2.3, o, y), U(u0 + 2.3, o1, y + 1.9), U(u0, o1, y + 1.9), shade(rnd() < 0.7 ? 0xa07434 : 0x5a6a80, -rnd() * 0.3));
            }
          }
        }
        const N = 22, X = (t) => -84 + 190 * t, wd = (t) => 13 * (t > 0.8 ? 1 - (t - 0.8) / 0.2 * 0.75 : t < 0.08 ? 0.7 + t * 3.75 : 1), bow = (t) => 5 * Math.sin(t * Math.PI);
        for (let k = 0; k < N; k++) {
          const t = k / N, s = (k + 1) / N;
          const q = (e, m, y) => U(X(e), m * wd(e) - bow(e), H + y);
          quad2(solid, q(t, -1, 6), q(s, -1, 6), q(s, 1, 6), q(t, 1, 6), 0x4a5058);
          for (const m of [-1, 1]) quad2(solid, q(t, m, 6), q(s, m, 6), q(s, m * 0.55, 0), q(t, m * 0.55, 0), 0x8a94a4);
          quad2(solid, q(t, -0.55, 0), q(s, -0.55, 0), q(s, 0.55, 0), q(t, 0.55, 0), 0x3a424e);
          quad2(bright, q(t, -1.01, 5.9), q(s, -1.01, 5.9), q(s, -1.01, 7.1), q(t, -1.01, 7.1), 0xcfe2ff);
          if (k % 2) { const g = q(t, 0.2, 6); solid.box(g[0], g[1] + 1.6, g[2], 0.3, 1.6, 0.3, 0x4a3a2a); dome(solid, g[0], g[1] + 2.6, g[2], 2.2, 2, 0x2f6a34); }
        }
        // The mall along the water, and the museum on its own.
        for (let k = -7; k < 7; k++) {
          const q = (i, o, y) => U(i * 13, o, y);
          quad2(bright, q(k, -36, 0.5), q(k + 1, -36, 0.5), q(k + 1, -36, 6), q(k, -36, 6), shade(0xa86e24, -rnd() * 0.25));
          quad2(solid, q(k, -36, 6), q(k + 1, -36, 6), q(k + 1, -24, 12), q(k, -24, 12), k % 2 ? 0x6a7484 : 0x5a6474);
          quad2(solid, q(k, -24, 12), q(k + 1, -24, 12), q(k + 1, -14, 6), q(k, -14, 6), 0x48505e);
          rod(solid, q(k, -36.4, 0), q(k, -36.4, 6.4), 0.35, 0xb8c0cc);
        }
        const l = place(a + 0.049, 26);
        for (let k = 0; k < 10; k++) {
          const b = k / 10 * TAU, o = [Math.cos(b), Math.sin(b)], h = 17 + (k % 3) * 5, r = 15 + (k % 3) * 3;
          const p = (d, w, y) => [l.x + o[0] * d - o[1] * w, LAND + y, l.z + o[1] * d + o[0] * w];
          quad2(bright, p(3, -1.6, 5), p(3, 1.6, 5), p(r * 0.7, 4.2, 9), p(r * 0.7, -4.2, 9), 0x7a7c86);
          quad2(bright, p(r * 0.7, -4.2, 9), p(r * 0.7, 4.2, 9), p(r, 2, h), p(r, -2, h), 0xb4b6c0);
          quad2(solid, p(3, -1.6, 6), p(3, 1.6, 6), p(r, 2, h), p(r, -2, h), 0x6a7080);
        }
        solid.box(l.x, LAND + 3, l.z, 4, 3, 4, 0x3a3c40);
      }

      function wheel(a) {
        claim(a, 0.034);
        const c = place(a, 34), r = 52, hub = LAND + r + 9, N = 48;
        const P = (k, q, o) => { const t = k / N * TAU; return [c.x + c.u[0] * Math.cos(t) * q + c.v[0] * o, hub + Math.sin(t) * q, c.z + c.u[1] * Math.cos(t) * q + c.v[1] * o]; };
        const hue = [0x5a3ae0, 0x3a5af0, 0x8a3ad0, 0xc03aa0];
        for (const o of [-2, 2]) for (let k = 0; k < N; k++) {
          rod(solid, P(k, r, o), P(k + 1, r, o), 0.6, 0xd8dadc);
          rod(bright, P(k, r - 1.6, o), P(k + 1, r - 1.6, o), 0.45, hue[(k >> 2) % 4]);
          if (k % 2 === 0) rod(bright, [c.x, hub, c.z], P(k, r - 1.6, o), 0.12, shade(hue[(k >> 2) % 4], -0.35));
        }
        for (let k = 0; k < N; k += 2) { const q = P(k, r + 2.4, 0); bright.box(q[0], q[1], q[2], 1.5, 1.2, 1.5, 0xc8d4e4); }
        for (const s of [-1, 1]) for (const o of [-1, 1]) rod(solid, [c.x + c.u[0] * s * r * 0.44 + c.v[0] * o * 8, LAND, c.z + c.u[1] * s * r * 0.44 + c.v[1] * o * 8], [c.x + c.v[0] * o * 3, hub, c.z + c.v[1] * o * 3], 1.2, 0xc8cacc);
        const T = plan({ x: c.x, z: c.z, u: c.u, v: c.v }, 34, 12, 0);
        shell(T, LAND, LAND + 9, 0x3c4654);
        sides(T, (p, q, nx, nz) => pane(p, q, nx, nz, 0.02, 0.98, LAND + 3, LAND + 6.5, 0x8a9ab0));
      }

      /** The Esplanade: two low shells of sunshades, lit from inside. */
      function shells(a) {
        claim(a, 0.05);
        for (const [s, ra, rb, h] of [[-0.021, 34, 24, 21], [0.021, 28, 21, 18]]) {
          const c = place(a + s, 34), U = 36, V = 8;
          const P = (i, j) => { const t = i / U * TAU, f = j / V * Math.PI / 2, q = Math.cos(f), x = Math.cos(t) * q * ra, z = Math.sin(t) * q * rb; return [c.x + c.u[0] * x + c.v[0] * z, LAND + 2 + Math.pow(Math.sin(f), 0.8) * h, c.z + c.u[1] * x + c.v[1] * z]; };
          for (let i = 0; i < U; i++) {
            for (let j = 0; j < V; j++) {
              const A = P(i, j), B = P(i + 1, j), C = P(i + 1, j + 1), D = P(i, j + 1);
              const m = [(A[0] + C[0]) / 2, (A[1] + C[1]) / 2, (A[2] + C[2]) / 2], o = [m[0] - c.x, m[1] - LAND, m[2] - c.z], om = Math.hypot(o[0], o[1], o[2]);
              const tip = [m[0] + o[0] / om * 1.8, m[1] + o[1] / om * 1.8, m[2] + o[2] / om * 1.8];
              quad2(bright, A, B, C, D, shade(0x7a4c14, -j * 0.08));
              const L = (p, t) => [p[0] + (m[0] - p[0]) * t, p[1] + (m[1] - p[1]) * t, p[2] + (m[2] - p[2]) * t];
              const q = [A, B, C, D].map((p) => L(p, 0.16));
              for (let k = 0; k < 4; k++) tri2(solid, q[k], q[(k + 1) % 4], tip, shade(0xa2a6ae, -k * 0.07));
            }
            const A = P(i, 0), B = P(i + 1, 0);
            quad2(bright, A, B, [B[0], LAND, B[2]], [A[0], LAND, A[2]], 0xb0781c);
          }
        }
      }

      /** Gardens by the Bay. */
      function trees(a) {
        claim(a, 0.034);
        for (const [s, o, h] of [[-0.022, 30, 30], [-0.012, 52, 42], [0, 28, 36], [0.01, 58, 48], [0.017, 32, 32], [0.027, 48, 38], [-0.004, 78, 52]]) {
          const p = place(a + s, o), c = [0x7a2aa0, 0xa02a7a, 0x4a3ac0][Math.floor(rnd() * 3)], N = 14, r = h * 0.36;
          for (let k = 0; k < N; k++) {
            const q = (i, d, y) => { const t = i / N * TAU; return [p.x + Math.cos(t) * d, LAND + y, p.z + Math.sin(t) * d]; };
            quad2(bright, q(k, 2.2, 0), q(k + 1, 2.2, 0), q(k + 1, 1.2, h * 0.7), q(k, 1.2, h * 0.7), shade(c, -0.4 + (k % 2) * 0.12));
            rod(bright, q(k, 1.2, h * 0.7), q(k, r * 0.55, h * 0.9), 0.22, c);
            rod(bright, q(k, r * 0.55, h * 0.9), q(k, r, h), 0.2, c);
            quad2(bright, q(k, r * 0.55, h * 0.92), q(k + 1, r * 0.55, h * 0.92), q(k + 1, r, h), q(k, r, h), shade(c, -0.55));
          }
        }
      }
    }
  }
})();
