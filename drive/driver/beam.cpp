// beam TRACK.trk LAP_OUT [--lap LAP_IN] --passes N --W n --K n --threads n   repeated whole-lap beam passes
#include <memory>
#include "beam.hpp"
static bool loadLap(const std::string& f, std::vector<uint8_t>& in) { FILE* o = fopen(f.c_str(), "r"); if (!o) return false; double ms; if (fscanf(o, "ms %lf", &ms) != 1) return false; int b; while (fscanf(o, "%d", &b) == 1) in.push_back(b); fclose(o); return !in.empty(); }
static void saveLap(const std::string& f, double ms, const std::vector<uint8_t>& in) { FILE* o = fopen((f + ".tmp").c_str(), "w"); fprintf(o, "ms %.6f\n", ms); for (int b : in) fprintf(o, "%d ", b); fputs("\n", o); fclose(o); rename((f + ".tmp").c_str(), f.c_str()); }
int main(int argc, char** argv) {
  std::vector<std::string> pos; BeamOpt O; int passes = 3; std::string lap; double secs = 1e9;
  for (int i = 1; i < argc; i++) { std::string s = argv[i]; auto v = [&] { return std::string(argv[++i]); };
    if (s == "--lap") lap = v(); else if (s == "--passes") passes = atoi(v().c_str()); else if (s == "--W") O.W = atoi(v().c_str()); else if (s == "--K") O.K = atoi(v().c_str()); else if (s == "--threads") O.threads = atoi(v().c_str()); else if (s == "--seed") O.seed = atoi(v().c_str()); else if (s == "--secs") secs = atof(v().c_str()); else if (s == "--tube") O.tube = atof(v().c_str()); else if (s == "-v") O.quiet = false; else pos.push_back(s); }
  World w; if (pos.size() < 2 || !w.load(pos[0])) return 1; std::string name = pos[0].substr(pos[0].rfind('/') + 1); double human = w.ref.back().t * 1000, t0 = now();
  const Ref given = makeRef(w, w.ref); Ref r = given; std::vector<uint8_t> in; double ms = 1e12;
  if (!lap.empty() && loadLap(lap, in)) { std::vector<RefPt> p; std::vector<uint8_t> hb; ms = replay(w, in, &p, &hb); if (ms < 1e11) r = makeRef(w, p, &hb); else in.clear(); }
  if (!O.quiet) for (size_t g = 0; g < r.G.size(); g++) printf("gate %zu at %d t %.2f%s\n", g, r.G[g], r.HT[r.G[g]], r.turn[g] ? " turnaround" : "");
  double first = ms; Rng R(O.seed);
  for (int k = 0; k < passes && now() - t0 < secs; k++) { BeamOpt q = O; q.seed = O.seed * 100 + k; const int Hs[] = {12, 8, 16, 6, 10, 20}; q.H = Hs[k % 6]; q.cLat *= .6 + R.u() * .9; q.cHead *= .5 + R.u(); q.cSpd *= .5 + R.u(); q.raw = R.u() * .8; q.over = .1 + R.u() * .9; q.drift = .15 + R.u() * 1.1;
    const bool own = ms < 1e11 && (k % 3 != 2 && (ms < human || k % 3 == 1)); Beam B(w, own ? r : given); double m; auto b = B.run(q, in, (int)((ms < 1e11 ? ms : human * 1.4) * .12) + 60, m); if (b.empty()) { printf("%s pass %d no finish %.0fs\n", name.c_str(), k, now() - t0); fflush(stdout); continue; }
    std::vector<RefPt> p; std::vector<uint8_t> hb; Lap L; double x = replay(w, b, &p, &hb, &L);
    if (x < ms - 1e-9) { ms = x; in = L.in; r = makeRef(w, p, &hb); saveLap(pos[1], ms, in); }
    printf("%s pass %d H%d%s %.1f best %.1f (human %.0f %+.0f) %.0fs\n", name.c_str(), k, q.H, own ? "" : "h", m, ms, human, ms - human, now() - t0); fflush(stdout); }
  printf("%s final %.1f human %.0f diff %+.1f start %.0f %.0fs\n", name.c_str(), ms, human, ms - human, first, now() - t0);
}
