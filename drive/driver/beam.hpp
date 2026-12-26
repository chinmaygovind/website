// A whole-lap beam: thousands of cars advanced through the same instants, thinned by
// keeping the furthest-ahead car in each cell of (sideways, heading, speed, air).
//
// "Ahead" is read off a reference lap - the time that lap reached the same place - so
// it means the same thing at a hairpin as on a straight, and it follows whatever route
// the reference took, shortcut or not. The reference lap's own inputs always survive
// thinning, so a pass can only ever return something at least as quick.
#pragma once
#include "search.hpp"

struct BeamOpt { int W = 3000, K = 7, H = 12, threads = 4; double tube = 16, slack = .7, cLat = .8, cHead = .07, cSpd = 1.2, raw = .4, over = .7, drift = 1; uint64_t seed = 1; bool quiet = true; };

struct Node { Car c; Prog pr; int idx; float rank; int parent; int slot; uint8_t in[16]; };

struct Beam {
  World& w; const Ref& r; const Consts C;
  Beam(World& w_, const Ref& r_) : w(w_), r(r_), C(w_.T) {}
  int locate(const V3& p, int idx, int ng, double& d2) const { double bd = 1e18; int bi = idx, lo = ng > 0 ? r.G[ng - 1] : 0, hi = r.G[ng] + (r.turn[ng] ? 0 : 6);
    for (int i = std::max(lo, idx - 3), e = std::min(hi, std::min(r.N - 1, idx + 14)); i <= e; i++) { V3 d = sub(r.P[i], p); double dd = dot(d, d); if (dd < bd) { bd = dd; bi = i; } } d2 = bd; return bi; }
  bool nearTurn(int idx) const { for (size_t g = 0; g < r.G.size(); g++) if (r.turn[g] && idx > r.G[g] - 16 && idx < r.G[g] + 20) return true; return false; }

