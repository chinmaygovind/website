// `Car.step`, the collider, the movers and the gates, in C++ - bit for bit.
//
// This is a *search* engine, not a second source of truth. Nothing it says about a
// lap counts: every lap is re-driven through the game's own JavaScript and judged
// by verify.py. It is here because a search needs hundreds of millions of steps.
// `tests/test_driver.py` drives both and requires every bit of the state to agree.
//
// It matches QuickJS (which calls the system libm), so: same operation order as
// physics.js / three_stub.js, and compiled with -ffp-contract=off. Anything that
// looks clumsy here is clumsy because the JavaScript does it in that order.
#pragma once
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <unordered_map>
#include <vector>

struct V3 { double x, y, z; };
struct Q4 { double x, y, z, w; };
static inline double dot(const V3& a, const V3& b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
static inline void addS(V3& a, const V3& v, double s) { a.x += v.x * s; a.y += v.y * s; a.z += v.z * s; }
static inline double len(const V3& a) { return std::sqrt(a.x * a.x + a.y * a.y + a.z * a.z); }
static inline double hyp3(double a, double b, double c) { return hypot(hypot(a, b), c); }
static inline double jsign(double v) { return v > 0 ? 1.0 : v < 0 ? -1.0 : v; }

enum { ROAD = 0, WALL = 1, OFFROAD = 2, BOOST = 3, BOUNCE = 4, ICE = 5 };

struct Tune {
  double RIDE_HEIGHT, MAX_SPEED, ACCEL, BRAKE, COAST, DRAG, REVERSE_MAX, REVERSE_ACCEL,
      STEER_RATE_LOW, STEER_RATE_HIGH, STEER_SMOOTH, STEER_RETURN, DRIFT_STEER_BONUS, GRIP,
      DRIFT_GRIP, AIR_GRIP, GRAVITY, WATER_GRAVITY, WATER_DRAG, AIR_STEER, AIR_PITCH,
      ALIGN_GROUND, ALIGN_AIR, COYOTE, STICK_TILT, STICK_SPEED, STICK_FORCE, SNAP, SUSP,
      OFFROAD_DRAG, OFFROAD_GRIP, ICE_GRIP, WALL_BOUNCE, WALL_SCRUB, PROBE, CAR_RADIUS, CAR_LEN,
      PAD_BOOST, PAD_ACCEL_MULT, BOUNCE_VEL, BOUNCE_REST, BOUNCE_LOCK, FIXED_DT;
};

struct Gate { V3 p, f, r; double hw; bool wl, wr; };
struct Mover {
  double ax, az, bx, bz, y, period, phase, hx, hy, hz, sphere, tumble, ghost, geyser, x, z, r,
      reach, vel, burst, active, len, v0, off0, off1, hw;
  std::vector<double> path, cum, lat;
  struct Pose { double x, y, z, yaw; bool live; double c, s, cc, ss, tx, ty, tz, cy, sy, cp, sp; };
  std::vector<Pose> table;                       // one per step of the period
};
struct LinePt { V3 p, lat; double hw, air, s; };
struct RefPt { V3 p; double v, t; };

struct TriBox { float x0, x1, y0, y1, z0, z1; };
struct Cell { std::vector<int> ground, wall; };

struct World {
  Tune T;
  std::vector<float> v, n;
  std::vector<int> k;
  std::vector<TriBox> box;
  double cell = 8;
  std::unordered_map<int32_t, std::vector<int>> hash;
  double killY, water, ceil_, total;
  bool wide, closed;
  V3 spawn, spawnFwd;
  std::vector<Gate> gates;                       // checkpoints in order, then the finish
  std::vector<Mover> movers;
  bool anyLift = false, anySolid = false;
  std::vector<LinePt> line;
  std::vector<RefPt> ref;

  // A lazily filled grid four times finer than the game's hash. Each cell keeps, *in
  // the order the game would meet them*, only the triangles that could be within reach
  // of a car in it, so a query is short and still picks the same winner on a tie.
  static constexpr int SUB = 4;
  static constexpr double REACH = 3.85, WREACH = 1.3;
  int gx0 = 0, gz0 = 0, gw = 0, gh = 0;
  std::vector<std::atomic<Cell*>> grid;
  Cell empty;

  ~World() { for (auto& c : grid) delete c.load(); }

  bool load(const std::string& path) {
    FILE* f = fopen(path.c_str(), "rb");
    if (!f) return false;
    auto D = [&](int c) { std::vector<double> o(c); if (c && fread(o.data(), 8, c, f) != (size_t)c) abort(); return o; };
    auto I = [&](int c) { std::vector<int32_t> o(c); if (c && fread(o.data(), 4, c, f) != (size_t)c) abort(); return o; };
    auto F = [&](int c) { std::vector<float> o(c); if (c && fread(o.data(), 4, c, f) != (size_t)c) abort(); return o; };
    char mg[4]; if (fread(mg, 1, 4, f) != 4 || memcmp(mg, "DRV1", 4)) abort();
    auto t = D(sizeof(Tune) / 8); memcpy(&T, t.data(), sizeof(Tune));
    int nt = I(1)[0]; v = F(nt * 9); n = F(nt * 3); k = I(nt);
    cell = D(1)[0]; int hl = I(1)[0]; auto h = I(hl);
    for (int i = 0; i < hl;) { int key = h[i], c = h[i + 1]; hash[key] = std::vector<int>(h.begin() + i + 2, h.begin() + i + 2 + c); i += 2 + c; }
    auto m = D(6); killY = m[0]; water = m[1]; ceil_ = m[2]; wide = m[3] != 0; closed = m[4] != 0; total = m[5];
    auto s = D(6); spawn = {s[0], s[1], s[2]}; spawnFwd = {s[3], s[4], s[5]};
    int ng = I(1)[0];
    for (int i = 0; i < ng; i++) { auto g = D(12); gates.push_back({{g[0], g[1], g[2]}, {g[3], g[4], g[5]}, {g[6], g[7], g[8]}, g[9], g[10] != 0, g[11] != 0}); }
    int nm = I(1)[0];
    for (int i = 0; i < nm; i++) {
      auto q = D(26); Mover o; memcpy((void*)&o, q.data(), 26 * 8);
      o.path = D(I(1)[0]); o.cum = D(I(1)[0]); o.lat = D(I(1)[0]);
      if (o.geyser) anyLift = true;
      else if (!o.ghost) { anySolid = true; bake(o); }
      movers.push_back(std::move(o));
    }
    int nl = I(1)[0];
    for (int i = 0; i < nl; i++) { auto q = D(9); line.push_back({{q[0], q[1], q[2]}, {q[3], q[4], q[5]}, q[6], q[7], q[8]}); }
    int nr = I(1)[0];
    for (int i = 0; i < nr; i++) { auto q = D(5); ref.push_back({{q[0], q[1], q[2]}, q[3], q[4]}); }
    fclose(f);
    double x0 = 1e18, x1 = -1e18, z0 = 1e18, z1 = -1e18;
    box.resize(nt);
    for (int i = 0; i < nt; i++) {
      const float* a = &v[i * 9]; TriBox b;
      b.x0 = std::min(a[0], std::min(a[3], a[6])); b.x1 = std::max(a[0], std::max(a[3], a[6]));
      b.y0 = std::min(a[1], std::min(a[4], a[7])); b.y1 = std::max(a[1], std::max(a[4], a[7]));
      b.z0 = std::min(a[2], std::min(a[5], a[8])); b.z1 = std::max(a[2], std::max(a[5], a[8]));
      box[i] = b;
    }
    for (auto& e : line) { x0 = std::min(x0, e.p.x); x1 = std::max(x1, e.p.x); z0 = std::min(z0, e.p.z); z1 = std::max(z1, e.p.z); }
    double fs = cell / SUB, M = 400;
    gx0 = (int)std::floor((x0 - M) / fs); gz0 = (int)std::floor((z0 - M) / fs);
    gw = (int)std::floor((x1 + M) / fs) - gx0 + 1; gh = (int)std::floor((z1 + M) / fs) - gz0 + 1;
    grid = std::vector<std::atomic<Cell*>>((size_t)gw * gh);
    return true;
  }

  // --- movers --------------------------------------------------------------
  static double jsmod(double a, double b) { return fmod(a, b); }
  void bake(Mover& m) {
    int P = (int)m.period; m.table.resize(P);
    for (int u0 = 0; u0 < P; u0++) {
      Mover::Pose p; p.live = true;
      if (!m.path.empty()) {
        double u = u0;
        if (u >= m.active) { p.x = m.path[0]; p.y = -1e4; p.z = m.path[2]; p.yaw = 0; p.live = false; }
        else {
          double t = u / m.active, s = m.len * t * (m.v0 + (1 - m.v0) * t);
          int lo = 0, hi = (int)m.cum.size() - 1;
          while (hi - lo > 1) { int mid = (lo + hi) >> 1; if (m.cum[mid] <= s) lo = mid; else hi = mid; }
          double seg = m.cum[hi] - m.cum[lo]; if (!(seg != 0)) seg = 1;
          double f = (s - m.cum[lo]) / seg; int a = lo * 3, b = hi * 3; auto& Q = m.path; auto& L = m.lat;
          double off = (m.off0 + (m.off1 - m.off0) * (s / m.len)) * m.hw;
          p.x = Q[a] + (Q[b] - Q[a]) * f + (L[a] + (L[b] - L[a]) * f) * off;
          p.y = Q[a + 1] + (Q[b + 1] - Q[a + 1]) * f + m.r;
          p.z = Q[a + 2] + (Q[b + 2] - Q[a + 2]) * f + (L[a + 2] + (L[b + 2] - L[a + 2]) * f) * off;
          p.yaw = atan2(Q[b] - Q[a], Q[b + 2] - Q[a + 2]);
        }
      } else {
        double u = (double)u0 / m.period; bool back = u >= 0.5;
        double t = back ? 2 - u * 2 : u * 2; t = t * t * (3 - 2 * t);
        p.x = m.ax + (m.bx - m.ax) * t; p.z = m.az + (m.bz - m.az) * t; p.y = m.y;
        double dx = m.bx - m.ax, dz = m.bz - m.az; if (back) { dx = -dx; dz = -dz; }
        p.yaw = atan2(dx, dz);
      }
      p.c = cos(-p.yaw); p.s = sin(-p.yaw); p.cc = cos(p.yaw); p.ss = sin(p.yaw);
      if (m.tumble) {
        double dx = m.bx - m.ax, dz = m.bz - m.az, L = hypot(dx, dz); if (!(L != 0)) L = 1;
        double fx = dx / L, fz = dz / L, s = (p.x - m.ax) * fx + (p.z - m.az) * fz, yaw = atan2(dx, dz);
        double h = m.tumble, q = s / (2 * h), nn = std::floor(q), th = (q - nn) * M_PI / 2;
        double c = cos(th), sn = sin(th), along = nn * 2 * h + h - h * c + h * sn;
        p.tx = m.ax + fx * along; p.ty = m.y + h * (c + sn - 1); p.tz = m.az + fz * along;
        double pitch = nn * M_PI / 2 + th;
        p.cy = cos(yaw); p.sy = sin(yaw); p.cp = cos(pitch); p.sp = sin(pitch);
      }
      m.table[u0] = p;
    }
  }
  static int phaseOf(const Mover& m, int k) { double P = m.period; return (int)jsmod(jsmod(k + m.phase, P) + P, P); }

  double lift(int k, double x, double y, double z) const {
    for (auto& m : movers) {
      if (!m.geyser || !(phaseOf(m, k) < m.burst)) continue;
      if (y < m.y - 4 || y > m.y + m.reach) continue;
      double dx = x - m.x, dz = z - m.z;
      if (dx * dx + dz * dz > m.r * m.r) continue;
      return m.vel;
    }
    return 0;
  }

  template <class CB> void moverWalls(int k, double x, double y, double z, double r, CB cb) const {
    for (auto& m : movers) {
      if (m.geyser || m.ghost) continue;
      const Mover::Pose& p = m.table[phaseOf(m, k)];
      if (!p.live) continue;
      if (m.sphere) {
        double dx = x - p.x, dy = y - p.y, dz = z - p.z, d = hyp3(dx, dy, dz);
        if (d >= r + m.sphere) continue;
        if (d < 1e-6) { cb(0, 1, 0, r + m.sphere); continue; }
        cb(dx / d, dy / d, dz / d, r + m.sphere - d); continue;
      }
      if (m.tumble) {
        double wx = x - p.tx, wy = y - p.ty, wz = z - p.tz;
        double ax = p.cy * wx - p.sy * wz, az = p.sy * wx + p.cy * wz;
        double ly = p.cp * wy + p.sp * az, lz = -p.sp * wy + p.cp * az, lx = ax, h = m.tumble;
        double qx = std::max(-h, std::min(h, lx)), qy = std::max(-h, std::min(h, ly)), qz = std::max(-h, std::min(h, lz));
        double ox = lx - qx, oy = ly - qy, oz = lz - qz, d = hyp3(ox, oy, oz);
        if (d > r) continue;
        if (d < 1e-6) {
          double ex = h - fabs(lx), ey = h - fabs(ly), ez = h - fabs(lz);
          if (ex <= ey && ex <= ez) { ox = lx < 0 ? -1 : 1; oy = 0; oz = 0; }
          else if (ey <= ez) { ox = 0; oy = ly < 0 ? -1 : 1; oz = 0; }
          else { ox = 0; oy = 0; oz = lz < 0 ? -1 : 1; }
          d = 0;
        } else { ox /= d; oy /= d; oz /= d; }
        double py = p.cp * oy - p.sp * oz, pz = p.sp * oy + p.cp * oz;
        cb(p.cy * ox + p.sy * pz, py, -p.sy * ox + p.cy * pz, r - d); continue;
      }
      double dx = x - p.x, dy = y - p.y, dz = z - p.z;
      double lx = dx * p.c - dz * p.s, lz = dx * p.s + dz * p.c;
      double qx = std::max(-m.hx, std::min(m.hx, lx)), qy = std::max(-m.hy, std::min(m.hy, dy)), qz = std::max(-m.hz, std::min(m.hz, lz));
      double ox = lx - qx, oy = dy - qy, oz = lz - qz, d = hyp3(ox, oy, oz);
      if (d > r) continue;
      if (d < 1e-6) {
        double ex = m.hx - fabs(lx), ey = m.hy - fabs(dy), ez = m.hz - fabs(lz);
        if (ex <= ey && ex <= ez) { ox = lx < 0 ? -1 : 1; oy = 0; oz = 0; d = 0; }
        else if (ey <= ez) { ox = 0; oy = dy < 0 ? -1 : 1; oz = 0; d = 0; }
        else { ox = 0; oy = 0; oz = lz < 0 ? -1 : 1; d = 0; }
      } else { ox /= d; oy /= d; oz /= d; }
      cb(ox * p.cc - oz * p.ss, oy, ox * p.ss + oz * p.cc, r - d);
    }
  }

  // --- the collider ---------------------------------------------------------
  Cell* build(int ix, int iz) {
    Cell* c = new Cell;
    double fs = cell / SUB, x0 = ix * fs, x1 = x0 + fs, z0 = iz * fs, z1 = z0 + fs;
    int cx = (int)std::floor((double)ix / SUB), cz = (int)std::floor((double)iz / SUB);
    std::vector<int> all; std::unordered_map<int, char> seen;
    for (int dx = -1; dx <= 1; dx++) for (int dz = -1; dz <= 1; dz++) {
      int32_t key = (int32_t)(uint32_t)(int64_t)((int64_t)(cx + dx) * 73856093) ^ (int32_t)(uint32_t)(int64_t)((int64_t)(cz + dz) * 19349663);
      auto it = hash.find(key); if (it == hash.end()) continue;
      for (int i : it->second) if (seen.emplace(i, 1).second) all.push_back(i);
    }
    for (int i : all) {
      const TriBox& b = box[i]; double R = k[i] == WALL ? WREACH : REACH;
      double ddx = std::max(0.0, std::max(b.x0 - x1, x0 - b.x1)), ddz = std::max(0.0, std::max(b.z0 - z1, z0 - b.z1));
      if (ddx * ddx + ddz * ddz > R * R) continue;
      (k[i] == WALL ? c->wall : c->ground).push_back(i);
    }
    return c;
  }
  const Cell& at(double x, double z) {
    double fs = cell / SUB; int ix = (int)std::floor(x / fs), iz = (int)std::floor(z / fs);
    int a = ix - gx0, b = iz - gz0;
    if (a < 0 || b < 0 || a >= gw || b >= gh) return empty;
    auto& slot = grid[(size_t)b * gw + a]; Cell* c = slot.load(std::memory_order_acquire);
    if (c) return *c;
    Cell* nc = build(ix, iz), *ex = nullptr;
    if (!slot.compare_exchange_strong(ex, nc, std::memory_order_acq_rel)) { delete nc; return *ex; }
    return *nc;
  }
  static inline void closest(double px, double py, double pz, const float* V, double* out) {
    double ax = V[0], ay = V[1], az = V[2], bx = V[3], by = V[4], bz = V[5], cx = V[6], cy = V[7], cz = V[8];
    double abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
    double apx = px - ax, apy = py - ay, apz = pz - az;
    auto put = [&](double x, double y, double z) { out[0] = x; out[1] = y; out[2] = z; };
    double d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) return put(ax, ay, az);
    double bpx = px - bx, bpy = py - by, bpz = pz - bz;
    double d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) return put(bx, by, bz);
    double vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) { double v = d1 / (d1 - d3); return put(ax + abx * v, ay + aby * v, az + abz * v); }
    double cpx = px - cx, cpy = py - cy, cpz = pz - cz;
    double d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) return put(cx, cy, cz);
    double vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) { double w = d2 / (d2 - d6); return put(ax + acx * w, ay + acy * w, az + acz * w); }
    double va = d3 * d6 - d5 * d4;
    if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
      double w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
      return put(bx + (cx - bx) * w, by + (cy - by) * w, bz + (cz - bz) * w);
    }
    double denom = 1 / (va + vb + vc), v = vb * denom, w = vc * denom;
    put(ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w);
  }
  struct Hit { bool hit; double nx, ny, nz, dist; int kind; };
  Hit ground(double x, double y, double z, double ux, double uy, double uz, double maxDist) {
    const Cell& c = at(x, z);
    int best = -1, alt = -1; double bestD = INFINITY, bestAlong = 0, altD = INFINITY, altAlong = 0, q[3];
    const double lim2 = (maxDist + 1e-6) * (maxDist + 1e-6);
    for (int i : c.ground) {
      const TriBox& b = box[i];
      if (y - b.y1 > maxDist + 1e-3 || b.y0 - y > maxDist + 1e-3) continue;
      double nx = n[i * 3], ny = n[i * 3 + 1], nz = n[i * 3 + 2];
      closest(x, y, z, &v[i * 9], q);
      double dx = x - q[0], dy = y - q[1], dz = z - q[2], d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > lim2) continue;
      double along = dx * nx + dy * ny + dz * nz;
      if (along < -0.8) continue;
      double agree = nx * ux + ny * uy + nz * uz, extra = k[i] == OFFROAD ? 0.35 : 0;
      double rough = std::sqrt(d2);
      if (agree < 0.15) { if (!(along > 0) || rough > altD + 1e-9) continue; }
      else if (rough - agree * 0.8 + extra > bestD + 1e-9) { if (d2 < lim2 * 0.999) continue; }
      double d = hyp3(dx, dy, dz);              // exact only where it can matter
      if (d > maxDist) continue;
      double score = d - agree * 0.8 + extra;
      if (agree < 0.15) { if (along > 0 && d < altD) { altD = d; alt = i; altAlong = along; } continue; }
      if (score < bestD) { bestD = score; best = i; bestAlong = along; }
    }
    if (best < 0 && alt >= 0) { best = alt; bestAlong = altAlong; }
    if (best < 0) return {false, 0, 1, 0, INFINITY, 0};
    return {true, n[best * 3], n[best * 3 + 1], n[best * 3 + 2], bestAlong, k[best]};
  }
  template <class CB> void walls(double x, double y, double z, double R, CB cb) {
    const Cell& c = at(x, z); double q[3];
    for (int i : c.wall) {
      const TriBox& b = box[i];
      if (y - b.y1 > R || b.y0 - y > R || x - b.x1 > R || b.x0 - x > R || z - b.z1 > R || b.z0 - z > R) continue;
      closest(x, y, z, &v[i * 9], q);
      double dx = x - q[0], dy = y - q[1], dz = z - q[2];
      if (dx * dx + dy * dy + dz * dz > (R + 1e-6) * (R + 1e-6)) continue;
      double d = hyp3(dx, dy, dz);
      if (d >= R) continue;
      if (d < 1e-4) { dx = n[i * 3]; dy = n[i * 3 + 1]; dz = n[i * 3 + 2]; } else { dx /= d; dy /= d; dz /= d; }
      cb(dx, dy, dz, R - d);
    }
  }
};

