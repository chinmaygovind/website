// Monte Carlo CFR over the public tree, one traverser at a time.
//
// Each iteration deals every opponent one hand and one full board, then walks
// the tree for the traverser with ALL his hands at once (one random surviving
// combination per class), trying every action of his and sampling one for each
// opponent. That is external sampling with the traverser's private card
// integrated out: 169 samples for a few times the price of one.
//
// Averaging is linear CFR done in blocks: after epoch k regrets are scaled by
// k/(k+1) and the average strategy by (k/(k+1))^2.
//
// Postflop buckets merge hands that reached the flop with very different
// frequency. Regrets there are weighted by the class's average preflop reach
// (plus a floor) so that a bucket is played well for the hands that are in it,
// not for hands that folded before the flop.
//
// With more than two players nothing here is guaranteed to approach an
// equilibrium. What is measured is what a player could gain by deviating.
#pragma once
#include "tree.h"
#include "pause.h"
#include <atomic>
#include <chrono>
#include <cstdio>
#include <memory>
#include <mutex>
#include <thread>
#include <fcntl.h>
#include <fstream>
#include <iostream>
#include <sstream>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

const int HP = 176;                    // 169 hands padded for SIMD
const int MAXB = 1024;                 // most buckets on a street

struct alignas(64) Deal {
    int trav = 0, nh = 0; bool useeq = false;
    float W[HP];                       // chance weight of each traverser hand
    int bkt[7][HP], str[HP];             // by Node::slot: street, or street + 3 in the coarse table
    int obkt[MAXP][7], ostr[MAXP];
    const float *eqw[MAXP], *eqt[MAXP]; // P(traverser hand wins / ties) all-in against seat i
};
typedef std::function<void(Deal&, int trav, Rng&)> Dealer;

struct alignas(64) Vec { float f[HP]; };

template <class T> struct Big {        // zeroed lazily by the kernel; pages never touched cost nothing
    T* p = nullptr; size_t n = 0;
    void alloc(size_t m) { n = m; p = (T*)mmap(nullptr, std::max<size_t>(m, 1) * sizeof(T), PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0); if (p == MAP_FAILED) { perror("mmap"); exit(1); } madvise(p, m * sizeof(T), MADV_HUGEPAGE); }
    void zero() { munmap(p, std::max<size_t>(n, 1) * sizeof(T)); alloc(n); }
};

struct Engine {
    enum Mode { TRAIN, BR, EVAL, EVALBR, EVALCUR };
    Tree t; int n = 0; Mode mode = TRAIN; bool frozenOpp = false;
    Big<double> pR, pS; Big<float> R, S;           // preflop and postflop
    float bonus[MAXP] = {}; bool uneven = false;   // extra chips for being the sole winner, paid equally by the rest
    float reachfloor = 0.05f, eps = 0; int avgevery = 2;
    int epoch = 0; double iters = 0;
    // EVs, filled in EVAL mode: per preflop node, sums of value [4][176], of squares [4 values then 3 differences][176], weights [176]
    std::vector<double> evS, evQ, evN; std::vector<int> preslot; bool record = false;

    void init(Tree&& tr) {
        t = std::move(tr); n = t.n; pR.alloc(t.precells); pS.alloc(t.precells); R.alloc(t.cells); S.alloc(t.cells);
    }
    void setbonus(const std::vector<float>& b) { uneven = false; for (int i = 0; i < n; i++) { bonus[i] = b[i]; if (b[i] != b[0]) uneven = true; } }

    struct Ctx { Deal d; Rng r; std::vector<double> eS, eQ, eN; explicit Ctx(u64 s) : r(s) {} };

