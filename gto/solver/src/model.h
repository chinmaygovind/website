// The trainer's table, priced: the rules of a hand and the five bots' own strategies.
//
// Everything in here is a port of Python that is the authority: `Table` of gto/engine.py,
// `Bots` of gto/bots.py and gto/texture.py. gto/tests/test_price.py replays hands played
// here through the real engine and compares every probability with the real bots, so a
// change over there that is not made here fails there.
//
// Two ways to price a decision:
//   best()   one opponent, after the flop: the most any line can win against the bot's
//            strategy, by walking everything that can happen. Later streets use a short menu.
//   play()   everything else: deal the rest of the hand many times. The bots play their own
//            strategies; the hero plays the action being priced and then a stated policy that
//            takes everybody for one ordinary player.
#pragma once
#include <map>
#include <memory>
#include <random>
#include "cards.h"

enum { FOLD_, CHECK_, CALL_, BET_, RAISE_ };  // bet and raise are one thing to the rules
static const char* KIND[] = {"fold", "check", "call", "bet", "raise"};
static inline int pid(int a, int b) { return a > b ? a * (a - 1) / 2 + b : b * (b - 1) / 2 + a; }
struct PairTab { uint8_t a[1326], b[1326]; uint8_t cls[1326]; PairTab() { for (int i = 0, x = 0; x < 52; x++) for (int y = 0; y < x; y++, i++) { a[i] = x; b[i] = y; int hi = x >> 2, lo = y >> 2; cls[i] = (x & 3) == (y & 3) ? hi * 13 + lo : lo * 13 + hi; } } };
static const PairTab PT;
static Eval EV7;
// Class c = i*13+j: a pair on the diagonal, suited when i > j, offsuit when i < j.
static string className(int c) { int i = c / 13, j = c % 13, hi = std::max(i, j), lo = std::min(i, j); string s = string() + RANKS[hi] + RANKS[lo]; return i == j ? s : s + (i > j ? "s" : "o"); }


static inline float fexp(float x) {  // e^x, good to 2e-7, written so a loop of it vectorises
  x = x < -87.f ? -87.f : x; float k = __builtin_floorf(x * 1.44269504f + .5f), r = x - k * .693359375f + k * 2.12194440e-4f;
  float p = 1 + r * (1 + r * (.5f + r * (.166666667f + r * (.0416666667f + r * (.00833333333f + r * .00138888889f)))));
  int32_t i = ((int32_t)k + 127) << 23; float s; memcpy(&s, &i, 4); return p * s;
}

