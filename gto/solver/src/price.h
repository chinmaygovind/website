// Pricing one decision against the bots. See model.h for the two ways it is done.
#pragma once
#include <time.h>
#include "model.h"

namespace price {
// Budgets are in work, not in time on the wall: the box is shared, and an answer that is worse whenever a neighbour is busy
// is one nobody can reproduce.
static double clock_() { timespec t; clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t); return t.tv_sec + t.tv_nsec * 1e-9; }
typedef vector<float> Vec;
struct Move { int kind, to; bool yours = false; double ev = 0, se = 0; int cost = 0; };

struct Game {
  Table start; Bot bot[6], typ[6]; string pos[6]; int hero = 0, hc[2]; vector<int> board; double win = 0, lose[6] = {0};  // win: what a streak is worth when the hero takes the pot; lose[i]: what it costs when i does
  std::map<unsigned long long, std::unique_ptr<Read>> reads; std::map<unsigned long long, Vec> eqs; std::mt19937_64 rng{1};
  static unsigned long long key(const int* b, int n) { unsigned long long k = 0; for (int i = 0; i < n; i++) k |= 1ull << b[i]; return k; }
  const Read& read(const int* b, int n) { auto& r = reads[key(b, n)]; if (!r) { r.reset(new Read()); r->make(b, n); } return *r; }
  int heroScore(const int* b) { int c[7] = {b[0], b[1], b[2], b[3], b[4], hc[0], hc[1]}; return EV7(c); }

  // The hero's share against every holding from this board: exact with `most` runouts or fewer left, else that many drawn.
  Vec equity(const int* b, int n, int most) {
    Vec w(1326), t(1326); bool dead[52] = {0}; for (int i = 0; i < n; i++) dead[b[i]] = true; dead[hc[0]] = dead[hc[1]] = true; vector<int> dk; for (int c = 0; c < 52; c++) if (!dead[c]) dk.push_back(c);
    int bd[7]; for (int i = 0; i < n; i++) bd[i] = b[i];
    auto one = [&] { int h = heroScore(bd); static thread_local Scores S; S.make(bd, 5, 1ull << hc[0] | 1ull << hc[1]); float y[1326]; for (int j = 0; j < S.k; j++) y[j] = h > S.sc[j] ? 1 : h == S.sc[j] ? .5f : 0; for (int j = 0; j < S.m; j++) { int i = S.id[j]; w[i] += y[S.ent[j]]; t[i]++; } };
    int need = 5 - n, u = (int)dk.size(); long all = need == 0 ? 1 : need == 1 ? u : need == 2 ? u * (u - 1) / 2 : 1 << 30;
    if (all <= most) { if (!need) one(); else if (need == 1) for (int c : dk) { bd[4] = c; one(); } else for (int i = 0; i < u; i++) for (int j = 0; j < i; j++) { bd[3] = dk[i]; bd[4] = dk[j]; one(); } }
    else for (int k = 0; k < most; k++) { for (int i = 0; i < need; i++) std::swap(dk[i], dk[i + rng() % (u - i)]); for (int i = 0; i < need; i++) bd[n + i] = dk[i]; one(); }
    for (int i = 0; i < 1326; i++) w[i] = t[i] ? w[i] / t[i] : .5f; return w;
  }
  const Vec& eq(const int* b, int n, int most) { auto& v = eqs[key(b, n) | (n && n < 5 && most > 99 ? 1ull << 63 : 0)]; if (v.empty()) v = equity(b, n, most); return v; }