    template <class T> static void rm(const T* reg, int na, int nb, float* sig) {   // regret matching for every bucket
        alignas(64) float sum[MAXB]; for (int b = 0; b < nb; b++) sum[b] = 0;
        for (int a = 0; a < na; a++) { const T* q = reg + a * nb; float* s = sig + a * nb; for (int b = 0; b < nb; b++) { float x = (float)q[b]; x = x > 0 ? x : 0; s[b] = x; sum[b] += x; } }
        float u = 1.f / na;
        for (int a = 0; a < na; a++) { float* s = sig + a * nb; for (int b = 0; b < nb; b++) s[b] = sum[b] > 1e-30f ? s[b] / sum[b] : u; }
    }
    template <class T> static void greedy(const T* reg, int na, int nb, float* sig) {
        for (int b = 0; b < nb; b++) { int m = 0; for (int a = 1; a < na; a++) if (reg[a * nb + b] > reg[m * nb + b]) m = a; for (int a = 0; a < na; a++) sig[a * nb + b] = a == m; }
    }
    template <class T> int sample(const T* arr, const Node& d, int b, Rng& r) {
        float w[8], s = 0; for (int a = 0; a < d.na; a++) { float x = (float)arr[(size_t)a * d.nb + b]; w[a] = x > 0 ? x : 0; s += w[a]; }
        if (!(s > 1e-30f)) return r.below(d.na);
        float u = r.uni() * s; for (int a = 0; a < d.na - 1; a++) { u -= w[a]; if (u < 0) return a; } return d.na - 1;
    }
    int oppact(const Node& d, Ctx& c) {
        // Tremble. Without it a line nobody takes is answered forever by whatever
        // the opponents happened to believe in the first minute, and if that was
        // "3-bet everything" the line stays untaken: a Nash equilibrium held up by
        // an empty threat. A small forced error keeps every answer in training.
        if (mode == TRAIN && c.r.uni() < eps) return c.r.below(d.na);
        int b = c.d.obkt[d.player][d.slot]; bool avg = mode != TRAIN && mode != EVALCUR;
        if (d.street == 0) return sample((avg ? pS.p : pR.p) + d.off, d, b, c.r);
        return sample((avg ? S.p : R.p) + d.off, d, b, c.r);
    }
    // after the traverser folds and somebody is on a streak: who wins still matters
    float folded(u32 id, Ctx& c) {
        while (t.node[id].type == ACT) { const Node& d = t.node[id]; id = t.kids[d.kid + oppact(d, c)]; }
        const Node& d = t.node[id]; const auto& inv = t.inv[d.pay]; int who = -1, best = -1; bool tie = false;
        for (int i = 0; i < n; i++) if (d.in >> i & 1) { int s = c.d.ostr[i]; if (d.type == FOLDEND) s = 0; if (s > best) { best = s; who = i; tie = false; } else if (s == best) tie = true; }
        return -inv[c.d.trav] - (tie ? 0 : bonus[who] / (n - 1));
    }
    void terminal(const Node& d, Ctx& c, float* out) {
        const Deal& D = c.d; int me = D.trav, nh = D.nh; const auto& inv = t.inv[d.pay]; float pot = t_pot(inv), mine = inv[me];
        if (d.type == FOLDEND) { float v = pot - mine + bonus[me]; for (int h = 0; h < nh; h++) out[h] = v; return; }
        int cnt = 0, last = -1, best = -1, ties = 0;
        for (int i = 0; i < n; i++) if (i != me && (d.in >> i & 1)) { cnt++; last = i; if (D.ostr[i] > best) { best = D.ostr[i]; ties = 1; } else if (D.ostr[i] == best) ties++; }
        if (d.street == 0 && D.useeq && cnt == 1) {
            const float *w = D.eqw[last], *q = D.eqt[last]; float win = pot + bonus[me] , lose = -bonus[last] / (n - 1), half = pot * 0.5f;
            for (int h = 0; h < nh; h++) out[h] = w[h] * win + q[h] * half + (1 - w[h] - q[h]) * lose - mine;
            return;
        }
        int who = -1; for (int i = 0; i < n; i++) if (i != me && (d.in >> i & 1) && D.ostr[i] == best) who = i;
        float win = pot - mine + bonus[me], tie = pot / (ties + 1) - mine, lose = -mine - (ties == 1 ? bonus[who] / (n - 1) : 0);
        const int* s = D.str; for (int h = 0; h < nh; h++) out[h] = s[h] > best ? win : s[h] == best ? tie : lose;
    }
    static float t_pot(const std::array<float, MAXP>& a) { float s = 0; for (float x : a) s += x; return s; }

