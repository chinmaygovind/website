// Discounted CFR over a heads-up postflop spot.
//
// Three ideas do most of the work:
//
//  * A street is a flat program. All the ways into a street on one board are run
//    together: reaches go down, every terminal is scored, values come back up.
//  * Showdowns are scored a vector of betting lines at a time. All the lines on
//    one board share one sorted order of hands, so a single walk over the hands
//    scores W of them, where the usual loop scores one.
//  * Regrets and strategy sums are 16-bit with one scale per node and board, and
//    boards that are the same up to a suit relabelling are stored once.
#pragma once
#include <atomic>
#include <chrono>
#include <functional>
#include <memory>
#include <thread>
#ifdef __linux__
#include <sys/mman.h>
#endif
#include "spot.h"
#include "vec.h"

struct Arena {  // zeroed, page-backed, freed as one
  char* p = 0; size_t n = 0;
  void make(size_t bytes) {
    clear(); n = bytes + 64; if (!bytes) { n = 0; return; }
#ifdef __linux__
    n = (n + (2 << 20) - 1) / (2 << 20) * (2 << 20);
    p = (char*)mmap(0, n + (2 << 20), PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
    if (p == MAP_FAILED) { p = 0; fail("out of memory"); }
    madvise(at(), n, MADV_HUGEPAGE);
#else
    p = (char*)calloc(n + 64, 1); if (!p) fail("out of memory");
#endif
  }
  char* at() const {
#ifdef __linux__
    return (char*)(((size_t)p + (2 << 20) - 1) / (2 << 20) * (2 << 20));
#else
    return (char*)(((size_t)p + 63) / 64 * 64);
#endif
  }
  void clear() {
    if (!p) return;
#ifdef __linux__
    munmap(p, n + (2 << 20));
#else
    free(p);
#endif
    p = 0;
  }
  Arena() {} Arena(const Arena&) = delete; Arena& operator=(const Arena&) = delete; ~Arena() { clear(); }
};

// Threads claim items one at a time, and a run ends when the items are done, not
// when every thread has reported in: on a busy machine a thread can be asleep for
// longer than the whole job takes, and nobody waits for it.
struct Pool {
  int n; std::function<void(int, int)> f; std::atomic<uint64_t> next{0};  // run number in the high half, next item in the low
  std::atomic<int> total{0}, done{0}; std::atomic<uint32_t> gen{0}; bool stop = false; vector<std::thread> th;
  explicit Pool(int k) : n(k) {
#ifndef __wasm__
    for (int i = 1; i < n; i++) th.emplace_back([this, i] {
      for (uint32_t g = 0;;) {
        for (int s = 0; gen.load(std::memory_order_acquire) == g && s < 4000; s++) relax();
        gen.wait(g); g = gen.load(); if (stop) return;
        work(i, g);
      }
    });
#endif
  }
  static void relax() {
#if defined(__x86_64__)
    __builtin_ia32_pause();
#endif
  }
  void work(int id, uint32_t g) {
    for (uint64_t s = next.load();;) {
      int k = total.load(); if (uint32_t(s >> 32) != g || int(uint32_t(s)) >= k) return;
      if (!next.compare_exchange_weak(s, s + 1)) continue;  // a new run would have changed the high half
      f(int(uint32_t(s)), id); if (done.fetch_add(1) + 1 == k) done.notify_all();
      s = next.load();
    }
  }
  void run(int k, std::function<void(int, int)> h) {
    if (!k) return;
    uint32_t g = gen.load() + 1; next = uint64_t(g) << 32 | 0x7fffffffu;  // closed until everything below is in place
    f = h; done = 0; total = k; next = uint64_t(g) << 32;
#ifndef __wasm__
    if (n > 1) { gen = g; gen.notify_all(); } else gen = g;
#else
    gen = g;
#endif
    work(0, g);
#ifndef __wasm__
    for (int d, s = 0; (d = done.load()) < k; s++) if (s < 4000) relax(); else done.wait(d);
#endif
  }
  ~Pool() {
#ifndef __wasm__
    stop = true; gen.fetch_add(1); gen.notify_all(); for (auto& t : th) t.join();
#endif
  }
};

struct Hand { int a, b; float w; };
enum Mode { CFR, BEST, AVG };

struct Solver {
  Spot S; Tree T; int D; Pool pool;
  vector<Hand> H[2];
  Eval ev;