  // Every holding's chance of each move for bot i, on the clock at t. `v` may differ from t: a bet being considered.
  // `bot` is who is really there; `typ` is the one ordinary player the hero takes all of them for.
  void probs(const Table& t, int i, const int* b, const uint16_t* id, int m, float* F, float* C, float* U, float* D) { probs(bot[i], t, i, b, id, m, F, C, U, D); }
  void probs(Bot& who, const Table& t, int i, const int* b, const uint16_t* id, int m, float* F, float* C, float* U, float* D) {
    if (!t.street) {
      const Bot::Pre& p = who.pre(preNode(t, pos), t.calls, t.calls + t.raises);
      for (int k = 0; k < m; k++) { int c = PT.cls[id[k]]; float e = p.in[c], u = e * p.up[c]; F[k] = 1 - e; C[k] = e - u; U[k] = u; D[k] = 0; }
      if (t.owed(i) <= 0) for (int k = 0; k < m; k++) F[k] += C[k], C[k] = 0;
    } else respond(who, read(b, t.street + 2), {t.owed(i), t.pot(), std::max(1, t.left() - 1), t.street, t.last(i), t.aggr == i}, id, m, F, C, U, D);
    if (!t.canRaise(i)) { bool f = t.owed(i) > 0; for (int k = 0; k < m; k++) (f ? C : F)[k] += U[k] + D[k], U[k] = D[k] = 0; }
  }
  int raiseTo(const Table& t, int i, const int* b, bool big) { return t.street ? betTo(t, i, read(b, t.street + 2).wet, big, t.owed(i) > 0) : std::max(t.lo(i), std::min(t.hi(i), t.cur + (int)(t.pot() * .6))); }

  int size(const Table& t, int i, const int* b, const float* r, const float* U, const float* D, int m) {
    if (!t.canRaise(i)) return 0; double A = 0, B = 0; for (int j = 0; j < m; j++) A += r[j] * U[j], B += r[j] * D[j]; if (A + B <= 0) A = 1;
    return (int)((A * raiseTo(t, i, b, true) + B * raiseTo(t, i, b, false)) / (A + B) + .5);
  }

  // What the hero could have done, the sizes a person would think of plus the one chosen.
  vector<Move> menu(const Table& t, int kind, int to, bool full) {
    int h = hero; vector<Move> v; auto add = [&](int k, int x) { for (auto& m : v) if (m.kind == k && m.to == x) return; v.push_back({k, x}); };
    if (t.owed(h) > 0) { add(FOLD_, 0); add(CALL_, 0); } else add(CHECK_, 0);
    if (!t.canRaise(h)) return v;
    int up = t.cur > 0 ? RAISE_ : BET_, P = t.pot() + t.owed(h), cap = 0; for (int i = 0; i < t.n; i++) if (i != h && !t.fold[i]) cap = std::max(cap, t.com[i] + t.stack[i]);
    int foes = 0; for (int i = 0; i < t.n; i++) foes += i != h && t.live(i); if (!foes && kind < BET_) return v;
    int top = std::min(t.hi(h), std::max(cap, t.lo(h))); vector<double> f; if (!t.street) f = {}; else if (!full) f = {.66}; else if (t.owed(h) > 0) f = {.4, .75, 1.2}; else f = {.25, .33, .5, .66, 1, 1.5};
    vector<int> x; if (!t.street) x.push_back(t.raises ? t.cur * 3 + t.calls * t.bb : (int)(t.bb * 2.5) + t.bb * t.calls); else for (double q : f) x.push_back(t.cur + (int)(P * q + .5));
    if (top - t.cur <= (full ? 3 : 1.6) * P) x.push_back(top);
    int mine = kind == BET_ || kind == RAISE_ ? to : -1; vector<int> y;
    for (int q : x) { q = std::max(t.lo(h), std::min(top, q)); if (top - q < .15 * P) q = top; if (mine >= 0 && abs(q - mine) <= std::max(1., .04 * P)) continue; y.push_back(q); }
    if (mine >= 0) y.push_back(mine); std::sort(y.begin(), y.end()); for (int q : y) add(up, q); return v;
  }

