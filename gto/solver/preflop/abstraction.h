// Postflop buckets: what a hand looks like once the solver stops telling hands apart.
//
// Every (board, hand) on each street is reduced to one of B buckets.
//   river : k-means on 9 numbers - equity against a random hand and against each
//           of 8 clusters of starting hands (which is what stops "beats most of
//           the deck" being confused with "beats what a caller has").
//   turn  : quantiles of the river-equity distribution over the 44-48 rivers (L2
//           on quantiles is the earth mover's distance) plus the mean of the 8
//           cluster equities. So a flush draw and a middling made hand with the
//           same average equity land in different buckets.
//   flop  : the same over all two-card runouts.
// Recall is imperfect: the turn bucket does not remember the flop bucket.
// Tables are indexed by the suit-canonical *set* of board cards.
#pragma once
#include "cards.h"
#include "pause.h"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <memory>
#include <mutex>
#include <thread>
#include <atomic>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

const int NCL = 8;             // opponent clusters
const int NF = 16;             // feature slots

inline void parallel(int n, int threads, const std::function<void(int, int)>& f) {
    std::atomic<int> next{0};
    std::vector<std::thread> t;
    for (int w = 0; w < threads; w++) t.emplace_back([&, w] { int i; while ((i = next++) < n) { yield_if_asked(); f(i, w); } });
    for (auto& x : t) x.join();
}

// P(win), P(tie) of class i against class j all-in preflop, averaged over
// combinations and boards. eq[i][j].
struct ClassEq { float win[169][176], tie[169][176]; };

inline void compute_classeq(ClassEq& E, int threads, int samples) {
    static double W[169][169], T[169][169], N[169][169];
    memset(W, 0, sizeof W); memset(T, 0, sizeof T); memset(N, 0, sizeof N);
    parallel(169, threads, [&](int i, int) {
        Rng r(991 + i);
        for (int j = 0; j <= i; j++) {
            double w = 0, t = 0, n = 0;
            for (int k = 0; k < samples; k++) {
                u64 h, o;
                do { h = CB.mask[CB.members[i][r.below(CB.members[i].size())]];
                     o = CB.mask[CB.members[j][r.below(CB.members[j].size())]]; } while (h & o);
                u64 dead = h | o, bd = 0;
                for (int c = 0; c < 5;) { u64 b = cbit(r.below(52)); if ((dead | bd) & b) continue; bd |= b; c++; }
                u32 x = evalmask(h | bd), y = evalmask(o | bd);
                w += x > y; t += x == y; n++;
            }
            W[i][j] = w; T[i][j] = t; N[i][j] = n;
        }
    });
    for (int i = 0; i < 169; i++) for (int j = 0; j < 176; j++) E.win[i][j] = E.tie[i][j] = 0;
    for (int i = 0; i < 169; i++) for (int j = 0; j <= i; j++) {
        E.win[i][j] = W[i][j] / N[i][j]; E.tie[i][j] = T[i][j] / N[i][j];
        E.win[j][i] = 1 - E.win[i][j] - E.tie[i][j]; E.tie[j][i] = E.tie[i][j];
        if (i == j) E.win[i][i] = (1 - E.tie[i][i]) / 2;
    }
}

struct alignas(64) V16 { float f[16]; };