  // One board: which hands are live, how they line up with the parent board, how
  // they rank (river only), and where this board's numbers are stored.
  struct Board {
    int card = -1, parent = 0, kid0 = 0, nkid = 0, m[2] = {0, 0}, pm[2] = {0, 0}; float orbit = 1;
    vector<uint16_t> ord[2], same[2]; vector<uint8_t> a[2], b[2]; vector<uint16_t> grp[2];
    vector<int> sym; vector<vector<uint16_t>> perm[2];  // suit symmetries that fix this board
    int16_t* R = 0; uint16_t* Q = 0; float *rs = 0, *rm = 0, *qs = 0, *qm = 0;
  };
  vector<Board> B[3];

  // One street of the betting tree: every way in, every decision.
  struct Street { vector<int> roots, nodes, pre[2]; int tot[2] = {0, 0}; };
  Street F[3];
  vector<int> at;  // node -> index in its street's nodes, or for CHANCE the index of its root on the next street

  struct Op { int node, slot, v, first; };
  struct Term { int slot; float k; };
  struct Lane { int v; vector<Term> t; float a, b, c; };
  struct Close { int slot, v, root; };
  struct Prog { int r0, r1, slots, vals; vector<Op> ops; vector<Lane> fold, show; vector<Close> close; };
  vector<Prog> P[3][2];

  float pd = 0, nd = 0, gd = 0; double norm = 0; int iter = 0;
  double alpha = 1.5, beta = 0.5, gamma = 3;
  vector<std::unique_ptr<Arena>> mem; Arena scales; vector<std::unique_ptr<Arena>> scratch; size_t entries = 0, scratchBytes = 0;
  vector<int> order;  // boards on level 1, dearest first
  struct Capture { bool on = false; int lvl, board, node; vector<float> v, r; } cap;
  int only[3] = {-1, -1, -1};

  static int sperm[24][4];
  static int pcard(int g, int c) { return (c & ~3) | sperm[g][c & 3]; }

  Solver(const string& text, int threads, bool allocate = true) : S(parseSpot(text)), T(S), D(T.D), pool(threads) {
    hands(); boards(); streets(); if (allocate) alloc();
    for (auto& x : H[0]) for (auto& y : H[1]) if (x.a != y.a && x.a != y.b && x.b != y.a && x.b != y.b) norm += (double)x.w * y.w;
    if (!(norm > 0)) fail("the two ranges cannot both hold a hand on this board");
  }

  void hands() {
    bool dead[52] = {0}; for (int c : S.board) dead[c] = true;
    for (int p = 0; p < 2; p++) {
      auto r = std::make_unique<Range>(); parseRange(S.range[p], *r);
      for (int a = 0; a < 52; a++) for (int b = 0; b < a; b++) if (r->w[a][b] > 0 && !dead[a] && !dead[b]) H[p].push_back({a, b, r->w[a][b]});
      if (H[p].empty()) fail(p ? "ip range is empty on this board" : "oop range is empty on this board");
    }
  }

  void live(Board& x, const Board* up, const vector<int>& bd, int lvl) {
    vector<int> str[2];
    for (int p = 0; p < 2; p++) {
      vector<std::pair<int, int>> v; int n = up ? up->m[p] : (int)H[p].size();
      for (int i = 0; i < n; i++) {
        int a = up ? up->a[p][i] : H[p][i].a, b = up ? up->b[p][i] : H[p][i].b, s = 0;
        if (a == x.card || b == x.card) continue;
        if (lvl == D) { int c[7] = {bd[0], bd[1], bd[2], bd[3], bd[4], a, b}; s = ev(c); }
        v.push_back({s, i});
      }
      if (lvl == D) std::stable_sort(v.begin(), v.end(), [](auto& q, auto& r) { return q.first < r.first; });
      x.m[p] = (int)v.size(); x.pm[p] = pad(x.m[p]);
      for (auto& q : v) { int i = q.second; x.ord[p].push_back(i); x.a[p].push_back(up ? up->a[p][i] : H[p][i].a); x.b[p].push_back(up ? up->b[p][i] : H[p][i].b); str[p].push_back(q.first); }
    }
    vector<int> ix(52 * 52);
    for (int p = 0; p < 2; p++) {
      int o = 1 - p; std::fill(ix.begin(), ix.end(), x.pm[o]);  // one past the end is a row of zeros
      for (int j = 0; j < x.m[o]; j++) ix[x.a[o][j] * 52 + x.b[o][j]] = j;
      for (int i = 0; i < x.m[p]; i++) x.same[p].push_back(ix[x.a[p][i] * 52 + x.b[p][i]]);
      if (lvl == D) for (int i = 0, j = 0; i < x.m[p];) {
        int s = str[p][i]; while (i < x.m[p] && str[p][i] == s) i++;
        while (j < x.m[o] && str[o][j] < s) j++;
        x.grp[p].push_back(i); x.grp[p].push_back(j); while (j < x.m[o] && str[o][j] == s) j++; x.grp[p].push_back(j);
      }
      for (int i = 0; i < x.m[p]; i++) ix[x.a[p][i] * 52 + x.b[p][i]] = i;
      for (int g : x.sym) { vector<uint16_t> q; for (int i = 0; i < x.m[p]; i++) { int a = pcard(g, x.a[p][i]), b = pcard(g, x.b[p][i]); q.push_back(ix[std::max(a, b) * 52 + std::min(a, b)]); } x.perm[p].push_back(q); }
    }
  }

