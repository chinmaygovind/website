// Validation on games with known answers, through the same Engine as hold'em.
//   Kuhn poker (2 and 3 players), Leduc hold'em, and heads-up jam-or-fold.
#include "mccfr.h"
#include "abstraction.h"

struct Toy {
    Engine e; std::vector<Deal> all[MAXP]; std::vector<double> cum[MAXP];
    void finish() { for (int p = 0; p < e.n; p++) { double s = 0; for (auto& d : all[p]) { double w = 0; for (int h = 0; h < d.nh; h++) w += d.W[h]; s += w; cum[p].push_back(s); } } }
    // sample an opponent deal in proportion to how many traverser hands it allows
    Dealer dealer() { return [this](Deal& d, int p, Rng& r) { double u = (r.next() >> 11) * 0x1p-53 * cum[p].back(); size_t i = std::lower_bound(cum[p].begin(), cum[p].end(), u) - cum[p].begin(); d = all[p][std::min(i, all[p].size() - 1)]; double w = 0; for (int h = 0; h < d.nh; h++) w += d.W[h]; for (int h = 0; h < d.nh; h++) d.W[h] /= w; }; }
    double report(const char* name, int epochs, double per) {
        for (int k = 0; k < epochs; k++) { e.run(per, 2, dealer(), 5 + k); e.discount(1); }
        Exact x(e); for (int p = 0; p < e.n; p++) x.deals[p] = all[p]; double tot = 0; printf("%-22s", name);
        for (int p = 0; p < e.n; p++) { auto r = x.best(p); printf("  P%d value %+.4f best response gains %.4f;", p, r.first, r.second - r.first); tot += r.second - r.first; }
        printf("  exploitability %.5f\n", tot / e.n); return tot / e.n;
    }
};

// A limit-style toy tree: check or bet `bet`, one raise allowed if raises>1, `streets` rounds.
struct ToyBuilder {
    int n, raises, streets; float ante; std::vector<float> bet; Tree t;
    struct S { float inv[MAXP]; int in, pend, next, nr, st; };
    u32 node() { t.node.push_back(Node{}); return t.node.size() - 1; }
    u32 rec(S s) {
        float mx = 0; for (int i = 0; i < n; i++) mx = std::max(mx, s.inv[i]);
        if (__builtin_popcount(s.in) == 1 || (!s.pend && s.st == streets - 1)) { u32 id = node(); Node& d = t.node[id]; d.type = __builtin_popcount(s.in) == 1 ? FOLDEND : SHOW; d.in = s.in; d.street = s.st; d.pay = t.inv.size(); std::array<float, MAXP> a{}; for (int i = 0; i < n; i++) a[i] = s.inv[i]; t.inv.push_back(a); return id; }
        if (!s.pend) { s.st++; s.pend = s.in; s.next = 0; s.nr = 0; return rec(s); }
        while (!(s.pend >> s.next & 1)) s.next = (s.next + 1) % n;
        int p = s.next; std::vector<std::pair<float, S>> A; S b = s; b.pend &= ~(1 << p); b.next = (p + 1) % n;
        if (mx > s.inv[p]) { S f = b; f.in &= ~(1 << p); A.push_back({-1, f}); }
        { S f = b; f.inv[p] = mx; A.push_back({mx, f}); }
        if (s.nr < raises) { S f = b; f.inv[p] = mx + bet[s.st]; f.nr++; f.pend = s.in & ~(1 << p); A.push_back({f.inv[p], f}); }
        u32 id = node(); Node d{}; d.type = ACT; d.player = p; d.street = d.slot = s.st; d.na = A.size(); d.nb = 16; d.kid = t.kids.size(); d.in = s.in; u64& ct = s.st ? t.cells : t.precells; d.off = ct; ct += d.na * 16; t.node[id] = d; t.kids.resize(d.kid + d.na); t.to.resize(d.kid + d.na);
        for (int a = 0; a < d.na; a++) { u32 k = rec(A[a].second); t.kids[d.kid + a] = k; t.to[d.kid + a] = A[a].first; } return id;
    }
    Tree build() { S s{}; for (int i = 0; i < n; i++) s.inv[i] = ante; s.in = s.pend = (1 << n) - 1; t.n = n; t.root = rec(s); return std::move(t); }
};

