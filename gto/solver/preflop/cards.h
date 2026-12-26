// Cards, a 7-card evaluator, and suit-canonical boards.
//
// A card is rank*4+suit, rank 0..12 = 2..A. A set of cards is a 64-bit mask with
// suit s occupying bits 16s..16s+12. Written for this solver; cross-checked
// against gto/evaluator.py by tests/test_solved_preflop.py via `preflop evalcheck`.
#pragma once
#include <cstdint>
#include <cstring>
#include <algorithm>
#include <array>
#include <string>
#include <vector>

typedef uint64_t u64;
typedef uint32_t u32;

inline u64 cbit(int c) { return 1ull << (16 * (c & 3) + (c >> 2)); }

struct EvalTables {
    uint16_t straight[8192];  // 0 = none, else 1 + index of the top card (3 = wheel)
    uint16_t top5[8192];
    EvalTables() {
        for (int m = 0; m < 8192; m++) {
            int run = m & (m >> 1) & (m >> 2) & (m >> 3) & (m >> 4);
            int s = 0;
            if (run) s = (31 - __builtin_clz(run)) + 4 + 1;
            else if ((m & 0x100F) == 0x100F) s = 3 + 1;
            straight[m] = s;
            int t = m;
            while (__builtin_popcount(t) > 5) t &= t - 1;
            top5[m] = t;
        }
    }
};
inline const EvalTables ET;

inline u32 topk(u32 m, int k) {
    u32 out = 0;
    while (k-- && m) { u32 b = 1u << (31 - __builtin_clz(m)); out |= b; m ^= b; }
    return out;
}

// Bigger is better, equal is a chop. Works for 5 to 7 cards.
inline u32 evalmask(u64 h) {
    u32 s0 = h & 0x1FFF, s1 = (h >> 16) & 0x1FFF, s2 = (h >> 32) & 0x1FFF, s3 = (h >> 48) & 0x1FFF;
    u32 any = s0 | s1 | s2 | s3;
    u32 fl = 0;
    if (__builtin_popcount(s0) >= 5) fl = s0;
    else if (__builtin_popcount(s1) >= 5) fl = s1;
    else if (__builtin_popcount(s2) >= 5) fl = s2;
    else if (__builtin_popcount(s3) >= 5) fl = s3;
    if (fl && ET.straight[fl]) return (8u << 26) | ET.straight[fl];
    u32 a = s0 ^ s1, b = s0 & s1, c = s2 ^ s3, d = s2 & s3;
    u32 ones = a ^ c, carry = a & c, ge2 = b | d | carry, quads = b & d, trips = ones & ge2;
    u32 pairs = ge2 & ~ones & ~quads;
    if (quads) { u32 q = topk(quads, 1); return (7u << 26) | (q << 13) | topk(any ^ q, 1); }
    if (trips) {
        u32 t = topk(trips, 1), rest = (trips ^ t) | pairs;
        if (rest) return (6u << 26) | (t << 13) | topk(rest, 1);
    }
    if (fl) return (5u << 26) | ET.top5[fl];
    if (ET.straight[any]) return (4u << 26) | ET.straight[any];
    if (trips) return (3u << 26) | (trips << 13) | topk(any ^ trips, 2);
    if (pairs) {
        u32 p = topk(pairs, 2);
        if (p & (p - 1)) return (2u << 26) | (p << 13) | topk(any ^ p, 1);
        return (1u << 26) | (p << 13) | topk(any ^ p, 3);
    }
    return ET.top5[any];
}

// ---- hole-card indexing: 1326 combinations and 169 classes
struct Combos {
    uint8_t a[1326], b[1326];
    u64 mask[1326];
    int16_t idx[52][52];
    int16_t cls[1326];            // class of each combo
    std::vector<int> members[169];
    std::string name[169];
    Combos() {
        // Class order matches ranges.all_classes(): AA, AKs, AKo, AQs, ... , 22.
        int cid[13][13][2], n = 0;
        const char* R = "23456789TJQKA";
        for (int i = 12; i >= 0; i--) {
            cid[i][i][0] = cid[i][i][1] = n;
            name[n++] = std::string(1, R[i]) + R[i];
            for (int j = i - 1; j >= 0; j--) {
                cid[i][j][1] = n; name[n++] = std::string(1, R[i]) + R[j] + "s";
                cid[i][j][0] = n; name[n++] = std::string(1, R[i]) + R[j] + "o";
            }
        }
        int k = 0;
        for (int x = 0; x < 52; x++) for (int y = x + 1; y < 52; y++) {
            a[k] = x; b[k] = y; idx[x][y] = idx[y][x] = k;
            mask[k] = cbit(x) | cbit(y);
            cls[k] = cid[y >> 2][x >> 2][(x & 3) == (y & 3)];
            members[cls[k]].push_back(k);
            k++;
        }
    }
};
inline const Combos CB;

// ---- canonical boards: sort the four suit masks. perm[s] = canonical suit of s.
inline u64 canon(u64 bd, int perm[4]) {
    u32 key[4];
    for (int s = 0; s < 4; s++) key[s] = (((bd >> (16 * s)) & 0x1FFF) << 2) | (3 - s);
    if (key[0] < key[1]) std::swap(key[0], key[1]);
    if (key[2] < key[3]) std::swap(key[2], key[3]);
    if (key[0] < key[2]) std::swap(key[0], key[2]);
    if (key[1] < key[3]) std::swap(key[1], key[3]);
    if (key[1] < key[2]) std::swap(key[1], key[2]);
    u64 out = 0;
    for (int i = 0; i < 4; i++) { perm[3 - (key[i] & 3)] = i; out |= (u64)(key[i] >> 2) << (16 * i); }
    return out;
}
inline int permcard(int c, const int perm[4]) { return (c & ~3) | perm[c & 3]; }

struct BoardMap {  // open addressing, canonical mask -> index
    std::vector<u64> key; std::vector<int> val; u64 m = 0;
    static u64 h(u64 k) { k ^= k >> 31; k *= 0x9E3779B97F4A7C15ull; return k ^ (k >> 29); }
    void init(const u64* ks, int n) {
        m = 1; while (m < (u64)n * 2) m <<= 1; m--;
        key.assign(m + 1, 0); val.assign(m + 1, -1);
        for (int i = 0; i < n; i++) { u64 p = h(ks[i]) & m; while (val[p] >= 0) p = (p + 1) & m; key[p] = ks[i]; val[p] = i; }
    }
    int find(u64 k) const { u64 p = h(k) & m; while (key[p] != k || val[p] < 0) { if (val[p] < 0) return -1; p = (p + 1) & m; } return val[p]; }
};

struct Rng {  // xoshiro256++
    u64 s[4];
    explicit Rng(u64 seed) { for (auto& x : s) { seed += 0x9E3779B97F4A7C15ull; u64 z = seed; z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ull; z = (z ^ (z >> 27)) * 0x94D049BB133111EBull; x = z ^ (z >> 31); } }
    static u64 rl(u64 x, int k) { return (x << k) | (x >> (64 - k)); }
    u64 next() { u64 r = rl(s[0] + s[3], 23) + s[0], t = s[1] << 17; s[2] ^= s[0]; s[3] ^= s[1]; s[1] ^= s[2]; s[0] ^= s[3]; s[2] ^= t; s[3] = rl(s[3], 45); return r; }
    u32 below(u32 n) { return (u32)(((next() >> 32) * n) >> 32); }
    float uni() { return (next() >> 40) * (1.0f / 16777216.0f); }
};
