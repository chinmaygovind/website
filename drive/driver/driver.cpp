// driver TRACK.trk OUT --secs N [--threads K] [--seed S] [--params FILE] [--from PATHFILE]
// OUT gets the lap: "ms <float>\n" then one input byte per step. OUT.params keeps the curves.
#include "search.hpp"
struct Args { std::string trk, out, params, from; double secs = 60; int threads = 4; uint64_t seed = 1; bool quiet = false; };

static void saveParams(const std::string& f, const Params& p) { FILE* o = fopen((f + ".tmp").c_str(), "w"); fprintf(o, "%d %zu %.17g %.17g %.17g %.17g\n", p.KN, p.off.size(), p.g[0], p.g[1], p.g[2], p.g[3]);
  for (size_t k = 0; k < p.off.size(); k++) fprintf(o, "%.9g %.9g %.9g %d\n", p.off[k], p.spd[k], p.la[k], p.hb[k]); fclose(o); rename((f + ".tmp").c_str(), f.c_str()); }
static bool loadParams(const std::string& f, Params& p) { FILE* o = fopen(f.c_str(), "r"); if (!o) return false; size_t K; if (fscanf(o, "%d %zu %lf %lf %lf %lf", &p.KN, &K, &p.g[0], &p.g[1], &p.g[2], &p.g[3]) != 6) return false;
  p.off.resize(K); p.spd.resize(K); p.la.resize(K); p.hb.resize(K); for (size_t k = 0; k < K; k++) { int h; if (fscanf(o, "%f %f %f %d", &p.off[k], &p.spd[k], &p.la[k], &h) != 4) return false; p.hb[k] = h; } fclose(o); return true; }
static void saveLap(const std::string& f, const Lap& L) { FILE* o = fopen((f + ".tmp").c_str(), "w"); fprintf(o, "ms %.6f\n", L.ms); for (int b : L.in) fprintf(o, "%d ", b); fputs("\n", o); fclose(o); rename((f + ".tmp").c_str(), f.c_str()); }

int main(int argc, char** argv) {
  Args A; std::vector<std::string> pos;
  for (int i = 1; i < argc; i++) { std::string s = argv[i]; auto v = [&] { return std::string(argv[++i]); };
    if (s == "--secs") A.secs = atof(v().c_str()); else if (s == "--threads") A.threads = atoi(v().c_str()); else if (s == "--seed") A.seed = atoll(v().c_str());
    else if (s == "--params") A.params = v(); else if (s == "--quiet") A.quiet = true; else pos.push_back(s); }
  World w; if (pos.size() < 2 || !w.load(pos[0])) { fprintf(stderr, "usage: driver TRACK.trk OUT --secs N\n"); return 1; }
  A.out = pos[1]; std::string name = pos[0].substr(pos[0].rfind('/') + 1);
  Ref r = makeRef(w, w.ref); double human = w.ref.back().t * 1000; int maxN = (int)(human * .12 * 1.3) + 240, K = A.threads;
  std::vector<std::unique_ptr<Climber>> cl; for (int i = 0; i < K; i++) cl.emplace_back(new Climber(w, r, A.seed * 1000 + i));
  auto all = [&](std::function<void(int)> f) { std::vector<std::thread> t; for (int i = 0; i < K; i++) t.emplace_back(f, i); for (auto& x : t) x.join(); };
  Params p0; bool have = !A.params.empty() && loadParams(A.params, p0) && (int)p0.off.size() == r.N / p0.KN + 3;
  double t0 = now(); all([&](int i) { cl[i]->start(std::min(3.0, A.secs * .1), maxN, have ? &p0 : nullptr); });
  Params best; double ms = 1e12; for (auto& c : cl) if (c->bestMs < ms) { ms = c->bestMs; best = c->best; }
  double first = ms; Sim S(w, r); Lap L; int rd = 0; double lastP = now(); Rng R(A.seed + 77);
  while (now() - t0 < A.secs) {
    double el = (now() - t0) / A.secs, secs = std::min(3.0, std::max(.5, A.secs * .04)); int N = r.N - 40; double off = R.u(); bool wild = rd % 3 != 2 && el < .8; double temp = el < .75 ? (wild ? 4 : 1.5) : .3;
    all([&](int i) { cl[i]->best = best; cl[i]->bestMs = ms; double a = (i + off) / K; int lo = (int)(a * N), hi = (int)((a + 1. / K) * N);
      if (ms > 1e8) { lo = 0; hi = N; } else if (lo >= N) { lo -= N; hi -= N; } cl[i]->climb(secs, maxN, lo, std::min(hi, N), temp, wild); });
    Params b0 = best; std::vector<int> o(K); for (int i = 0; i < K; i++) o[i] = i; std::sort(o.begin(), o.end(), [&](int a, int b) { return cl[a]->bestMs < cl[b]->bestMs; });
    if (cl[o[0]]->bestMs < ms) { best = cl[o[0]]->best; ms = cl[o[0]]->bestMs;
      for (int q = 1; q < K; q++) { auto& c = *cl[o[q]]; if (c.bestMs > 1e8) continue; Params m = best; bool ch = false; for (size_t k = 0; k < m.off.size(); k++) if (c.best.off[k] != b0.off[k] || c.best.spd[k] != b0.spd[k] || c.best.la[k] != b0.la[k] || c.best.hb[k] != b0.hb[k]) { m.off[k] = c.best.off[k]; m.spd[k] = c.best.spd[k]; m.la[k] = c.best.la[k]; m.hb[k] = c.best.hb[k]; ch = true; }
        if (!ch) continue; Lap T; double x = S.full(m, maxN, T); if (x < ms) { ms = x; best = m; } } }
    rd++; if (ms < 1e8 && now() - lastP > 5) { lastP = now(); S.full(best, maxN, L); saveLap(A.out, L); saveParams(A.out + ".params", best); if (!A.quiet) { printf("%s %4.0fs %.1f (human %.0f, %+.0f)\n", name.c_str(), now() - t0, ms, human, ms - human); fflush(stdout); } }
  }
  S.full(best, maxN, L); if (L.ms < 1e8) { saveLap(A.out, L); saveParams(A.out + ".params", best); }
  long ev = 0; for (auto& c : cl) ev += c->evals; 
  printf("%s final %.1f human %.0f diff %+.1f start %.0f evals %ld %.0fs\n", name.c_str(), L.ms, human, L.ms - human, first, ev, now() - t0); return L.ms < 1e8 ? 0 : 2;
}
