// The same solve cut in two at the first deal, so that boards can live in
// different places (browser workers, processes), and a way to look inside it.
//
//   top    the first street: small, runs in one place
//   units  one per stored card of the second street: all of the memory
//
// One pass for player p is down (reach rows out), unit on every board (value rows
// back, summed), up. Whoever holds the top needs no unit's memory and vice versa.
// A spot that starts on the river is all top.
#pragma once
#include "solver.h"

struct Split {
  Solver& s;
  typedef Solver::Prog Prog; typedef Solver::Board Board;
  struct Frame { const Prog* g; int l, bi, p; float *X, *V; char* rest; };
  struct Join { int nc = 0, nu = 0; vector<int> idx, uniq; } join[2];  // way-in of street 1 -> its value row
  vector<int> own;                                                    // stored boards of street 1 held here
  Frame top{}; vector<float> keepX[2], keepV[2][2]; int kept[2][2] = {{-1, -1}, {-1, -1}};  // [average play, best response][player]

  explicit Split(Solver& q) : s(q) {
    if (s.D) for (int p = 0; p < 2; p++) {
      if (s.P[0][p].size() != 1) fail("internal: the first street has more than one program");
      const Prog& g = s.P[0][p][0]; Join& j = join[p]; j.nc = (int)g.close.size(); j.idx.resize(j.nc);
      for (auto& c : g.close) { int u = 0; while (u < (int)j.uniq.size() && j.uniq[u] != c.v) u++; if (u == (int)j.uniq.size()) j.uniq.push_back(c.v); j.idx[c.root] = u; }
      j.nu = (int)j.uniq.size();
    }
  }

  // Memory for the first street if `first`, and for the given boards. The Solver must have been built with allocate = false.
  void alloc(bool first, const vector<int>& boards) {
    own = boards; size_t ns = first ? s.F[0].nodes.size() * 4 : 0;
    for (int i : own) ns += 4 * (s.F[1].nodes.size() + (s.D == 2 ? s.B[1][i].nkid * s.F[2].nodes.size() : 0));
    s.scales.make(ns * 4); float* f = (float*)s.scales.at();
    auto give = [&](int l, Board& b, int16_t*& r, uint16_t*& q) { size_t e = s.blockEntries(l, b), k = s.F[l].nodes.size(); b.R = r; b.Q = q; r += e; q += e; b.rs = f; b.rm = f + k; b.qs = f + 2 * k; b.qm = f + 3 * k; f += 4 * k; s.entries += e; };
    auto arena = [&](size_t e) { s.mem.emplace_back(new Arena); s.mem.back()->make(e * 4 + 128); return (int16_t*)s.mem.back()->at(); };
    if (first) { size_t e = s.blockEntries(0, s.B[0][0]); int16_t* r = arena(e); uint16_t* q = (uint16_t*)r + e; give(0, s.B[0][0], r, q); }
    for (int i : own) {
      Board& b = s.B[1][i]; size_t e = s.blockEntries(1, b); for (int k = 0; k < b.nkid; k++) e += s.blockEntries(2, s.B[2][b.kid0 + k]);
      int16_t* r = arena(e); uint16_t* q = (uint16_t*)r + e; give(1, b, r, q); for (int k = 0; k < b.nkid; k++) give(2, s.B[2][b.kid0 + k], r, q);
    }
    s.order = own; s.scratch.emplace_back(new Arena); s.scratch.back()->make(s.scratchBytes);
  }

  void discount(int t0) {  // as Solver::step does for iteration t0
    double t = t0; s.pd = (float)(pow(t, s.alpha) / (pow(t, s.alpha) + 1)); s.nd = (float)(s.beta <= -100 ? 0 : pow(t, s.beta) / (pow(t, s.beta) + 1)); s.gd = (float)pow(t / (t + 1), s.gamma);
    if (!t0) s.pd = s.nd = s.gd = 0;
  }