// Equity of every live hand on a finished board: slot 0 against a random hand,
// slots 1..8 against each cluster. Card removal exact. out[i] for combo i.
struct RiverEval {
    V16 onehot[1326];
    V16 cum[53], grp[53], tot[53];
    u64 ord[1326];
    RiverEval(const uint8_t* cluster) {
        for (int i = 0; i < 1326; i++) { memset(&onehot[i], 0, 64); onehot[i].f[0] = 1; onehot[i].f[1 + cluster[CB.cls[i]]] = 1; }
    }
    static void add(V16& a, const V16& b) { for (int k = 0; k < 16; k++) a.f[k] += b.f[k]; }
    int run(u64 bd, V16* out) {
        int n = 0;
        for (int i = 0; i < 1326; i++) if (!(CB.mask[i] & bd)) ord[n++] = ((u64)evalmask(CB.mask[i] | bd) << 12) | i;
        std::sort(ord, ord + n);
        memset(cum, 0, sizeof cum); memset(tot, 0, sizeof tot);
        for (int i = 0; i < n; i++) { int h = ord[i] & 4095; add(tot[CB.a[h]], onehot[h]); add(tot[CB.b[h]], onehot[h]); add(tot[52], onehot[h]); }
        for (int i = 0; i < n;) {
            int j = i; memset(grp, 0, sizeof grp);
            while (j < n && (ord[j] >> 12) == (ord[i] >> 12)) { int h = ord[j] & 4095; add(grp[CB.a[h]], onehot[h]); add(grp[CB.b[h]], onehot[h]); add(grp[52], onehot[h]); j++; }
            for (int k = i; k < j; k++) {
                int h = ord[k] & 4095, a = CB.a[h], b = CB.b[h];
                for (int q = 0; q < 16; q++) {
                    float less = cum[52].f[q] - cum[a].f[q] - cum[b].f[q];
                    float tie = grp[52].f[q] - grp[a].f[q] - grp[b].f[q];   // self already excluded: -1
                    float all = tot[52].f[q] - tot[a].f[q] - tot[b].f[q] + onehot[h].f[q];
                    tie += onehot[h].f[q];
                    out[h].f[q] = all > 0 ? (less + 0.5f * tie) / all : 0.5f;
                }
            }
            for (int c = 0; c < 53; c++) add(cum[c], grp[c]);
            i = j;
        }
        return n;
    }
};

// ---- k-means, plain Lloyd with k-means++ style seeding on a subsample
struct KMeans {
    int K = 0, D = 0;
    std::vector<float> C;  // [D][K]
    int assign(const float* x, float* best = nullptr) const {
        alignas(64) float d[1024];
        for (int k = 0; k < K; k++) d[k] = 0;
        for (int q = 0; q < D; q++) { const float* c = &C[q * K]; float v = x[q]; for (int k = 0; k < K; k++) { float t = v - c[k]; d[k] += t * t; } }
        int b = 0; for (int k = 1; k < K; k++) if (d[k] < d[b]) b = k;
        if (best) *best = d[b];
        return b;
    }
    double fit(const std::vector<float>& X, int D_, int K_, int iters, int threads, u64 seed) {
        D = D_; K = K_; C.assign(D * K, 0);
        size_t n = X.size() / D; Rng r(seed);
        // k-means++ on at most 30k points
        size_t m = std::min<size_t>(n, 30000); std::vector<size_t> pick(m); for (auto& p : pick) p = r.next() % n;
        std::vector<float> dist(m, 1e30f);
        size_t cur = pick[r.below(m)];
        for (int k = 0; k < K; k++) {
            for (int q = 0; q < D; q++) C[q * K + k] = X[cur * D + q];
            double s = 0;
            for (size_t i = 0; i < m; i++) { float t = 0; for (int q = 0; q < D; q++) { float e = X[pick[i] * D + q] - X[cur * D + q]; t += e * e; } dist[i] = std::min(dist[i], t); s += dist[i]; }
            double u = r.uni() * s; size_t i = 0; for (; i + 1 < m; i++) { u -= dist[i]; if (u <= 0) break; }
            cur = pick[i];
        }
        double sse = 0;
        for (int it = 0; it < iters; it++) {
            std::vector<std::vector<double>> S(threads, std::vector<double>(K * (D + 1), 0)); std::vector<double> E(threads, 0);
            int chunks = 64;
            parallel(chunks, threads, [&](int c, int w) {
                for (size_t i = n * c / chunks; i < n * (c + 1) / chunks; i++) { float b; int k = assign(&X[i * D], &b); double* s = &S[w][k * (D + 1)]; for (int q = 0; q < D; q++) s[q] += X[i * D + q]; s[D]++; E[w] += b; }
            });
            for (int w = 1; w < threads; w++) { for (size_t i = 0; i < S[0].size(); i++) S[0][i] += S[w][i]; E[0] += E[w]; }
            sse = E[0] / n;
            for (int k = 0; k < K; k++) { double* s = &S[0][k * (D + 1)]; if (s[D] > 0) for (int q = 0; q < D; q++) C[q * K + k] = s[q] / s[D]; else { size_t i = r.next() % n; for (int q = 0; q < D; q++) C[q * K + k] = X[i * D + q]; } }
        }
        return sse;
    }
};