  // ---- one opponent after the flop: the best line there is -------------------
  struct Val { double v, var; };
  struct One { int foe; vector<uint16_t> id; int turns, rivers, street; double base, floor; };  // base: a fold's worth, which everything is measured from; floor: a branch rarer than this is checked down
  Val chance(One& o, const Table& t, const int* b, const Vec& r) {
    int n = t.street + 1; bool dead[52] = {0}; for (int i = 0; i < n; i++) dead[b[i]] = true; dead[hc[0]] = dead[hc[1]] = true; vector<int> dk; for (int c = 0; c < 52; c++) if (!dead[c]) dk.push_back(c);
    int u = (int)dk.size(), k = std::min(u, n == 3 ? o.turns : o.street == 2 ? u : o.rivers); if (k < u) { std::mt19937 g((unsigned)(key(b, n) % 1000003)); for (int i = 0; i < k; i++) std::swap(dk[i], dk[i + g() % (u - i)]); }
    int bd[5]; for (int i = 0; i < n; i++) bd[i] = b[i]; double s = 0, q = 0, in = 0; Vec x(r.size());
    // Which cards came explains most of how the ones that were walked differ, and how the hand fares when it is simply shown
    // down is cheap to know for all of them. So the answer is corrected for the cards drawn having been kind or unkind.
    vector<double> V(k), E(u); auto cut = [&](int c) { for (size_t j = 0; j < r.size(); j++) x[j] = PT.a[o.id[j]] == c || PT.b[o.id[j]] == c ? 0 : r[j]; }; bool fix = k < u && k >= 5;
    for (int i = 0; i < k; i++) { bd[n] = dk[i]; cut(dk[i]); Val y = node(o, t, bd, x, 0); V[i] = y.v; s += y.v; in += y.var; }
    if (fix) for (int i = 0; i < u; i++) { bd[n] = dk[i]; cut(dk[i]); const Vec& e = eq(bd, n + 1, 1100); for (size_t j = 0; j < r.size(); j++) E[i] += (double)x[j] * e[o.id[j]]; }
    double f = (double)u / (u - 2), m = s / k, beta = 0; if (fix) { double all = 0, some = 0, xx = 0, xy = 0, pop = 0; for (int i = 0; i < u; i++) { all += E[i] / u; if (i < k) some += E[i] / k; } for (int i = 0; i < k; i++) xx += (E[i] - some) * (E[i] - some), xy += (E[i] - some) * (V[i] - m); for (int i = 0; i < u; i++) pop += (E[i] - all) * (E[i] - all); xx = std::max(xx, pop * k / u); if (xx > 0) beta = xy / xx; for (int i = 0; i < k; i++) q += pow(V[i] - m - beta * (E[i] - some), 2); m += beta * (all - some); }
    else for (int i = 0; i < k; i++) q += pow(V[i] - m, 2);
    Val z{m * f, in / k / k * f * f}; if (k < u && k > 1) z.var += q / k / std::max(1, k - 1 - fix) * (1 - (double)k / u) * f * f; return z;
  }
  double sum(const Vec& r) { double s = 0; for (float x : r) s += x; return s; }
  Val end(One& o, const Table& t, const int* b, const Vec& r) {  // nobody has anything left to decide
    int h = hero, f = o.foe;
    if (t.fold[f] || t.fold[h]) { double s = sum(r); return {s * (t.fold[f] ? t.pot() + win - spent(t) : -lose[f] - spent(t)) - s * o.base, 0}; }
    return down(o, t, b, bn(b), r);
  }
  Val down(One& o, const Table& t, const int* b, int n, const Vec& r) {  // no more betting from here
    int h = hero, f = o.foe; const Vec& e = eq(b, n, 1100); int sc[6] = {0}, a[6], z[6], tie[6]; sc[h] = 1; t.payout(sc, a); sc[f] = 2; t.payout(sc, z); sc[h] = 2; t.payout(sc, tie);
    double W = a[h] + win, L = z[h] - lose[f], s = 0, all = 0; for (size_t j = 0; j < r.size(); j++) s += (double)r[j] * e[o.id[j]], all += r[j];
    return {s * W + (all - s) * L - all * (spent(t) + o.base), 0};  // a chop is counted as half of each, bonus included
  }
  int start0 = 0; int spent(const Table& t) const { return start0 - t.stack[hero]; }
  static int bn(const int* b) { int n = 0; while (n < 5 && b[n] >= 0) n++; return n; }
  Val node(One& o, const Table& t, const int* b, const Vec& r, int raised) {
    if (t.done) return end(o, t, b, r);
    int i = t.act; double s = sum(r); if (s < 1e-9) return {0, 0};
    if (i == hero) {
      auto v = menu(t, -1, 0, o.street > 1); Val best{-1e18, 0};
      for (auto& m : v) { if (m.kind >= BET_ && raised >= (t.street == o.street ? 2 : 1)) continue; Val x = go(o, t, b, r, m.kind, m.to, raised); if (x.v > best.v) best = x; }
      return best;
    }
    int m = (int)r.size(); Vec p(m * 4); probs(t, i, b, o.id.data(), m, &p[0], &p[m], &p[2 * m], &p[3 * m]); Val z{0, 0}; int k[3] = {t.owed(i) > 0 ? FOLD_ : CHECK_, CALL_, RAISE_};
    // One size, the average of the two it reaches for. Told apart they would be a tell - the big one is the strong hand - and
    // a best line that reads a program's rounding is not a line anybody could play.
    int to[3] = {0, 0, size(t, i, b, r.data(), &p[2 * m], &p[3 * m], m)}; for (int j = 0; j < m; j++) p[2 * m + j] += p[3 * m + j];
    double sd = 0; for (int a = 0; a < 3; a++) {
      Vec x(m); double q = 0; for (int j = 0; j < m; j++) q += x[j] = r[j] * p[a * m + j]; if (q < 1e-7 * s) continue; Val y{0, 0};
      if (q < o.floor && k[a] != FOLD_) { Table c = t; c.apply(k[a], to[a]); double v = -1e18; if (!c.done && c.act == hero && c.owed(hero) > 0) v = -q * (spent(c) + o.base + lose[o.foe]), c.apply(CALL_, 0); y = down(o, c, b, t.street + 2, x); y.v = std::max(y.v, v); }
      else y = go(o, t, b, x, k[a], to[a], raised);
      z.v += y.v; sd += sqrt(std::max(0., y.var));  // the same cards were drawn under each, so the errors move together
    }
    z.var = sd * sd; return z;
  }
  Val go(One& o, const Table& t, const int* b, const Vec& r, int kind, int to, int raised) {
    Table x = t; int st = t.street; bool h = t.act == hero; x.apply(kind, to); int bd[6] = {-1, -1, -1, -1, -1, -1}; for (int i = 0; i < st + 2; i++) bd[i] = b[i];
    if (x.done) return end(o, x, bd, r);
    if (x.street != st) return chance(o, x, bd, r);
    return node(o, x, bd, r, raised + (h && kind >= BET_));
  }
  void best(const Table& t, const int* b, const Vec& range, int foe, vector<Move>& v, int turns, int rivers, double limit) {
    One o; o.foe = foe; o.street = t.street; o.base = -lose[foe]; start0 = t.stack[hero]; Vec r; double s = 0; for (int i = 0; i < 1326; i++) if (range[i] > 0) o.id.push_back(i), r.push_back(range[i]), s += range[i];
    o.floor = .0005 * s; if (s <= 0) return;
    // A flop is walked over some of the turns and rivers: a few first, to see what they cost, then as many as the time buys.
    auto pass = [&] { for (auto& m : v) { Val x = go(o, t, b, r, m.kind, m.to, 0); m.ev = x.v / s; m.se = sqrt(std::max(0., x.var)) / s; } };
    if (t.street != 1) { pass(); runouts = t.street == 2 ? 46 : 1; return; }
    double a = clock_(); o.turns = o.rivers = 6; pass(); double k = 36 * limit / std::max(1e-4, clock_() - a); if (k > 80) { o.rivers = std::min(rivers, (int)sqrt(k)); o.turns = std::min(turns, (int)(k / o.rivers)); pass(); } runouts = std::min(47, o.turns) * std::min(46, o.rivers);
  }
  int runouts = 0;

