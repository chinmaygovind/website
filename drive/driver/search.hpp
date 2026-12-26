// A driver described by a few curves along a reference line, and a climb over them.
//
// The driver is closed loop - it steers at a point ahead on its own line - so a change
// to one corner leaves the rest of the lap roughly standing, which is what makes a
// local search on a 7,000-step lap possible at all. Its output is still nothing but
// the five keys a player has, one byte a step.
#pragma once
#include <algorithm>
#include <chrono>
#include <functional>
#include <random>
#include <thread>
#include "engine.hpp"

static double now() { return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count(); }
static inline V3 sub(V3 a, V3 b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
static inline V3 cross(V3 a, V3 b) { return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x}; }
static inline V3 unit(V3 a) { double l = len(a); if (l < 1e-12) return {0, 0, 0}; return {a.x / l, a.y / l, a.z / l}; }

struct Rng { uint64_t s; explicit Rng(uint64_t x) : s(x * 0x9E3779B97F4A7C15ull + 1) {}
  uint64_t n() { s ^= s << 13; s ^= s >> 7; s ^= s << 17; return s; }
  double u() { return (n() >> 11) * (1.0 / 9007199254740992.0); }
  double g() { return std::sqrt(-2 * std::log(1 - u())) * std::cos(6.283185307 * u()); }
  int i(int m) { return m <= 0 ? 0 : (int)(u() * m); } };

constexpr double DS = 1.5;
constexpr int HOLD = 2;                          // decide once a 60Hz frame, like a browser

struct Ref { int N = 0; std::vector<V3> P, L; std::vector<double> V, HT; std::vector<uint8_t> HB;
  std::vector<int> G; std::vector<uint8_t> turn;   // where it passes each gate, and whether it doubles back there
  std::vector<int> cap; };                        // furthest point worth steering at before each gate is credited

/// A line may touch a checkpoint and come back the way it went, so "nearest point on the
/// line" is not progress: nothing may move past a gate that has not been credited.
static void findGates(const World& w, Ref& r) {
  r.G.clear(); r.turn.clear(); r.cap.clear(); int from = 0;
  for (size_t g = 0; g < w.gates.size(); g++) {
    const Gate& q = w.gates[g]; int hit = -1, near = -1; double bs = 1e18, prev = 0; bool has = false;
    for (int i = from; i < r.N; i++) { double s = sideOf(q, r.P[i]), lx = (r.P[i].x - q.p.x) * q.r.x + (r.P[i].z - q.p.z) * q.r.z, dy = r.P[i].y - q.p.y;
      bool in = fabs(s) < 20 && fabs(lx) < q.hw + 4 && dy > -4 && dy < w.ceil_ + 2; if (in && has && prev < 0 && s >= 0) { hit = i; break; } if (in && fabs(s) < bs) { bs = fabs(s); near = i; } has = in; prev = s; }
    int i = hit >= 0 ? hit : near >= 0 ? near : from; if (g + 1 == w.gates.size() && hit < 0) i = std::max(i, r.N - 41);
    V3 a = sub(r.P[i], r.P[std::max(0, i - 8)]), b = sub(r.P[std::min(r.N - 1, i + 14)], r.P[std::min(r.N - 1, i + 2)]);
    bool t = i + 14 < r.N - 40 && dot(unit(a), unit(b)) < .1; r.G.push_back(i); r.turn.push_back(t); r.cap.push_back(t ? std::min(r.N - 1, i + 1) : r.N - 1); from = i; }
}

