// The solver as a WebAssembly module: a handful of C calls, each returning 0 or,
// with a message in the output buffer, 1. web/worker.js is the only caller.
// Input goes through in(bytes), results through out() and outBytes().
// Addresses can be past 2GB, so the caller reads every one of them as unsigned,
// and memory can grow in any call, so it keeps no view across one.
#include "split.h"

struct Buf {
  char* p = 0; size_t n = 0, cap = 0;
  char* need(size_t k) { if (k > cap) { free(p); p = (char*)aligned_alloc(64, (k + 127) / 64 * 64); cap = p ? k : 0; if (!p) { n = 0; fail("out of memory"); } } n = k; return p; }
};
static Buf I, O;
static std::unique_ptr<Solver> S; static std::unique_ptr<Split> K;
static double evs[2];

static void put(const string& s) { memcpy(O.need(s.size()), s.data(), s.size()); }
template <class F> static int guard(F f) {
  O.n = 0;
  try { f(); return 0; }
  catch (std::bad_alloc&) { try { put("out of memory"); } catch (...) {} }
  catch (std::exception& e) { string m = e.what(); try { put(m); } catch (...) {} }
  return 1;
}
static Split& k() { if (!K) fail("no spot is open"); return *K; }

// Entries (regret plus average, two bytes each) by street and player for one hand slot: all a size estimate needs of a tree.
static void slots(const Tree& T, double (*t)[2]) { for (auto& N : T.n) if (N.kind == ACT) t[N.lvl][N.pl] += (double)N.ch.size(); }
static double total(const Tree& T) {
  double t[3][2] = {{0}}, e = 0; slots(T, t);
  for (int l = 0; l <= S->D; l++) for (auto& b : S->B[l]) for (int p = 0; p < 2; p++) e += t[l][p] * b.pm[p];
  return e * 4;
}
template <class F> static int mode(int m, F f) { return guard([&] { if (m == CFR) f.template operator()<CFR>(); else if (m == BEST) f.template operator()<BEST>(); else f.template operator()<AVG>(); }); }

#define API extern "C" __attribute__((used, visibility("default")))
API char* in(unsigned n) { try { return I.need(n); } catch (...) { return 0; } }
API char* out() { return O.p; }
API unsigned outBytes() { return (unsigned)O.n; }

// Reads a spot and works out its size. Takes none of the big memory.
API int open(int len) {
  return guard([&] {
    K.reset(); S.reset(); S.reset(new Solver(string(I.p, len), 1, false)); K.reset(new Split(*S)); char b[400]; string j;
    int act[3] = {0, 0, 0}; for (int l = 0; l <= S->D; l++) act[l] = (int)S->F[l].nodes.size();
    snprintf(b, sizeof b, "{\"depth\":%d,\"decisions\":[%d,%d,%d],\"hands\":[%zu,%zu],\"bytes\":%.0f,\"scratch\":%zu,\"top\":%zu,\"units\":[", S->D, act[0], act[1], act[2], S->H[0].size(), S->H[1].size(), total(S->T), S->scratchBytes, S->blockEntries(0, S->B[0][0]) * 4); j = b;
    if (S->D) for (size_t i = 0; i < S->B[1].size(); i++) { auto& x = S->B[1][i]; double e = (double)S->blockEntries(1, x); for (int c = 0; c < x.nkid; c++) e += (double)S->blockEntries(2, S->B[2][x.kid0 + c]); snprintf(b, sizeof b, "%s%.0f", i ? "," : "", e * 4); j += b; }
    put(j + "]}");
  });
}
// How big would the open spot be with other sizes? Same board and ranges.
API int resize(int len) {
  return guard([&] { k(); Spot q = parseSpot(string(I.p, len)); char b[80]; Tree T(q); snprintf(b, sizeof b, "{\"bytes\":%.0f}", total(T)); put(b); });
}
// Take the memory: the first street if `first`, and the boards listed in the input as int32 (all of them if n < 0).
API int hold(int first, int n) {
  return guard([&] { k(); vector<int> v; if (S->D) { if (n < 0) for (size_t i = 0; i < S->B[1].size(); i++) v.push_back((int)i); else v.assign((int*)I.p, (int*)I.p + n); } K->alloc(first, v); });
}
// The betting tree as int32 rows: kind, street, player, chips in (oop, ip), runout, actions, then child, chips after and name for up to 8 actions.
enum { ROW = 31 };
API int tree() {
  return guard([&] {
    k(); auto& T = S->T.n; int* o = (int*)O.need(T.size() * ROW * 4); memset(o, 0, O.n);
    for (auto& N : T) {
      o[0] = N.kind; o[1] = N.lvl; o[2] = N.pl; o[3] = N.c[0]; o[4] = N.c[1]; o[5] = N.runout; o[6] = (int)N.ch.size(); if (o[6] > 8) fail("more than eight actions at one decision: offer fewer sizes");
      for (int a = 0; a < o[6]; a++) { o[7 + a] = N.ch[a]; if (N.kind == ACT) { o[15 + a] = N.to[a]; const string& s = N.name[a]; o[23 + a] = s == "fold" ? 0 : s == "check" ? 1 : s == "call" ? 2 : s == "bet" ? 3 : s == "raise" ? 4 : 5; } }
      o += ROW;
    }
  });
}
API int hands(int p) { return guard([&] { k(); auto& h = S->H[p]; float* o = (float*)O.need(h.size() * 12); for (auto& x : h) { *o++ = (float)x.a; *o++ = (float)x.b; *o++ = x.w; } }); }