struct AbsHeader { char magic[8]; int B[4]; int nb[4]; };

// The finished table, memory-mapped so several solver processes share it.
struct Abstraction {
    AbsHeader H; const ClassEq* eq = nullptr;
    const u64* keys[4] = {}; const uint16_t* tab[4] = {};
    BoardMap map[4];
    bool load(const std::string& path) {
        int fd = open(path.c_str(), O_RDONLY); if (fd < 0) return false;
        struct stat st; fstat(fd, &st);
        const char* p = (const char*)mmap(nullptr, st.st_size, PROT_READ, MAP_SHARED, fd, 0); close(fd);
        memcpy(&H, p, sizeof H); if (memcmp(H.magic, "PFABS2", 6)) return false;
        p += 64; eq = (const ClassEq*)p; p += sizeof(ClassEq);
        for (int s = 1; s < 4; s++) { keys[s] = (const u64*)p; p += 8ull * H.nb[s]; map[s].init(keys[s], H.nb[s]); }
        for (int s = 1; s < 4; s++) { tab[s] = (const uint16_t*)p; p += 2652ull * H.nb[s]; }
        return true;
    }
};

inline void canonical_boards(int n, std::vector<u64>& out) {
    std::vector<u64> v; int c[5]; int perm[4];
    std::function<void(int, int, u64)> rec = [&](int k, int from, u64 m) {
        if (k == n) { if (canon(m, perm) == m) v.push_back(m); return; }
        for (c[k] = from; c[k] < 52; c[k]++) rec(k + 1, c[k] + 1, m | cbit(c[k]));
    };
    rec(0, 0, 0); std::sort(v.begin(), v.end()); v.erase(std::unique(v.begin(), v.end()), v.end()); out = v;
}

