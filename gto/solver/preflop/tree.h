// The public betting tree: preflop for n players, postflop for whoever is left.
//
// Everything the abstraction leaves out is a line in Config: one raise size per
// level, caps on how many players may see a flop, a small postflop bet menu.
#pragma once
#include "cards.h"
#include <cmath>
#include <map>
#include <functional>

const int MAXP = 6;
enum { ACT = 0, FOLDEND = 1, SHOW = 2 };

struct Node {
    uint8_t type, player, street, na;
    uint8_t in;           // who has not folded
    uint8_t slot;         // which bucket table: the street, plus 3 for the coarse one
    uint16_t nb;          // buckets (padded to 16)
    u32 kid;              // first child slot in Tree::kids
    u32 pay;              // terminals: slot in Tree::inv
    u64 off;              // cells: regrets [na][nb] start here (street 0 has its own arrays)
};

struct Menu {             // fractions of the pot after calling
    std::vector<float> bet[4], raise[4];
    int cap[4] = {0, 2, 2, 2};     // bets plus raises per street
    bool donk = false;             // may a player bet the flop into the preflop raiser?
};

struct Config {
    int n = 6; float stack = 200;
    std::vector<float> blind;            // per seat, seats in preflop order
    std::vector<int> post;               // seats in postflop order
    std::vector<std::string> seat;
    float ante = 0;                      // dead money
    float open = 2.5f, sbopen = 3.f, iso = 4.f, isoper = 1.f;
    float threeIP = 3.2f, threeOOP = 4.4f, fourIP = 2.3f, fourOOP = 2.6f, five = 2.2f, percaller = 1.f;
    float frac = 0;                      // above 0: every raise is to the bet plus this much of the pot, as the bots do
    float allinfrac = 0.40f;             // a preflop raise to this much of the stack is a jam
    int maxlimp = 2;                     // voluntary limpers before the blinds
    int capSRP = 4, cap3 = 3, cap4 = 2;  // players allowed in after a raise / 3-bet / 4-bet
    int limps = 1;                       // open-limping: 0 nobody, 1 anybody, 2 only the blinds
    bool cold3 = true;
    bool pushfold = false;               // only jam or fold (validation)
    int mode = 1;                        // 0: check it down, 1: play postflop
    int size = 1;                        // postflop menu: 0 small, 1 medium, 2 large
    float allinthr = 0.35f;              // bet becomes all-in if what is left behind is under this much of the pot
};

struct Tree {
    std::vector<Node> node; std::vector<u32> kids; std::vector<float> to;  // `to`: -1 fold, else chips in after the action
    std::vector<std::array<float, MAXP>> inv;
    std::vector<std::string> path;   // preflop decision nodes only
    std::vector<u32> prenodes;
    u64 cells = 0, precells = 0;
    int n = 0, root = 0;
    std::map<std::string, std::array<double, 3>> census;
};

struct Builder {
    Config c; Tree t; int B[4]; int B2[4] = {};      // B2: buckets in pots that matter less, if a second table is in use
    int postrank[MAXP]; Menu hu[8], mw[8];
    static int pad(int b) { return (b + 15) & ~15; }

    struct S {
        float inv[MAXP]; uint8_t in, pend; int next;      // seat order pointer
        int level = 0, limpers = 0, last = -1, nr = 0; uint8_t vol = 0; int cat = 0; int agg = -1; bool coarse = false; float lastraise = 1;
        float mx() const { float m = 0; for (int i = 0; i < MAXP; i++) m = std::max(m, inv[i]); return m; }
        float pot() const { float m = 0; for (int i = 0; i < MAXP; i++) m += inv[i]; return m; }
    };

    u32 newnode() { t.node.push_back(Node{}); return t.node.size() - 1; }
    u32 terminal(const S& s, int type, int street = 0) {   // street 0 showdowns are settled from the all-in equity table
        u32 id = newnode(); Node& d = t.node[id]; d.type = type; d.street = street; d.in = s.in; d.pay = t.inv.size();
        std::array<float, MAXP> a{}; for (int i = 0; i < c.n; i++) a[i] = s.inv[i]; t.inv.push_back(a); return id;
    }
    u32 actnode(int p, int street, const std::vector<std::pair<float, S>>& acts, const std::function<u32(const S&, float)>& go, const std::string* path) {
        u32 id = newnode(); int na = acts.size(); u32 k = t.kids.size(); t.kids.resize(k + na); t.to.resize(k + na);
        Node d{}; d.type = ACT; d.player = p; d.street = street; d.na = na; bool co = street && B2[street] && acts.back().second.coarse; d.slot = street + 3 * co; d.nb = pad(co ? B2[street] : B[street]); d.kid = k; d.in = acts.back().second.in;
        u64& ctr = street ? t.cells : t.precells; d.off = ctr; ctr += (u64)na * d.nb; t.node[id] = d;
        if (path) { t.prenodes.push_back(id); t.path.resize(t.node.size()); t.path[id] = *path; }
        for (int a = 0; a < na; a++) { u32 ch = go(acts[a].second, acts[a].first); t.kids[k + a] = ch; t.to[k + a] = acts[a].first; }
        return id;
    }