  // Solver::street in two halves, on one program of one board.
  template <int M> Frame enter(int l, int bi, int p, const Prog& g, const float* const* rin, char* mem) {
    const Board& b = s.B[l][bi]; int o = 1 - p, no = b.pm[o], np = b.pm[p]; float w = scale(l);
    vf* t = (vf*)mem; vf* y = t + no + 1; float* X = (float*)(y + np + 1); float* V = X + (size_t)g.slots * no; char* rest = (char*)(V + (size_t)g.vals * np);
    const uint16_t* oo = b.ord[o].data(); memset(V, 0, rest - (char*)V);
    for (int k = g.r0; k < g.r1; k++) { const float* r = rin[k]; float* x = X + (size_t)(k - g.r0) * no; int j = 0; for (; j < b.m[o]; j++) x[j] = r[oo[j]] * w; for (; j < no; j++) x[j] = 0; }
    for (auto& q : g.ops) if (s.T.n[q.node].pl == o) s.down<M>(b, l, q, no, X);
    for (size_t i = 0; i < g.fold.size(); i += W) Solver::folds(b, p, &g.fold[i], (int)std::min<size_t>(W, g.fold.size() - i), X, V, t, y);
    for (size_t i = 0; i < g.show.size(); i += W) Solver::shows(b, p, &g.show[i], (int)std::min<size_t>(W, g.show.size() - i), X, V, t, y, s.S.plain());
    return {&g, l, bi, p, X, V, rest};
  }
  template <int M> void leave(const Frame& f) {
    const Board& b = s.B[f.l][f.bi]; const auto& ops = f.g->ops;
    for (size_t i = ops.size(); i-- > 0;) if (s.T.n[ops[i].node].pl == f.p) s.up<M>(b, f.l, ops[i], b.pm[f.p], f.V);
  }
  float scale(int l) const { return l == 0 ? 1.f : l == s.D ? 1.f / 44 : 1.f / 45; }

  // ---- one pass -------------------------------------------------------------
  int inRow(int p) const { return s.B[0][0].pm[1 - p]; }
  int outRow(int p) const { return s.B[0][0].pm[p]; }
  size_t inSize(int p) const { return (size_t)join[p].nc * inRow(p); }
  size_t outSize(int p) const { return (size_t)join[p].nu * outRow(p); }
  char* mem() { return s.scratch[0]->at(); }

  template <int M> void down(int p, float* rows) {
    const auto& H = s.H[1 - p]; vector<float> r(pad((int)H.size())); for (size_t i = 0; i < H.size(); i++) r[i] = H[i].w;
    const float* rp = r.data(); const Prog& g = s.P[0][p][0]; top = enter<M>(0, 0, p, g, &rp, mem()); int no = inRow(p);
    for (auto& c : g.close) memcpy(rows + (size_t)c.root * no, top.X + (size_t)c.slot * no, no * 4);
  }
  template <int M> void unit(int p, int kid, const float* rows, float* sum, char* m) {
    const Join& j = join[p]; vector<const float*> rin(j.nc); vector<float*> acc(j.nc);
    for (int k = 0; k < j.nc; k++) { rin[k] = rows + (size_t)k * inRow(p); acc[k] = sum + (size_t)j.idx[k] * outRow(p); }
    s.street<M>(1, kid, p, rin.data(), acc.data(), m, 0);
  }
  template <int M> double up(int p, const float* sum) {
    const Board& b = s.B[0][0]; s.symm(b, p, join[p].uniq, sum, top.V); leave<M>(top); double t = 0;
    for (int i = 0; i < b.m[p]; i++) t += (double)top.V[i] * s.H[p][b.ord[p][i]].w;
    if (M != CFR) { const Prog& g = *top.g; keepX[p].assign(top.X, top.X + (size_t)g.slots * b.pm[1 - p]); keepV[M == BEST][p].assign(top.V, top.V + (size_t)g.vals * b.pm[p]); kept[M == BEST][p] = s.iter; }
    return t / s.norm;
  }
  // Everything here at once, for when this instance holds the top and all of the units.
  template <int M> double pass(int p) {
    if (!s.D) return s.pass<M>(p);
    vector<float> in(inSize(p) + W), out(outSize(p) + W); down<M>(p, al(in)); units<M>(p, al(in), al(out)); return up<M>(p, al(out));
  }
  template <int M> void units(int p, const float* rows, float* sum) {
    const Frame f = top; char* m = f.rest && f.p == p ? f.rest : mem(); for (int k : own) unit<M>(p, k, rows, sum, m);
  }
  static float* al(vector<float>& v) { return (float*)(((size_t)v.data() + sizeof(vf) - 1) / sizeof(vf) * sizeof(vf)); }