// ---- everything in this instance
API int iterate(int n) { return guard([&] { k(); while (n--) { K->discount(S->iter); S->iter++; K->pass<CFR>(0); K->pass<CFR>(1); } }); }
API int iteration() { return S ? S->iter : 0; }
static double res;
API double result() { return res; }
API int exploit() { return guard([&] { k(); double g = K->pass<BEST>(0) + K->pass<BEST>(1); if (!S->S.plain()) g -= K->pass<AVG>(0) + K->pass<AVG>(1); res = g / 2 / S->S.pot * 100; }); }

// ---- one pass in pieces, for when the boards live in several instances. Mode is 0 to improve, 1 best response, 2 average.
API int at(int iter) { return guard([&] { k().discount(iter); S->iter = iter + 1; }); }                                                    // before the two passes of an iteration
API int down(int m, int p) { return mode(m, [&]<int M>() { float* o = (float*)O.need(k().inSize(p) * 4); K->down<M>(p, o); }); }           // out: reach rows
API int unit(int m, int p) { return mode(m, [&]<int M>() { float* o = (float*)O.need(k().outSize(p) * 4); if (I.n < K->inSize(p) * 4) fail("internal: short input"); memset(o, 0, O.n); K->units<M>(p, (float*)I.p, o); }); }  // in: reach rows, out: value rows
API int up(int m, int p) { return mode(m, [&]<int M>() { if (I.n < k().outSize(p) * 4) fail("internal: short input"); res = K->up<M>(p, (float*)I.p); evs[p] = res; }); }                // in: summed value rows

// Which stored board of the second street a real card is on.
API int boardOf(int c1) { try { return k().place(c1, -1).kid[1]; } catch (...) { return -1; } }

// The inside of a decision, as floats: player, actions, hands oop, hands ip, average EV of each, share of deals that get here,
// then reach and EV for each player, then frequency and EV by action for the one to act.
// The averages are both players' average play; a hand's EV and an action's are with that hand's best play afterwards (split.h).
// `ready` = 1: the input holds both players' reach rows (oop's pass first), because this instance has no first street.
API int look(int node, int c1, int c2, int ready) {
  return guard([&] {
    k(); if (node < 0 || node >= (int)S->T.n.size()) fail("no such decision"); const float* rows[2] = {0, 0}; vector<float> r[2]; int l = S->T.n[node].lvl;
    if (ready) { if (I.n < (K->inSize(0) + K->inSize(1)) * 4) fail("internal: short input"); rows[0] = (float*)I.p; r[1].resize(K->inSize(1) + W); memcpy(Split::al(r[1]), rows[0] + K->inSize(0), K->inSize(1) * 4); rows[1] = Split::al(r[1]); }
    else if (S->D && l == 0) { for (int p = 0; p < 2; p++) { if (K->kept[0][p] != S->iter) K->pass<AVG>(p); if (K->kept[1][p] != S->iter) K->pass<BEST>(p); } }
    else if (S->D) for (int p = 0; p < 2; p++) { r[p].resize(K->inSize(p) + W); K->down<AVG>(p, Split::al(r[p])); rows[p] = Split::al(r[p]); }
    auto q = K->look(node, c1, c2, rows); size_t a = S->H[0].size(), b = S->H[1].size(), n = 8 + 2 * (a + b) + q.freq.size() * 2; float* o = (float*)O.need(n * 4);
    float h[8] = {(float)q.pl, (float)q.na, (float)a, (float)b, (float)q.total[0], (float)q.total[1], (float)q.share[0], 0}; memcpy(o, h, 32); o += 8;
    auto w = [&](const vector<float>& v) { memcpy(o, v.data(), v.size() * 4); o += v.size(); }; w(q.reach[0]); w(q.ev[0]); w(q.reach[1]); w(q.ev[1]); w(q.freq); w(q.aev);
  });
}