enum { IN_T = 1, IN_B = 2, IN_H = 4, IN_R = 8, IN_L = 16 };

struct Car {
  V3 pos{}, vel{}, up{0, 1, 0}, fwd{0, 0, -1}, right{1, 0, 0}, gn{0, 1, 0};
  Q4 q{0, 0, 0, 1};
  double coyote = 0, air = 0, steer = 0, pad = 0, lock = 0, speed = 0;
  int surface = ROAD;
  bool grounded = false, offroad = false, fell = false, touched = false;

  static V3 rot(const Q4& q, double x, double y, double z) {
    double ix = q.w * x + q.y * z - q.z * y, iy = q.w * y + q.z * x - q.x * z, iz = q.w * z + q.x * y - q.y * x;
    double iw = -q.x * x - q.y * y - q.z * z;
    return {ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y, iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z,
            iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x};
  }
  void sync() { fwd = rot(q, 0, 0, -1); up = rot(q, 0, 1, 0); right = rot(q, 1, 0, 0); }
  void spin(V3 a, double angle) {
    if (!(angle != 0)) return;
    double half = angle / 2, s = sin(half); Q4 p{a.x * s, a.y * s, a.z * s, cos(half)}, b = q;
    q.x = p.x * b.w + p.w * b.x + p.y * b.z - p.z * b.y;
    q.y = p.y * b.w + p.w * b.y + p.z * b.x - p.x * b.z;
    q.z = p.z * b.w + p.w * b.z + p.x * b.y - p.y * b.x;
    q.w = p.w * b.w - p.x * b.x - p.y * b.y - p.z * b.z;
    sync();
  }
  void alignUp(const V3& t, double decay) {
    double d = std::min(1.0, std::max(-1.0, dot(up, t)));
    if (d > 0.99995) return;
    V3 a{up.y * t.z - up.z * t.y, up.z * t.x - up.x * t.z, up.x * t.y - up.y * t.x};
    if (a.x * a.x + a.y * a.y + a.z * a.z < 1e-12) return;
    double l = len(a); if (!(l != 0)) l = 1; l = 1 / l; a.x *= l; a.y *= l; a.z *= l;
    spin(a, acos(d) * (1 - decay));
  }
  void placeAt(const World& w, V3 p, V3 f) {
    pos = {p.x, p.y + w.T.RIDE_HEIGHT + 0.05, p.z}; vel = {0, 0, 0};
    double half = atan2(-f.x, -f.z) / 2, s = sin(half); q = {0 * s, 1 * s, 0 * s, cos(half)}; sync();
    grounded = false; coyote = 0; steer = 0; speed = 0; pad = 0;
  }
};