  // ---- looking inside ---------------------------------------------------------
  // A real runout is stored under a relabelling of suits: hand h of the real one is
  // hand q(h) of the stored one.
  struct Place { int kid[3] = {0, -1, -1}; int q[4] = {0, 1, 2, 3}; float chance = 1; };
  Place place(int c1, int c2) const {
    Place r; int card[3] = {-1, c1, c2};
    for (int l = 1; l <= s.D && card[l] >= 0; l++) {
      const Board& up = s.B[l - 1][r.kid[l - 1]]; int c = (card[l] & ~3) | r.q[card[l] & 3]; bool ok = false;
      for (int g : up.sym) { for (int k = 0; k < up.nkid && !ok; k++) if (s.B[l][up.kid0 + k].card == Solver::pcard(g, c)) { r.kid[l] = up.kid0 + k; for (int& x : r.q) x = Solver::sperm[g][x]; ok = true; } if (ok) break; }
      if (!ok) fail("that card is already on the board"); r.chance *= scale(l);
    }
    return r;
  }
  const Prog* progOf(int node, int p, const Solver::Op** op) const {
    for (auto& g : s.P[s.T.n[node].lvl][p]) for (auto& o : g.ops) if (o.node == node) { *op = &o; return &g; }
    fail("internal: no such decision");
  }

  // What both players hold at a decision, how it is played, and what each action
  // and each hand is worth there, on a real runout. All per hand in the order of
  // s.H; values are chips from here on, so that folding is worth 0.
  // A hand is worth what it wins against the other's average strategy with its own
  // best play from here on, and an action the same after taking it. Its own average
  // play will not do: below an action it never takes that was never trained, and it
  // makes the action look worse than it is. `total` is the average play of both, over
  // the hands that do get here, so the two of them share the pot exactly.
  struct Look { int pl = 0, na = 0; vector<float> reach[2], ev[2], freq, aev; double total[2] = {0, 0}, share[2] = {0, 0}; };
  static constexpr float NONE = -1e30f;  // no such hand here, or it never meets one it can play against

