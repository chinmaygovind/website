// gtoprice: what the trainer asks for, one request on stdin, one line of JSON on stdout.
//
//   gtoprice table   price every decision the hero made in one hand against the bots
//   gtoprice solve   solve a heads-up spot and read off a line of it
//   gtoprice probe   a bot's own probabilities, and  gtoprice deal  whole hands dealt here:
//                    both are for gto/tests/test_price.py to hold up against the Python
//
// The requests are written by gto/native.py and gto/spots.py, which say what goes in them.
#include <iostream>
#include <sstream>
#include <array>
#include <malloc.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <unistd.h>
#include "solver.h"
#include "price.h"
using price::Game; using price::Move; using price::Vec;
typedef std::istringstream In;

static void readTable(std::istream& f, Game& g, vector<std::array<int, 3>>& acts, std::map<string, double>& opt) {
  string line; int stacks[6] = {0}, n = 0, btn = 0, sb = 0, bb = 0;
  auto kind = [](const string& s) { for (int i = 0; i < 5; i++) if (s == KIND[i]) return i; fail("bad action " + s); };
  while (std::getline(f, line)) {
    In in(line); string k, s; if (!(in >> k)) continue;
    if (k == "table") in >> n >> btn >> sb >> bb >> g.hero;
    else if (k == "seat") { int i; in >> i; in >> stacks[i] >> g.pos[i] >> g.lose[i]; }
    else if (k == "win") in >> g.win;
    else if (k == "hole") { in >> s; auto v = parseCards(s); g.hc[0] = v[0]; g.hc[1] = v[1]; }
    else if (k == "board") { if (in >> s) g.board = parseCards(s); }
    else if (k == "bot" || k == "typ") { int i; in >> i; Bot& b = (k == "bot" ? g.bot : g.typ)[i]; b.on = true; b.pos = g.pos[i]; in >> b.aggr >> b.bluff >> b.sticky >> b.f2c >> b.cbet >> b.cbetMem >> b.limp >> b.three >> b.tilt >> b.enter; }
    else if (k == "pref" || k == "typref") { int i; in >> i >> s; Pref p; in >> p.width; int c; while (in >> c) p.order.push_back({0, c}); if (p.order.size() != 169) fail("a preflop order has 169 hands"); (k == "pref" ? g.bot : g.typ)[i].pref[s] = p; }
    else if (k == "act") { int i, to; in >> i >> s >> to; acts.push_back({i, kind(s), to}); }
    else if (k == "set") { double x; in >> s >> x; opt[s] = x; }
    else fail("unknown line: " + line);
    if (in.fail() && !in.eof()) fail("bad line: " + line);
  }
  if (n < 2 || n > 6) fail("two to six seats"); g.start.deal(n, btn, sb, bb, stacks); for (int i = 0; i < n; i++) if (g.bot[i].on && !g.typ[i].on) fail("no ordinary player for seat " + std::to_string(i));
}
static string holding(int i) { return cardStr(PT.a[i]) + cardStr(PT.b[i]); }
static void rangeText(const Vec& w) { float m = 0; for (float x : w) m = std::max(m, x); bool first = true; putchar('"'); for (int i = 0; i < 1326; i++) if (w[i] > m * 1e-4f) { printf("%s%s:%.4g", first ? "" : ",", holding(i).c_str(), w[i] / m); first = false; } putchar('"'); }