  void boards() {
    { int q[4] = {0, 1, 2, 3}, k = 0; do { memcpy(sperm[k++], q, sizeof q); } while (std::next_permutation(q, q + 4)); }
    Board r; unsigned long long set = 0; for (int c : S.board) set |= 1ull << c;
    float w[2][52][52]; memset(w, 0, sizeof w); for (int p = 0; p < 2; p++) for (auto& h : H[p]) w[p][h.a][h.b] = h.w;
    for (int g = 0; g < 24; g++) {
      unsigned long long im = 0; for (int c : S.board) im |= 1ull << pcard(g, c);
      bool ok = im == set;
      for (int p = 0; p < 2 && ok; p++) for (auto& h : H[p]) { int a = pcard(g, h.a), b = pcard(g, h.b); if (w[p][std::max(a, b)][std::min(a, b)] != h.w) { ok = false; break; } }
      if (ok) r.sym.push_back(g);
    }
    live(r, 0, S.board, 0); B[0].push_back(r);
    for (int l = 1; l <= D; l++) for (size_t u = 0; u < B[l - 1].size(); u++) {
      Board& up = B[l - 1][u]; vector<int> bd = S.board; if (l == 2) bd.push_back(up.card); up.kid0 = (int)B[l].size();
      for (int c = 0; c < 52; c++) {
        if (std::find(bd.begin(), bd.end(), c) != bd.end()) continue;
        int rep = 52; Board x; vector<int> orb;
        for (int g : up.sym) { int d = pcard(g, c); rep = std::min(rep, d); if (std::find(orb.begin(), orb.end(), d) == orb.end()) orb.push_back(d); if (d == c) x.sym.push_back(g); }
        if (rep != c) continue;
        x.card = c; x.parent = (int)u; x.orbit = (float)orb.size() / up.sym.size(); B[l].push_back(x);
      }
      up.nkid = (int)B[l].size() - up.kid0;
    }
    for (int l = 1; l <= D; l++) pool.run((int)B[l].size(), [&, l](int i, int) {
      Board& x = B[l][i]; vector<int> bd = S.board; if (l == 2) bd.push_back(B[1][x.parent].card); bd.push_back(x.card);
      if (l == 1) live(x, &B[0][0], bd, l);
    }), l == 2 ? pool.run((int)B[2].size(), [&](int i, int) {
      Board& x = B[2][i]; vector<int> bd = S.board; bd.push_back(B[1][x.parent].card); bd.push_back(x.card); live(x, &B[1][x.parent], bd, 2);
    }) : (void)0;
  }

  // Payoffs to p of a pot both put c into.
  void pay(int p, int c, float& win, float& lose, float& tie) const {
    double rk = std::min(S.rakeCap, S.rake * (S.pot + 2.0 * c)), h = S.pot / 2.0 + c;
    win = (float)(h - rk + S.win[p]); lose = (float)(-h + S.lose[p]); tie = (float)(-rk / 2);
  }

  void visit(Prog& g, int p, int id, int slot, int v) {
    const Node& N = T.n[id]; float w, l, t;
    if (N.kind == CHANCE) { g.close.push_back({slot, v, at[id]}); return; }
    if (N.kind == FOLD || N.kind == SHOW) {
      pay(p, N.kind == FOLD ? N.c[N.pl] : N.c[0], w, l, t); auto& L = N.kind == FOLD ? g.fold : g.show; bool merge = N.kind == FOLD || S.plain();
      float k = N.kind == FOLD ? (N.pl == p ? l : w) : merge ? w : 1;
      if (merge) for (auto& x : L) if (x.v == v) { for (auto& y : x.t) if (y.slot == slot) { y.k += k; return; } x.t.push_back({slot, k}); return; }
      L.push_back({v, {{slot, k}}, w - t, t - l, l}); return;
    }
    Op o{id, slot, v, 0};
    if (N.pl == p) { o.first = g.vals; g.vals += (int)N.ch.size(); } else { o.first = g.slots; g.slots += (int)N.ch.size(); }
    g.ops.push_back(o);
    for (size_t a = 0; a < N.ch.size(); a++) visit(g, p, N.ch[a], N.pl == p ? slot : o.first + (int)a, N.pl == p ? o.first + (int)a : v);
  }