// ---- the rules (engine.py) ---------------------------------------------------
struct Table {
  int n = 0, btn = 0, bb = 0; int stack[6], com[6], tot[6], acted[6]; bool fold[6], in[6];  // in: all-in
  int cur = 0, full = 0, seq = 0, street = 0, need[6], nn = 0, act = -1; bool done = false;
  int aggr = -1, raises = 0, who[2] = {-1, -1}, calls = 0;  // the last to raise; preflop raises and calls
  bool live(int i) const { return !fold[i] && !in[i]; }
  int pot() const { int s = 0; for (int i = 0; i < n; i++) s += tot[i]; return s; }
  int left() const { int s = 0; for (int i = 0; i < n; i++) s += !fold[i]; return s; }
  int owed(int i) const { return std::min(cur - com[i], stack[i]); }
  int lo(int i) const { return std::min(cur + full, com[i] + stack[i]); }
  int hi(int i) const { return com[i] + stack[i]; }
  bool canRaise(int i) const { return stack[i] > owed(i) && acted[i] < seq && hi(i) > cur; }
  bool last(int i) const { for (int k = n; k >= 1; k--) { int s = (btn + k) % n; if (!fold[s]) return s == i; } return false; }
  void put(int i, int x) { x = std::min(x, stack[i]); stack[i] -= x; com[i] += x; tot[i] += x; if (!stack[i]) in[i] = true; }
  void order(int from) { nn = 0; for (int k = 0; k < n; k++) if (live((from + k) % n)) need[nn++] = (from + k) % n; }
  void next() { while (nn && !live(need[0])) { nn--; for (int i = 0; i < nn; i++) need[i] = need[i + 1]; } act = nn ? need[0] : -1; }
  void deal(int players, int button, int sb, int big, const int* st) {
    n = players; btn = button; bb = big;
    for (int i = 0; i < n; i++) stack[i] = st[i], com[i] = tot[i] = 0, acted[i] = -1, fold[i] = in[i] = false;
    int s = n == 2 ? btn : (btn + 1) % n, b = n == 2 ? (btn + 1) % 2 : (btn + 2) % n; put(s, sb); put(b, bb);
    cur = 0; for (int i = 0; i < n; i++) cur = std::max(cur, com[i]);
    full = bb; order(n == 2 ? btn : (btn + 3) % n); next(); settle();
  }
  void apply(int k, int to) {
    int i = act;
    if (k == FOLD_) fold[i] = true;
    else if (k == CALL_) { put(i, owed(i)); if (!street) calls++; }
    else if (k == BET_ || k == RAISE_) {
      int inc = to - cur; put(i, to - com[i]); cur = to; if (inc >= full) { full = inc; seq++; }
      nn = 0; for (int q = 1; q < n; q++) { int s = (i + q) % n; if (live(s) && com[s] < cur) need[nn++] = s; }
      aggr = i; if (!street) { if (raises < 2) who[raises] = i; raises++; }
    }
    acted[i] = seq; int m = 0; for (int q = 0; q < nn; q++) if (need[q] != i) need[m++] = need[q]; nn = m;
    next(); settle();
  }
  void settle() {
    while (!done) {
      if (left() == 1) { done = true; return; }
      if (act >= 0) return;
      if (street == 3) { done = true; return; }
      for (int i = 0; i < n; i++) com[i] = 0, acted[i] = -1;
      cur = 0; full = bb; seq = 0; street++; int l = 0; for (int i = 0; i < n; i++) l += live(i);
      nn = 0; if (l > 1) order((btn + 1) % n);
      next();
    }
  }
  // Who gets what, side pots and odd chips included. Scores matter only at a showdown.
  void payout(const int* score, int* out) const {
    for (int i = 0; i < n; i++) out[i] = 0;
    if (left() == 1) { for (int i = 0; i < n; i++) if (!fold[i]) out[i] = pot(); return; }
    int prev = 0, open = 0; bool any = false; int potAmt[6]; unsigned elig[6]; int np = 0; (void)open; (void)any;
    while (true) {
      int lv = 1 << 30; for (int i = 0; i < n; i++) if (tot[i] > prev) lv = std::min(lv, tot[i]);
      if (lv == 1 << 30) break;
      int amt = 0; unsigned e = 0; for (int i = 0; i < n; i++) { amt += std::min(tot[i], lv) - std::min(tot[i], prev); if (!fold[i] && tot[i] >= lv) e |= 1u << i; }
      if (e) { potAmt[np] = amt; elig[np++] = e; } else if (np) potAmt[np - 1] += amt;
      prev = lv;
    }
    for (int p = 0; p < np; p++) {
      int best = -1, w = 0; for (int i = 0; i < n; i++) if (elig[p] >> i & 1) best = std::max(best, score[i]);
      for (int i = 0; i < n; i++) w += (elig[p] >> i & 1) && score[i] == best;
      int sh = potAmt[p] / w, rem = potAmt[p] % w;
      for (int k = 1; k <= n; k++) { int i = (btn + k) % n; if ((elig[p] >> i & 1) && score[i] == best) { out[i] += sh + rem; rem = 0; } }
    }
  }
};