static int cmdTable() {
  Game g; vector<std::array<int, 3>> acts; std::map<string, double> opt{{"boards", 1500}, {"each", 8}, {"time", .5}, {"walk", .7}, {"turns", 47}, {"rivers", 10}, {"best", 1}, {"seed", 1}}; readTable(std::cin, g, acts, opt); g.rng.seed((unsigned long long)opt["seed"]);
  Table t = g.start; vector<Vec> r(6), think; int full[5] = {-1, -1, -1, -1, -1}; for (int i = 0; i < 5; i++) full[i] = i < (int)g.board.size() ? g.board[i] : -1;
  uint16_t all[1326]; for (int i = 0; i < 1326; i++) all[i] = i;
  for (int i = 0; i < t.n; i++) if (g.bot[i].on) { r[i].assign(1326, 1); for (int j = 0; j < 1326; j++) for (int c : g.hc) if (PT.a[j] == c || PT.b[j] == c) r[i][j] = 0; }
  think = r; printf("{\"decisions\":["); bool first = true; int street = 0; string starts; double t0 = price::clock_();
  auto enter = [&] {  // the hand has reached a new street
    for (int i = 0; i < t.n; i++) if (g.bot[i].on) for (int j = 0; j < 1326; j++) for (int q = 0; q < t.street + 2; q++) if (PT.a[j] == full[q] || PT.b[j] == full[q]) r[i][j] = think[i][j] = 0; street = t.street; };
  vector<std::pair<int, vector<Vec>>> at;
  for (size_t k = 0; k < acts.size(); k++) {
    auto [i, kind, to] = acts[k]; if (t.done || t.act != i) fail("the actions do not follow the rules at number " + std::to_string(k)); int known = t.street ? t.street + 2 : 0; if (known > (int)g.board.size()) fail("the board is short");
    if (i == g.hero) {
      int foe = -1, foes = 0; for (int q = 0; q < t.n; q++) if (q != i && !t.fold[q]) foe = q, foes++;
      vector<Move> v = g.menu(t, kind, to, true); for (auto& m : v) m.yours = m.kind == kind && (kind < BET_ || m.to == to);
      if (kind >= BET_) for (auto& m : v) if (m.kind >= BET_ && m.to == to) m.yours = true;
      double eqAll = -1, a = price::clock_(); int trials = 0; bool one = foes == 1 && t.street && opt["best"]; vector<double> gap; int b[6] = {-1, -1, -1, -1, -1, -1}; for (int q = 0; q < known; q++) b[q] = full[q];
      if (one) { g.best(t, b, r[foe], foe, v, (int)opt["turns"], (int)opt["rivers"], opt["walk"]), trials = g.runouts; for (auto& m : v) gap.push_back(m.se); }
      else { g.start0 = t.stack[i]; trials = g.play(t, b, known, r.data(), think.data(), v, (int)opt["boards"], (int)opt["each"], opt["time"], eqAll); gap = g.gapse; }
      printf("%s{\"act\":%zu,\"street\":%d,\"method\":\"%s\",\"trials\":%d,\"ms\":%.1f,\"moves\":[", first ? "" : ",", k, t.street, one ? "best" : "play", trials, (price::clock_() - a) * 1e3); first = false;
      for (size_t m = 0; m < v.size(); m++) printf("%s[\"%s\",%d,%s,%.3f,%.3f,%.3f]", m ? "," : "", KIND[v[m].kind], v[m].to, v[m].yours ? "true" : "false", v[m].ev, v[m].se, gap[m]);
      printf("],\"pot\":%d,\"owed\":%d,\"foes\":[", t.pot(), t.owed(i)); bool f2 = true;
      for (int q = 0; q < t.n; q++) if (g.bot[q].on && !t.fold[q]) {
        // How the hero stands against what this one can have: ahead, able to get there, dead.
        const Vec& e = g.eq(full, known, known ? 1100 : 160); double n = 0, s = 0, bk[3][2] = {{0}}, any = 0; int c[7]; for (int z = 0; z < known; z++) c[z] = full[z]; c[known] = g.hc[0]; c[known + 1] = g.hc[1]; int hs = known ? EV7(c, known + 2) : 0; float mx = 0; for (float x : r[q]) mx = std::max(mx, x);
        for (int j = 0; j < 1326; j++) { double w = mx > 0 ? r[q][j] / mx : 0; bool dead = false; for (int z = 0; z < known; z++) dead |= PT.a[j] == full[z] || PT.b[j] == full[z]; for (int z : g.hc) dead |= PT.a[j] == z || PT.b[j] == z; if (!dead) any++; if (w <= 0) continue; n += w; s += w * e[j]; int k3; if (!known) k3 = e[j] >= .6 ? 0 : e[j] >= .4 ? 1 : 2; else { c[known] = PT.a[j]; c[known + 1] = PT.b[j]; int o = EV7(c, known + 2); k3 = hs > o ? 0 : e[j] >= .12 ? 1 : 2; } bk[k3][0] += w; bk[k3][1] += w * e[j]; }
        printf("%s{\"seat\":%d,\"combos\":%.1f,\"of\":%.0f,\"equity\":%.4f,\"groups\":[[%.1f,%.4f],[%.1f,%.4f],[%.1f,%.4f]]}", f2 ? "" : ",", q, n, any, n > 0 ? s / n : -1, bk[0][0], bk[0][0] ? bk[0][1] / bk[0][0] : 0, bk[1][0], bk[1][0] ? bk[1][1] / bk[1][0] : 0, bk[2][0], bk[2][0] ? bk[2][1] / bk[2][0] : 0); f2 = false;
      }
      printf("],\"equity\":%.4f}", eqAll);
    } else if (g.bot[i].on) {
      static float p[4][1326]; g.probs(t, i, full, all, 1326, p[0], p[1], p[2], p[3]);
      Vec was = r[i]; double s = 0; for (int j = 0; j < 1326; j++) s += r[i][j] *= kind <= CHECK_ ? p[0][j] : kind == CALL_ ? p[1][j] : p[2][j] + p[3][j]; if (s < 1e-9) r[i] = was; g.probs(g.typ[i], t, i, full, all, 1326, p[0], p[1], p[2], p[3]); was = think[i]; s = 0; for (int j = 0; j < 1326; j++) s += think[i][j] *= kind <= CHECK_ ? p[0][j] : kind == CALL_ ? p[1][j] : p[2][j] + p[3][j]; if (s < 1e-6) think[i] = was;  // it did something its own function never does; keep what was known
    }
    t.apply(kind, to); if (!t.done && t.street != street) { enter(); at.push_back({t.street, r}); for (int q = 0; q < t.n; q++) if (t.fold[q] || !g.bot[q].on) at.back().second[q].clear(); }
  }
  printf("],\"streets\":["); for (size_t k = 0; k < at.size(); k++) { printf("%s{\"street\":%d,\"ranges\":{", k ? "," : "", at[k].first); bool f = true; for (int q = 0; q < 6; q++) if (!at[k].second[q].empty()) { printf("%s\"%d\":", f ? "" : ",", q); rangeText(at[k].second[q]); f = false; } printf("}}"); }
  printf("],\"ms\":%.1f}\n", (price::clock_() - t0) * 1e3); return 0;
}

