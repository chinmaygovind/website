// preflop - solve a six-handed preflop game by self-play, with postflop played
// out inside the solve. See README.md in this directory for how to run it.
#include "abstraction.h"
#include "mccfr.h"

struct Args { std::map<std::string, std::string> m; Args(int ac, char** av, int from) { for (int i = from; i < ac; i++) { std::string s = av[i]; size_t p = s.find('='); if (p == std::string::npos) { fprintf(stderr, "expected key=value: %s\n", av[i]); exit(2); } m[s.substr(0, p)] = s.substr(p + 1); } }
    double num(const char* k, double d) const { auto i = m.find(k); return i == m.end() ? d : atof(i->second.c_str()); }
    std::string str(const char* k, const char* d) const { auto i = m.find(k); return i == m.end() ? d : i->second; } };

struct HoldemDealer {
    const Abstraction& A; const Abstraction* A2; const Tree& t; int n; std::vector<float> EW, EQ;
    HoldemDealer(const Abstraction& a, const Abstraction* a2, const Tree& tr) : A(a), A2(a2), t(tr), n(tr.n), EW(169 * HP), EQ(169 * HP) {
        for (int o = 0; o < 169; o++) for (int h = 0; h < 169; h++) { EW[o * HP + h] = a.eq->win[h][o]; EQ[o * HP + h] = a.eq->tie[h][o]; }
    }
    void operator()(Deal& d, int trav, Rng& r) const {
        d.trav = trav; d.nh = 169; d.useeq = true; u64 dead = 0; int hole[MAXP][2]; int bd[5];
        auto draw = [&] { while (true) { int c = r.below(52); u64 b = cbit(c); if (!(dead & b)) { dead |= b; return c; } } };
        for (int i = 0; i < n; i++) if (i != trav) { hole[i][0] = draw(); hole[i][1] = draw(); }
        for (int i = 0; i < 5; i++) bd[i] = draw();
        int combo[169]; static const float inv[13] = {0, 0, 0, 0, 1 / 4.f, 0, 1 / 6.f, 0, 0, 0, 0, 0, 1 / 12.f};
        for (int h = 0; h < 169; h++) { const auto& m = CB.members[h]; int k = 0, live[12]; for (int x : m) { live[k] = x; k += !(CB.mask[x] & dead); } d.W[h] = k * inv[m.size()] * m.size(); combo[h] = k ? live[k == 1 ? 0 : r.below(k)] : m[0]; }
        for (int h = 169; h < HP; h++) d.W[h] = 0;
        for (int h = 0; h < 169; h++) d.bkt[0][h] = h;
        u64 b = cbit(bd[0]) | cbit(bd[1]) | cbit(bd[2]); int perm[4];
        for (int s = 1; s < 4; s++) {
            if (s > 1) b |= cbit(bd[s + 1]);
            u64 key = canon(b, perm); int at = A.map[s].find(key); int pc[52]; for (int c = 0; c < 52; c++) pc[c] = permcard(c, perm);
            int ix[169], ox[MAXP]; for (int h = 0; h < 169; h++) ix[h] = CB.idx[pc[CB.a[combo[h]]]][pc[CB.b[combo[h]]]]; for (int i = 0; i < n; i++) if (i != trav) ox[i] = CB.idx[pc[hole[i][0]]][pc[hole[i][1]]];
            for (const Abstraction* T : {&A, A2}) if (T) { const uint16_t* row = T->tab[s] + 1326ull * at; int q = T == &A ? s : s + 3; for (int h = 0; h < 169; h++) d.bkt[q][h] = row[ix[h]]; for (int i = 0; i < n; i++) if (i != trav) d.obkt[i][q] = row[ox[i]]; }
        }
        for (int h = 0; h < 169; h++) d.str[h] = evalmask(CB.mask[combo[h]] | b);
        for (int i = 0; i < n; i++) if (i != trav) { int c = CB.idx[hole[i][0]][hole[i][1]], k = CB.cls[c]; d.obkt[i][0] = k; d.ostr[i] = evalmask(CB.mask[c] | b); d.eqw[i] = &EW[k * HP]; d.eqt[i] = &EQ[k * HP]; }
    }
};