  void walk(int l, int id) {
    const Node& N = T.n[id];
    if (N.kind == CHANCE) { at[id] = (int)F[l + 1].roots.size(); F[l + 1].roots.push_back(N.ch[0]); }
    if (N.kind != ACT) return;
    Street& f = F[l]; at[id] = (int)f.nodes.size(); f.nodes.push_back(id); f.pre[0].push_back(f.tot[0]); f.pre[1].push_back(f.tot[1]); f.tot[N.pl] += (int)N.ch.size();
    for (int c : N.ch) walk(l, c);
  }

  void streets() {
    at.assign(T.n.size(), -1); F[0].roots.push_back(0);
    for (int l = 0; l <= D; l++) for (size_t i = 0; i < F[l].roots.size(); i++) walk(l, F[l].roots[i]);
    size_t need = 0;
    for (int l = 0; l <= D; l++) {
      size_t big = 0; int m[2] = {0, 0}; for (auto& b : B[l]) for (int p = 0; p < 2; p++) m[p] = std::max(m[p], b.pm[p]);
      for (int p = 0; p < 2; p++) {
        int n = (int)F[l].roots.size();
        for (int r = 0; r < n;) {
          Prog g; g.r0 = r; g.slots = g.vals = 0; int cut = l == D ? W : 1 << 30;
          // Root slots and values must come first, so find the extent before compiling.
          int e = r; { Prog t; t.slots = t.vals = 0; while (e < n && (int)t.show.size() < cut) { visit(t, p, F[l].roots[e], t.slots, t.vals); t.slots++; t.vals++; e++; } }
          g.r1 = e; g.slots = g.vals = e - r;
          for (int k = r; k < e; k++) visit(g, p, F[l].roots[k], k - r, k - r);
          big = std::max(big, (size_t)(g.slots * m[1 - p] + g.vals * m[p] + (int)g.close.size() * m[p]) * 4 + 4096); P[l][p].push_back(g); r = e;
        }
      }
      need += big + (size_t)(m[0] + m[1] + 4) * W * 8 + 8192;
    }
    scratchBytes = need;
  }

  // A block is one player's decisions then the other's, each in the order a pass
  // meets them; inside a decision, W hands of action 0, W of action 1, and on. So
  // every pass reads memory as one or two long streams.
  size_t offset(int l, const Board& b, int pl, int k) const { return (size_t)F[l].pre[pl][k] * b.pm[pl] + (pl ? (size_t)F[l].tot[0] * b.pm[0] : 0); }
  size_t blockEntries(int l, const Board& b) const { return (size_t)F[l].tot[0] * b.pm[0] + (size_t)F[l].tot[1] * b.pm[1]; }
  size_t bytes() const { size_t e = 0; for (int l = 0; l <= D; l++) for (auto& b : B[l]) e += blockEntries(l, b); return e * 4; }

  void alloc() {
    size_t ns = 0; for (int l = 0; l <= D; l++) ns += B[l].size() * F[l].nodes.size() * 4;
    scales.make(ns * 4); float* s = (float*)scales.at();
    auto give = [&](int l, Board& b, int16_t*& r, uint16_t*& q) { size_t e = blockEntries(l, b), k = F[l].nodes.size(); b.R = r; b.Q = q; r += e; q += e; b.rs = s; b.rm = s + k; b.qs = s + 2 * k; b.qm = s + 3 * k; s += 4 * k; entries += e; };
    // One arena per board on level 1, so a unit of work streams through its own memory.
    auto arena = [&](size_t e) { mem.emplace_back(new Arena); mem.back()->make(e * 4 + 128); return (int16_t*)mem.back()->at(); };
    size_t e0 = blockEntries(0, B[0][0]); int16_t* r = arena(e0); uint16_t* q = (uint16_t*)r + e0; give(0, B[0][0], r, q);
    if (D) for (auto& b : B[1]) {
      size_t e = blockEntries(1, b); for (int k = 0; k < b.nkid; k++) e += blockEntries(2, B[2][b.kid0 + k]);
      r = arena(e); q = (uint16_t*)r + e; give(1, b, r, q); for (int k = 0; k < b.nkid; k++) give(2, B[2][b.kid0 + k], r, q);
    }
    if (D) { for (size_t i = 0; i < B[1].size(); i++) order.push_back((int)i); std::stable_sort(order.begin(), order.end(), [&](int x, int y) { return B[1][x].nkid > B[1][y].nkid; }); }
    for (int i = 0; i < pool.n; i++) { scratch.emplace_back(new Arena); scratch.back()->make(scratchBytes); }
  }

