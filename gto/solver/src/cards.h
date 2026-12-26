// Cards, ranges and a seven-card evaluator. A card is rank*4 + suit.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <stdexcept>
#include <string>
#include <vector>
using std::string;
using std::vector;
static const char* RANKS = "23456789TJQKA";
static const char* SUITS = "cdhs";
[[noreturn]] static void fail(const string& s) { throw std::runtime_error(s); }
static int rankOf(char c) { const char* p = c ? strchr(RANKS, c) : 0; return p ? int(p - RANKS) : -1; }
static int suitOf(char c) { const char* p = c ? strchr(SUITS, c) : 0; return p ? int(p - SUITS) : -1; }
static string cardStr(int c) { return string() + RANKS[c >> 2] + SUITS[c & 3]; }
static vector<int> parseCards(const string& s) {
  vector<int> v;
  if (s.size() % 2) fail("bad cards: " + s);
  for (size_t i = 0; i < s.size(); i += 2) {
    int r = rankOf(s[i]), u = suitOf(s[i + 1]);
    if (r < 0 || u < 0) fail("bad card in: " + s);
    for (int c : v) if (c == r * 4 + u) fail("duplicate card in: " + s);
    v.push_back(r * 4 + u);
  }
  return v;
}
// w[a][b] with a > b.
struct Range { float w[52][52]; };
static void parseRange(const string& text, Range& R) {
  memset(&R, 0, sizeof R);
  string t;
  auto set = [&](int hi, int lo, char kind, float w) {
    for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) {
      int a = hi * 4 + i, b = lo * 4 + j;
      if (a == b || (hi == lo && i < j) || (kind == 's' && i != j) || (kind == 'o' && i == j)) continue;
      R.w[std::max(a, b)][std::min(a, b)] = w;
    }
  };
  auto cls = [&](const string& s, int& hi, int& lo, char& k) {
    if (s.size() < 2 || s.size() > 3) fail("bad range token: " + t);
    hi = rankOf(s[0]); lo = rankOf(s[1]); k = s.size() > 2 ? s[2] : 0;
    if (hi < 0 || lo < 0 || (k && k != 's' && k != 'o') || (hi == lo && k)) fail("bad range token: " + t);
    if (hi < lo) std::swap(hi, lo);
  };
  auto token = [&]() {
    if (t.empty()) return;
    string s = t; float w = 1;
    size_t c = s.find(':');
    if (c != string::npos) { char* e; w = strtof(s.c_str() + c + 1, &e); if (*e || !(w >= 0 && w <= 1)) fail("bad weight: " + t); s = s.substr(0, c); }
    int hi, lo; char k;
    if (s.size() == 4 && suitOf(s[1]) >= 0 && suitOf(s[3]) >= 0) {
      auto v = parseCards(s); R.w[std::max(v[0], v[1])][std::min(v[0], v[1])] = w;
    } else if (s.back() == '+') {
      cls(s.substr(0, s.size() - 1), hi, lo, k);
      if (hi == lo) for (int r = hi; r < 13; r++) set(r, r, k, w);
      else for (int r = lo; r < hi; r++) set(hi, r, k, w);
    } else if ((c = s.find('-')) != string::npos) {
      int h2, l2; char k2; cls(s.substr(0, c), hi, lo, k); cls(s.substr(c + 1), h2, l2, k2);
      if (k != k2 || (hi == lo) != (h2 == l2)) fail("bad range token: " + t);
      if (hi == lo) for (int r = std::min(hi, h2); r <= std::max(hi, h2); r++) set(r, r, k, w);
      else { if (hi != h2) fail("bad range token: " + t); for (int r = std::min(lo, l2); r <= std::max(lo, l2); r++) set(hi, r, k, w); }
    } else { cls(s, hi, lo, k); set(hi, lo, k, w); }
    t.clear();
  };
  for (char ch : text) { if (ch == ',' || ch == ' ' || ch == '\t' || ch == '\r') token(); else t += ch; }
  token();
}
// Bigger is better; equal means a chop.
struct Eval {
  int8_t st[8192];
  uint16_t top5[8192];
  Eval() {
    for (int m = 0; m < 8192; m++) {
      int s = -1; for (int h = 12; h >= 4 && s < 0; h--) if (((m >> (h - 4)) & 31) == 31) s = h;
      if (s < 0 && (m & 0x100f) == 0x100f) s = 3;
      st[m] = s; int x = m; while (__builtin_popcount(x) > 5) x &= x - 1; top5[m] = x;
    }
  }
  static int hi(int m) { return 31 - __builtin_clz(m); }
  int operator()(const int* c, int n = 7) const {
    int su[4] = {0}, one = 0, two = 0, three = 0, four = 0;
    for (int i = 0; i < n; i++) {
      int b = 1 << (c[i] >> 2); su[c[i] & 3] |= b;
      four |= three & b; three |= two & b; two |= one & b; one |= b;
    }
    enum { B = 1 << 20 };
    int fl = 0; for (int s = 0; s < 4; s++) if (__builtin_popcount(su[s]) >= 5) fl = su[s];
    if (fl && st[fl] >= 0) return 8 * B + st[fl];
    if (four) { int q = hi(four); return 7 * B + q * 16 + hi(one & ~(1 << q)); }
    if (three) { int t = hi(three), r = two & ~(1 << t); if (r) return 6 * B + t * 16 + hi(r); }
    if (fl) return 5 * B + top5[fl];
    if (st[one] >= 0) return 4 * B + st[one];
    if (three) { int t = hi(three), r = one & ~(1 << t), k = hi(r); return 3 * B + t * 256 + k * 16 + hi(r & ~(1 << k)); }
    if (two) {
      int p = hi(two), r = two & ~(1 << p);
      if (r) { int q = hi(r); return 2 * B + p * 256 + q * 16 + hi(one & ~(1 << p) & ~(1 << q)); }
      r = one & ~(1 << p); int k = hi(r); r &= ~(1 << k); int l = hi(r); return B + p * 4096 + k * 256 + l * 16 + hi(r & ~(1 << l));
    }
    return top5[one];
  }
};
