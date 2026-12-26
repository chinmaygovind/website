// gtosolve solve SPOT [--target PCT] [--iters N] [--threads N] [--time SECONDS] [--out FILE] [--check N] [--quiet]
// gtosolve size SPOT
#include <ctime>
#include <fstream>
#include <sstream>
#ifdef __linux__
#include <sys/resource.h>
#endif
#include "dump.h"
int main(int c, char** v) try {
  string cmd = c > 1 ? v[1] : ""; if (c < 3 || (cmd != "solve" && cmd != "size")) { fprintf(stderr, "usage: gtosolve solve|size SPOT [--target PCT] [--iters N] [--threads N] [--time S] [--check N] [--out FILE] [--quiet]\n"); return 2; }
  std::ifstream f(v[2]); if (!f) fail(string("cannot read ") + v[2]); std::stringstream ss; ss << f.rdbuf();
  double target = 0.3, limit = 1e9; int iters = 100000, threads = (int)std::thread::hardware_concurrency(), check = 0; string out; bool quiet = false; double al = 1.5, be = 0.5, ga = 3;
  for (int i = 3; i < c; i++) {
    string a = v[i]; if (a == "--quiet") { quiet = true; continue; } if (i + 1 >= c) fail("missing value: " + a); string x = v[++i];
    if (a == "--target") target = atof(x.c_str()); else if (a == "--iters") iters = atoi(x.c_str()); else if (a == "--threads") threads = std::max(1, atoi(x.c_str())); else if (a == "--time") limit = atof(x.c_str());
    else if (a == "--check") check = atoi(x.c_str()); else if (a == "--out") out = x; else if (a == "--alpha") al = atof(x.c_str()); else if (a == "--beta") be = atof(x.c_str()); else if (a == "--gamma") ga = atof(x.c_str()); else fail("unknown option: " + a);
  }
  double t0 = now(); Solver s(ss.str(), threads, cmd == "solve"); double setup = now() - t0; s.alpha = al; s.beta = be; s.gamma = ga;
  int acts[3] = {0, 0, 0}; for (int l = 0; l <= s.D; l++) acts[l] = (int)s.F[l].nodes.size();
  if (cmd == "size") { printf("{\"nodes\":[%d,%d,%d],\"hands\":[%zu,%zu],\"boards\":[%zu,%zu],\"mb\":%.1f}\n", acts[0], acts[1], acts[2], s.H[0].size(), s.H[1].size(), s.B[1].size(), s.B[2].size(), s.bytes() / 1e6); return 0; }
  t0 = now(); clock_t c0 = clock(); double chk = 0, ex = 1e9, last = 1e9; int next = check ? check : 10, prev = 0;
  while (true) {
    s.step(); bool end = s.iter >= iters || now() - t0 > limit; if (s.iter < next && !end) continue;
    double a = now(); ex = s.exploit(); chk += now() - a;
    if (!quiet) fprintf(stderr, "  iteration %d  %.3fs  exploitability %.4f%% of the pot\n", s.iter, now() - t0, ex);
    if (ex <= target || end) break;
    if (check) { next += check; continue; }
    // Exploitability falls like a power of the iteration count; aim at the target.
    double pw = prev ? std::min(3.0, std::max(0.7, log(last / ex) / log((double)s.iter / prev))) : 1.3; last = ex; prev = s.iter;
    double g = s.iter * pow(ex / (target * 0.985), 1 / pw); next = std::max(s.iter + 2, (int)std::min(g + 1, s.iter * 1.6));
  }
  double solve = now() - t0, cpu = double(clock() - c0) / CLOCKS_PER_SEC, rss = 0;
#ifdef __linux__
  rusage ru; getrusage(RUSAGE_SELF, &ru); rss = ru.ru_maxrss / 1e3;
#endif
  vector<float> h; double e0 = s.pass<AVG>(0), e1 = s.pass<AVG>(1);
  if (!out.empty()) dump(s, out);
  printf("{\"solver\":\"gtosolve\",\"nodes\":[%d,%d,%d],\"setup_s\":%.3f,\"solve_s\":%.3f,\"check_s\":%.3f,\"cpu_s\":%.2f,\"iters\":%d,\"exploit_pct\":%.4f,\"ev\":[%.4f,%.4f],\"mb\":%.1f,\"rss_mb\":%.0f,\"threads\":%d,\"root\":{", acts[0], acts[1], acts[2], setup, solve, chk, cpu, s.iter, ex, e0, e1, s.bytes() / 1e6, rss, threads);
  auto q = rootFreq(s); for (size_t a = 0; a < q.size(); a++) printf("%s\"%s %d\":%.4f", a ? "," : "", s.T.n[0].name[a].c_str(), s.T.n[0].to[a], q[a]); printf("}}\n");
} catch (std::exception& e) { fprintf(stderr, "gtosolve: %s\n", e.what()); return 1; }