    void go(u32 id, Ctx& c, const float* reach, const float* aw, float* out) {
        while (true) {
            const Node& d = t.node[id];
            if (d.type != ACT) { terminal(d, c, out); return; }
            if (d.player == c.d.trav) break;
            id = t.kids[d.kid + oppact(d, c)];
        }
        const Node& d = t.node[id];
        if (d.street == 0) mine(id, d, c, pR.p + d.off, pS.p + d.off, reach, aw, out);
        else mine(id, d, c, R.p + d.off, S.p + d.off, reach, aw, out);
    }
    template <class T> void mine(u32 id, const Node& d, Ctx& c, T* reg, T* str, const float* reach, const float* aw, float* out) {
        const int na = d.na, nb = d.nb, nh = c.d.nh; const int* bk = c.d.bkt[d.slot];
        alignas(64) float sig[5 * MAXB]; Vec va[8], cr, caw;
        if (mode == TRAIN || mode == BR || mode == EVALCUR) rm(reg, na, nb, sig); else if (mode == EVAL) rm(str, na, nb, sig); else greedy(reg, na, nb, sig);
        alignas(64) float asig[5 * MAXB]; bool pre = d.street == 0;
        if (pre && mode == TRAIN) rm(str, na, nb, asig);
        for (int h = 0; h < nh; h++) out[h] = 0;
        for (int a = 0; a < na; a++) {
            const float* s = sig + a * nb; u32 kid = t.kids[d.kid + a];
            if (t.to[d.kid + a] < 0) {
                float v = uneven ? folded(kid, c) : -foldinv(kid, d.player) - bonus[0] / std::max(1, n - 1);
                for (int h = 0; h < nh; h++) va[a].f[h] = v;
            } else {
                for (int h = 0; h < nh; h++) cr.f[h] = reach[h] * s[bk[h]];
                const float* w = aw;
                if (pre) { const float* q = mode == TRAIN ? asig + a * nb : s; for (int h = 0; h < nh; h++) caw.f[h] = aw[h] * q[bk[h]]; w = caw.f; }
                go(kid, c, cr.f, w, va[a].f);
            }
            for (int h = 0; h < nh; h++) out[h] += s[bk[h]] * va[a].f[h];
        }
        if (mode == TRAIN || mode == BR) {
            Vec wt; if (pre) for (int h = 0; h < nh; h++) wt.f[h] = c.d.W[h]; else for (int h = 0; h < nh; h++) wt.f[h] = c.d.W[h] * (reachfloor + aw[h]);
            for (int a = 0; a < na; a++) { T* r = reg + a * nb; Vec x; for (int h = 0; h < nh; h++) x.f[h] = wt.f[h] * (va[a].f[h] - out[h]); for (int h = 0; h < nh; h++) r[bk[h]] += x.f[h]; }
        } else if (record && pre && preslot[id] >= 0) {
            double *s = &c.eS[(size_t)preslot[id] * 4 * HP], *q = &c.eQ[(size_t)preslot[id] * 7 * HP], *m = &c.eN[(size_t)preslot[id] * HP];
            // value of each action relative to folding (or to nothing, where there is no fold)
            for (int h = 0; h < nh; h++) m[h] += c.d.W[h];
            for (int a = 0; a < na; a++) for (int h = 0; h < nh; h++) { float x = va[a].f[h]; s[a * HP + h] += c.d.W[h] * x; q[a * HP + h] += c.d.W[h] * x * x; }
            // squares of the differences too: actions are compared on the same deals, so a gap is known better than either value
            for (int a = 0, z = 4; a < na; a++) for (int b = a + 1; b < na; b++, z++) for (int h = 0; h < nh; h++) { float x = va[a].f[h] - va[b].f[h]; q[z * HP + h] += c.d.W[h] * x * x; }
        }
    }
    // The average strategy is its own walk. Adding to it during go() would weight
    // iteration t by how often the *opponents* came here at iteration t, and that
    // is correlated with what the player was doing about it: Leduc settles 0.10
    // from equilibrium that way instead of 0.01. Here the other players move by a
    // slowly varying mix (their average strategy, a fifth uniform), so every
    // iteration counts by the player's own reach alone.
    int avgact(const Node& d, Ctx& c) {
        if (c.r.below(5) == 0) return c.r.below(d.na); int b = c.d.obkt[d.player][d.slot];
        return d.street ? sample(S.p + d.off, d, b, c.r) : sample(pS.p + d.off, d, b, c.r);
    }
    void average(u32 id, Ctx& c, const float* reach) {
        while (true) { const Node& d = t.node[id]; if (d.type != ACT) return; if (d.player == c.d.trav) break; id = t.kids[d.kid + avgact(d, c)]; }
        const Node& d = t.node[id]; if (d.street) average(d, c, R.p + d.off, S.p + d.off, reach); else average(d, c, pR.p + d.off, pS.p + d.off, reach);
    }
    template <class T> void average(const Node& d, Ctx& c, const T* reg, T* str, const float* reach) {
        const int na = d.na, nb = d.nb, nh = c.d.nh; const int* bk = c.d.bkt[d.slot]; alignas(64) float sig[5 * MAXB], rb[MAXB]; rm(reg, na, nb, sig);
        for (int b = 0; b < nb; b++) rb[b] = 0; for (int h = 0; h < nh; h++) rb[bk[h]] += c.d.W[h] * reach[h];
        for (int a = 0; a < na; a++) {
            T* q = str + a * nb; const float* s = sig + a * nb; for (int b = 0; b < nb; b++) q[b] += rb[b] * s[b];
            if (t.node[t.kids[d.kid + a]].type != ACT || t.to[d.kid + a] < 0) continue;
            Vec cr; float any = 0; for (int h = 0; h < nh; h++) { cr.f[h] = reach[h] * s[bk[h]]; any += cr.f[h] * c.d.W[h]; } if (any > 0) average(t.kids[d.kid + a], c, cr.f);
        }
    }
    float foldinv(u32 kid, int p) const { u32 id = kid; while (t.node[id].type == ACT) id = t.kids[t.node[id].kid]; return t.inv[t.node[id].pay][p]; }