    // ---------------------------------------------------------------- postflop
    u32 post(S s, int street) {
        if (__builtin_popcount(s.in) == 1) return terminal(s, FOLDEND);
        float mx = s.mx();
        if (!s.pend) {
            if (street == 3 || mx >= c.stack - 1e-3f) return terminal(s, SHOW, street);
            s.pend = s.in; s.next = 0; s.nr = 0; s.lastraise = 1; return post(s, street + 1);
        }
        int p; while (true) { p = c.post[s.next]; if (s.pend >> p & 1) break; s.next = (s.next + 1) % c.n; }
        int alive = __builtin_popcount(s.in); const Menu& m = alive == 2 ? hu[s.cat] : mw[s.cat];
        float face = mx - s.inv[p], P = s.pot() + face, behind = c.stack - mx;
        std::vector<std::pair<float, S>> acts;
        S b = s; b.pend &= ~(1 << p); b.next = (s.next + 1) % c.n;
        if (face > 1e-4f) { S f = b; f.in &= ~(1 << p); acts.push_back({-1, f}); }
        { S f = b; f.inv[p] = mx; acts.push_back({mx, f}); }
        bool block = street == 1 && s.nr == 0 && s.agg >= 0 && !m.donk && s.agg != p && postrank[p] < postrank[s.agg] && (s.in >> s.agg & 1);
        if (s.nr < m.cap[street] && behind > 1e-3f && !block) {
            std::vector<float> sz;
            for (float f : (s.nr ? m.raise[street] : m.bet[street])) {
                float x = std::max({f * P, s.nr ? s.lastraise : 1.f, 1.f});
                if (behind - x < c.allinthr * (P + 2 * x)) x = behind;
                bool dup = false; for (float y : sz) if (fabs(y - x) < 0.02f * P) dup = true;
                if (!dup) sz.push_back(x);
            }
            for (float x : sz) { S r = b; r.inv[p] = mx + x; r.nr++; r.lastraise = x; r.pend = s.in & ~(1 << p); acts.push_back({mx + x, r}); }
        }
        return actnode(p, street, acts, [&](const S& q, float) { return post(q, street); }, nullptr);
    }

    u32 flop(S s) {
        if (__builtin_popcount(s.in) == 1) return terminal(s, FOLDEND);
        if (c.mode == 0 || s.mx() >= c.stack - 1e-3f) return terminal(s, SHOW);
        int k = __builtin_popcount(s.in);
        // which menu: 0 clean heads-up single-raised or blind-v-blind limped, 1 heads-up 3-bet, 2 heads-up 4-bet+,
        // 3 heads-up with a dead caller or limper in the pot, 4 three-way, 5 four-way
        bool dead = __builtin_popcount(s.vol & ~s.in) > 0;
        s.cat = k == 2 ? (s.level >= 3 ? 2 : dead ? 3 : s.level == 2 ? 1 : 0) : k == 3 ? 4 : 5;
        s.coarse = s.cat >= 3 || __builtin_popcount(s.vol) > 2;
        static const char* nm[] = {"HU raised/limped", "HU 3bet", "HU 4bet+", "HU with dead money", "3-way", "4-way"};
        u64 c0 = t.cells, n0 = t.node.size(); s.pend = 0; s.agg = s.level ? s.last : -1;
        u32 id = post(s, 0); auto& z = t.census[nm[s.cat]]; z[0]++; z[1] += t.node.size() - n0; z[2] += t.cells - c0; return id;
    }

    // ---------------------------------------------------------------- preflop
    static std::string num(float x) { char b[32]; snprintf(b, 32, "%g", round(x * 100) / 100); return b; }

