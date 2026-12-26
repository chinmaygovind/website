// The spot file and the betting tree: SPEC.md sections 1 and 2.
#pragma once
#include "cards.h"
// Fractions in the spot file are kept as whole millionths, so that a size which
// lands on half a chip rounds the same way on every machine and compiler flag.
static long long micro(double x) { return llrint(x * 1e6); }
struct Sizes { vector<double> pct; bool allin = false; };
struct Spot {
  string text; vector<int> board; int pot = 0, stack = 0; string range[2];
  double rake = 0, rakeCap = 0, win[2] = {0, 0}, lose[2] = {0, 0}, addAllin = 0, forceAllin = 0; int raiseCap = 99;
  Sizes bet[3][2], raise[3][2];  // [flop, turn, river][player]
  bool plain() const { return !rake && !win[0] && !win[1] && !lose[0] && !lose[1]; }
};
static Sizes parseSizes(const string& v) {
  Sizes s; string t;
  for (char c : v + ",") {
    if (c != ',' && c != ' ' && c != '%') { t += c; continue; }
    if (t.empty()) continue;
    if (t == "a") s.allin = true;
    else { char* e; double x = strtod(t.c_str(), &e); if (*e || !(x > 0)) fail("bad size: " + t); s.pct.push_back(x); }
    t.clear();
  }
  return s;
}
static Spot parseSpot(const string& text) {
  Spot s; s.text = text; size_t i = 0;
  while (i < text.size()) {
    size_t e = text.find('\n', i); if (e == string::npos) e = text.size();
    string l = text.substr(i, e - i); i = e + 1;
    l = l.substr(0, l.find('#'));
    size_t a = l.find_first_not_of(" \t\r"); if (a == string::npos) continue;
    size_t b = l.find_first_of(" \t", a); string k = l.substr(a, b == string::npos ? b : b - a), v;
    if (b != string::npos) { size_t c = l.find_first_not_of(" \t", b); if (c != string::npos) v = l.substr(c, l.find_last_not_of(" \t\r") + 1 - c); }
    auto two = [&](double& x, double& y) { if (sscanf(v.c_str(), "%lf %lf", &x, &y) != 2) fail("need two numbers: " + k); };
    if (k == "board") s.board = parseCards(v);
    else if (k == "pot") s.pot = atoi(v.c_str());
    else if (k == "stack") s.stack = atoi(v.c_str());
    else if (k == "oop") s.range[0] = v;
    else if (k == "ip") s.range[1] = v;
    else if (k == "rake") two(s.rake, s.rakeCap);
    else if (k == "winbonus") two(s.win[0], s.win[1]);
    else if (k == "losebonus") two(s.lose[0], s.lose[1]);
    else if (k == "add_allin") s.addAllin = atof(v.c_str());
    else if (k == "force_allin") s.forceAllin = atof(v.c_str());
    else if (k == "raise_cap") s.raiseCap = atoi(v.c_str());
    else {
      size_t d1 = k.find('.'), d2 = k.rfind('.'); string st = k.substr(0, d1);
      int street = st == "flop" ? 0 : st == "turn" ? 1 : st == "river" ? 2 : -1;
      if (d1 == string::npos || d1 == d2 || street < 0) fail("unknown key: " + k);
      string pl = k.substr(d1 + 1, d2 - d1 - 1), kind = k.substr(d2 + 1);
      if ((pl != "oop" && pl != "ip") || (kind != "bet" && kind != "raise")) fail("unknown key: " + k);
      (kind == "bet" ? s.bet : s.raise)[street][pl == "ip"] = parseSizes(v);
    }
  }
  if (s.board.size() < 3 || s.board.size() > 5) fail("board needs 3 to 5 cards");
  if (s.pot < 1 || s.stack < 0) fail("pot must be at least 1 and stack at least 0");
  return s;
}
enum Kind { ACT, FOLD, SHOW, CHANCE };
// An all-in with cards to come is a chain CHANCE -> ... -> SHOW marked `runout`.
struct Node {
  Kind kind; int lvl, pl = 0, c[2] = {0, 0}; bool runout = false;
  vector<int> ch; vector<string> name; vector<int> to;
};
struct Tree {
  const Spot& S; int D; vector<Node> n;
  explicit Tree(const Spot& s) : S(s), D(5 - (int)s.board.size()) { int c[2] = {0, 0}; street(0, c); }
  int add(Kind k, int lvl, int pl, const int* c) { Node x; x.kind = k; x.lvl = lvl; x.pl = pl; x.c[0] = c[0]; x.c[1] = c[1]; n.push_back(x); return (int)n.size() - 1; }
  int street(int lvl, const int* c) {
    if (c[0] >= S.stack) {  // nobody has anything left to bet
      if (lvl == D) return add(SHOW, lvl, 0, c);
      int k = add(CHANCE, lvl, 0, c); n[k].runout = true; int z = street(lvl + 1, c); n[k].ch.push_back(z); return k;
    }
    return act(lvl, 0, c, 0, 0, true);
  }
  int close(int lvl, const int* c) {
    if (lvl == D) return add(SHOW, lvl, 0, c);
    int k = add(CHANCE, lvl, 0, c); n[k].runout = c[0] >= S.stack; int z = street(lvl + 1, c); n[k].ch.push_back(z); return k;
  }
  int act(int lvl, int p, const int* c, int inc, int nr, bool first) {
    if (n.size() > 4000000) fail("the betting tree is too big: offer fewer sizes");
    int id = add(ACT, lvl, p, c), o = 1 - p; bool facing = c[o] > c[p];
    auto push = [&](int k, const char* nm, int to) { n[id].ch.push_back(k); n[id].name.push_back(nm); n[id].to.push_back(to); };
    int d[2] = {c[o], c[o]};
    if (facing) { push(add(FOLD, lvl, p, c), "fold", c[p]); push(close(lvl, d), "call", c[o]); }
    else if (first) push(act(lvl, o, c, 0, 0, false), "check", c[p]);
    else push(close(lvl, d), "check", c[p]);
    int mx = S.stack - c[o];
    if (mx <= 0 || nr >= S.raiseCap) return id;
    long P = S.pot + 2L * c[o];
    int st = (int)S.board.size() - 3 + lvl;
    const Sizes& z = facing ? S.raise[st][p] : S.bet[st][p]; vector<int> xs;
    auto size = [&](long x) {
      x = std::max(x, (long)std::max(inc, 1));
      if ((__int128)(mx - x) * 1000000 <= (__int128)micro(S.forceAllin) * (P + 2 * x) || x > mx) x = mx;
      xs.push_back((int)x);
    };
    for (double f : z.pct) size((long)(((__int128)micro(f) * P + 50000000) / 100000000));
    if (z.allin || (__int128)mx * 1000000 <= (__int128)micro(S.addAllin) * P) xs.push_back(mx);
    std::sort(xs.begin(), xs.end()); xs.erase(std::unique(xs.begin(), xs.end()), xs.end());
    for (int x : xs) { d[p] = c[o] + x; d[o] = c[o]; int k = act(lvl, o, d, x, nr + 1, false); push(k, x == mx ? "allin" : facing ? "raise" : "bet", c[o] + x); }
    return id;
  }
};