    // ------------------------------------------------------------------ driving
    std::atomic<bool> paused{false};
    struct Stat { double sum[MAXP] = {}, sq[MAXP] = {}, n[MAXP] = {}; };
    // run `count` iterations (one per traverser each) on `threads` threads
    Stat run(double count, int threads, const Dealer& deal, u64 seed, int only = -1) {
        std::atomic<long> next{0}; long total = (long)count; std::vector<std::thread> th; Stat st; std::mutex mu; std::atomic<bool> done{false};
        std::thread watch([&] { int k = 0; while (!done) { if (k++ % 200 == 0) paused = pause_requested(); std::this_thread::sleep_for(std::chrono::milliseconds(5)); } });
        for (int w = 0; w < threads; w++) th.emplace_back([&, w] {
            Ctx c(seed * 1000003 + w * 7919 + epoch * 104729); Stat s; Vec one; for (auto& x : one.f) x = 1; Vec out;
            if (record) { c.eS.assign(evS.size(), 0); c.eQ.assign(evQ.size(), 0); c.eN.assign(evN.size(), 0); }
            while (true) {
                long i = next.fetch_add(16); if (i >= total) break;
                while (paused) std::this_thread::sleep_for(std::chrono::milliseconds(500));
                for (int k = 0; k < 16; k++) for (int p = 0; p < n; p++) {
                    if (only >= 0 && p != only) continue;
                    deal(c.d, p, c.r); go(t.root, c, one.f, one.f, out.f); if (mode == TRAIN && (i / 16 + k) % avgevery == 0) average(t.root, c, one.f);
                    if (mode >= EVAL) { double a = 0, b = 0; for (int h = 0; h < c.d.nh; h++) { a += c.d.W[h] * out.f[h]; b += c.d.W[h]; } a /= b; s.sum[p] += a; s.sq[p] += a * a; s.n[p]++; }
                }
            }
            std::lock_guard<std::mutex> g(mu); for (int p = 0; p < n; p++) { st.sum[p] += s.sum[p]; st.sq[p] += s.sq[p]; st.n[p] += s.n[p]; }
            if (record) { for (size_t i = 0; i < evS.size(); i++) evS[i] += c.eS[i]; for (size_t i = 0; i < evQ.size(); i++) evQ[i] += c.eQ[i]; for (size_t i = 0; i < evN.size(); i++) evN[i] += c.eN[i]; }
        });
        for (auto& x : th) x.join(); done = true; watch.join(); iters += count; return st;
    }
    float gamma = 2;                       // iteration k counts as k^gamma in the average
    void discount(int threads) {
        epoch++; float r = epoch / (epoch + 1.f), s = powf(r, gamma);
        for (size_t i = 0; i < pR.n; i++) { pR.p[i] *= r; pS.p[i] *= s; }
        std::vector<std::thread> th; for (int w = 0; w < threads; w++) th.emplace_back([&, w] { size_t a = R.n / threads * w, b = w == threads - 1 ? R.n : R.n / threads * (w + 1); for (size_t i = a; i < b; i++) if (R.p[i] != 0) R.p[i] *= r; for (size_t i = a; i < b; i++) if (S.p[i] != 0) S.p[i] *= s; });
        for (auto& x : th) x.join();
    }
    // Call once before judging a solve. Buckets the average strategy never reached
    // get the current strategy instead of a coin toss: the value of an action a
    // hand does not take still needs sane play after it, from everybody.
    void fillgaps() {
        for (const Node& d : t.node) if (d.type == ACT) for (int b = 0; b < d.nb; b++) {
            double s = 0; for (int a = 0; a < d.na; a++) { size_t i = d.off + (size_t)a * d.nb + b; s += d.street ? S.p[i] : pS.p[i]; }
            if (!(s > 0)) for (int a = 0; a < d.na; a++) { size_t i = d.off + (size_t)a * d.nb + b; if (d.street) { if (R.p[i] > 0) S.p[i] = R.p[i]; } else if (pR.p[i] > 0) pS.p[i] = pR.p[i]; }
        }
    }
    void save(const std::string& f) const {
        std::string tmp = f + ".tmp"; FILE* fp = fopen(tmp.c_str(), "wb"); if (!fp) { perror(f.c_str()); return; } u64 h[4] = {0x5046434B31ull, pR.n, R.n, (u64)epoch}; fwrite(h, 8, 4, fp); fwrite(&iters, 8, 1, fp);
        fwrite(pR.p, 8, pR.n, fp); fwrite(pS.p, 8, pS.n, fp); fwrite(R.p, 4, R.n, fp); fwrite(S.p, 4, S.n, fp); fclose(fp); rename(tmp.c_str(), f.c_str());
    }
    bool load(const std::string& f) {
        FILE* fp = fopen(f.c_str(), "rb"); if (!fp) return false; u64 h[4]; bool ok = fread(h, 8, 4, fp) == 4 && h[1] == pR.n && h[2] == R.n; if (!ok) { fclose(fp); fprintf(stderr, "checkpoint %s is for another tree\n", f.c_str()); return false; }
        epoch = h[3]; ok = fread(&iters, 8, 1, fp) == 1; ok &= fread(pR.p, 8, pR.n, fp) == pR.n; ok &= fread(pS.p, 8, pS.n, fp) == pS.n; ok &= fread(R.p, 4, R.n, fp) == R.n; ok &= fread(S.p, 4, S.n, fp) == S.n; fclose(fp); return ok;
    }
};

