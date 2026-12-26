// The strategy file: SPEC.md section 4.
#pragma once
#include "solver.h"
static vector<double> rootFreq(Solver& s) {
  const Node& N = s.T.n[0]; vector<double> q(N.ch.size()); if (N.kind != ACT) return {}; double t = 0; int n = s.B[0][0].pm[0]; vf x[64];
  for (int j = 0; j < n; j += W) { Solver::match(s.B[0][0].Q, (int)q.size(), j, x); for (int k = 0; k < W && j + k < s.B[0][0].m[0]; k++) for (size_t a = 0; a < q.size(); a++) { double w = x[a][k] * s.H[0][j + k].w; q[a] += w; t += w; } }
  for (auto& y : q) y /= t; return q;
}
static void dump(Solver& s, const string& path) {
  string j = "{\"format\":\"gtosolve-1\",\"spot\":\""; char buf[256];
  for (char c : s.S.text) { if (c == '\n') j += "\\n"; else if (c == '\t') j += "\\t"; else if (c == '\r') j += "\\r"; else if (c == '"' || c == '\\') { j += '\\'; j += c; } else if ((unsigned char)c < 32) j += ' '; else j += c; }
  j += "\",\"hands\":["; for (int p = 0; p < 2; p++) { j += p ? ",[" : "["; for (size_t i = 0; i < s.H[p].size(); i++) j += (i ? ",\"" : "\"") + cardStr(s.H[p][i].a) + cardStr(s.H[p][i].b) + "\""; j += "]"; }
  j += "],\"weights\":["; for (int p = 0; p < 2; p++) { j += p ? ",[" : "["; for (size_t i = 0; i < s.H[p].size(); i++) { snprintf(buf, sizeof buf, "%s%.9g", i ? "," : "", s.H[p][i].w); j += buf; } j += "]"; }
  j += "],\"nodes\":["; vector<size_t> off(s.T.n.size()); size_t at = 0, reps[3] = {1, s.B[1].size(), s.B[2].size()}; const char* kn[] = {"act", "fold", "showdown", "chance"};
  // The boards after an all-in are ours alone: the file says "allin" and stops there.
  vector<int> id(s.T.n.size(), -1); int live = 0; { vector<bool> skip(s.T.n.size()); for (size_t i = 0; i < s.T.n.size(); i++) { if (!skip[i]) id[i] = live++; if (s.T.n[i].runout) for (int c : s.T.n[i].ch) skip[c] = true; } }
  for (size_t i = 0; i < s.T.n.size(); i++) {
    if (id[i] < 0) continue;
    const Node& N = s.T.n[i]; snprintf(buf, sizeof buf, "%s{\"type\":\"%s\",\"player\":%d,\"street\":%d,\"c\":[%d,%d]", i ? "," : "", N.kind == CHANCE && N.runout ? "allin" : kn[N.kind], N.pl, N.lvl, N.c[0], N.c[1]); j += buf;
    if (N.kind == ACT) { off[i] = at; at += N.ch.size() * s.H[N.pl].size() * reps[N.lvl]; j += ",\"actions\":["; for (size_t a = 0; a < N.ch.size(); a++) { snprintf(buf, sizeof buf, "%s[\"%s\",%d]", a ? "," : "", N.name[a].c_str(), N.to[a]); j += buf; } snprintf(buf, sizeof buf, "],\"offset\":%zu", off[i]); j += buf; }
    if (N.kind == ACT || (N.kind == CHANCE && !N.runout)) { j += ",\"children\":["; for (size_t a = 0; a < N.ch.size(); a++) { snprintf(buf, sizeof buf, "%s%d", a ? "," : "", id[N.ch[a]]); j += buf; } j += "]"; }
    j += "}";
  }
  j += "]";
  // Every real card, the board it is stored under, and how to relabel suits to read it.
  auto find = [&](const Solver::Board& up, int l, int c, int& rep, int& g) { for (int q : up.sym) for (int k = 0; k < up.nkid; k++) if (s.B[l][up.kid0 + k].card == Solver::pcard(q, c)) { rep = up.kid0 + k; g = q; return; } fail("internal: no stored board"); };
  auto str = [&](const int* q) { string r; for (int i = 0; i < 4; i++) r += SUITS[q[i]]; return r; };
  auto dead = [&](int c) { return std::find(s.S.board.begin(), s.S.board.end(), c) != s.S.board.end(); }; string t = ",\"turns\":[", r = ",\"rivers\":["; bool f1 = true, f2 = true;
  if (s.D) for (int c = 0; c < 52; c++) if (!dead(c)) {
    int rep, g; find(s.B[0][0], 1, c, rep, g); snprintf(buf, sizeof buf, "%s{\"card\":\"%s\",\"rep\":%d,\"perm\":\"%s\"}", f1 ? "" : ",", cardStr(c).c_str(), rep, str(Solver::sperm[g]).c_str()); t += buf; f1 = false;
    if (s.D == 2) for (int d = 0; d < 52; d++) if (!dead(d) && d != c) {
      int rp, h, q[4]; find(s.B[1][rep], 2, Solver::pcard(g, d), rp, h); for (int i = 0; i < 4; i++) q[i] = Solver::sperm[h][Solver::sperm[g][i]];
      snprintf(buf, sizeof buf, "%s{\"turn\":\"%s\",\"card\":\"%s\",\"rep\":%d,\"perm\":\"%s\"}", f2 ? "" : ",", cardStr(c).c_str(), cardStr(d).c_str(), rp, str(q).c_str()); r += buf; f2 = false;
    }
  }
  if (s.D) j += t + "]"; if (s.D == 2) j += r + "]";
  snprintf(buf, sizeof buf, ",\"turn_reps\":%zu,\"river_reps\":%zu}", s.B[1].size(), s.B[2].size()); j += buf;
  FILE* f = fopen(path.c_str(), "wb"); if (!f) fail("cannot write " + path); uint32_t L = (uint32_t)j.size(); fwrite(&L, 4, 1, f); fwrite(j.data(), 1, L, f); size_t base = (4 + (size_t)L + 63) / 64 * 64; char zero[64] = {0}; fwrite(zero, 1, base - 4 - L, f);
  for (size_t i = 0; i < s.T.n.size(); i++) {
    const Node& N = s.T.n[i]; if (N.kind != ACT) continue; int l = N.lvl, p = N.pl, na = (int)N.ch.size(), n = (int)s.H[p].size(), k = s.at[i]; vector<uint16_t> out((size_t)na * n); vector<vf> x(na);
    for (auto& b : s.B[l]) {
      std::fill(out.begin(), out.end(), 0); const uint16_t* q = b.Q + s.offset(l, b, p, k); const Solver::Board* up = l == 2 ? &s.B[1][b.parent] : 0;
      for (int h = 0; h < b.pm[p]; h += W) { Solver::match(q, na, h, x.data()); for (int z = 0; z < W && h + z < b.m[p]; z++) { int g = b.ord[p][h + z]; if (up) g = up->ord[p][g]; for (int a = 0; a < na; a++) out[(size_t)a * n + g] = (uint16_t)lrintf(x[a][z] * 65535); } }
      if (fwrite(out.data(), 2, out.size(), f) != out.size()) fail("disk full writing " + path);
    }
  }
  if (fclose(f)) fail("disk full writing " + path);
}