inline void build_abstraction(const std::string& path, int Bf, int Bt, int Br, int threads, u64 seed) {
    auto E = std::make_unique<ClassEq>();
    fprintf(stderr, "class equities...\n"); compute_classeq(*E, threads, 40000);
    // opponent clusters: k-means on each class's row of equities
    uint8_t cluster[169];
    { std::vector<float> X; for (int i = 0; i < 169; i++) for (size_t m = 0; m < CB.members[i].size(); m++) for (int j = 0; j < 169; j++) X.push_back(E->win[i][j] + 0.5f * E->tie[i][j]);
      KMeans km; km.fit(X, 169, NCL, 30, threads, seed);
      size_t p = 0; for (int i = 0; i < 169; i++) { cluster[i] = km.assign(&X[p * 169]); p += CB.members[i].size(); }
      for (int k = 0; k < NCL; k++) { fprintf(stderr, "cluster %d:", k); for (int i = 0; i < 169; i++) if (cluster[i] == k) fprintf(stderr, " %s", CB.name[i].c_str()); fprintf(stderr, "\n"); } }
    std::vector<u64> boards[4]; for (int s = 1; s < 4; s++) canonical_boards(s + 2, boards[s]);
    fprintf(stderr, "canonical boards %zu %zu %zu\n", boards[1].size(), boards[2].size(), boards[3].size());
    int B[4] = {169, Bf, Bt, Br}; KMeans km[4]; std::vector<std::vector<uint16_t>> tab(4);
    std::vector<std::unique_ptr<RiverEval>> re; for (int w = 0; w < threads; w++) re.emplace_back(new RiverEval(cluster));
    const int NQ = 8; const float OW = 0.6f;
    // features of every hand on a flop (stride rivers) or turn
    auto feats = [&](u64 bd, int street, int w, std::vector<V16>& out, int maxrun, Rng& rg) {
        out.assign(1326, V16{}); static thread_local std::vector<V16> tmp(1326);
        if (street == 3) { re[w]->run(bd, out.data()); for (auto& v : out) for (int q = 1; q <= NCL; q++) v.f[q] *= OW; return; }
        std::vector<u64> runs;
        for (int a = 0; a < 52; a++) { u64 x = cbit(a); if (x & bd) continue; if (street == 2) { runs.push_back(x); continue; } for (int b = a + 1; b < 52; b++) if (!(cbit(b) & bd)) runs.push_back(x | cbit(b)); }
        if ((int)runs.size() > maxrun) { for (int i = 0; i < maxrun; i++) std::swap(runs[i], runs[i + rg.below(runs.size() - i)]); runs.resize(maxrun); }
        const int HB = 64; std::vector<uint16_t> hist(1326 * HB, 0); std::vector<int> cnt(1326, 0);
        for (u64 r : runs) { re[w]->run(bd | r, tmp.data());
            for (int i = 0; i < 1326; i++) if (!(CB.mask[i] & (bd | r))) { hist[i * HB + std::min(HB - 1, (int)(tmp[i].f[0] * HB))]++; cnt[i]++; for (int q = 1; q <= NCL; q++) out[i].f[NQ - 1 + q] += tmp[i].f[q]; } }
        for (int i = 0; i < 1326; i++) if (cnt[i]) {
            for (int q = 0; q < NCL; q++) out[i].f[NQ + q] *= OW / cnt[i];
            // mean of each eighth of the sorted distribution
            float per = cnt[i] / (float)NQ; int hb = 0; float left = hist[i * HB];
            for (int q = 0; q < NQ; q++) { float need = per, s = 0; while (need > 1e-4f && hb < HB) { float t = std::min(need, left); s += t * (hb + 0.5f) / HB; need -= t; left -= t; if (left <= 1e-4f && ++hb < HB) left = hist[i * HB + hb]; } out[i].f[q] = s / per; }
        }
    };
    for (int s = 3; s >= 1; s--) {
        int D = s == 3 ? 1 + NCL : NQ + NCL; int nfit = s == 3 ? 4000 : s == 2 ? 2500 : 1755;
        int nb = boards[s].size(); tab[s].assign(1326ull * nb, 0);
        std::vector<float> X; std::mutex* mu = new std::mutex;
        bool keep = s == 1; std::vector<std::vector<V16>> kept(keep ? nb : 0);
        parallel(keep ? nb : nfit, threads, [&](int i, int w) {
            Rng r(seed * 77 + i * 131 + s); u64 bd = 0; int perm[4];
            if (keep) bd = boards[s][i]; else { for (int c = 0; c < s + 2;) { u64 b = cbit(r.below(52)); if (bd & b) continue; bd |= b; c++; } bd = canon(bd, perm); }
            std::vector<V16> f; feats(bd, s, w, f, 400, r);
            { std::lock_guard<std::mutex> g(*mu); for (int h = 0; h < 1326; h++) if (!(CB.mask[h] & bd)) X.insert(X.end(), f[h].f, f[h].f + D); }
            if (keep) kept[i] = std::move(f);
        });
        double sse = km[s].fit(X, D, B[s], 25, threads, seed + s);
        fprintf(stderr, "street %d: %zu points, %d buckets, rms %.4f\n", s, X.size() / D, B[s], sqrt(sse));
        parallel(nb, threads, [&](int i, int w) {
            std::vector<V16> f; Rng r(1); if (keep) f = std::move(kept[i]); else feats(boards[s][i], s, w, f, 400, r);
            for (int h = 0; h < 1326; h++) if (!(CB.mask[h] & boards[s][i])) tab[s][1326ull * i + h] = km[s].assign(f[h].f);
        });
    }
    FILE* fp = fopen(path.c_str(), "wb"); char pad[64] = {}; AbsHeader H; memset(&H, 0, sizeof H); memcpy(H.magic, "PFABS2", 6);
    for (int s = 0; s < 4; s++) { H.B[s] = B[s]; H.nb[s] = s ? boards[s].size() : 0; }
    memcpy(pad, &H, sizeof H); fwrite(pad, 64, 1, fp); fwrite(E.get(), sizeof(ClassEq), 1, fp);
    for (int s = 1; s < 4; s++) fwrite(boards[s].data(), 8, boards[s].size(), fp);
    for (int s = 1; s < 4; s++) fwrite(tab[s].data(), 2, tab[s].size(), fp);
    fclose(fp); fprintf(stderr, "wrote %s\n", path.c_str());
}