static Builder make(const Args& a, const Abstraction& A, const Abstraction* A2) {
    Builder b; Config& c = b.c; std::string g = a.str("game", "equal"); c.stack = a.num("stack", g == "std" ? 100 : 200);
    if (g == "equal" || g == "std") { c.n = 6; c.blind = {0, 0, 0, 0, g == "std" ? 0.5f : 1.f, 1}; c.post = {4, 5, 0, 1, 2, 3}; c.seat = {"UTG", "HJ", "CO", "BTN", "SB", "BB"}; }
    else if (g == "five") { c.n = 5; c.blind = {0, 0, 0, 1, 1}; c.post = {3, 4, 0, 1, 2}; c.seat = {"HJ", "CO", "BTN", "SB", "BB"}; }                     // equal blinds, five seats
    else if (g == "three") { c.n = 3; c.blind = {0, 1, 1}; c.post = {1, 2, 0}; c.seat = {"BTN", "SB", "BB"}; }
    else if (g == "hu") { c.n = 2; c.blind = {(float)a.num("sb", 0.5), 1}; c.post = {1, 0}; c.seat = {"SB", "BB"}; }       // the button posts the small blind
    else if (g == "blinds") { c.n = 2; c.blind = {1, 1}; c.post = {0, 1}; c.seat = {"SB", "BB"}; }                          // folded to an equal small blind
    else { fprintf(stderr, "unknown game\n"); exit(2); }
    c.open = a.num("open", c.open); c.sbopen = a.num("sbopen", c.sbopen); c.iso = a.num("iso", c.iso); c.limps = a.num("limps", 1); c.maxlimp = a.num("maxlimp", c.maxlimp);
    c.threeIP = a.num("threeip", c.threeIP); c.threeOOP = a.num("threeoop", c.threeOOP); c.fourIP = a.num("fourip", c.fourIP); c.fourOOP = a.num("fouroop", c.fourOOP); c.five = a.num("five", c.five);
    c.capSRP = a.num("cap", c.capSRP); c.cap3 = a.num("cap3", c.cap3); c.cold3 = a.num("cold3", 1); c.mode = a.num("play", 1); c.size = a.num("size", 1); c.pushfold = a.num("pushfold", 0); c.frac = a.num("frac", 0); c.allinfrac = a.num("allin", c.allinfrac);
    for (int i = 0; i < 4; i++) { b.B[i] = i ? A.H.B[i] : 169; b.B2[i] = i && A2 ? A2->H.B[i] : 0; } b.menus(); return b;
}

static double freq(const Engine& e, u32 id, int act, std::vector<float>* per = nullptr) {   // average-strategy frequency over all 1326 hands
    const Node& d = e.t.node[id]; double t = 0; for (int h = 0; h < 169; h++) { double s = 0; for (int a = 0; a < d.na; a++) s += e.pS.p[d.off + (size_t)a * d.nb + h]; double f = s > 0 ? e.pS.p[d.off + (size_t)act * d.nb + h] / s : 1.0 / d.na; if (per) per->push_back(f); t += f * CB.members[h].size(); } return t / 1326;
}
static void show(const Engine& e) {   // folded-to nodes, one line
    u32 id = e.t.root; while (e.t.node[id].type == ACT) { const Node& d = e.t.node[id]; printf(" P%d", d.player); for (int a = 0; a < d.na; a++) { float to = e.t.to[d.kid + a]; if (to >= 0) printf(" %g:%.1f", to, 100 * freq(e, id, a)); } printf(" |"); if (e.t.to[d.kid] < 0) id = e.t.kids[d.kid]; else break; } 
}