// Every holding's score on a board, dead ones left out. With no flush in reach only the two ranks matter, so a hundred
// or so looks do for a thousand hands: `ent` says which look each hand shares, `sc` what it came to.
struct Scores {
  int m = 0, k = 0, sc[1326]; uint16_t id[1326], ent[1326];
  void make(const int* b, int n, unsigned long long dead) {
    int su[4] = {0}, c[7]; for (int i = 0; i < n; i++) dead |= 1ull << b[i], su[b[i] & 3]++, c[i] = b[i]; int16_t memo[169]; memset(memo, -1, sizeof memo); m = k = 0;
    for (int i = 0; i < 1326; i++) {
      int x = PT.a[i], y = PT.b[i]; if (dead >> x & 1 || dead >> y & 1) continue; int s = x & 3, z = y & 3; bool fl = s == z ? su[s] >= 3 : su[s] >= 4 || su[z] >= 4; int16_t& q = memo[(x >> 2) * 13 + (y >> 2)]; int e;
      if (fl || q < 0) { c[n] = x; c[n + 1] = y; e = k++; sc[e] = EV7(c, n + 2); if (!fl) q = (int16_t)e; } else e = q;
      id[m] = (uint16_t)i; ent[m++] = (uint16_t)e;
    }
  }
};
// ---- a board, read for every holding at once (texture.py) --------------------
struct Read {
  int len = 0; int bd[5]; float lg[1326]; uint8_t outs[1326]; float wet = 0;  // lg: log of the share of other holdings beaten
  float strength(int i) const { return expf(lg[i]); }
  void make(const int* board, int n) {
    len = n; bool dead[52] = {0}; int su[4] = {0}, bm = 0, cnt[13] = {0};
    for (int i = 0; i < n; i++) { bd[i] = board[i]; dead[bd[i]] = true; su[bd[i] & 3]++; bm |= 1 << (bd[i] >> 2); cnt[bd[i] >> 2]++; }
    static thread_local std::pair<int, int> v[1326]; static thread_local Scores S; S.make(bd, n, 0); int m = S.m, by[1326], at[1327] = {0}; for (int i = 0; i < 1326; i++) lg[i] = -70, outs[i] = 0;
    for (int i = 0; i < S.k; i++) by[i] = i;
    std::sort(by, by + S.k, [&](int x, int y) { return S.sc[x] < S.sc[y]; }); int cl[1326], g = -1, was = -1; for (int i = 0; i < S.k; i++) { if (S.sc[by[i]] != was) g++, was = S.sc[by[i]]; cl[by[i]] = g; }  // equal hands, one class
    for (int i = 0; i < m; i++) at[cl[S.ent[i]] + 1]++; for (int i = 0; i <= g; i++) at[i + 1] += at[i]; for (int i = 0; i < m; i++) v[at[cl[S.ent[i]]]++] = {S.sc[S.ent[i]], S.id[i]}; int C[52] = {0}, E[52], u = 52 - n, tot = u * (u - 1) / 2 - (2 * u - 3);
    for (int i = 0; i < m;) {
      int j = i; memset(E, 0, sizeof E); while (j < m && v[j].first == v[i].first) { E[PT.a[v[j].second]]++; E[PT.b[v[j].second]]++; j++; }
      for (int k = i; k < j; k++) { int h = v[k].second, a = PT.a[h], b = PT.b[h]; double below = i - C[a] - C[b], eq = (j - i) - E[a] - E[b] + 1, s = (below + eq / 2) / tot; lg[h] = s > 0 ? (float)log(s) : -70.f; }
      for (int k = i; k < j; k++) { C[PT.a[v[k].second]]++; C[PT.b[v[k].second]]++; } i = j;
    }
    if (n < 5) for (int i = 0; i < m; i++) {
      int h = v[i].second, a = PT.a[h], b = PT.b[h], fd = 0;
      for (int s = 0; s < 4; s++) { int mine = ((a & 3) == s) + ((b & 3) == s); if (!mine) continue; int t = mine + su[s]; if (t >= 5) fd = 3; else if (t == 4 && fd < 2) fd = 2; }
      int mk = bm | 1 << (a >> 2) | 1 << (b >> 2), have = EV7.st[mk], sd = 0;
      for (int r = 0; r < 13; r++) { if (mk >> r & 1) continue; int g = EV7.st[mk | 1 << r]; if (g < 0 || g == have || EV7.st[bm | 1 << r] == g) continue; sd += 4; }
      outs[h] = (fd == 2 ? 9 : 0) + (fd == 2 && sd ? (int)(sd * 0.75) : sd);
    }
    int fl = 0, con = 0; for (int s = 0; s < 4; s++) fl = std::max(fl, su[s]);
    for (int x = 0; x < 13; x++) for (int y = 0; y < x; y++) if (cnt[x] && cnt[y] && x - y <= 4) con++;
    double w = .35 * (fl >= 3) + .20 * (fl == 2) + .12 * con + .15 * ((31 - __builtin_clz(bm)) >= 10); wet = (float)(nearbyint(std::min(1.0, w) * 1000) / 1000);
  }
};

// ---- the bots (bots.py) ------------------------------------------------------
struct Pref { double width; vector<std::pair<double, int>> order; };  // classes, most wanted first
struct Bot {
  float aggr = 1, bluff = 1, sticky = 1, f2c = .5f, cbet = .5f, cbetMem = 1; double limp = 0, three = 0, tilt = 0, enter = 1;
  string pos; std::map<string, Pref> pref; bool on = false;
  struct Pre { float in[169], up[169]; }; std::map<string, std::unique_ptr<Pre>> memo;
  // How often each class plays, and raises given that it plays, at one preflop node.
  const Pre& pre(const string& node, int limpers, int entrants) {
    string k = node + "/" + std::to_string(limpers) + "/" + std::to_string(entrants); auto& hit = memo[k]; if (hit) return *hit;
    hit.reset(new Pre()); Pre& P = *hit; string look = node.compare(0, 3, "vs_") ? "rfi" : node; auto f = pref.find(look); if (f == pref.end()) fail("no preflop table: " + pos + " " + look);
    double w = f->second.width; if (limpers) w *= 1.45; if (entrants > 1) w *= pow(.80, entrants - 1); (void)0;
    w = std::max(3.0, std::min(94.0, w)); double target = 1326 * w / 100, band = 1326 * .16, seen = 0, wt[169] = {0}, sum = 0;
    for (auto& q : f->second.order) { int c = q.second, i = c / 13, j = c % 13, cn = i == j ? 6 : i > j ? 4 : 12; double mid = seen + cn / 2.0, x = mid <= target - band / 2 ? 1 : mid >= target + band / 2 ? 0 : (target + band / 2 - mid) / band; if (x > .001) { wt[c] = nearbyint(std::min(1.0, x) * 1e4) / 1e4; sum += wt[c] * cn; } seen += cn; }
    vector<int> o; for (int c = 0; c < 169; c++) if (wt[c] > 0) o.push_back(c);
    static vector<string> nm = [] { vector<string> v; for (int c = 0; c < 169; c++) v.push_back(className(c)); return v; }();
    std::sort(o.begin(), o.end(), [&](int x, int y) { return wt[x] != wt[y] ? wt[x] > wt[y] : nm[x] < nm[y]; });
    bool un = node == "rfi" || node == "limped"; double base = un ? 1 - limp / 100 : !node.compare(0, 6, "vs_rfi") ? std::min(1.0, three / std::max(sum / 13.26, 1.0)) : !node.compare(0, 7, "vs_3bet") ? .24 : .30;
    for (int c = 0; c < 169; c++) P.in[c] = (float)std::min(1.0, wt[c] * enter), P.up[c] = 0;
    for (size_t r = 0; r < o.size(); r++) { double s = 1 - r / std::max(1.0, o.size() - 1.0), x = base * ((un ? .85 : .60) + (un ? .30 : .80) * s) * (1 + .25 * tilt); P.up[o[r]] = (float)std::max(0.0, std::min(1.0, x)); }
    return P;
  }
};
struct Spot2 { int call, pot, opps, street; bool pos, aggr; };  // what a bot is looking at after the flop