/// Resample a path (points with speed and time) at DS, with a sideways vector at each point.
static Ref makeRef(const World& w, const std::vector<RefPt>& h, const std::vector<uint8_t>* hb = nullptr) {
  Ref r; std::vector<RefPt> q; std::vector<uint8_t> qh; int m = h.size();
  auto cr = [](double z, double a, double b, double c, double u) { return .5 * (2 * a + (b - z) * u + (2 * z - 5 * a + 4 * b - c) * u * u + (3 * a - z - 3 * b + c) * u * u * u); };
  for (int i = 0; i + 1 < m; i++) { double d = len(sub(h[i + 1].p, h[i].p)); int K = std::max(1, (int)(d / 0.3));
    for (int j = 0; j < K; j++) { double u = (double)j / K; auto &a = h[i], &b = h[i + 1], &z = h[std::max(0, i - 1)], &c = h[std::min(m - 1, i + 2)];
      q.push_back({{cr(z.p.x, a.p.x, b.p.x, c.p.x, u), cr(z.p.y, a.p.y, b.p.y, c.p.y, u), cr(z.p.z, a.p.z, b.p.z, c.p.z, u)}, a.v + (b.v - a.v) * u, a.t + (b.t - a.t) * u});
      qh.push_back(hb ? (*hb)[i] : 0); } }
  q.push_back(h.back()); qh.push_back(0);
  double acc = 0; RefPt last = q[0]; r.P.push_back(last.p); r.V.push_back(last.v); r.HT.push_back(last.t); r.HB.push_back(qh[0]);
  for (size_t i = 1; i < q.size(); i++) { double d = len(sub(q[i].p, last.p));
    while (acc + d >= DS) { double u = (DS - acc) / d; last.p = {last.p.x + (q[i].p.x - last.p.x) * u, last.p.y + (q[i].p.y - last.p.y) * u, last.p.z + (q[i].p.z - last.p.z) * u};
      last.v += (q[i].v - last.v) * u; last.t += (q[i].t - last.t) * u; r.P.push_back(last.p); r.V.push_back(last.v); r.HT.push_back(last.t); r.HB.push_back(qh[i]); acc = 0; d = len(sub(q[i].p, last.p)); }
    acc += d; last = q[i]; }
  int n = r.P.size(); V3 e = unit(sub(r.P[n - 1], r.P[std::max(0, n - 4)]));
  for (int k = 1; k <= 40; k++) { r.P.push_back({r.P[n - 1].x + e.x * DS * k, r.P[n - 1].y + e.y * DS * k, r.P[n - 1].z + e.z * DS * k}); r.V.push_back(60); r.HT.push_back(r.HT[n - 1] + k * DS / 50); r.HB.push_back(0); }
  r.N = r.P.size(); r.L.resize(r.N); int st = 0, M = w.line.size(); V3 prev{0, 0, 0};
  for (int i = 0; i < r.N; i++) {
    double bd = 1e18; int bi = st;
    auto scan = [&](int lo, int hi) { for (int k = std::max(0, lo); k < std::min(M, hi); k++) { V3 d = sub(w.line[k].p, r.P[i]); double dd = dot(d, d); if (dd < bd) { bd = dd; bi = k; } } };
    scan(st - 4, st + 40); if (bd > 900) { bd = 1e18; scan(0, M); } st = bi;
    V3 t = unit(sub(r.P[std::min(r.N - 1, i + 2)], r.P[std::max(0, i - 2)])), up = {0, 1, 0};
    if (bd < 900) { V3 a = w.line[std::max(0, bi - 1)].p, b = w.line[std::min(M - 1, bi + 1)].p; V3 u2 = cross(w.line[bi].lat, unit(sub(b, a))); if (len(u2) > .5) { up = unit(u2); if (bd > 100 || up.y > .3) { if (up.y < 0) up = {-up.x, -up.y, -up.z}; } } }
    V3 l = unit(cross(t, up)); if (len(l) < .5) l = prev; if (i && dot(l, prev) < -.5) l = {-l.x, -l.y, -l.z}; r.L[i] = l; prev = l;
  }
  findGates(w, r);
  return r;
}

struct Params { int KN = 3; std::vector<float> off, spd, la; std::vector<uint8_t> hb; double g[4] = {3, .16, 3, .5}; };

struct Snap { Car c; Prog pr; int n, idx, cur; };
struct Lap { double ms = 1e12; int n = 0; std::vector<int> tl; std::vector<Snap> snaps; std::vector<uint8_t> in; std::vector<V3> xy; };