  // ---- terminals ----------------------------------------------------------
  // Lanes are betting lines, rows are hands.
  static void gather(const Lane* L, int k, const float* X, int stride, int n, vf* t) {
    const float* one[W]; float f1[W]; struct More { int i; const float* p; float k; }; static thread_local vector<More> more; more.clear();
    for (int i = 0; i < k; i++) { const auto& q = L[i].t; one[i] = X + (size_t)q[0].slot * stride; f1[i] = q[0].k; for (size_t z = 1; z < q.size(); z++) more.push_back({i, X + (size_t)q[z].slot * stride, q[z].k}); }
    const More *m0 = more.data(), *m1 = m0 + more.size(); vf m[W], u[W];
    for (int j = 0; j < n; j += W) {
      int i = 0; for (; i < k; i++) m[i] = ld(one[i] + j) * f1[i];
      for (; i < W; i++) m[i] = vset(0);
      for (const More* q = m0; q < m1; q++) m[q->i] += ld(q->p + j) * q->k;
      const vf* r = transpose(m, u); for (i = 0; i < W; i++) t[j + i] = r[i];
    }
    t[n] = vset(0);
  }
  static void spread(const Lane* L, int k, const vf* y, float* V, int stride, int n) {
    float* o[W]; for (int i = 0; i < k; i++) o[i] = V + (size_t)L[i].v * stride;
    vf m[W], u[W];
    for (int j = 0; j < n; j += W) {
      for (int i = 0; i < W; i++) m[i] = y[j + i];
      const vf* r = transpose(m, u); for (int i = 0; i < k; i++) st(o[i] + j, ld(o[i] + j) + r[i]);
    }
  }
  static void folds(const Board& b, int p, const Lane* L, int k, const float* X, float* V, vf* t, vf* y) {
    int o = 1 - p, n = b.m[o], m = b.m[p]; gather(L, k, X, b.pm[o], b.pm[o], t);
    vf C[52], tot = vset(0); for (auto& c : C) c = vset(0);
    const uint8_t *a = b.a[o].data(), *z = b.b[o].data(); for (int j = 0; j < n; j++) { vf r = t[j]; tot += r; C[a[j]] += r; C[z[j]] += r; }
    a = b.a[p].data(); z = b.b[p].data(); const uint16_t* s = b.same[p].data(); for (int i = 0; i < m; i++) y[i] = tot - C[a[i]] - C[z[i]] + t[s[i]];
    for (int i = m; i < b.pm[p]; i++) y[i] = vset(0);
    spread(L, k, y, V, b.pm[p], b.pm[p]);
  }
  static void shows(const Board& b, int p, const Lane* L, int k, const float* X, float* V, vf* t, vf* y, bool plain) {
    int o = 1 - p, n = b.m[o], m = b.m[p]; gather(L, k, X, b.pm[o], b.pm[o], t);
    vf C[52], tot = vset(0); for (auto& c : C) c = vset(0);
    const uint8_t *oa = b.a[o].data(), *ob = b.b[o].data(), *a = b.a[p].data(), *z = b.b[p].data(); const uint16_t *s = b.same[p].data(), *g = b.grp[p].data(), *e = g + b.grp[p].size();
    int i = 0, j = 0; auto to = [&](int q) { for (; j < q; j++) { vf r = t[j]; tot += r; C[oa[j]] += r; C[ob[j]] += r; } };
    if (plain) {
      for (; g < e; g += 3) {
        int i0 = i; to(g[1]);
        if (g[2] == g[1]) { for (; i < g[0]; i++) y[i] = (tot - C[a[i]] - C[z[i]]) * 2.f; continue; }
        for (; i < g[0]; i++) y[i] = tot - C[a[i]] - C[z[i]];
        to(g[2]); for (i = i0; i < g[0]; i++) y[i] += tot - C[a[i]] - C[z[i]];
      }
      to(n); for (i = 0; i < m; i++) y[i] -= tot - C[a[i]] - C[z[i]];
    } else {
      vf ka, kb, kc; for (int q = 0; q < W; q++) ka[q] = q < k ? L[q].a : 0, kb[q] = q < k ? L[q].b : 0, kc[q] = q < k ? L[q].c : 0;
      for (; g < e; g += 3) {
        int i0 = i; to(g[1]); for (; i < g[0]; i++) y[i] = ka * (tot - C[a[i]] - C[z[i]]);
        to(g[2]); for (i = i0; i < g[0]; i++) y[i] += kb * (tot - C[a[i]] - C[z[i]] + t[s[i]]);
      }
      to(n); for (i = 0; i < m; i++) y[i] += kc * (tot - C[a[i]] - C[z[i]] + t[s[i]]);
    }
    for (i = m; i < b.pm[p]; i++) y[i] = vset(0);
    spread(L, k, y, V, b.pm[p], b.pm[p]);
  }