double kuhn(int n) {
    Toy g; ToyBuilder b; b.n = n; b.raises = 1; b.streets = 1; b.ante = 1; b.bet = {1}; g.e.init(b.build()); int cards = n + 1;
    for (int p = 0; p < n; p++) { std::vector<int> c(cards); for (int i = 0; i < cards; i++) c[i] = i;
        do { Deal d{}; d.trav = p; d.nh = cards; int k = 0, used = 0; for (int i = 0; i < n; i++) if (i != p) { d.obkt[i][0] = d.ostr[i] = c[k]; used |= 1 << c[k]; k++; } for (int h = 0; h < cards; h++) { d.W[h] = !(used >> h & 1); d.bkt[0][h] = d.str[h] = h; } g.all[p].push_back(d); } while (std::next_permutation(c.begin(), c.end())); }
    g.finish(); return g.report(n == 2 ? "Kuhn (value -1/18)" : "Kuhn 3 players", 200, 20000);
}
// 36M iterations: at 9M, one seed in five is still over the 0.02 allowed below.
double leduc() {
    Toy g; ToyBuilder b; b.n = 2; b.raises = 2; b.streets = 2; b.ante = 1; b.bet = {2, 4}; g.e.init(b.build());
    // six cards, ranks 0,0,1,1,2,2; private "hand" is the rank, weight = copies left
    for (int p = 0; p < 2; p++) for (int o = 0; o < 6; o++) for (int bd = 0; bd < 6; bd++) if (o != bd) { Deal d{}; d.trav = p; d.nh = 3; auto str = [&](int r) { return r == bd / 2 ? 10 : r; }; d.obkt[1 - p][0] = o / 2; d.obkt[1 - p][1] = (o / 2) * 3 + bd / 2; d.ostr[1 - p] = str(o / 2);
        for (int h = 0; h < 3; h++) { d.W[h] = 2 - (o / 2 == h) - (bd / 2 == h); d.bkt[0][h] = h; d.bkt[1][h] = h * 3 + bd / 2; d.str[h] = str(h); } g.all[p].push_back(d); }
    g.finish(); return g.report("Leduc (value -0.0856)", 300, 120000);
}
double pushfold(float stack, const char* abs) {
    Abstraction A; if (!A.load(abs)) { printf("no abstraction\n"); return 0; }
    Toy g; Builder b; b.c.n = 2; b.c.stack = stack; b.c.blind = {0.5, 1}; b.c.post = {1, 0}; b.c.seat = {"SB", "BB"}; b.c.pushfold = true; b.c.mode = 0; b.c.limps = false; b.B[0] = 169; b.B[1] = b.B[2] = b.B[3] = 16; b.menus(); g.e.init(b.build());
    for (int p = 0; p < 2; p++) for (int o = 0; o < 169; o++) { Deal d{}; d.trav = p; d.nh = 169; d.useeq = true; d.obkt[1 - p][0] = o; d.eqw[1 - p] = nullptr; for (int h = 0; h < 169; h++) { int c = 0; for (int x : CB.members[h]) for (int y : CB.members[o]) c += !(CB.mask[x] & CB.mask[y]); d.W[h] = c; d.bkt[0][h] = h; }
        static float W[169][176], T[169][176]; for (int h = 0; h < 169; h++) { W[o][h] = A.eq->win[h][o]; T[o][h] = A.eq->tie[h][o]; } d.eqw[1 - p] = W[o]; d.eqt[1 - p] = T[o]; g.all[p].push_back(d); }
    g.finish(); char nm[64]; snprintf(nm, 64, "HU jam/fold %.0fbb", stack); double x = g.report(nm, 200, 5000);
    for (u32 id : g.e.t.prenodes) { const Node& d = g.e.t.node[id]; double tot = 0; std::string s; for (int h = 0; h < 169; h++) { double a = 0, l = 0; for (int k = 0; k < d.na; k++) { double z = g.e.pS.p[d.off + (size_t)k * d.nb + h]; a += z; if (k == d.na - 1) l = z; } tot += l / a * CB.members[h].size(); } printf("    [%s] continues %.1f%%\n", g.e.t.path[id].c_str(), tot / 13.26); }
    return x;
}
int main(int ac, char** av) {
    setvbuf(stdout, nullptr, _IOLBF, 0);
    double a = kuhn(2), b = kuhn(3), c = leduc(); bool ok = a < 0.003 && b < 0.004 && c < 0.02;
    if (ac > 1) { double d = pushfold(10, av[1]); ok = ok && d < 0.002; }
    printf(ok ? "ok\n" : "FAILED\n"); return !ok;
}