struct Consts {                                  // every exp() a solo car evaluates
  double steerHold, steerFree, alignG, alignA, grip, drift, airGrip, offGrip, offDrift, ice, iceDrift;
  Consts() {}
  Consts(const Tune& T) {
    double dt = T.FIXED_DT;
    steerHold = 1 - exp(-T.STEER_SMOOTH * dt); steerFree = 1 - exp(-T.STEER_RETURN * dt);
    alignG = exp(-T.ALIGN_GROUND * dt); alignA = exp(-T.ALIGN_AIR * dt);
    grip = 1 - exp(-T.GRIP * dt); drift = 1 - exp(-T.DRIFT_GRIP * dt); airGrip = 1 - exp(-T.AIR_GRIP * dt);
    offGrip = 1 - exp(-std::min(T.GRIP, T.OFFROAD_GRIP) * dt); offDrift = 1 - exp(-std::min(T.DRIFT_GRIP, T.OFFROAD_GRIP) * dt);
    ice = 1 - exp(-std::min(T.GRIP, T.ICE_GRIP) * dt); iceDrift = 1 - exp(-std::min(T.DRIFT_GRIP, T.ICE_GRIP) * dt);
  }
};

static inline double steerRate(const Tune& T, double sp) {
  double t = std::min(1.0, std::max(0.0, sp / T.MAX_SPEED));
  return T.STEER_RATE_LOW + (T.STEER_RATE_HIGH - T.STEER_RATE_LOW) * t;
}