  template <class I> static inline __attribute__((always_inline)) void ahead(const I* q, int na) { for (int i = 0; i < na * W; i += 32) __builtin_prefetch(q + i, 1); }

  // ---- decisions ----------------------------------------------------------
  // NA is the number of actions when the compiler may know it, else 0: unrolled, this is the hottest loop here.
  template <int NA = 0, class I> static inline __attribute__((always_inline)) void match(const I* q, int na, int j, vf* s) {  // regret matching on one vector of hands
    if (NA) na = NA;
    q += (size_t)j * na;
    vf t = vset(0);
    for (int a = 0; a < na; a++) { vf x; if constexpr (std::is_same<I, int16_t>::value) x = vmax(lds(q + a * W), vset(0)); else x = ldu(q + a * W); s[a] = x; t += x; }
    vi z = t > 0.f; vf inv = 1.f / (z ? t : vset(1)); vf u = z ? vset(0) : vset(1.f / na);
    for (int a = 0; a < na; a++) s[a] = s[a] * inv + u;
  }

  template <int M> void down(const Board& b, int l, const Op& o, int n, float* X) {
    switch (T.n[o.node].ch.size()) { case 2: return downN<M, 2>(b, l, o, n, X); case 3: return downN<M, 3>(b, l, o, n, X); case 4: return downN<M, 4>(b, l, o, n, X); case 5: return downN<M, 5>(b, l, o, n, X); default: downN<M, 0>(b, l, o, n, X); }
  }
  template <int M, int NA> void downN(const Board& b, int l, const Op& o, int n, float* X) {  // the other player's decision
    const int na = NA ? NA : (int)T.n[o.node].ch.size(), k = at[o.node]; size_t off = offset(l, b, T.n[o.node].pl, k);
    const float* r = X + (size_t)o.slot * n; float* out = X + (size_t)o.first * n; vf s[NA ? NA : na];
    if (M != CFR) { const uint16_t* q = b.Q + off; for (int j = 0; j < n; j += W) { match<NA>(q, na, j, s); vf w = ld(r + j); for (int a = 0; a < na; a++) st(out + (size_t)a * n + j, w * s[a]); } return; }
    const int16_t* R = b.R + off; uint16_t* Q = b.Q + off; vf rm = vset(0); for (int j = 0; j < n; j += W) rm = vmax(rm, ld(r + j));
    if (hmax(rm) == 0) { memset(out, 0, (size_t)na * n * 4); return; }  // nobody is here; the average only ever matters up to scale
    float top = gd * b.qm[k] + hmax(rm), dec = b.qs[k] * gd, enc = top > 0 ? 65535.f / top : 0; vf mx = vset(0); vf dv = vset(dec), en = vset(enc);
    for (int j = 0; j < n; j += W) {
      ahead(R + (size_t)(j + n) * na, na); ahead(Q + (size_t)(j + n) * na, na); uint16_t* z = Q + (size_t)j * na;
      match<NA>(R, na, j, s); vf w = ld(r + j);
      for (int a = 0; a < na; a++) { vf x = w * s[a]; st(out + (size_t)a * n + j, x); x += ldu(z + a * W) * dv; mx = vmax(mx, x); stu(z + a * W, __builtin_elementwise_min(x * en, vset(65535.f))); }
    }
    b.qm[k] = hmax(mx); b.qs[k] = top > 0 ? top / 65535.f : 0;
  }