    u32 pre(S s, std::string path) {
        if (__builtin_popcount(s.in) == 1) return terminal(s, FOLDEND);
        if (!s.pend) return flop(s);
        while (!(s.pend >> s.next & 1)) s.next = (s.next + 1) % c.n;
        int p = s.next; float mx = s.mx(), face = mx - s.inv[p]; bool blind = c.blind[p] > 0;
        std::vector<std::pair<float, S>> acts; std::vector<std::string> lab;
        S b = s; b.pend &= ~(1 << p); b.next = (p + 1) % c.n;
        int matched = 0; for (int i = 0; i < c.n; i++) if (i != p && (s.in >> i & 1) && !(s.pend >> i & 1) && s.inv[i] >= mx - 1e-4f) matched++;
        if (face > 1e-4f) { S f = b; f.in &= ~(1 << p); acts.push_back({-1, f}); lab.push_back("f"); }
        // call or check
        bool ok = true;
        if (face > 1e-4f) {
            if (c.pushfold && mx < c.stack - 1e-3f) ok = false;
            if (s.level == 0) ok = ok && (blind ? c.limps > 0 : c.limps == 1 && s.limpers < c.maxlimp);
            if (s.level == 1) ok = ok && matched < c.capSRP;
            if (s.level == 2) ok = ok && matched < c.cap3 && (c.cold3 || (s.vol >> p & 1) || blind);
            if (s.level >= 3) ok = ok && matched < c.cap4 && (s.vol >> p & 1);
            if (s.level >= 1 && matched == 0) ok = true;
        }
        if (ok) { S f = b; f.inv[p] = mx; if (face > 1e-4f) { f.vol |= 1 << p; if (s.level == 0) f.limpers++; } acts.push_back({mx, f}); lab.push_back(face > 1e-4f ? "c" : "x"); }
        // raise
        if (mx < c.stack - 1e-3f) {
            float to; int others = 0; for (int i = 0; i < c.n; i++) if (i != p && i != s.last && (s.vol >> i & 1) && s.inv[i] >= mx - 1e-4f) others++;
            bool ip = s.last < 0 || postrank[p] > postrank[s.last];
            if (s.level == 0) to = s.limpers ? c.iso + c.isoper * (s.limpers - 1) + (blind ? 1 : 0) : (blind ? c.sbopen : c.open);
            else if (s.level == 1) to = mx * (ip ? c.threeIP : c.threeOOP) + c.percaller * mx * others;
            else if (s.level == 2) to = mx * (ip ? c.fourIP : c.fourOOP) + 0.5f * mx * others;
            else to = mx * c.five;
            if (c.frac > 0) to = mx + c.frac * s.pot();
            if (c.pushfold || to >= c.allinfrac * c.stack) to = c.stack;
            S r = b; r.inv[p] = to; r.level++; r.last = p; r.vol |= 1 << p; r.pend = s.in & ~(1 << p); acts.push_back({to, r}); lab.push_back("r" + num(to));
        }
        size_t i = 0;
        return actnode(p, 0, acts, [&](const S& q, float) { std::string a = lab[i++]; return pre(q, path + (path.empty() ? "" : " ") + c.seat[p] + ":" + a); }, &path);
    }

    Tree build() {
        for (int i = 0; i < (int)c.post.size(); i++) postrank[c.post[i]] = i;
        S s{}; for (int i = 0; i < c.n; i++) s.inv[i] = c.blind[i]; s.in = s.pend = (1 << c.n) - 1; s.next = 0;
        t.n = c.n; std::string e; t.root = pre(s, e); t.path.resize(t.node.size()); return std::move(t);
    }

    static Menu menu(std::vector<float> f, std::vector<float> tu, std::vector<float> r, std::vector<float> rs, int cf, int ct, int cr, bool donk = false) {
        Menu m; m.bet[1] = f; m.bet[2] = tu; m.bet[3] = r; for (int i = 1; i < 4; i++) m.raise[i] = rs; m.cap[1] = cf; m.cap[2] = ct; m.cap[3] = cr; m.donk = donk; return m;
    }
    void menus() {
        if (c.size == 0) {
            hu[0] = menu({0.75}, {1.0}, {1.0}, {1.0}, 2, 2, 2); hu[1] = hu[2] = hu[0]; hu[3] = menu({0.75}, {1.0}, {1.0}, {1.0}, 2, 1, 1);
            for (int i = 4; i < 6; i++) { hu[i] = menu({0.75}, {1.0}, {1.0}, {1.0}, 2, 1, 1); mw[i] = menu({0.75}, {1.0}, {1.0}, {1.0}, 1, 1, 1); }
        } else if (c.size == 1) {
            hu[0] = menu({0.4, 1.0}, {0.6, 1.4}, {0.6, 1.5}, {1.0}, 2, 2, 2); hu[1] = menu({0.4, 1.0}, {0.6, 1.4}, {0.6, 1.5}, {1.0}, 2, 2, 2);
            hu[2] = menu({0.3, 0.8}, {0.6, 1.5}, {0.6, 1.5}, {1.0}, 2, 2, 2); hu[3] = menu({0.7}, {1.0}, {0.6, 1.5}, {1.0}, 2, 2, 2);
            hu[4] = menu({0.7}, {1.0}, {0.6, 1.5}, {1.0}, 2, 1, 1); mw[4] = menu({0.7}, {1.0}, {1.0}, {1.0}, 2, 1, 1);
            hu[5] = menu({0.7}, {1.0}, {1.0}, {1.0}, 1, 1, 1); mw[5] = menu({0.7}, {1.0}, {1.0}, {1.0}, 1, 1, 1);
        } else {
            hu[0] = menu({0.33, 0.75, 1.5}, {0.5, 1.0, 2.0}, {0.5, 1.0, 2.0}, {1.0}, 3, 2, 2, true); hu[1] = hu[0]; hu[2] = hu[0];
            hu[3] = menu({0.4, 1.0}, {0.6, 1.4}, {0.6, 1.5}, {1.0}, 2, 2, 2); hu[4] = hu[3]; mw[4] = menu({0.4, 1.0}, {1.0}, {1.0}, {1.0}, 2, 1, 1);
            hu[5] = menu({0.7}, {1.0}, {1.0}, {1.0}, 1, 1, 1); mw[5] = hu[5];
        }
    }
};