  // ---- everything else: deal it out ------------------------------------------
  struct Nd { Table t; Vec r[6], g[6];  // r: what each really can have; g: what the hero would think, judging him by the ordinary player
    int kind = -1, to = 0, up = -1; double worth = 1e18; std::map<int, std::unique_ptr<Nd>> kid; };
  struct Deal { int hole[6]; int bd[5]; int cls[6]; float u[6][4][4]; };
  // The hero's policy later in the hand: whatever would win most if the betting stopped with this street, taking every
  // opponent for the same ordinary player. He is never told who is who, because nobody at a table is: played with each
  // one's own numbers instead, junk came out worth several big blinds that no person could have collected.
  void policy(Nd& d, const int* b) {
    const Table& t = d.t; int n = t.street ? t.street + 2 : 0; const Vec& e = n ? eq(b, n, n == 5 ? 1 : 10) : eq(b, 0, 160); int h = hero; double all = 1; vector<int> f; double base = -1e18;
    for (int i = 0; i < t.n; i++) if (i != h && !t.fold[i]) { f.push_back(i); double s = 0, z = 0; for (size_t j = 0; j < ids[i].size(); j++) s += d.g[i][j] * e[ids[i][j]], z += d.g[i][j]; all *= z > 0 ? s / z : .5; }
    int pot = t.pot(); auto take = [&](double v, int k, int to) { if (v > base) base = v, d.kind = k, d.to = to; };
    if (t.owed(h) > 0) { take(0, FOLD_, 0); take(all * (pot + win) - (1 - all) * t.owed(h), CALL_, 0); } else take(all * (pot + win), CHECK_, 0);
    int ups = 0; for (int i = 0; i < t.n; i++) ups += t.live(i) && i != h; if (!t.canRaise(h) || !ups) return;
    int P = pot + t.owed(h), top = t.hi(h); vector<int> x; for (double q : {.5, 1.}) x.push_back(t.cur + (int)(P * q)); if (top - t.cur <= 1.5 * P) x = {x[0], top};
    for (int to : x) {
      to = std::max(t.lo(h), std::min(top, to)); int pay = to - t.com[h]; Table q = t; q.apply(RAISE_, to); if (q.done) continue; int k = (int)f.size(); double go[6], win1[6]; int put_[6];
      for (int a = 0; a < k; a++) {
        int i = f[a]; int m = (int)ids[i].size(); if (t.in[i] || q.owed(i) <= 0) { double s = 0, z = 0; for (int j = 0; j < m; j++) s += d.g[i][j] * e[ids[i][j]], z += d.g[i][j]; go[a] = 1; win1[a] = z > 0 ? s / z : .5; put_[a] = 0; continue; }
        float p[4][1326]; probs(typ[i], q, i, b, ids[i].data(), m, p[0], p[1], p[2], p[3]); double z = 0, c = 0, s = 0; for (int j = 0; j < m; j++) { double w = d.g[i][j], y = w * (1 - p[0][j]); z += w; c += y; s += y * e[ids[i][j]]; } go[a] = z > 0 ? c / z : 0; win1[a] = c > 0 ? s / c : 0; put_[a] = q.owed(i);
      }
      double v = 0; for (int S = 0; S < 1 << k; S++) { double p = 1, w = 1; int in = 0, most = 0; for (int a = 0; a < k; a++) if (S >> a & 1) p *= go[a], w *= win1[a], in += put_[a], most = std::max(most, t.com[f[a]] + put_[a]); else p *= 1 - go[a]; int at = std::min(pay, std::max(0, most - t.com[h])); v += p * (S ? w * (pot + in + win) - (1 - w) * at : pot + win); }
      take(v, t.cur ? RAISE_ : BET_, to);
    }
  }
  vector<uint16_t> ids[6];
  Nd* child(Nd& d, const int* b, int kind, int to) {
    int k = kind * 1000003 + to; auto& c = d.kid[k]; if (c) return c.get(); c.reset(new Nd()); Nd& z = *c; z.t = d.t; int a = d.t.act, st = d.t.street; z.t.apply(kind, to);
    for (int i = 0; i < z.t.n; i++) if (i != hero && !z.t.fold[i]) {
      z.r[i] = d.r[i]; z.g[i] = d.g[i]; int m = (int)ids[i].size();
      if (i == a) { float p[4][1326]; probs(d.t, i, b, ids[i].data(), m, p[0], p[1], p[2], p[3]); for (int j = 0; j < m; j++) z.r[i][j] *= kind <= CHECK_ ? p[0][j] : kind == CALL_ ? p[1][j] : p[2][j] + p[3][j];
        probs(typ[i], d.t, i, b, ids[i].data(), m, p[0], p[1], p[2], p[3]); double s = 0; for (int j = 0; j < m; j++) s += z.g[i][j] *= kind <= CHECK_ ? p[0][j] : kind == CALL_ ? p[1][j] : p[2][j] + p[3][j]; if (s < 1e-6) z.g[i] = d.g[i]; }  // the ordinary player never does it: nothing learned
      if (!z.t.done && z.t.street != st) { unsigned long long q = key(b, z.t.street + 2); for (int j = 0; j < m; j++) if (q >> PT.a[ids[i][j]] & 1 || q >> PT.b[ids[i][j]] & 1) z.r[i][j] = z.g[i][j] = 0; }
    }
    return &z;
  }
  struct Log { vector<std::array<int, 3>> a; };
  double run(Nd* d, const Deal& x, Log* log = 0) {
    int cnt[6][4] = {{0}};
    while (!d->t.done) {
      int i = d->t.act, k, to = 0, s = d->t.street;
      if (i == hero) { if (d->kind < 0) policy(*d, x.bd); k = d->kind; to = d->to; }
      else {
        uint16_t id = (uint16_t)x.hole[i]; float p[4]; probs(d->t, i, x.bd, &id, 1, p, p + 1, p + 2, p + 3); int c = std::min(3, cnt[i][s]++); float u = x.u[i][s][c];
        // Highest rolls act strongest, so the same roll means the same mood whatever the hero did.
        if (u < p[0]) k = d->t.owed(i) > 0 ? FOLD_ : CHECK_; else if (u < p[0] + p[1]) k = CALL_; else if (p[2] + p[3] > 0) { k = d->t.cur ? RAISE_ : BET_; 
          if (d->up < 0) { int m = (int)ids[i].size(); float q[4][1326]; probs(d->t, i, x.bd, ids[i].data(), m, q[0], q[1], q[2], q[3]); d->up = size(d->t, i, x.bd, d->r[i].data(), q[2], q[3], m); }
          to = d->up; } else k = p[1] > 0 ? CALL_ : d->t.owed(i) > 0 ? FOLD_ : CHECK_;
      }
      if (log) log->a.push_back({i, k, to});
      d = child(*d, x.bd, k, to);
    }
    const Table& t = d->t; if (d->worth < 1e17) return d->worth; int sc[6] = {0}, out[6];
    if (!log && t.left() == 2 && !t.fold[hero]) {
      // Two left: average over everything this opponent can have here rather than the one hand dealt. Same mean, a fraction of the noise.
      int f = 0; while (f == hero || t.fold[f]) f++; const Vec& e = eq(x.bd, 5, 1); double s = 0, z = 0; for (size_t j = 0; j < ids[f].size(); j++) s += d->r[f][j] * e[ids[f][j]], z += d->r[f][j];
      if (z > 0) { sc[hero] = 1; t.payout(sc, out); double W = out[hero] + win; sc[f] = 2; t.payout(sc, out); double L = out[hero] - lose[f]; return d->worth = (W * s + L * (z - s)) / z - spent(t); }
    }
    if (t.left() > 1) for (int i = 0; i < t.n; i++) if (!t.fold[i]) { int c[7] = {x.bd[0], x.bd[1], x.bd[2], x.bd[3], x.bd[4], i == hero ? hc[0] : PT.a[x.hole[i]], i == hero ? hc[1] : PT.b[x.hole[i]]}; sc[i] = EV7(c); }
    t.payout(sc, out);
    // Who took it. The part of a bet nobody could match comes back and is not winnings, and the odd cent of a split does not
    // make its holder the only winner: `Hand._return_uncalled` and `Table._settle`.
    int up = 0, back = 0; for (int i = 1; i < t.n; i++) if (t.tot[i] > t.tot[up]) up = i; for (int i = 0; i < t.n; i++) if (i != up) back = std::max(back, t.tot[i]); back = t.left() > 1 && !t.fold[up] ? t.tot[up] - back : 0;
    int top = 0, who = -1, many = 0; for (int i = 0; i < t.n; i++) if (out[i] - (i == up) * back > top) top = out[i] - (i == up) * back, who = i; for (int i = 0; i < t.n; i++) { int o = out[i] - (i == up) * back; many += o > 0 && top - o < t.n; }
    return out[hero] - spent(t) + (many > 1 ? 0 : who == hero ? win : -lose[who]);
  }
  // How well a finished board treats the hero, in four numbers whose averages are cheap to know very well. What the
  // moves are worth is mostly this luck, so taking out the part it explains leaves far less noise for the same work.
  enum { NX = 4 };
  std::array<double, NX> luck(const Table& t, const int* b, const vector<vector<double>>& cum) {
    const Vec& e = eq(b, 5, 1); double all = 1, low = 1; for (int i = 0; i < t.n; i++) if (!ids[i].empty()) { double s = 0, z = 0, last = 0; for (size_t j = 0; j < ids[i].size(); j++) { double w = cum[i][j] - last; last = cum[i][j]; s += w * e[ids[i][j]]; z += w; } double q = z > 0 ? s / z : .5; all *= q; low = std::min(low, q); }
    return {low, all, low > .8 ? low - .8 : 0, low > .93 ? low - .93 : 0};
  }
  // Common cards and common rolls across the moves, so the differences are far better known than the values.
  int play(const Table& t, const int* b0, int known, const Vec* range, const Vec* think, vector<Move>& v, int boards, int each, double limit, double& equityOut) {
    start0 = t.stack[hero]; double t0 = clock_(); vector<vector<double>> cum(6); vector<int> dk; bool dead[52] = {0}; for (int i = 0; i < known; i++) dead[b0[i]] = true; dead[hc[0]] = dead[hc[1]] = true; for (int c = 0; c < 52; c++) if (!dead[c]) dk.push_back(c);
    for (int i = 0; i < t.n; i++) { ids[i].clear(); if (i == hero || t.fold[i]) continue; double s = 0; for (int j = 0; j < 1326; j++) if (range[i][j] > 0 || think[i][j] > 0) { ids[i].push_back(j); cum[i].push_back(s += range[i][j]); } }
    if (t.owed(hero) <= 0) v.push_back({FOLD_, 0}); size_t fold = 0; while (v[fold].kind != FOLD_) fold++;  // the zero everything is measured from
    int M = (int)v.size(), N = 0, used = 0; vector<vector<double>> S; vector<int> cnt; vector<std::array<double, NX>> xs; double eqs_ = 0; std::uniform_real_distribution<double> U(0, 1);
    for (int q = 0; q < boards; q++) {
      Deal x; for (int i = 0; i < known; i++) x.bd[i] = b0[i]; for (int i = known; i < 5; i++) { std::swap(dk[i - known], dk[i - known + rng() % (dk.size() - (i - known))]); x.bd[i] = dk[i - known]; }
      vector<std::unique_ptr<Nd>> root; for (int a = 0; a < M; a++) { root.emplace_back(new Nd()); root[a]->t = t; for (int i = 0; i < t.n; i++) if (i != hero && !t.fold[i]) for (int id : ids[i]) root[a]->r[i].push_back(range[i][id]), root[a]->g[i].push_back(think[i][id]); }
      vector<double> s(M); int k = 0; unsigned long long bk = key(x.bd, 5) | 1ull << hc[0] | 1ull << hc[1];
      for (int e = 0; e < each; e++) {
        unsigned long long used_ = bk; bool ok = true; for (int i = 0; i < t.n && ok; i++) { if (ids[i].empty()) continue; double y = U(rng) * cum[i].back(); int j = ids[i][std::min(cum[i].size() - 1, (size_t)(std::upper_bound(cum[i].begin(), cum[i].end(), y) - cum[i].begin()))]; unsigned long long m = 1ull << PT.a[j] | 1ull << PT.b[j]; if (used_ & m) ok = false; used_ |= m; x.hole[i] = j; }
        for (auto& y : x.u) for (auto& z : y) for (float& f : z) f = (float)U(rng); if (!ok) continue; k++;
        for (int a = 0; a < M; a++) s[a] += run(child(*root[a], x.bd, v[a].kind, v[a].to), x);
        int hs = heroScore(x.bd), c[7] = {x.bd[0], x.bd[1], x.bd[2], x.bd[3], x.bd[4]}, tie = 1; bool lost = false; for (int i = 0; i < t.n && !lost; i++) if (!ids[i].empty()) { c[5] = PT.a[x.hole[i]]; c[6] = PT.b[x.hole[i]]; int z = EV7(c); if (z > hs) lost = true; else if (z == hs) tie++; } if (!lost) eqs_ += 1. / tie;
      }
      if (known < 5) { xs.push_back(luck(t, x.bd, cum)); for (int n = std::max(3, known + 1); n <= 5; n++) { reads.erase(key(x.bd, n)); eqs.erase(key(x.bd, n)); } }
      S.push_back(s); cnt.push_back(k); N += k; used++; if ((clock_() - t0 > limit && q >= 15) || (used >= 60 && used % 20 == 0 && settled(v, S, cnt, N))) break;
    }
    if (!N) return 0; equityOut = eqs_ / N; if (known < 5) steady(t, b0, known, dk, cum, S, cnt, xs); vector<double> m(M); for (int a = 0; a < M; a++) { for (auto& s : S) m[a] += s[a]; m[a] /= N; }
    for (int a = 0; a < M; a++) { double z = 0; for (int q = 0; q < used; q++) { double y = (S[q][a] - S[q][fold]) - cnt[q] * (m[a] - m[fold]); z += y * y; } v[a].ev = m[a] - m[fold]; v[a].se = sqrt(z * used / std::max(1, used - 1)) / N; }
    // The spread of the gap to the best is what a mark turns on; keep it beside each move.
    size_t bst = 0; for (int a = 0; a < M; a++) if (v[a].ev > v[bst].ev) bst = a;
    gapse.assign(M, 0); for (int a = 0; a < M; a++) { double z = 0; for (int q = 0; q < used; q++) { double y = (S[q][a] - S[q][bst]) - cnt[q] * (m[a] - m[bst]); z += y * y; } gapse[a] = sqrt(z * used / std::max(1, used - 1)) / N; }
    return N;
  }
  // More dealing cannot change the mark: what was done leads every other option by four times its error.
  bool settled(const vector<Move>& v, const vector<vector<double>>& S, const vector<int>& cnt, int N) {
    size_t a = 0, Q = S.size(); while (a < v.size() && !v[a].yours) a++; if (a == v.size() || !N) return false;
    for (size_t o = 0; o < v.size(); o++) if (o != a) { double m = 0, z = 0; for (size_t q = 0; q < Q; q++) m += S[q][a] - S[q][o]; m /= N; for (size_t q = 0; q < Q; q++) z += pow(S[q][a] - S[q][o] - cnt[q] * m, 2); if (m * N <= 4 * sqrt(z * Q / (Q - 1))) return false; }
    return true;
  }
  void steady(const Table& t, const int* b0, int known, vector<int>& dk, const vector<vector<double>>& cum, vector<vector<double>>& S, const vector<int>& cnt, const vector<std::array<double, NX>>& xs) {
    int Q = (int)S.size(), M = (int)S[0].size(); if (Q < 60) return; std::array<double, NX> mean{}; int bd[5]; for (int i = 0; i < known; i++) bd[i] = b0[i];
    int many = known == 4 ? (int)dk.size() : std::min(4000, 8 * Q), left = 0; if (known == 4) for (int c : dk) { bd[4] = c; auto x = luck(t, bd, cum); eqs.erase(key(bd, 5)); left++; for (int a = 0; a < NX; a++) mean[a] += x[a]; }
    else for (int k = 0; k < many; k++) { for (int i = known; i < 5; i++) { std::swap(dk[i - known], dk[i - known + rng() % (dk.size() - (i - known))]); bd[i] = dk[i - known]; } auto x = luck(t, bd, cum); eqs.erase(key(bd, 5)); left++; for (int a = 0; a < NX; a++) mean[a] += x[a]; }
    for (auto& m : mean) m /= left; double A[NX][NX] = {{0}}; vector<vector<double>> y(Q, vector<double>(NX)); double nn = 0, sn = 0; for (int q = 0; q < Q; q++) nn += cnt[q]; (void)sn;
    for (int q = 0; q < Q; q++) for (int a = 0; a < NX; a++) y[q][a] = cnt[q] * (xs[q][a] - mean[a]);
    for (int q = 0; q < Q; q++) for (int a = 0; a < NX; a++) for (int c = 0; c < NX; c++) A[a][c] += y[q][a] * y[q][c]; for (int a = 0; a < NX; a++) A[a][a] += 1e-6 * A[a][a] + 1e-12;
    for (int m = 0; m < M; m++) {
      double mu = 0; for (int q = 0; q < Q; q++) mu += S[q][m]; mu /= nn; double B[NX][NX + 1]; for (int a = 0; a < NX; a++) { for (int c = 0; c < NX; c++) B[a][c] = A[a][c]; B[a][NX] = 0; for (int q = 0; q < Q; q++) B[a][NX] += y[q][a] * (S[q][m] - cnt[q] * mu); }
      for (int a = 0; a < NX; a++) { for (int c = a + 1; c < NX; c++) { double f = B[c][a] / B[a][a]; for (int z = a; z <= NX; z++) B[c][z] -= f * B[a][z]; } } double w[NX]; for (int a = NX - 1; a >= 0; a--) { double z = B[a][NX]; for (int c = a + 1; c < NX; c++) z -= B[a][c] * w[c]; w[a] = z / B[a][a]; }
      for (int q = 0; q < Q; q++) for (int a = 0; a < NX; a++) S[q][m] -= w[a] * y[q][a];
    }
  }
  vector<double> gapse;
};
}  // namespace price