struct Sim {
  World& w; const Ref& r; Consts C; std::vector<V3> P; std::vector<float> VT, LA; std::vector<uint8_t> HB; double g[4]; long steps = 0;
  Sim(World& w_, const Ref& r_) : w(w_), r(r_), C(w_.T), P(r_.N), VT(r_.N), LA(r_.N), HB(r_.N) {}
  void prep(const Params& p, int i0 = 0, int i1 = 1 << 30) {
    int KN = p.KN, K = p.off.size(); i0 = std::max(0, i0); i1 = std::min(r.N, i1); memcpy(g, p.g, sizeof g);
    for (int i = i0; i < i1; i++) { int k = i / KN; double u = (double)(i - k * KN) / KN; auto& a = p.off;
      double z = a[std::max(0, k - 1)], A = a[k], B = a[k + 1], c = a[std::min(K - 1, k + 2)];
      double o = .5 * (2 * A + (B - z) * u + (2 * z - 5 * A + 4 * B - c) * u * u + (3 * A - z - 3 * B + c) * u * u * u);
      P[i] = {r.P[i].x + r.L[i].x * o, r.P[i].y + r.L[i].y * o, r.P[i].z + r.L[i].z * o};
      VT[i] = r.V[i] + p.spd[k] + (p.spd[k + 1] - p.spd[k]) * u; LA[i] = 1 + p.la[k] + (p.la[k + 1] - p.la[k]) * u; HB[i] = p.hb[(int)(i / (double)KN + .5)]; }
  }
  int decide(const Car& c, int idx, int ng) const {
    double v = c.speed, la = (g[0] + g[1] * v) * LA[idx]; int j = std::min(r.N - 1, idx + std::max(1, (int)(la / DS + .5)));
    V3 d; if (j > r.cap[ng]) { j = r.cap[ng]; const Gate& G = w.gates[ng]; d = P[j]; addS(d, G.f, 3); d = sub(d, c.pos); } else d = sub(P[j], c.pos); double lx = dot(d, c.right), lz = dot(d, c.fwd), ang = atan2(lx, lz), L = std::sqrt(lx * lx + lz * lz) + 1e-9;
    bool hb = HB[idx]; double yr = std::max(v, 6.0) * (lz > 0 ? sin(ang) : lx > 0 ? 1. : -1.) / L * g[2];
    double sr = steerRate(w.T, v) * (hb ? 1.35 : 1) * (c.grounded ? 1 : .62), want = std::max(-1.0, std::min(1.0, yr / sr));
    const double k1 = 0.16749, k0 = 0.22120, s = c.steer;   // two steps of STEER_SMOOTH / STEER_RETURN
    double a = fabs(s + (1 - s) * k1 - want), b = fabs(s + (-1 - s) * k1 - want), z = fabs(s - s * k0 - want);
    int B = (z <= a && z <= b) ? 0 : a < b ? IN_R : IN_L;
    double over = v - VT[std::min(r.N - 1, idx + 1)];
    if (over < g[3]) B |= IN_T; else if (over > 1.5) B |= IN_B;
    if (hb) B |= IN_H;
    return B;
  }
  /// Drive. With `rec`, keep everything. With `base`, give up as soon as it is clearly no better.
  double run(const Snap* from, int maxN, Lap* rec, const Lap* base = nullptr, int decIdx = 0, double tol = 0, double* where = nullptr) {
    Car c; Prog pr; int n = 0, idx = 0, cur = 1;
    if (from) { c = from->c; pr = from->pr; n = from->n; idx = from->idx; cur = from->cur; }
    else { c.placeAt(w, w.spawn, w.spawnFwd); poll(w, pr, c.pos); }
    int s0 = n; bool decided = !base; V3 p0 = c.pos, p1 = c.pos;
    auto fail = [&] { steps += n - s0; if (where) *where = idx; return 1e9 - idx * 1000.0; };
    while (true) {
      if (n >= maxN) return fail();
      if (n % HOLD == 0) {
        double bd = 1e18; int bi = idx;
        for (int i = idx, e = std::min(r.G[pr.ng] + (r.turn[pr.ng] ? 0 : 6), std::min(r.N - 1, idx + 8)); i <= e; i++) { V3 d = sub(P[i], c.pos); double dd = dot(d, d); if (dd < bd) { bd = dd; bi = i; } }
        if (rec) for (int i = idx + 1; i <= bi; i++) rec->tl[i] = n;
        idx = bi; if (bd > 196) return fail();
        if (rec && n % 16 == 0) rec->snaps.push_back({c, pr, n, idx, cur});
        if (!decided && idx >= decIdx) { decided = true;
          if (n < (int)base->xy.size()) { V3 b = base->xy[n]; double v2 = dot(c.vel, c.vel) + 1; double gain = dot(sub(c.pos, b), c.vel) / v2 * 1000;
            int k = std::min((int)base->xy.size() - 1, n + 1); double vb = len(sub(base->xy[k], b)) * 120; gain += (c.speed - vb) / std::sqrt(v2) * 300;
            if (gain < -tol) { steps += n - s0; return 1e9; } } }
        cur = decide(c, idx, pr.ng);
      }
      if (rec) { rec->in.push_back(cur); rec->xy.push_back(c.pos); }
      if (n % 2 == 0) p0 = c.pos; else p1 = c.pos;
      step(w, C, c, n, cur); n++;
      if (c.fell) return fail();
      if (n % 2 == 0) { int e = poll(w, pr, c.pos, &c.vel, n); if (e == 2) { steps += n - s0; if (rec) { for (int i = idx + 1; i < r.N; i++) rec->tl[i] = n; rec->n = n; } return finishMs(w, p0, p1, c.pos, n); } }
    }
  }
  double full(const Params& p, int maxN, Lap& L) { prep(p); L = Lap(); L.tl.assign(r.N, 1 << 28); L.tl[0] = 0; L.ms = run(nullptr, maxN, &L); return L.ms; }
};