  template <int M> void up(const Board& b, int l, const Op& o, int n, float* V) {
    switch (T.n[o.node].ch.size()) { case 2: return upN<M, 2>(b, l, o, n, V); case 3: return upN<M, 3>(b, l, o, n, V); case 4: return upN<M, 4>(b, l, o, n, V); case 5: return upN<M, 5>(b, l, o, n, V); default: upN<M, 0>(b, l, o, n, V); }
  }
  template <int M, int NA> void upN(const Board& b, int l, const Op& o, int n, float* V) {  // our own decision
    const int na = NA ? NA : (int)T.n[o.node].ch.size(), k = at[o.node]; size_t off = offset(l, b, T.n[o.node].pl, k);
    float* v = V + (size_t)o.first * n; float* out = V + (size_t)o.v * n; vf s[NA ? NA : na];
    if (M == BEST) { for (int j = 0; j < n; j += W) { vf x = ld(v + j); for (int a = 1; a < na; a++) x = vmax(x, ld(v + (size_t)a * n + j)); st(out + j, ld(out + j) + x); } return; }
    if (M == AVG) { for (int j = 0; j < n; j += W) { match<NA>(b.Q + off, na, j, s); vf x = vset(0); for (int a = 0; a < na; a++) x += s[a] * ld(v + (size_t)a * n + j); st(out + j, ld(out + j) + x); } return; }
    // Read once: the strategy, the value and the new regrets come out of one pass, and are packed in a second.
    int16_t* R = b.R + off; vf mx = vset(0), dp = vset(pd * b.rs[k]), dn = vset(nd * b.rs[k]), even = vset(1.f / na);
    for (int j = 0; j < n; j += W) {
      ahead(R + ((ptrdiff_t)j - n) * na, na);
      const int16_t* q = R + (size_t)j * na; vf t = vset(0), r[NA ? NA : na], x = vset(0);
      for (int a = 0; a < na; a++) { r[a] = lds(q + a * W); s[a] = vmax(r[a], vset(0)); t += s[a]; }
      vi z = t > 0.f; vf inv = 1.f / (z ? t : vset(1)), u = z ? vset(0) : even;
      for (int a = 0; a < na; a++) x += (s[a] * inv + u) * ld(v + (size_t)a * n + j);
      st(out + j, ld(out + j) + x);
      for (int a = 0; a < na; a++) { vf y = r[a] * (r[a] > 0.f ? dp : dn) + (ld(v + (size_t)a * n + j) - x); mx = vmax(mx, vabs(y)); st(v + (size_t)a * n + j, y); }
    }
    float top = hmax(mx); vf en = vset(top > 0 ? 32767.f / top : 0);
    for (int j = 0; j < n; j += W) for (int a = 0; a < na; a++) sts(R + (size_t)j * na + a * W, ld(v + (size_t)a * n + j) * en);
    b.rs[k] = top / 32767.f;
  }

  // ---- a street ------------------------------------------------------------
  // rin[k] and acc[k] are the parent's reach and value rows for way-in k.
  template <int M> void street(int l, int bi, int p, const float* const* rin, float* const* acc, char* mem, int tid) {
    const Board& b = B[l][bi]; int o = 1 - p, no = b.pm[o], np = b.pm[p]; float w = l == 0 ? 1.f : l == D ? 1.f / 44 : 1.f / 45;
    vf* t = (vf*)mem; vf* y = t + no + 1; float* X = (float*)(y + np + 1);
    const uint16_t *oo = b.ord[o].data(), *op = b.ord[p].data();
    for (const Prog& g : P[l][p]) {
      float* V = X + (size_t)g.slots * no; char* rest = (char*)(V + (size_t)g.vals * np); memset(V, 0, rest - (char*)V);
      for (int k = g.r0; k < g.r1; k++) { const float* r = rin[k]; float* x = X + (size_t)(k - g.r0) * no; int j = 0; for (; j < b.m[o]; j++) x[j] = r[oo[j]] * w; for (; j < no; j++) x[j] = 0; }
      for (const Op& q : g.ops) if (T.n[q.node].pl == o) down<M>(b, l, q, no, X);
      for (size_t i = 0; i < g.fold.size(); i += W) folds(b, p, &g.fold[i], (int)std::min<size_t>(W, g.fold.size() - i), X, V, t, y);
      for (size_t i = 0; i < g.show.size(); i += W) shows(b, p, &g.show[i], (int)std::min<size_t>(W, g.show.size() - i), X, V, t, y, S.plain());
      if (!g.close.empty()) deal<M>(l, bi, p, g, X, V, rest, tid);
      if (cap.on && cap.lvl == l && cap.board == bi) grab(g, no, np, X, V);
      for (size_t i = g.ops.size(); i-- > 0;) if (T.n[g.ops[i].node].pl == p) up<M>(b, l, g.ops[i], np, V);
      for (int k = g.r0; k < g.r1; k++) { const float* v = V + (size_t)(k - g.r0) * np; float* a = acc[k]; float f = b.orbit; for (int i = 0; i < b.m[p]; i++) a[op[i]] += v[i] * f; }
    }
  }
  void grab(const Prog& g, int no, int np, const float* X, const float* V) {
    for (auto& q : g.ops) if (q.node == cap.node) { cap.v.assign(V + (size_t)q.first * np, V + (size_t)(q.first + T.n[q.node].ch.size()) * np); cap.r.assign(X + (size_t)q.slot * no, X + (size_t)(q.slot + 1) * no); }
  }