  /// -> the lap's inputs, or empty. `inc` is a lap to carry along (may be empty).
  std::vector<uint8_t> run(const BeamOpt& O, const std::vector<uint8_t>& inc, int maxN, double& outMs) {
    const int H = O.H; std::vector<Node> cur(1), nxt; struct Rec { int parent; uint8_t in[16]; };
    std::vector<std::vector<Rec>> hist; Node& s = cur[0]; s = Node(); s.c = Car(); s.c.placeAt(w, w.spawn, w.spawnFwd); s.pr = Prog(); poll(w, s.pr, s.c.pos); s.idx = 0; s.rank = 0; s.slot = 1; s.parent = -1;
    double bestMs = 1e12; std::vector<uint8_t> best; std::vector<std::vector<Node>> outs(O.threads); struct Fin { double ms; int parent; uint8_t in[16]; int layer; }; Fin fin{1e12, -1, {}, 0};
    std::vector<Rng> rngs; for (int t = 0; t < O.threads; t++) rngs.emplace_back(O.seed * 7919 + t);
    for (int layer = 0; layer * H < maxN && !cur.empty(); layer++) {
      const int n0 = layer * H; std::atomic<int> next{0}; std::vector<Fin> fins(O.threads, Fin{1e12, -1, {}, 0});
      auto work = [&](int t) { auto& out = outs[t]; out.clear(); Rng& R = rngs[t];
        while (true) { int a = next.fetch_add(16); if (a >= (int)cur.size()) break;
          for (int q = a; q < std::min((int)cur.size(), a + 16); q++) { const Node& P = cur[q]; bool isInc = P.slot == 1 && !inc.empty();
            for (int k = 0; k < O.K + (isInc ? 1 : 0); k++) {
              Node m = P; m.slot = 0; m.parent = q; const bool keep = k == O.K; int mode = R.u() < O.raw ? 0 : 1;
              int st = R.i(5) - 2, ped = IN_T; double z = R.u(); const bool nt = nearTurn(P.idx); bool brakeOk = P.c.speed > 12 || nt; if (nt) z *= .6; if (z < .07) ped = 0; else if (z < .17 && brakeOk) ped = IN_B; else if (z < .19 && brakeOk) ped = IN_T | IN_B; if (R.u() < (nt ? .4 : .12)) ped |= IN_H;
              V3 rel = sub(P.c.pos, r.P[P.idx]); double off0 = dot(rel, r.L[P.idx]), off = off0 * (.5 + .5 * R.u()) + R.g() * 1.5, la = 5 + R.u() * 14, gain = 1.6 + R.u() * 2.2, cap = R.u() < .6 ? 99 : R.g() * 3 + 1; int hbm = R.u() < .1 ? 1 : R.u() < .6 ? 2 : 0;
              bool dead = false; V3 p0, p1; double fms = 0;
              for (int j = 0; j < H; j += 2) { int n = n0 + j, b;
                if (keep) b = n < (int)inc.size() ? inc[n] : IN_T;
                else if (mode == 0) { int sd = st > 0 ? IN_R : IN_L; b = ped | (abs(st) == 2 ? sd : abs(st) == 1 ? ((j >> 1) & 1 ? sd : 0) : 0); }
                else { double d2; m.idx = locate(m.c.pos, m.idx, m.pr.ng, d2); double v = m.c.speed; int g = std::min(r.N - 1, m.idx + (int)((la + .12 * v) / DS)); g = std::min(g, r.cap[m.pr.ng]); V3 T{r.P[g].x + r.L[g].x * off, r.P[g].y + r.L[g].y * off, r.P[g].z + r.L[g].z * off}, d = sub(T, m.c.pos);
                  double lx = dot(d, m.c.right), lz = dot(d, m.c.fwd), L = std::sqrt(lx * lx + lz * lz) + 1e-9; bool hb = hbm == 1 || (hbm == 2 && r.HB[m.idx]); double want = std::max(-1., std::min(1., std::max(v, 6.) * (lx / L) / L * gain * (lz < 0 ? 3 : 1) / (steerRate(w.T, v) * (hb ? 1.35 : 1) * (m.c.grounded ? 1 : .62))));
                  double s = m.c.steer, a1 = fabs(s + (1 - s) * .16749 - want), b1 = fabs(s + (-1 - s) * .16749 - want), z1 = fabs(s - s * .2212 - want); b = (z1 <= a1 && z1 <= b1) ? 0 : a1 < b1 ? IN_R : IN_L;
                  double ov = v - r.V[std::min(r.N - 1, m.idx + 1)] - cap; b |= ov < 0 ? IN_T : ov > 2 ? IN_B : 0; if (hb) b |= IN_H; }
                m.in[j >> 1] = b; p0 = m.c.pos; step(w, C, m.c, n, b); if (m.c.fell) { dead = true; break; } p1 = m.c.pos; int b2 = keep && n + 1 < (int)inc.size() ? inc[n + 1] : b; step(w, C, m.c, n + 1, b2); if (m.c.fell) { dead = true; break; }
                if (poll(w, m.pr, m.c.pos, &m.c.vel, n + 2) == 2) { fms = finishMs(w, p0, p1, m.c.pos, n + 2); for (int x = (j >> 1) + 1; x < 16; x++) m.in[x] = b; break; } }
              if (fms > 0) { if (fms < fins[t].ms) { fins[t].ms = fms; fins[t].parent = q; memcpy(fins[t].in, m.in, 16); fins[t].layer = layer; } continue; }
              if (dead) continue; double d2; m.idx = locate(m.c.pos, m.idx, m.pr.ng, d2); if (d2 > O.tube * O.tube && !keep) continue; if (m.idx > r.G[m.pr.ng] + 5 && !keep) continue; if (n0 > 200 && m.c.speed < 4 && !keep && !nt) continue;
              int i = m.idx, a2 = std::max(0, i - 1), b2 = std::min(r.N - 1, i + 1); V3 t = unit(sub(r.P[b2], r.P[a2])); double al = dot(sub(m.c.pos, r.P[i]), t), dt = (r.HT[b2] - r.HT[a2]) / std::max(1, b2 - a2) / DS;
              double va = dot(m.c.vel, t), V = std::max(10., r.V[i]); if (va < 0 && n0 > 200 && !keep && !nt) continue;
              m.rank = r.HT[i] + std::max(-4., std::min(4., al)) * dt; double dv = (va - V) / V, lat = dot(sub(m.c.pos, r.P[i]), r.L[i]), e = fabs(lat + dot(m.c.vel, r.L[i]) * .4), hv = dot(m.c.fwd, t);
              // what the reference would still have to undo: too fast, or on its way off the line
              m.rank += (dv < 0 ? .35 * std::max(-1., dv) : dv < .03 ? .15 * dv : .0045 - O.over * (dv - .03)) - O.drift * (std::max(0., e - 3) * .012 + e * e * .0015) - (m.c.grounded ? .15 * (1 - hv) : 0); m.slot = keep ? 1 : 0; out.push_back(m); } } } };
      std::vector<std::thread> th; for (int t = 1; t < O.threads; t++) th.emplace_back(work, t); work(0); for (auto& t : th) t.join();
      for (auto& f : fins) if (f.ms < fin.ms) fin = f;
      if (fin.ms < 1e11) { auto g = fin; best.assign(n0 + H, 0); auto fill = [&](int l, const uint8_t* in) { for (int j = 0; j < H; j++) best[l * H + j] = in[j >> 1]; }; fill(layer, g.in); int p = g.parent; for (int l = layer - 1; l >= 0; l--) { fill(l, hist[l][p].in); p = hist[l][p].parent; } bestMs = g.ms; break; }
      // thin: best in each cell, then best overall
      std::vector<Node*> all; for (auto& o : outs) for (auto& m : o) all.push_back(&m); if (all.empty()) break; float top = -1e9; for (auto* m : all) top = std::max(top, m->rank);
      std::unordered_map<uint64_t, Node*> cell; cell.reserve(all.size()); Node* keep = nullptr;
      for (auto* m : all) { if (m->slot == 1) keep = m; if (m->rank < top - O.slack) continue; V3 rel = sub(m->c.pos, r.P[m->idx]); V3 t = unit(sub(r.P[std::min(r.N - 1, m->idx + 1)], r.P[std::max(0, m->idx - 1)]));
        double lat = dot(rel, r.L[m->idx]), hd = atan2(dot(m->c.fwd, r.L[m->idx]), dot(m->c.fwd, t)), sl = atan2(dot(m->c.vel, r.L[m->idx]), dot(m->c.vel, t));
        auto Qn = [](double v, double s) { return (uint64_t)((int)std::floor(v / s) & 1023); };
        uint64_t key = Qn(lat, O.cLat) | Qn(hd, O.cHead) << 10 | Qn(sl, O.cHead) << 20 | Qn(m->c.speed, O.cSpd) << 30 | (m->c.grounded ? 0 : (1 | Qn(m->c.vel.y, 3) << 1)) << 40 | (uint64_t)(m->pr.ng & 31) << 52 | (uint64_t)(m->c.pad > 0) << 57;
        auto& c = cell[key]; if (!c || m->rank > c->rank) c = m; }
      std::vector<Node*> sel; sel.reserve(cell.size()); for (auto& e : cell) sel.push_back(e.second); if ((int)sel.size() > O.W) { std::nth_element(sel.begin(), sel.begin() + O.W, sel.end(), [](Node* a, Node* b) { return a->rank > b->rank; }); sel.resize(O.W); }
      if (keep && std::find(sel.begin(), sel.end(), keep) == sel.end()) sel.push_back(keep);
      nxt.clear(); hist.emplace_back(); hist.back().reserve(sel.size()); for (auto* m : sel) { nxt.push_back(*m); Rec R; R.parent = m->parent; memcpy(R.in, m->in, 16); hist.back().push_back(R); } cur.swap(nxt);
      if (!O.quiet && layer % 40 == 0) { printf("  t %.1f idx %d/%d ahead %+.2f n %zu inc %d\n", (n0 + H) / 120., cur[0].idx, r.N, top - (n0 + H) / 120., cur.size(), keep != nullptr); fflush(stdout); }
    }
    outMs = bestMs; return best;
  }
};

/// Drive a list of inputs and keep its path as a reference.
static double replay(World& w, const std::vector<uint8_t>& in, std::vector<RefPt>* path, std::vector<uint8_t>* hb, Lap* lap = nullptr) {
  Consts C(w.T); Car c; c.placeAt(w, w.spawn, w.spawnFwd); Prog pr; poll(w, pr, c.pos); V3 p0 = c.pos, p1 = c.pos;
  for (int n = 0;;) { int b = in[std::min((size_t)n, in.size() - 1)]; if (path && n % 4 == 0) { path->push_back({c.pos, c.speed, n / 120.}); hb->push_back((b & IN_H) ? 1 : 0); } if (lap) lap->in.push_back(b);
    if (n % 2 == 0) p0 = c.pos; else p1 = c.pos; step(w, C, c, n, b); n++; if (c.fell || n > (int)in.size() + 240) return 1e12;
    if (n % 2 == 0 && poll(w, pr, c.pos, &c.vel, n) == 2) { if (path) { path->push_back({c.pos, c.speed, n / 120.}); hb->push_back(0); } return finishMs(w, p0, p1, c.pos, n); } }
}