/// One fixed step. A car that falls sets `fell` and is not stepped again: the search
/// never wants a lap with a respawn in it.
static inline void step(World& w, const Consts& C, Car& c, int tick, int in) {
  const Tune& T = w.T; const double dt = T.FIXED_DT;
  const bool thr = in & IN_T, brk = in & IN_B, hb = in & IN_H;
  const double st = (in & IN_R) ? 1 : (in & IN_L) ? -1 : 0;
  c.steer += (st - c.steer) * (st == 0 ? C.steerFree : C.steerHold);
  double probe = T.PROBE + std::min(1.2, len(c.vel) * dt * 2);
  World::Hit g = w.ground(c.pos.x, c.pos.y, c.pos.z, c.up.x, c.up.y, c.up.z, probe);
  if (g.hit && g.dist <= T.RIDE_HEIGHT + T.SNAP) {
    c.grounded = true; c.coyote = T.COYOTE; c.gn = {g.nx, g.ny, g.nz}; c.surface = g.kind;
  } else {
    c.coyote -= dt; c.grounded = c.coyote > 0 && g.hit;
    if (c.grounded) { c.gn = {g.nx, g.ny, g.nz}; c.surface = g.kind; }
  }
  c.offroad = c.grounded && c.surface == OFFROAD;
  c.pad = std::max(0.0, c.pad - dt);
  if (c.grounded && c.surface == BOOST) c.pad = T.PAD_BOOST;
  c.lock = std::max(0.0, c.lock - dt);
  const bool wet = w.water > -1e299 && c.pos.y < w.water;
  c.vel.y -= T.GRAVITY * (wet ? T.WATER_GRAVITY : 1) * dt;
  if (w.anyLift && c.lock <= 0) {
    double u = w.lift(tick, c.pos.x, c.pos.y, c.pos.z);
    if (u > 0 && u > c.vel.y) { c.vel.y = u; c.lock = T.BOUNCE_LOCK; }
  }
  if (c.grounded) {
    c.air = 0; const V3 n = c.gn;
    double pen = T.RIDE_HEIGHT - g.dist;
    if (pen > 0) addS(c.pos, n, pen * std::min(1.0, dt * 42));
    else if (pen < 0) addS(c.vel, n, T.SUSP * pen * dt);
    double vn = dot(c.vel, n);
    if (c.surface == BOUNCE && c.lock <= 0) {
      double out = std::max(T.BOUNCE_VEL, -vn * T.BOUNCE_REST);
      if (out > vn) addS(c.vel, n, out - vn);
      c.lock = T.BOUNCE_LOCK;
    } else if (vn < 0) addS(c.vel, n, -vn);
    double along = n.x * 0.0 + n.y * 1.0 + n.z * 0.0;
    if (along < T.STICK_TILT) {
      double sp = len(c.vel), f = std::min(1.0, (T.STICK_TILT - along) / 0.45) * std::min(1.0, sp / T.STICK_SPEED);
      addS(c.vel, n, -T.STICK_FORCE * f * dt);
    }
    double sp = len(c.vel), yaw = steerRate(T, sp) * c.steer;
    if (hb) yaw *= T.DRIFT_STEER_BONUS;
    yaw *= std::min(1.0, sp / 3.5);
    c.spin(n, -yaw * dt);
    double vL = dot(c.vel, c.fwd), a = 0;
    if (thr && brk) a = -T.BRAKE * 0.45;
    else if (thr) { double eng = T.ACCEL * (c.pad > 0 ? T.PAD_ACCEL_MULT : 1); a = (vL < -0.5 ? T.BRAKE : eng) * 1; }
    else if (brk) a = vL > 0.5 ? -T.BRAKE * 1 : -T.REVERSE_ACCEL * 1 * (vL > -T.REVERSE_MAX ? 1 : 0);
    else a = -jsign(vL) * std::min(T.COAST, fabs(vL) / dt);
    a -= jsign(vL) * T.DRAG * (wet ? T.WATER_DRAG : 1) * vL * vL;
    if (c.offroad) a -= jsign(vL) * T.OFFROAD_DRAG * fabs(vL);
    addS(c.vel, c.fwd, a * dt);
    double gk = c.offroad ? (hb ? C.offDrift : C.offGrip)
              : c.surface == ICE ? (hb ? C.iceDrift : C.ice) : (hb ? C.drift : C.grip);
    double vLat = dot(c.vel, c.right);
    addS(c.vel, c.right, -vLat * gk);
    c.alignUp(n, C.alignG);
  } else {
    c.air += dt;
    c.spin(c.up, -steerRate(T, len(c.vel)) * T.AIR_STEER * c.steer * dt);
    int pitch = (brk ? 1 : 0) - (thr ? 1 : 0);
    if (pitch) c.spin(c.right, pitch * T.AIR_PITCH * dt);
    else c.alignUp({0, 1, 0}, C.alignA);
    double vLat = dot(c.vel, c.right);
    addS(c.vel, c.right, -vLat * C.airGrip);
  }
  addS(c.pos, c.vel, dt);
  // walls: every contact this step summed, answered once
  double ax = 0, ay = 0, az = 0, deep = 0; int hits = 0; const double R = T.CAR_RADIUS, o0 = T.CAR_LEN / 2 - R;
  auto hit = [&](double nx, double ny, double nz, double d) { ax += nx * d; ay += ny * d; az += nz * d; if (d > deep) deep = d; hits++; };
  for (double o : {o0, -o0}) {
    V3 p = c.pos; addS(p, c.fwd, o);
    w.walls(p.x, p.y, p.z, R, hit);
    if (w.anySolid) w.moverWalls(tick, p.x, p.y, p.z, R, hit);
  }
  c.touched = hits > 0;
  if (hits) {
    double l = hyp3(ax, ay, az);
    if (l > 1e-6) {
      V3 d{ax / l, ay / l, az / l}; addS(c.pos, d, deep); double vn = dot(c.vel, d);
      if (vn < 0) {
        addS(c.vel, d, -vn * (1 + T.WALL_BOUNCE));
        double s = 1 - (1 - T.WALL_SCRUB) * std::min(1.0, -vn / 18); c.vel.x *= s; c.vel.y *= s; c.vel.z *= s;
      }
    }
  }
  double hard = T.MAX_SPEED * 1.7;
  if (c.vel.x * c.vel.x + c.vel.y * c.vel.y + c.vel.z * c.vel.z > hard * hard) {
    double l = 1 / len(c.vel); c.vel.x *= l; c.vel.y *= l; c.vel.z *= l; c.vel.x *= hard; c.vel.y *= hard; c.vel.z *= hard;
  }
  c.speed = len(c.vel);
  if (c.pos.y < w.killY) c.fell = true;
}