  template <int M> void deal(int l, int bi, int p, const Prog& g, const float* X, float* V, char* mem, int tid) {
    const Board& b = B[l][bi]; int no = b.pm[1 - p], np = b.pm[p], nc = (int)g.close.size(); bool par = l == 0 && pool.n > 1, direct = !par && b.sym.size() == 1;
    vector<const float*> rin(nc); vector<int> uniq, idx(nc);
    for (int k = 0; k < nc; k++) { rin[g.close[k].root] = X + (size_t)g.close[k].slot * no; int v = g.close[k].v, u = 0; while (u < (int)uniq.size() && uniq[u] != v) u++; if (u == (int)uniq.size()) uniq.push_back(v); idx[g.close[k].root] = u; }
    int nu = (int)uniq.size();
    auto kids = [&](float* A, char* mm, int id, int kid) { vector<float*> acc(nc); for (int k = 0; k < nc; k++) acc[k] = direct ? V + (size_t)uniq[idx[k]] * np : A + (size_t)idx[k] * np; street<M>(l + 1, kid, p, rin.data(), acc.data(), mm, id); };
    vector<vector<float>> sum;
    if (par) {
      sum.resize(pool.n); bool one = only[1] >= 0;
      pool.run(one ? 1 : b.nkid, [&](int i, int id) { auto& A = sum[id]; if (A.empty()) A.assign((size_t)nu * np, 0.f); kids(A.data(), scratch[id]->at() + (id ? 0 : mem - scratch[0]->at()), id, one ? only[1] : order[i]); });
      for (int t2 = 1; t2 < pool.n; t2++) if (!sum[t2].empty()) { if (sum[0].empty()) sum[0].swap(sum[t2]); else for (size_t i = 0; i < sum[0].size(); i++) sum[0][i] += sum[t2][i]; }
    } else {
      float* A = (float*)mem; if (!direct) { mem += (size_t)nu * np * 4; memset(A, 0, (size_t)nu * np * 4); }
      for (int i = 0; i < b.nkid; i++) { int kid = b.kid0 + (l == 0 ? order[i] : i); if (only[l + 1] < 0 || only[l + 1] == kid) kids(A, mem, tid, kid); }
      if (direct) return;
      sum.resize(1); symm(b, p, uniq, A, V); return;
    }
    symm(b, p, uniq, sum[0].data(), V);
  }
  void symm(const Board& b, int p, const vector<int>& uniq, const float* A, float* V) {
    int np = b.pm[p]; for (size_t u = 0; u < uniq.size(); u++) { float* v = V + (size_t)uniq[u] * np; const float* a = A + u * np; for (auto& q : b.perm[p]) for (int i = 0; i < b.m[p]; i++) v[i] += a[q[i]]; }
  }

  // ---- the outside ----------------------------------------------------------
  template <int M> double pass(int p, vector<float>* hand = 0) {
    vector<float> r(pad((int)H[1 - p].size())), a(pad((int)H[p].size())); for (size_t i = 0; i < H[1 - p].size(); i++) r[i] = H[1 - p][i].w;
    const float* rp = r.data(); float* ap = a.data(); street<M>(0, 0, p, &rp, &ap, scratch[0]->at(), 0);
    double s = 0; for (size_t i = 0; i < H[p].size(); i++) s += (double)a[i] * H[p][i].w; if (hand) *hand = a; return s / norm;
  }
  void step() {
    double t = iter++; pd = (float)(pow(t, alpha) / (pow(t, alpha) + 1)); nd = (float)(beta <= -100 ? 0 : pow(t, beta) / (pow(t, beta) + 1)); gd = (float)pow(t / (t + 1), gamma);
    if (!t) pd = nd = gd = 0;
    pass<CFR>(0); pass<CFR>(1);
  }
  double exploit() {  // percent of the pot
    double g = pass<BEST>(0) + pass<BEST>(1); if (!S.plain()) g -= pass<AVG>(0) + pass<AVG>(1); return g / 2 / S.pot * 100;
  }
};
int Solver::sperm[24][4];
static double now() { return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count(); }