static Params mkParams(const Ref& r, int KN) { Params p; p.KN = KN; int K = r.N / KN + 3; p.off.assign(K, 0); p.spd.assign(K, 0); p.la.assign(K, 0); p.hb.assign(K, 0);
  for (int k = 0; k < K; k++) p.hb[k] = r.HB[std::min(r.N - 1, k * KN)]; return p; }

struct Climber {
  Sim S; const Ref& r; Rng R; Params best; double bestMs; long evals = 0, acc = 0;
  Climber(World& w, const Ref& r_, uint64_t seed) : S(w, r_), r(r_), R(seed), bestMs(1e12) {}
  void start(double secs, int maxN, const Params* p0) {
    double t0 = now(); if (p0) { best = *p0; Lap L; bestMs = S.full(best, maxN, L); return; }
    while (now() - t0 < secs) { Params p = mkParams(r, 3); p.g[0] = 1 + R.u() * 7; p.g[1] = .08 + R.u() * .27; p.g[2] = 1.6 + R.u() * 3; p.g[3] = R.u() * 1.2;
      float o = R.u() * 7 - 5; for (auto& x : p.spd) x = o; S.prep(p); double m = S.run(nullptr, maxN, nullptr); if (m < bestMs) { bestMs = m; best = p; } }
  }
  /// Climb inside [lo, hi) of the line for `secs`.
  void climb(double secs, int maxN, int lo, int hi, double temp, bool wild) {
    Lap cur; Params P = best; cur.ms = S.full(P, maxN, cur); double t0 = now(); const int KN = P.KN, K = P.off.size(), N = r.N;
    std::vector<float> so, ss, sl; std::vector<uint8_t> sh; int k0 = std::max(0, lo / KN), k1 = std::min(K - 1, hi / KN + 1);
    if (cur.ms < bestMs) bestMs = cur.ms;
    for (long it = 0;; it++) {
      double fr = (now() - t0) / secs; if (fr >= 1) break; evals++;
      const bool ok = cur.ms < 1e8; int k = k0 + R.i(k1 - k0), a = k, b = k;
      if (!ok) { int ix = (int)((1e9 - cur.ms) / 1000); k = std::max(0, (ix - R.i(60)) / KN); a = b = k; }
      else if (R.u() < .3) { // where the human is still quicker
        int bi = -1; double bv = -1e9; for (int q = 0; q < 4; q++) { int i = std::max(16, std::min(N - 80, lo + R.i(std::max(1, hi - lo)))); double v = (cur.tl[i + 30] - cur.tl[i - 15]) / 120. - (r.HT[i + 30] - r.HT[i - 15]); if (v > bv) { bv = v; bi = i; } } k = a = b = bi / KN; }
      so = P.off; ss = P.spd; sl = P.la; sh = P.hb;
      auto bump = [&](std::vector<float>& A, int c, int h, double amp, double cap) { for (int j = -h; j <= h; j++) { int q = c + j; if (q >= 0 && q < K) A[q] = (float)std::max(-cap, std::min(cap, A[q] + amp * (.5 + .5 * cos(M_PI * j / (h + 1))))); } a = std::min(a, c - h); b = std::max(b, c + h); };
      auto hold = [&](int c, int l, int v) { for (int j = 0; j < l; j++) if (c + j >= 0 && c + j < K) P.hb[c + j] = v; a = std::min(a, c); b = std::max(b, c + l); };
      if (wild && R.u() < .6) { int m = 1 + R.i(3); for (int q = 0; q < m; q++) { int c = std::max(0, std::min(K - 1, k + (int)((R.u() - .5) * 50 / KN))), h = 1 + R.i(20 / KN); double t = R.u();
          if (t < .42) bump(P.off, c, h, R.g() * 2, 12); else if (t < .72) bump(P.spd, c, h, R.g() * 8, 45); else if (t < .82) bump(P.la, c, h, R.g() * .3, .7); else hold(c, 1 + R.i(24 / KN), R.u() < .65); } }
      else { int wd = (int)(R.u() * R.u() * 36 / KN); double t = R.u();
        if (t < .55) bump(P.off, k, wd, R.g() * pow(10, -2 + R.u() * 2.2), 12);
        if (t > .45 && t < .82) bump(P.spd, k, wd, R.g() * pow(10, -1 + R.u() * 1.9), 45);
        if (t >= .82 && t < .92) bump(P.la, k, wd, R.g() * pow(10, -1.7 + R.u() * 1.2), .7);
        if (t >= .92) hold(k, 1 + R.i(wd + 1), !P.hb[k]); }
      int i0 = (a - 2) * KN, i1 = (b + 2) * KN, look = 30; for (auto& sn : {0}) (void)sn;
      int si = -1; { int l = 0, h = (int)cur.snaps.size() - 1; while (l <= h) { int m = (l + h) / 2; if (cur.snaps[m].idx <= i0 - look) { si = m; l = m + 1; } else h = m - 1; } }
      const Snap* from = si >= 0 ? &cur.snaps[si] : nullptr; Snap keep; if (from) keep = *from;
      S.prep(P, i0 - KN, i1 + KN + 1);
      double T = fr < .7 ? temp * (1 - fr) : 0;
      double m = S.run(from ? &keep : nullptr, maxN, nullptr, ok ? &cur : nullptr, i1 + 40, T + 1);
      if (m < cur.ms + (ok ? T * -std::log(1 - R.u()) : 0)) { acc++;
        Lap L; L.tl = cur.tl; std::fill(L.tl.begin() + (from ? keep.idx + 1 : 1), L.tl.end(), 1 << 28);
        if (from) { L.snaps.assign(cur.snaps.begin(), cur.snaps.begin() + si); L.in.assign(cur.in.begin(), cur.in.begin() + keep.n); L.xy.assign(cur.xy.begin(), cur.xy.begin() + keep.n); }
        L.ms = S.run(from ? &keep : nullptr, maxN, &L); cur = std::move(L);
        if (cur.ms < bestMs) { bestMs = cur.ms; best = P; }
      } else { P.off = so; P.spd = ss; P.la = sl; P.hb = sh; S.prep(P, i0 - KN, i1 + KN + 1); }
    }
  }
};