int main(int ac, char** av) {
    setvbuf(stdout, nullptr, _IOLBF, 0);
    if (ac < 2) { fprintf(stderr, "preflop abs|solve|merge|br|export|tree key=value...\n"); return 2; }
    std::string cmd = av[1]; Args a(ac, av, 2); int threads = a.num("threads", 2);
    if (cmd == "evalcheck") { Rng r(a.num("seed", 1)); for (int i = 0; i < a.num("n", 1000); i++) { u64 m = 0; std::string s; int k = 5 + r.below(3); while (k) { int c = r.below(52); if (m & cbit(c)) continue; m |= cbit(c); s += "23456789TJQKA"[c >> 2]; s += "cdhs"[c & 3]; k--; } printf("%s %u\n", s.c_str(), evalmask(m)); } return 0; }
    std::string abs = a.str("abs", "abs.bin");
    if (cmd == "abs") { build_abstraction(abs, a.num("flop", 160), a.num("turn", 160), a.num("river", 160), threads, a.num("seed", 1)); return 0; }
    Abstraction A; if (!A.load(abs)) { fprintf(stderr, "cannot read %s\n", abs.c_str()); return 1; }
    Abstraction second; const Abstraction* A2 = nullptr; if (a.m.count("coarse")) { if (!second.load(a.str("coarse", ""))) { fprintf(stderr, "cannot read the coarse table\n"); return 1; } A2 = &second; }
    Builder b = make(a, A, A2); Engine e; e.init(b.build()); int n = e.n;
    fprintf(stderr, "tree: %zu nodes, %zu preflop, %.0fM postflop cells (%.2f GB)\n", e.t.node.size(), e.t.prenodes.size(), e.t.cells / 1e6, e.t.cells * 8 / 1e9);
    if (cmd == "tree") { for (auto& k : e.t.census) printf("%-20s %5.0f pots %9.0f nodes %7.1fM cells\n", k.first.c_str(), k.second[0], k.second[1], k.second[2] / 1e6); return 0; }
    HoldemDealer hd(A, A2, e.t); Dealer deal = [&](Deal& d, int p, Rng& r) { hd(d, p, r); };
    { std::vector<float> bo(n, 0); std::stringstream ss(a.str("bonus", "")); std::string x; for (int i = 0; i < n && std::getline(ss, x, ','); i++) bo[i] = atof(x.c_str()); e.setbonus(bo); }
    std::string ck = a.str("ckpt", "ckpt.bin"); u64 seed = a.num("seed", 1); double per = a.num("per", 20000); e.reachfloor = a.num("floor", 0.05); e.gamma = a.num("gamma", 2); e.avgevery = a.num("avgevery", 2);
    auto T0 = std::chrono::steady_clock::now(); auto secs = [&] { return std::chrono::duration<double>(std::chrono::steady_clock::now() - T0).count(); };
    if (cmd == "solve") {
        if (!e.load(ck) && a.m.count("from")) { if (!e.load(a.str("from", ""))) return 1; float w = a.num("warm", 15); float k = w / std::max(1, e.epoch); if (k < 1) { for (size_t i = 0; i < e.pR.n; i++) { e.pR.p[i] *= k; e.pS.p[i] *= k; } for (size_t i = 0; i < e.R.n; i++) if (e.R.p[i] != 0) e.R.p[i] *= k; for (size_t i = 0; i < e.S.n; i++) if (e.S.p[i] != 0) e.S.p[i] *= k; e.epoch = w; } }
        double budget = a.num("minutes", 60) * 60, lastsave = 0; int until = a.num("epochs", 1e9);
        while (secs() < budget && e.epoch < until) {
            double t0 = secs(); e.eps = std::max(a.num("eps", 0.01), a.num("eps0", 0.10) * (1 - e.epoch / a.num("epsepochs", 40))); e.run(per, threads, deal, seed); double t1 = secs(); e.discount(threads);
            printf("epoch %d  %.0f iters  %.0fs (%.0f/s) ", e.epoch, e.iters, secs(), per / (t1 - t0)); show(e); printf("\n");
            if (secs() - lastsave > 60 * a.num("saveevery", 10)) { e.save(ck); lastsave = secs(); }
        }
        e.save(ck); return 0;
    }
    if (cmd == "merge") {   // add up the averages (weighted by reach) and regrets of several runs of one game
        std::stringstream ss(a.str("from", "")); std::string x; std::vector<double> r(e.pR.n, 0), s(e.pS.n, 0); std::vector<float> R(e.R.n, 0), T(e.S.n, 0); double it = 0; int ep = 0;
        while (std::getline(ss, x, ',')) { if (!e.load(x)) return 1; for (size_t i = 0; i < r.size(); i++) { r[i] += e.pR.p[i]; s[i] += e.pS.p[i]; } for (size_t i = 0; i < R.size(); i++) { R[i] += e.R.p[i]; T[i] += e.S.p[i]; } it += e.iters; ep += e.epoch; }
        for (size_t i = 0; i < r.size(); i++) { e.pR.p[i] = r[i]; e.pS.p[i] = s[i]; } for (size_t i = 0; i < R.size(); i++) { e.R.p[i] = R[i]; e.S.p[i] = T[i]; } e.iters = it; e.epoch = ep; e.save(ck); return 0;
    }
    if (!e.load(ck)) return 1;
    e.fillgaps();
    int trained = e.epoch; double iters0 = e.iters;
    // preflop nodes to report: reached often enough to have been trained
    std::vector<double> reach(e.t.node.size(), 0); double minreach = a.num("minreach", 1e-5); std::vector<u32> keep; std::map<u32, std::vector<float>> own;
    { typedef std::vector<std::vector<float>> R; std::function<void(u32, R)> rec = [&](u32 id, R r) { const Node& d = e.t.node[id]; if (d.type != ACT || d.street) return; double p = 1; for (int i = 0; i < n; i++) { double s = 0; for (int h = 0; h < 169; h++) s += r[i][h] * CB.members[h].size(); p *= s / 1326; } reach[id] = p; if (p < minreach) return; keep.push_back(id); own[id] = r[d.player];
        for (int k = 0; k < d.na; k++) { R q = r; std::vector<float> f; freq(e, id, k, &f); for (int h = 0; h < 169; h++) q[d.player][h] *= f[h]; rec(e.t.kids[d.kid + k], q); } }; rec(e.t.root, R(n, std::vector<float>(169, 1))); }
    e.preslot.assign(e.t.node.size(), -1); for (size_t i = 0; i < keep.size(); i++) e.preslot[keep[i]] = i;
    size_t ns = keep.size(); double count = a.num("deals", 300000); auto clear = [&] { e.evS.assign(ns * 4 * HP, 0); e.evQ.assign(ns * 7 * HP, 0); e.evN.assign(ns * HP, 0); };
    fprintf(stderr, "%zu preflop nodes reached with probability >= %g\n", ns, minreach);
    clear(); e.record = true; e.mode = a.num("current", 0) ? Engine::EVALCUR : Engine::EVAL; auto st = e.run(count, threads, deal, seed + 500); auto evS = e.evS, evQ = e.evQ, evN = e.evN;
    printf("value of the average strategy, bb per hand:"); double tot = 0; for (int p = 0; p < n; p++) { double m = st.sum[p] / st.n[p]; tot += m; printf(" %s %+.3f(%.3f)", b.c.seat[p].c_str(), m, sqrt((st.sq[p] / st.n[p] - m * m) / st.n[p])); } printf("  sum %+.3f\n", tot);
    auto evalue = [&](const std::vector<double>& S, const std::vector<double>& N, int i, int k, int h) { double w = N[(size_t)i * HP + h]; return w > 0 ? S[((size_t)i * 4 + k) * HP + h] / w : 0.0; };
    std::vector<double> gain(ns, -1), evS2, evQ2, evN2;
    if (cmd == "br" || a.num("br", 0)) {
        // Teach every player, separately, to beat everybody else's fixed average
        // strategy, then measure what it wins. A lower bound on the true gain
        // in this abstract game, and it can only be a lower bound.
        // Starts from the regrets the solve ended with, which already are regrets
        // against the others' average; `brwarm` fades them to that many epochs.
        { int w = std::min<int>(a.num("brwarm", 1e9), e.epoch); float k = w / (float)std::max(1, e.epoch); if (k < 1) { for (size_t i = 0; i < e.pR.n; i++) e.pR.p[i] *= k; for (size_t i = 0; i < e.R.n; i++) if (e.R.p[i] != 0) e.R.p[i] *= k; } e.epoch = w; }
        e.record = false; double brper = a.num("brper", per); int brep = a.num("brepochs", 40);
        // Print the gain as the learner goes: if it is still climbing at the end,
        // the true gain is further above it.
        std::vector<int> stage = {0, brep / 4, brep / 2, brep}; int at = 0; if (!brep) stage = {0};
        for (size_t q = 0; q < stage.size(); q++) {
            e.record = false; e.mode = Engine::BR; for (; at < stage[q]; at++) { e.run(brper, threads, deal, seed + 1000); e.discount(threads); }
            e.mode = Engine::EVALBR; clear(); e.record = q + 1 == stage.size(); auto s2 = e.run(e.record ? count : std::min(count, 600000.0), threads, deal, seed + 500);
            printf("gains at least, bb per hand, after %.2fM learning deals:", at * brper / 1e6); double g = 0; for (int p = 0; p < n; p++) { double x = s2.sum[p] / s2.n[p] - st.sum[p] / st.n[p], v1 = s2.sq[p] / s2.n[p] - pow(s2.sum[p] / s2.n[p], 2); g += x; printf(" %s %.3f(%.3f)", b.c.seat[p].c_str(), x, sqrt(2 * v1 / s2.n[p])); } printf("  mean %.4f\n", g / n);
        }
        evN2 = e.evN; evS2 = e.evS; evQ2 = e.evQ;
        for (size_t i = 0; i < ns; i++) { const Node& d = e.t.node[keep[i]]; double s = 0, w = 0; std::vector<std::vector<float>> f(d.na); for (int k = 0; k < d.na; k++) freq(e, keep[i], k, &f[k]);
            for (int h = 0; h < 169; h++) { double o = own[keep[i]][h] * CB.members[h].size(), v = 0, r = 0; const double* reg = e.pR.p + d.off; int m = 0; for (int k = 0; k < d.na; k++) { v += f[k][h] * evalue(evS, evN, i, k, h); if (reg[(size_t)k * d.nb + h] > reg[(size_t)m * d.nb + h]) m = k; } r = evalue(e.evS, e.evN, i, m, h); s += o * (r - v); w += o; } gain[i] = w > 0 ? s / w : 0; }
    }
    // Report an action's value with the player going on to play well after it.
    // Under his own average strategy, what follows an action he never takes is
    // whatever he tried in the first minute.
    if (!evS2.empty()) { evS = evS2; evQ = evQ2; evN = evN2; }
    std::string out = a.str("out", ""); if (out.empty()) return 0;
    FILE* f = fopen(out.c_str(), "w"); fprintf(f, "{\"epoch\":%d,\"iterations\":%.0f,\"stack\":%g,\"values\":[", trained, iters0, b.c.stack); for (int p = 0; p < n; p++) fprintf(f, "%s%.4f", p ? "," : "", st.sum[p] / st.n[p]); fprintf(f, "],\"nodes\":[\n");
    for (size_t i = 0; i < ns; i++) { const Node& d = e.t.node[keep[i]]; fprintf(f, "%s{\"path\":\"%s\",\"seat\":\"%s\",\"reach\":%.3g,\"gain\":%.4f,\"to\":[", i ? ",\n" : "", e.t.path[keep[i]].c_str(), b.c.seat[d.player].c_str(), reach[keep[i]], gain[i]); for (int k = 0; k < d.na; k++) fprintf(f, "%s%g", k ? "," : "", e.t.to[d.kid + k]);
        fprintf(f, "],\"own\":["); for (int h = 0; h < 169; h++) fprintf(f, "%s%.3g", h ? "," : "", own[keep[i]][h]);
        fprintf(f, "],\"freq\":["); for (int k = 0; k < d.na; k++) { std::vector<float> v; freq(e, keep[i], k, &v); fprintf(f, "%s[", k ? "," : ""); for (int h = 0; h < 169; h++) fprintf(f, "%s%.3g", h ? "," : "", v[h] < 0.0005 ? 0 : v[h]); fprintf(f, "]"); }
        fprintf(f, "],\"ev\":["); for (int k = 0; k < d.na; k++) { fprintf(f, "%s[", k ? "," : ""); for (int h = 0; h < 169; h++) fprintf(f, "%s%.3f", h ? "," : "", evalue(evS, evN, i, k, h)); fprintf(f, "]"); }
        fprintf(f, "],\"se\":["); for (int k = 0; k < d.na; k++) { fprintf(f, "%s[", k ? "," : ""); for (int h = 0; h < 169; h++) { double w = evN[i * HP + h], m = evalue(evS, evN, i, k, h), v = w > 0 ? evQ[(i * 7 + k) * HP + h] / w - m * m : 0; fprintf(f, "%s%.3g", h ? "," : "", w > 0 ? sqrt(std::max(0.0, v) / w * CB.members[h].size()) : 0.0); } fprintf(f, "]"); }
        // the gap between the two best actions, and its error
        fprintf(f, "],\"gap\":["); std::string ge; for (int h = 0; h < 169; h++) { double w = evN[i * HP + h]; int m = 0, z = -1; for (int k = 1; k < d.na; k++) if (evalue(evS, evN, i, k, h) > evalue(evS, evN, i, m, h)) m = k; for (int k = 0; k < d.na; k++) if (k != m && (z < 0 || evalue(evS, evN, i, k, h) > evalue(evS, evN, i, z, h))) z = k;
            double g = evalue(evS, evN, i, m, h) - evalue(evS, evN, i, z, h); int lo = std::min(m, z), hi = std::max(m, z), slot = 4; for (int x = 0; x < d.na; x++) for (int y = x + 1; y < d.na; y++, slot++) if (x == lo && y == hi) { double v = w > 0 ? evQ[(i * 7 + slot) * HP + h] / w - g * g : 0; char bf[48]; snprintf(bf, 48, "%s%.3g", h ? "," : "", w > 0 ? sqrt(std::max(0.0, v) / w * CB.members[h].size()) : 99.0); ge += bf; }
            fprintf(f, "%s%.4f", h ? "," : "", g); }
        fprintf(f, "],\"gapse\":[%s", ge.c_str());
        fprintf(f, "]}"); }
    fprintf(f, "\n]}\n"); fclose(f); return 0;
}