// ---- the solve ---------------------------------------------------------------
// What each action is worth to every hand of p at a decision on the first street, and the other player's reach there.
// Worth, that is, if p plays on from it as well as can be done against the other's solved strategy. Valued with p's own
// average play instead, an option a hand never takes is priced by whatever it happened to be trying after it when it gave
// it up, and comes out worth less than checking and folding.
static void valuesAt(Solver& s, int p, int node, vector<float>& v, vector<float>& reach) {
  const Solver::Board& b = s.B[0][0]; int o = 1 - p, no = b.pm[o], np = b.pm[p]; vf* t = (vf*)s.scratch[0]->at(); vf* y = t + no + 1; float* X = (float*)(y + np + 1);
  for (const Solver::Prog& g : s.P[0][p]) {
    float* V = X + (size_t)g.slots * no; char* rest = (char*)(V + (size_t)g.vals * np); memset(X, 0, rest - (char*)X); for (int j = 0; j < b.m[o]; j++) X[j] = s.H[o][b.ord[o][j]].w;
    for (const auto& q : g.ops) if (s.T.n[q.node].pl == o) s.down<AVG>(b, 0, q, no, X);
    for (size_t i = 0; i < g.fold.size(); i += W) Solver::folds(b, p, &g.fold[i], (int)std::min<size_t>(W, g.fold.size() - i), X, V, t, y);
    for (size_t i = 0; i < g.show.size(); i += W) Solver::shows(b, p, &g.show[i], (int)std::min<size_t>(W, g.show.size() - i), X, V, t, y, s.S.plain());
    if (!g.close.empty()) s.deal<BEST>(0, 0, p, g, X, V, rest, 0);
    for (size_t i = g.ops.size(); i-- > 0;) { auto& q = g.ops[i]; if (s.T.n[q.node].pl != p) continue; if (q.node == node) { v.assign(V + (size_t)q.first * np, V + (size_t)(q.first + s.T.n[node].ch.size()) * np); reach.assign(X + (size_t)q.slot * no, X + (size_t)(q.slot + 1) * no); return; } s.up<BEST>(b, 0, q, np, V); }
  }
  fail("internal: no such decision");
}
static void strategyAt(Solver& s, int node, vector<vector<float>>& q) {
  const auto& N = s.T.n[node]; const Solver::Board& b = s.B[0][0]; int p = N.pl, na = (int)N.ch.size(), n = b.pm[p]; q.assign(na, vector<float>(n)); vector<vf> x(na); const uint16_t* Q = b.Q + s.offset(0, b, p, s.at[node]);
  for (int j = 0; j < n; j += W) { Solver::match(Q, na, j, x.data()); for (int a = 0; a < na; a++) for (int k = 0; k < W; k++) q[a][j + k] = x[a][k]; }
}
// The memory limit is on the whole process and is kept twice over. A spot is taken only if everything it will touch fits,
// counted before it is allocated; and then the kernel is told the same number, so that if the count is ever wrong the
// allocation fails here, and the next smaller menu is tried, rather than the box running out.
static double statm(int field) { long v[2] = {0, 0}; if (FILE* f = fopen("/proc/self/statm", "r")) { if (fscanf(f, "%ld %ld", v, v + 1) != 2) v[0] = v[1] = 0; fclose(f); } return (double)v[field] * (double)sysconf(_SC_PAGESIZE) / 1e6; }
static void ceiling(double mb) { rlimit r; if (getrlimit(RLIMIT_AS, &r)) return; rlim_t want = (rlim_t)(mb * 1e6); r.rlim_cur = r.rlim_max == RLIM_INFINITY ? want : std::min(want, r.rlim_max); setrlimit(RLIMIT_AS, &r); }
struct Footprint { double touch = 0, idle = 0; };  // what the solver's own blocks will use, and address space it reserves around them and never touches
static Footprint footprint(const Solver& z, int threads) {
  Footprint f; auto block = [&](double bytes) { double whole = ceil((bytes + 64) / (2 << 20)) * (2 << 20) + (2 << 20); f.touch += bytes / 1e6; f.idle += (whole - bytes) / 1e6; };
  block(z.blockEntries(0, z.B[0][0]) * 4. + 128); if (z.D) for (auto& b : z.B[1]) { double e = (double)z.blockEntries(1, b); for (int k = 0; k < b.nkid; k++) e += (double)z.blockEntries(2, z.B[2][b.kid0 + k]); block(e * 4 + 128); }
  for (int i = 0; i < threads; i++) block((double)z.scratchBytes); f.idle += 80. * (threads - 1); return f;  // a thread's stack and heap are reserved whole
}
static int cmdSolve() {
  prctl(PR_SET_THP_DISABLE, 1, 0, 0, 0);  // whole huge pages for each of fifty boards came to 100MB that held nothing
  string text, line; vector<string> spots; double target = .5, limit = 6, mb = 150, rate = 22, last = 45; int threads = 1, hero = 0, hc[2] = {-1, -1}; vector<std::pair<string, int>> steps; bool head = true;
  while (std::getline(std::cin, line)) {  // several spots, richest first, each ended by a line of ---; then the question
    if (line == "---") { spots.push_back(text); text.clear(); continue; } In in(line); string k; if (!(in >> k)) continue;
    if (k == "ask") { head = false; continue; } if (head) { text += line + "\n"; continue; }
    if (k == "hero") { string c; in >> hero >> c; auto v = parseCards(c); hc[0] = std::max(v[0], v[1]); hc[1] = std::min(v[0], v[1]); }
    else if (k == "do") { string a; int to = 0; in >> a >> to; steps.push_back({a, to}); } else if (k == "target") in >> target; else if (k == "time") in >> limit; else if (k == "mb") in >> mb; else if (k == "rate") in >> rate; else if (k == "threads") in >> threads; else fail("unknown question: " + line);
  }
  double t0 = now(); std::unique_ptr<Solver> S; int pick = -1; double small = 1e18; bool slow = false;
  double room = mb + 80. * (threads - 1); ceiling(mb);  // measuring a tree is under the limit too: one that cannot even be laid out does not fit
  for (size_t i = 0; i < spots.size() && pick < 0; i++) try {
    double all; Footprint f; { malloc_trim(0); Solver z(spots[i], 1, false); double m = z.bytes() / 1e6; f = footprint(z, threads); all = statm(1) + f.touch + 4; small = std::min(small, all); if (all > mb) continue; if (m > (i + 1 < spots.size() ? rate : last) * limit * threads) { slow = true; continue; } }
    malloc_trim(0); ceiling(mb + f.idle); S.reset(new Solver(spots[i], threads)); S->step(); pick = (int)i;
  } catch (std::bad_alloc&) { S.reset(); ceiling(room); } catch (std::runtime_error& e) { if (string(e.what()) != "out of memory") throw; S.reset(); ceiling(room); }
  if (pick < 0) { printf("{\"too_big\":true,\"slow\":%s,\"mb\":%.0f,\"cap\":%.0f}\n", slow && small <= mb ? "true" : "false", small, mb); return 0; }
  Solver& s = *S; double ex = 1e9; int next = 10; double t1 = now(); auto work = [&] { timespec c; clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &c); return (c.tv_sec + c.tv_nsec * 1e-9) / threads; };  // seconds of work, with a stop on the wall so a busy box still answers
  while (true) { s.step(); bool end = work() > limit || now() - t1 > 4 * limit; if (s.iter < next && !end) continue; ex = s.exploit(); if (ex <= target || end) break; next = (int)(s.iter * 1.5) + 1; }
  printf("{\"tree\":%d,\"exploit_pct\":%.3f,\"iters\":%d,\"mb\":%.0f,\"steps\":[", pick, ex, s.iter, statm(1));
  const Solver::Board& b = s.B[0][0]; vector<float> r[2]; for (int p = 0; p < 2; p++) { r[p].assign(b.pm[p], 0); for (int j = 0; j < b.m[p]; j++) r[p][j] = s.H[p][b.ord[p][j]].w; }
  int node = 0; bool ended = false;
  for (size_t k = 0; k < steps.size() && !ended; k++) {
    const auto& N = s.T.n[node]; if (N.kind != ACT) fail("the line goes on after the street has ended"); int p = N.pl, na = (int)N.ch.size(), pick2 = -1; bool up = steps[k].first == "bet" || steps[k].first == "raise"; double off = 1e18;
    for (int a = 0; a < na; a++) { bool u = N.name[a] != "fold" && N.name[a] != "check" && N.name[a] != "call"; if (up != u) continue; double d = up ? std::abs(N.to[a] - steps[k].second) : N.name[a] == steps[k].first ? 0 : 1e18; if (d < off) off = d, pick2 = a; }
    if (pick2 < 0) { if (up) for (int a = 0; a < na; a++) if (N.name[a] == "call" || N.name[a] == "check") pick2 = a, off = std::max(0, steps[k].second - N.to[a]);  // all in for no more than the bet is a call
      if (pick2 < 0) fail("no such action in the tree: " + steps[k].first); }
    vector<vector<float>> q; strategyAt(s, node, q); vector<double> f(na); double tot = 0; for (int j = 0; j < b.m[p]; j++) { tot += r[p][j]; for (int a = 0; a < na; a++) f[a] += r[p][j] * q[a][j]; }
    printf("%s{\"player\":%d,\"took\":%d,\"off\":%.0f,\"actions\":[", k ? "," : "", p, pick2, off > 1e17 ? -1 : off); for (int a = 0; a < na; a++) printf("%s[\"%s\",%d,%.4f]", a ? "," : "", N.name[a].c_str(), N.to[a], tot > 0 ? f[a] / tot : 0); printf("]");
    if (p == hero) {
      int j = 0; while (j < b.m[p] && !(b.a[p][j] == hc[0] && b.b[p][j] == hc[1])) j++; if (j == b.m[p]) fail("the hero's hand is not in his range");
      vector<float> v, w; valuesAt(s, p, node, v, w); int np = b.pm[p], o = 1 - p; double den = 0; for (int i = 0; i < b.m[o]; i++) { int x = b.a[o][i], y = b.b[o][i]; if (x != hc[0] && x != hc[1] && y != hc[0] && y != hc[1]) den += w[i]; }
      double zero = -(s.S.pot / 2.0 + N.c[p]) + s.S.lose[p]; printf(",\"hand\":["); for (int a = 0; a < na; a++) printf("%s[%.4f,%.3f]", a ? "," : "", q[a][j], den > 0 ? v[(size_t)a * np + j] / den - zero : 0.); printf("]");
    }
    printf("}"); for (int j = 0; j < b.m[p]; j++) r[p][j] *= q[pick2][j]; node = N.ch[pick2]; ended = s.T.n[node].kind != ACT;
  }
  printf("],\"seconds\":%.2f", now() - t0);
  if (s.T.n[node].kind == CHANCE && !s.T.n[node].runout) { printf(",\"ranges\":["); for (int p = 0; p < 2; p++) { Vec w(1326); for (int j = 0; j < b.m[p]; j++) w[pid(b.a[p][j], b.b[p][j])] = r[p][j]; if (p) printf(","); rangeText(w); } printf("]"); }
  printf("}\n"); return 0;
}