// ------------------------------------------------------- exact best response
// For games small enough to enumerate every deal. Perfect recall assumed.
struct Exact {
    Engine& e; std::vector<Deal> deals[MAXP];
    std::vector<int> pick; std::vector<double> Q;   // per cell, street-0 and later arrays side by side
    explicit Exact(Engine& en) : e(en) {}
    size_t cell(const Node& d) const { return d.street ? e.t.precells + d.off : d.off; }
    void sigma(const Node& d, int b, float* p) { float s = 0; for (int a = 0; a < d.na; a++) { float x = d.street ? e.S.p[d.off + (size_t)a * d.nb + b] : (float)e.pS.p[d.off + (size_t)a * d.nb + b]; p[a] = std::max(0.f, x); s += p[a]; } for (int a = 0; a < d.na; a++) p[a] = s > 0 ? p[a] / s : 1.f / d.na; }
    void rec(u32 id, Engine::Ctx& c, double q, int depth, int level, float* out) {   // level -1: value of `pick`; -2: value of the average strategy
        const Node& d = e.t.node[id]; int nh = c.d.nh; if (q == 0) { for (int h = 0; h < nh; h++) out[h] = 0; return; }
        if (d.type != ACT) {
            if (!(d.in >> c.d.trav & 1)) { float v = -e.t.inv[d.pay][c.d.trav]; for (int h = 0; h < nh; h++) out[h] = v * q; return; }
            e.terminal(d, c, out); for (int h = 0; h < nh; h++) out[h] *= q; return;
        }
        Vec v; for (int h = 0; h < nh; h++) out[h] = 0;
        if (d.player != c.d.trav) { float p[8]; sigma(d, c.d.obkt[d.player][d.slot], p); for (int a = 0; a < d.na; a++) { rec(e.t.kids[d.kid + a], c, q * p[a], depth, level, v.f); for (int h = 0; h < nh; h++) out[h] += v.f[h]; } return; }
        const int* bk = c.d.bkt[d.slot]; size_t base = cell(d);
        for (int a = 0; a < d.na; a++) {
            rec(e.t.kids[d.kid + a], c, q, depth + 1, level, v.f);
            for (int h = 0; h < nh; h++) {
                if (level == depth) Q[base + (size_t)a * d.nb + bk[h]] += c.d.W[h] * v.f[h];
                else if (level == -2) { float p[8]; sigma(d, bk[h], p); out[h] += p[a] * v.f[h]; }
                else if (pick[base + bk[h]] == a) out[h] += v.f[h];
            }
        }
    }
    int maxdepth(u32 id, int me) { const Node& d = e.t.node[id]; if (d.type != ACT) return 0; int m = 0; for (int a = 0; a < d.na; a++) m = std::max(m, maxdepth(e.t.kids[d.kid + a], me)); return m + (d.player == me); }
    double value(int me, int level) { double s = 0, w = 0; Engine::Ctx c(1); Vec o; for (auto& d : deals[me]) { c.d = d; rec(e.t.root, c, 1, 0, level, o.f); for (int h = 0; h < d.nh; h++) { s += (double)d.W[h] * o.f[h]; w += d.W[h]; } } return s / w; }
    // {average-strategy value, best-response value} for one player
    std::pair<double, double> best(int me) {
        size_t cells = e.t.precells + e.t.cells; pick.assign(cells, 0); double avg = value(me, -2);
        for (int L = maxdepth(e.t.root, me) - 1; L >= 0; L--) {
            Q.assign(cells, 0); value(me, L);
            std::function<void(u32, int)> choose = [&](u32 id, int dep) { const Node& d = e.t.node[id]; if (d.type != ACT) return; bool mine = d.player == me;
                if (mine && dep == L) { size_t b0 = cell(d); for (int b = 0; b < d.nb; b++) { int m = 0; for (int a = 1; a < d.na; a++) if (Q[b0 + (size_t)a * d.nb + b] > Q[b0 + (size_t)m * d.nb + b]) m = a; pick[b0 + b] = m; } }
                for (int a = 0; a < d.na; a++) choose(e.t.kids[d.kid + a], dep + mine); };
            choose(e.t.root, 0);
        }
        return {avg, value(me, -1)};
    }
};