// The chance of each thing a bot can do with each of m holdings. Four rows of m:
// fold (or check), call, and the two raises (or bets) by which size it reaches for.
static void respond(const Bot& b, const Spot2& s, const float* lg, const float* ou, int m, float* F, float* C, float* U, float* D) {
  auto c01 = [](float x) { return x <= 0 ? 0.f : x >= 1 ? 1.f : x; };
  if (s.call > 0) {
    float k = std::max(1, s.opps) + std::min(1.8f, .60f + .90f * ((float)s.call / std::max(s.pot, 1))), req = (float)s.call / (s.pot + s.call), up = c01(.45f * b.aggr), bl = s.pos ? c01(.18f * b.bluff) : 0, per = s.street == 1 ? .04f : .02f, cut = logf(.90f) / k;
#pragma clang loop vectorize(enable)
    for (int i = 0; i < m; i++) {
      float cf = fexp(lg[i] * k), dr = std::min(.45f, ou[i] * per), eq = std::max(cf * b.sticky, dr + cf * .30f), r1 = lg[i] > cut ? up : 0, l = 1 - r1;
      float r2 = ou[i] >= 8 ? l * bl : 0, l2 = l - r2, f = b.f2c * (1 - eq); f = f < 0 ? 0 : f > 1 ? 1 : f; bool in = eq > req, st = eq > req * .75f;
      F[i] = in ? 0 : l2 * f + (st ? 0 : l2 * (1 - f)); C[i] = in ? l : st ? l2 * (1 - f) : 0; U[i] = r1; D[i] = in ? 0 : r2;
    }
  } else {
    float k = std::max(1, s.opps), v = c01(.85f * b.aggr), q = (s.aggr ? b.cbet : b.cbet / 1.6f) * b.cbetMem * (1 - .25f * (s.opps - 1)) * (.85f + .4f * s.pos), q1 = c01(q * 1.15f), q2 = c01(q * b.bluff * .9f), cut = logf(.82f) / k;
#pragma clang loop vectorize(enable)
    for (int i = 0; i < m; i++) { bool big = lg[i] > cut; float x = big ? v : ou[i] >= 4 ? q1 : q2; F[i] = 1 - x; C[i] = 0; U[i] = big ? x : 0; D[i] = big ? 0 : x; }
  }
}
static void respond(const Bot& b, const Read& R, const Spot2& s, const uint16_t* id, int m, float* F, float* C, float* U, float* D) {
  float lg[1326], ou[1326]; for (int i = 0; i < m; i++) lg[i] = R.lg[id[i]], ou[i] = R.outs[id[i]]; respond(b, s, lg, ou, m, F, C, U, D);
}
// What the size it reaches for comes to, at the average of its jitter.
static int betTo(const Table& t, int i, float wet, bool big, bool facing) {
  double base = facing ? (big ? .75 : .70) : big ? (wet < .5 ? .66 : .80) : wet > .6f ? .50 : .60, f = std::max(.25, std::min(1.5, base * (.9 + .25 * wet) * 1.01));
  return std::max(t.lo(i), std::min(t.hi(i), t.cur + (int)(t.pot() * f)));
}
static string preNode(const Table& t, const string* pos) { return !t.raises ? (t.calls ? "limped" : "rfi") : t.raises == 1 ? "vs_rfi:" + pos[t.who[0]] : t.raises == 2 ? "vs_3bet:" + pos[t.who[1]] : "multi"; }