  // rows[p] is what down<AVG>(p) gave. Not needed on the first street, which reads what the last full AVG and BEST passes left.
  Look look(int node, int c1, int c2, const float* const rows[2]) {
    const Node& N = s.T.n[node]; if (N.kind != ACT) fail("internal: not a decision"); int l = N.lvl; Place at = place(c1, c2);
    if (at.kid[l] < 0) fail("pick a card first"); const Board& b = s.B[l][at.kid[l]]; Look r; r.pl = N.pl; r.na = (int)N.ch.size();
    vector<int> ix(52 * 52, -1); vector<float> mean[2];
    for (int p = 0; p < 2; p++) {  // p's values against the other's reach
      const Solver::Op* op; const Prog* g = progOf(node, p, &op); int o = 1 - p, no = b.pm[o], np = b.pm[p]; const float *X, *V, *A; vector<float> avg;  // V: best play from here, A: average play
      if (l == 0 && s.D) { if (kept[0][p] != s.iter || kept[1][p] != s.iter) fail("internal: no pass to read"); X = keepX[p].data(); A = keepV[0][p].data(); V = keepV[1][p].data(); }
      else {
        vector<float> w0(pad((int)s.H[o].size())); vector<const float*> in; char* m = mem();
        if (l == 0) { for (size_t i = 0; i < s.H[o].size(); i++) w0[i] = s.H[o][i].w; in.assign(1, w0.data()); }
        else {
          in.resize(join[p].nc); for (int k = 0; k < join[p].nc; k++) in[k] = rows[p] + (size_t)k * inRow(p);
          if (l == 2) {
            const Prog& u = s.P[1][p][0]; Frame f = enter<AVG>(1, at.kid[1], p, u, in.data(), m); m = f.rest; in.assign(s.F[2].roots.size(), nullptr);
            for (auto& c : u.close) in[c.root] = f.X + (size_t)c.slot * s.B[1][at.kid[1]].pm[o];
          }
        }
        auto run = [&]<int M>() { Frame f = enter<M>(l, at.kid[l], p, *g, in.data(), m); if (!g->close.empty()) s.deal<M>(l, at.kid[l], p, *g, f.X, f.V, f.rest, 0); leave<M>(f); return f; };
        Frame f = run.template operator()<AVG>(); avg.assign(f.V, f.V + (size_t)g->vals * np); A = avg.data(); f = run.template operator()<BEST>(); X = f.X; V = f.V;
      }
      const float* rr = X + (size_t)op->slot * no; double C[52] = {0}, tot = 0;
      for (int j = 0; j < b.m[o]; j++) { tot += rr[j]; C[b.a[o][j]] += rr[j]; C[b.b[o][j]] += rr[j]; }
      vector<float> den(b.m[p]); for (int i = 0; i < b.m[p]; i++) { int k = b.same[p][i]; den[i] = (float)std::max(0.0, tot - C[b.a[p][i]] - C[b.b[p][i]] + (k < b.m[o] ? rr[k] : 0)); }
      float base = s.S.pot / 2.f + N.c[p], eps = (float)(tot * 1e-6); bool me = p == N.pl; int n = (int)s.H[p].size(), M = (int)s.H[o].size();
      auto map = [&](int pl, vector<int>& to) {  // real hand -> place on the stored board, or -1
        std::fill(ix.begin(), ix.end(), -1); for (int i = 0; i < b.m[pl]; i++) ix[b.a[pl][i] * 52 + b.b[pl][i]] = i; to.clear();
        for (auto& h : s.H[pl]) { int x = (h.a & ~3) | at.q[h.a & 3], y = (h.b & ~3) | at.q[h.b & 3]; to.push_back(ix[std::max(x, y) * 52 + std::min(x, y)]); }
      };
      vector<int> to; map(o, to); r.reach[o].assign(M, NONE); for (int i = 0; i < M; i++) if (to[i] >= 0) r.reach[o][i] = rr[to[i]] / at.chance;
      map(p, to); r.ev[p].assign(n, NONE); mean[p].assign(n, NONE);
      if (!me) { for (int i = 0; i < n; i++) if (to[i] >= 0 && den[to[i]] > eps) { size_t k = (size_t)op->v * np + to[i]; r.ev[p][i] = V[k] / den[to[i]] + base; mean[p][i] = A[k] / den[to[i]] + base; } }
      else {
        r.freq.assign((size_t)r.na * n, NONE); r.aev.assign((size_t)r.na * n, NONE); vector<vf> x(r.na); vector<float> fr((size_t)r.na * np); const uint16_t* q = b.Q + s.offset(l, b, p, s.at[node]);
        for (int j = 0; j < np; j += W) { Solver::match(q, r.na, j, x.data()); for (int a = 0; a < r.na; a++) for (int z = 0; z < W; z++) fr[(size_t)a * np + j + z] = x[a][z]; }
        for (int i = 0; i < n; i++) if (to[i] >= 0) {
          int k = to[i]; bool ok = den[k] > eps; double e = 0; float top = NONE;
          for (int a = 0; a < r.na; a++) { float f = fr[(size_t)a * np + k]; r.freq[(size_t)a * n + i] = f; if (ok) { size_t z = (size_t)(op->first + a) * np + k; float v = V[z] / den[k] + base; r.aev[(size_t)a * n + i] = v; top = std::max(top, v); e += (double)f * (A[z] / den[k] + base); } }
          if (ok) r.ev[p][i] = top, mean[p][i] = (float)e;
        }
      }
      share[p].assign(n, 0); for (int i = 0; i < n; i++) if (to[i] >= 0) share[p][i] = den[to[i]];
    }
    for (int p = 0; p < 2; p++) {  // averages over the deals that get here
      double t = 0, w = 0; for (size_t i = 0; i < s.H[p].size(); i++) if (mean[p][i] != NONE && r.reach[p][i] > 0) { double k = (double)r.reach[p][i] * share[p][i]; t += k * mean[p][i]; w += k; }
      r.total[p] = w > 0 ? t / w : 0; r.share[p] = w / at.chance / s.norm;
    }
    return r;
  }
  vector<float> share[2];
};
