// One vector type, three widths: AVX-512, AVX2, and 128-bit (SSE, NEON, wasm).
#pragma once
#include <cstdint>
#include <cstring>
#if defined(__AVX512F__) && !defined(NARROW)
enum { W = 16 };
#elif defined(__AVX2__) && !defined(NARROW)
enum { W = 8 };
#else
enum { W = 4 };
#endif
typedef float vf __attribute__((vector_size(W * 4)));
typedef int32_t vi __attribute__((vector_size(W * 4)));
typedef int16_t vs __attribute__((vector_size(W * 2)));
typedef uint16_t vu __attribute__((vector_size(W * 2)));
#define INL static inline __attribute__((always_inline))
INL vf ld(const float* p) { return *(const vf*)p; }
INL void st(float* p, vf v) { *(vf*)p = v; }
INL vf vset(float x) { return x - (vf){}; }
INL vf vmax(vf a, vf b) { return __builtin_elementwise_max(a, b); }
INL vf vabs(vf a) { return __builtin_elementwise_abs(a); }
INL vf lds(const int16_t* p) { vs x; memcpy(&x, p, sizeof x); return __builtin_convertvector(x, vf); }
INL vf ldu(const uint16_t* p) { vu x; memcpy(&x, p, sizeof x); return __builtin_convertvector(x, vf); }
INL void sts(int16_t* p, vf v) { vs x = __builtin_convertvector(__builtin_convertvector(__builtin_elementwise_rint(v), vi), vs); memcpy(p, &x, sizeof x); }
INL void stu(uint16_t* p, vf v) { vu x = __builtin_convertvector(__builtin_convertvector(__builtin_elementwise_rint(v), vi), vu); memcpy(p, &x, sizeof x); }
INL float hmax(vf a) { return __builtin_reduce_max(a); }
#if __has_builtin(__builtin_shufflevector)
template <int... I> struct Seq {};
template <int N, int... I> struct Mk : Mk<N - 1, N - 1, I...> {};
template <int... I> struct Mk<0, I...> { typedef Seq<I...> T; };
template <int... I> INL vf zlo(vf a, vf b, Seq<I...>) { return __builtin_shufflevector(a, b, (I & 1 ? W + I / 2 : I / 2)...); }
template <int... I> INL vf zhi(vf a, vf b, Seq<I...>) { return __builtin_shufflevector(a, b, (I & 1 ? W + W / 2 + I / 2 : W / 2 + I / 2)...); }
#endif
// Transpose a W x W block: log2(W) rounds of interleaving, back and forth between
// m and t. The answer is left in the array returned.
INL vf* transpose(vf* m, vf* t) {
  typedef typename Mk<W>::T S;
#pragma clang loop unroll(full)
  for (int r = 1; r < W; r *= 2) {
#pragma clang loop unroll(full)
    for (int i = 0; i < W / 2; i++) { vf a = m[i], b = m[i + W / 2]; t[2 * i] = zlo(a, b, S()); t[2 * i + 1] = zhi(a, b, S()); }
    vf* x = m; m = t; t = x;
  }
  return m;
}
static inline int pad(int n) { return (n + W - 1) / W * W; }