/// The gates, polled the way `Run.update` polls them: once a frame, two steps to a frame.
struct Prog { int ng = 0; bool has = false; double side = 0; };
static inline double sideOf(const Gate& g, const V3& p) { return (p.x - g.p.x) * g.f.x + (p.y - g.p.y) * g.f.y + (p.z - g.p.z) * g.f.z; }
static inline bool within(const World& w, const Gate& g, const V3& p) {
  // 5cm inside what the game allows, so that a lap never turns on a rounding
  double lx = (p.x - g.p.x) * g.r.x + (p.z - g.p.z) * g.r.z, dy = p.y - g.p.y;
  double l = (w.wide || !g.wl) ? 2.5 : 0, r = (w.wide || !g.wr) ? 2.5 : 0;
  return lx >= -g.hw - l + .05 && lx <= g.hw + r - .05 && dy > -2.45 && dy < w.ceil_ - .05;
}
/// 1 when a checkpoint was credited, 2 at the flag.
/// With `vel` and the step number `n` a checkpoint also has to satisfy `runcheck._crossings`, which
/// only has the ghost: one frame every 8 steps, and the frames either side of the line must both be
/// in the mouth. A lap that clips the edge of a gate between two frames is a lap the server refuses.
static inline int poll(const World& w, Prog& p, const V3& pos, const V3* vel = nullptr, int n = 0) {
  const Gate& g = w.gates[p.ng]; double s = sideOf(g, pos);
  if (fabs(s) > 20 || !within(w, g, pos)) { p.has = false; return 0; }
  bool cross = p.has && p.side < 0 && s >= 0; p.has = true; p.side = s;
  if (!cross) return 0;
  if (vel && p.ng + 1 < (int)w.gates.size()) {
    double back = ((n + 7) % 8 + 1) / 120., fwd = (7 - (n + 7) % 8) / 120.; V3 a = pos, b = pos; addS(a, *vel, -back); addS(b, *vel, fwd);
    if (!within(w, g, a) || !within(w, g, b)) return 0;
  }
  p.ng++; p.has = false;
  return p.ng == (int)w.gates.size() ? 2 : 1;
}
/// Where in the frame just run (positions a -> b -> c, ending at step `n`) the line was crossed, in ms.
static inline double finishMs(const World& w, const V3& a, const V3& b, const V3& c, int n) {
  const Gate& g = w.gates.back(); double sa = sideOf(g, a), sb = sideOf(g, b), sc = sideOf(g, c), dt = w.T.FIXED_DT * 1000;
  if (sb < 0 && sc >= 0) return n * dt - (1 - (-sb / (sc - sb))) * dt;
  if (sa < 0 && sb >= 0) return n * dt - (2 - (-sa / (sb - sa))) * dt;
  return n * dt;
}
