// parity TRACK < input bytes (one int per step) > the raw state after every 8th step, as hex
#include <chrono>
#include "engine.hpp"
int main(int argc, char** argv) {
  World w; if (!w.load(argv[1])) return 1; Consts C(w.T); Car c; c.placeAt(w, w.spawn, w.spawnFwd);
  std::vector<int> in; int b; while (scanf("%d", &b) == 1) in.push_back(b);
  if (argc > 2) { auto t = std::chrono::steady_clock::now(); long n = 0; for (int r = 0; r < atoi(argv[2]); r++) { Car d = c; for (size_t i = 0; i < in.size() && !d.fell; i++, n++) step(w, C, d, i, in[i]); }
    double s = std::chrono::duration<double>(std::chrono::steady_clock::now() - t).count(); printf("%.0f steps/s\n", n / s); return 0; }
  for (size_t i = 0; i < in.size() && !c.fell; i++) {
    step(w, C, c, (int)i, in[i]);
    if (i % 8 == 7 && !c.fell) { double o[11] = {c.pos.x, c.pos.y, c.pos.z, c.vel.x, c.vel.y, c.vel.z, c.q.x, c.q.y, c.q.z, c.q.w, c.steer};
      for (double x : o) { uint64_t u; memcpy(&u, &x, 8); printf("%016llx ", (unsigned long long)u); } puts(""); }
  }
}
