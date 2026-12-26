// split_test SPOT...: the split solve and the look-inside functions against the plain solver.
// split_test --write OUT ITERS SPOT: OUT is the strategy file, OUT.looks what look() says of it, for web/test/check_ev.py.
#include <fstream>
#include <random>
#include <sstream>
#include "split.h"
#include "dump.h"
static int bad = 0;
static void near(double a, double b, double tol, const char* what) { if (!(std::abs(a - b) <= tol)) { bad++; if (bad < 20) printf("  WRONG %s: %.6f vs %.6f\n", what, a, b); } }
int main(int c, char** v) try {
  if (c == 5 && string(v[1]) == "--write") {
    std::ifstream f(v[4]); std::stringstream ss; ss << f.rdbuf(); Solver b(ss.str(), 1, false); Split k(b); vector<int> all; for (size_t j = 0; j < (b.D ? b.B[1].size() : 0); j++) all.push_back((int)j); k.alloc(true, all); if (b.D > 1) fail("rivers and turns only");
    for (int t = 0; t < atoi(v[3]); t++) { k.discount(b.iter); b.iter++; k.pass<CFR>(0); k.pass<CFR>(1); } dump(b, v[2]); FILE* o = fopen((string(v[2]) + ".looks").c_str(), "w"); if (!o) fail("cannot write");
    vector<float> in[2]; const float* rows[2] = {0, 0}; if (b.D) for (int p = 0; p < 2; p++) { in[p].resize(k.inSize(p) + W); rows[p] = Split::al(in[p]); k.pass<AVG>(p); k.pass<BEST>(p); } if (b.D) for (int p = 0; p < 2; p++) k.down<AVG>(p, Split::al(in[p]));
    for (size_t id = 0; id < b.T.n.size(); id++) if (b.T.n[id].kind == ACT) for (int card : b.T.n[id].lvl ? vector<int>{3, 22, 41, 48} : vector<int>{-1}) {
      if (card >= 0 && std::find(b.S.board.begin(), b.S.board.end(), card) != b.S.board.end()) continue; auto r = k.look((int)id, card, -1, rows);
      fprintf(o, "%zu %s %.6g %.6g", id, card < 0 ? "-" : cardStr(card).c_str(), r.total[0], r.total[1]); for (auto* q : {&r.reach[0], &r.reach[1], &r.ev[0], &r.ev[1], &r.freq, &r.aev}) for (float x : *q) fprintf(o, " %.7g", x); fprintf(o, "\n");
    }
    fclose(o); return 0;
  }
  std::mt19937 rng(7); int iters = 12;
  for (int i = 1; i < c; i++) {
    std::ifstream f(v[i]); std::stringstream ss; ss << f.rdbuf(); string text = ss.str(); Solver a(text, 1), b(text, 1, false); Split k(b);
    vector<int> all; for (size_t j = 0; j < (b.D ? b.B[1].size() : 0); j++) all.push_back((int)j); k.alloc(true, all);
    for (int t = 0; t < iters; t++) { a.step(); k.discount(b.iter); b.iter++; k.pass<CFR>(0); k.pass<CFR>(1); }
    double e0 = a.pass<AVG>(0), e1 = a.pass<AVG>(1), g0 = a.pass<BEST>(0); double tol = 2e-4 * b.S.pot;
    near(k.pass<BEST>(0), g0, tol, "best response"); k.pass<BEST>(1); near(k.pass<AVG>(0), e0, tol, "ev oop"); near(k.pass<AVG>(1), e1, tol, "ev ip");
    vector<float> in[2]; const float* rows[2] = {0, 0}; if (b.D) for (int p = 0; p < 2; p++) { in[p].resize(k.inSize(p) + W); rows[p] = Split::al(in[p]); k.down<AVG>(p, Split::al(in[p])); }
    // Walk down at random: at every decision the two EVs share the pot, own reach
    // is the product of what was played, and the next node is worth what this one said.
    long looks = 0;
    for (int w = 0; w < 60; w++) {
      int id = 0, card[2] = {-1, -1}; vector<double> mine[2]; for (int p = 0; p < 2; p++) for (auto& h : b.H[p]) mine[p].push_back(h.w);
      while (true) {
        const Node& N = b.T.n[id];
        if (N.kind == CHANCE && !N.runout) {
          int l = N.lvl, d; auto used = [&](int x) { return std::find(b.S.board.begin(), b.S.board.end(), x) != b.S.board.end() || x == card[0]; }; do d = rng() % 52; while (used(d)); card[l] = d;
          for (int p = 0; p < 2; p++) for (size_t h = 0; h < mine[p].size(); h++) if (b.H[p][h].a == d || b.H[p][h].b == d) mine[p][h] = -1;
          id = N.ch[0]; continue;
        }
        if (N.kind != ACT) break;
        auto r = k.look(id, card[0], card[1], rows); looks++;
        for (int p = 0; p < 2; p++) for (size_t h = 0; h < r.ev[p].size(); h++) if (r.ev[p][h] != Split::NONE && p == r.pl) { float x = Split::NONE; for (int a = 0; a < r.na; a++) x = std::max(x, r.aev[(size_t)a * r.ev[p].size() + h]); near(x, r.ev[p][h], 1e-3 * b.S.pot, "hand is its best action"); }
        if (!id) { near(r.total[0] - b.S.pot / 2.0, e0, tol, "root ev oop"); near(r.total[1] - b.S.pot / 2.0, e1, tol, "root ev ip"); near(r.share[0], 1, 1e-4, "root share"); }
        near(r.share[0], r.share[1], 1e-3 * r.share[0] + 1e-9, "share of deals"); if (b.S.plain()) near(r.total[0] + r.total[1], b.S.pot + N.c[0] + N.c[1], 3e-3 * (b.S.pot + N.c[0] + N.c[1]), "ev adds to the pot");
        for (int p = 0; p < 2; p++) for (size_t h = 0; h < mine[p].size(); h++) near(r.reach[p][h] < 0 ? -1 : r.reach[p][h], mine[p][h], 2e-4, "reach");
        int na = (int)N.ch.size(), n = (int)b.H[N.pl].size(); if (N.name[0] == "fold" && !b.S.lose[N.pl]) for (int h = 0; h < n; h++) if (r.aev[h] != Split::NONE) near(r.aev[h], 0, 2e-3 * b.S.pot, "fold is worth 0");
        int act = rng() % na; double t = 0; for (int h = 0; h < n; h++) if (mine[N.pl][h] > 0) { mine[N.pl][h] *= r.freq[(size_t)act * n + h]; t += mine[N.pl][h]; }
        if (t < 1e-3) break; id = N.ch[act];
        const Node& Q = b.T.n[id];  // after the action, the mover's EV is that action's EV plus what it has just put in
        if (Q.kind == ACT) { auto z = k.look(id, card[0], card[1], rows); for (int h = 0; h < n; h++) if (z.ev[N.pl][h] != Split::NONE && r.aev[(size_t)act * n + h] != Split::NONE) near(z.ev[N.pl][h] - (Q.c[N.pl] - N.c[N.pl]), r.aev[(size_t)act * n + h], 2e-3 * (b.S.pot + Q.c[N.pl]), "action ev"); }
      }
    }
    printf("%s: ev %.4f %.4f, %ld looks, %d wrong so far\n", v[i], e0, e1, looks, bad); fflush(stdout);
  }
  return bad ? 1 : 0;
} catch (std::exception& e) { printf("split_test: %s\n", e.what()); return 1; }