// ---- for the tests -----------------------------------------------------------
static int cmdProbe() {  // the four rows for one bot, one spot, and the holdings asked about
  Game g; vector<std::array<int, 3>> acts; std::map<string, double> opt; string line, head; vector<string> ask; while (std::getline(std::cin, line)) { if (line.compare(0, 4, "ask ")) head += line + "\n"; else ask.push_back(line.substr(4)); } In h(head); readTable(h, g, acts, opt);
  for (auto& a : ask) {
    In in(a); string w; in >> w; float p[4];
    if (w == "post") { int i, call, pot, opps, street, pos, ag; string bd, hd; in >> i >> call >> pot >> opps >> street >> pos >> ag >> bd >> hd; auto b = parseCards(bd), c = parseCards(hd); uint16_t id = (uint16_t)pid(c[0], c[1]); const Read& R = g.read(b.data(), (int)b.size()); respond(g.bot[i], R, {call, pot, opps, street, pos != 0, ag != 0}, &id, 1, p, p + 1, p + 2, p + 3); printf("%.6f %.6f %.6f %.6f %.6f %d %.3f\n", p[0], p[1], p[2], p[3], R.strength(id), R.outs[id], R.wet); }
    else { int i, lim, ent; string node, hd; in >> i >> node >> lim >> ent >> hd; auto c = parseCards(hd); auto& P = g.bot[i].pre(node, lim, ent); int k = PT.cls[pid(c[0], c[1])]; printf("%.6f %.6f\n", P.in[k], P.up[k]); }
  }
  return 0;
}
static int cmdDeal() {  // whole hands from the deal, hero included, for the real engine to replay
  Game g; vector<std::array<int, 3>> acts; std::map<string, double> opt{{"seed", 1}, {"hands", 100}}; readTable(std::cin, g, acts, opt); g.rng.seed((unsigned long long)opt["seed"]); std::uniform_real_distribution<double> U(0, 1);
  for (int h = 0; h < opt["hands"]; h++) {
    vector<int> d(52); for (int i = 0; i < 52; i++) d[i] = i; std::shuffle(d.begin(), d.end(), g.rng); Game::Deal x; int at = 0; g.eqs.clear(); g.reads.clear(); g.hc[0] = d[at++]; g.hc[1] = d[at++]; for (int i = 0; i < 6; i++) { int a = d[at++], b = d[at++]; x.hole[i] = pid(a, b); } for (int i = 0; i < 5; i++) x.bd[i] = d[at++];
    for (auto& y : x.u) for (auto& z : y) for (float& f : z) f = (float)U(g.rng); Game::Nd root; root.t = g.start; for (int i = 0; i < g.start.n; i++) { g.ids[i].clear(); if (i != g.hero) for (int j = 0; j < 1326; j++) { bool z = false; for (int c : g.hc) z |= PT.a[j] == c || PT.b[j] == c; if (!z) g.ids[i].push_back(j), root.r[i].push_back(1), root.g[i].push_back(1); } }
    g.start0 = g.start.stack[g.hero]; Game::Log log; double v = g.run(&root, x, &log);
    printf("{\"holes\":["); for (int i = 0; i < g.start.n; i++) printf("%s\"%s\"", i ? "," : "", i == g.hero ? (cardStr(g.hc[0]) + cardStr(g.hc[1])).c_str() : holding(x.hole[i]).c_str()); printf("],\"board\":\""); for (int c : x.bd) printf("%s", cardStr(c).c_str()); printf("\",\"acts\":["); for (size_t i = 0; i < log.a.size(); i++) printf("%s[%d,\"%s\",%d]", i ? "," : "", log.a[i][0], KIND[log.a[i][1]], log.a[i][2]); printf("],\"won\":%.2f}\n", v);
  }
  return 0;
}
int main(int c, char** v) try {
  string k = c > 1 ? v[1] : ""; if (k == "table") { ceiling(150); return cmdTable(); } if (k == "solve") return cmdSolve(); if (k == "probe") return cmdProbe(); if (k == "deal") return cmdDeal(); if (k == "version") { printf("gtoprice 1\n"); return 0; }
  fprintf(stderr, "usage: gtoprice table|solve|probe|deal|version < request\n"); return 2;
} catch (std::exception& e) { fprintf(stderr, "gtoprice: %s\n", e.what()); return 1; }
