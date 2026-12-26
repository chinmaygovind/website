#!/usr/bin/env python3
"""A short vertical "Claude vs the record holder" film for each track.

    cd drive
    venv/bin/pip install -r requirements.txt playwright==1.66.1 numpy
    nice venv/bin/python driver/reels.py LAPS_DIR OUT_DIR [slug ...]

`LAPS_DIR` holds the search's `<slug>.json` laps (`ghost`, `time`, `verify`).
The other car is `tracks/<slug>/hotlap.json`. For each track it writes

    <slug>.mp4           1080x1920 H.264, the game's own sound, no music
    <slug>-preview.mp4   540x960, under 1.5MB, for a page with all of them on it
    <slug>.txt           the caption
    <slug>.json          what it was made from, so a second run skips it

**Files only.** Nothing here posts anything. The browser may talk to the server
this starts on 127.0.0.1 and to nothing else, and that server is given an empty
throwaway database, so neither the site nor its data is involved.

It is `tools/shoot_daily.py`'s method - the real page and its real replay, the
page's clock taken over, the sound rendered offline - with three differences:

* **Two laps on one clock**, handed straight to the page's own `startReplay`,
  so there is no race row to stage. `hotlap.json` keeps where the record's car
  was and not which way it faced, so its heading is the way it was moving and
  its tilt is the road's: **its slides are not shown**, and its wheels, lamps
  and smoke are guesses the replay makes from the motion.
* **A cut, not the lap**: the start, the stretch where Claude gains most, and
  the finish. The clock on screen is the lap's own, so a cut shows as a jump.
* **Cheap on software GL**: the picture is drawn once per film frame rather than
  once per camera step, at 720x1280 and scaled, and read straight off the canvas
  with the labels drawn on it rather than through a page screenshot.

The gap on screen is in time: how long after Claude the other car reaches the
spot Claude is at. "About" is where they are not in the same place at any time.

**A shortcut gets its own middle.** Where Claude's way is shorter than the other
car's (`shortcuts`), that is shown instead of the biggest gain: riding with
Claude through it, slowed down if it is quick, then again from above with the
road it missed marked and the other car still driving it.
Otherwise the camera rides with whichever car is behind,
so the other one is in front of it and both are in the picture.
"""

import argparse
import base64
import contextlib
import glob
import hashlib
import json
import math
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
DRIVE = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(DRIVE, "tools"))
sys.path.insert(0, DRIVE)

try:
    import numpy as np
    from playwright.sync_api import sync_playwright
except ImportError as e:
    raise SystemExit("reels.py needs playwright and numpy in drive/venv (they are not in "
                     "requirements.txt, the site does not use them): %s" % e)

import _shots  # noqa: E402
from _shots import GL_FLAGS, serving  # noqa: E402
from shoot_covers import _b64  # noqa: E402
from shoot_daily import CLOCK, OFFLINE_AUDIO, RENDER_AUDIO, SR, fmt  # noqa: E402
from shoot_video import FPS, PUMP, SUBSTEPS  # noqa: E402

VERSION = 5                       # bump to have every reel made again
W, H = 1080, 1920
HZ = 15                           # of the ghosts
HOLD, CARD = 0.9, 3.0             # seconds: on the grid, and the end card
START, GAIN, FINISH = 4.6, 8.0, 5.0
WARM = 1.4                        # run unseen before a cut, for the camera to settle
SAME = 14.0                       # units: the two cars in the same place
OVER = 0.5                        # past the second car's finish
PREVIEW_BYTES = 1.3e6

CLAUDE = dict(model="gt", body="#e8743b", livery="twin", stripe="#ffffff",
              finish="gloss", rim_style="mesh")
OTHER = dict(model="muscle", body="#2f7df6", livery="centre", stripe="#ffffff",
             finish="gloss", rim_style="spoke5")


# ---------------------------------------------------------------------------
# The two laps
# ---------------------------------------------------------------------------

def along(P, line, dist):
    """How far round the road each point of `P` is, and how far off it.

    The best path through the whole lap that never goes backwards, rather than
    the nearest road to each point: where a track passes over or beside itself
    the nearest road can be another part of the lap.
    """
    n, m = len(P), len(line)
    back = np.zeros((n, m), dtype=np.int32)
    cost = ((line - P[0]) ** 2).sum(1)
    cost[line.shape[0] // 4:] += 1e9          # a closed lap ends where it starts
    idx = np.arange(m)
    for i in range(1, n):
        low = np.minimum.accumulate(cost)
        back[i] = np.maximum.accumulate(np.where(cost <= low, idx, 0))
        cost = low + ((line - P[i]) ** 2).sum(1)
    k = np.zeros(n, dtype=int)
    k[-1] = m * 3 // 4 + int(np.argmin(cost[m * 3 // 4:]))
    for i in range(n - 1, 0, -1):
        k[i - 1] = back[i][k[i]]
    s = np.zeros(n)
    for i in range(n):                        # between stations, not on them
        best = None
        for a in (k[i] - 1, k[i]):
            if 0 <= a < m - 1:
                d = line[a + 1] - line[a]
                u = float(np.clip(np.dot(P[i] - line[a], d) / max(1e-9, d @ d), 0, 1))
                e = float(np.linalg.norm(line[a] + d * u - P[i]))
                if best is None or e < best[0]:
                    best = (e, dist[a] + u * (dist[a + 1] - dist[a]))
        s[i] = best[1]
    return np.maximum.accumulate(s), np.linalg.norm(line[k] - P, axis=1), k


def matched(cp, op):
    """When the other car was where Claude is, for each of Claude's frames, and
    how far apart the two places are.

    Off the two laps and not off the road: two cars that both leave it, as on
    Costco's open floor, are then still compared with each other.
    """
    t, off, _ = along(cp, op, np.arange(len(op)) / HZ)
    return t, off


def gap_curve(cp, ct, op, ot):
    """Seconds Claude is ahead at 60Hz on the lap's clock, and whether each is
    measured (True) or filled in between two that were."""
    at, off = matched(cp, op)
    ctime = np.arange(len(cp)) / HZ
    ok = (off < SAME) & (ctime > 0.8) & (ctime < ct - 0.4)
    t = np.concatenate([[0.0], ctime[ok], [ct]])
    v = np.concatenate([[0.0], (at - ctime)[ok], [ot - ct]])
    x = np.arange(0, max(ct, ot) + 2, 1 / 60)
    y = np.convolve(np.pad(np.interp(x, t, v), 12, mode="edge"), np.ones(25) / 25, "valid")
    y[x >= ct] = ot - ct
    sure = np.interp(x, ctime, np.convolve(ok, np.ones(9) / 9, "same")) > 0.3
    return y, sure | (x < 1.5) | (x > ct - 1.0)


def shortcuts(cp, op, line, dist, hw):
    """Where Claude goes a shorter way than the other car did: [dict], the one
    worth most first.

    `more` is how much further the other car went between the same two places,
    `skips` how much road Claude passed without driving it. They differ where
    the other car cut some of it as well.
    """
    cs, coff, ck = along(cp, line, dist)
    at, off = matched(cp, op)
    ot = np.arange(len(op)) / HZ
    run = lambda p: np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))])
    cd, od = run(cp), run(op)
    out, i, n = [], 1, len(cp)
    while i < n - 1:
        if off[i] < SAME and at[i + 1] - at[i] < 0.3:
            i += 1
            continue
        a, b = i, i + 1
        while a > 0 and (off[a] >= SAME or coff[a] > hw[ck[a]] + 1):
            a -= 1
        while b < n - 1 and (off[b] >= SAME or coff[b] > hw[ck[b]] + 1):
            b += 1
        # The step from one part of the road to the other can come a few frames
        # either side of the step in the other car's time.
        for j in range(max(0, a - 6), min(n - 1, b + 6)):
            if cs[j + 1] - cs[j] > 2 * (cd[j + 1] - cd[j]) + 25:
                a, b = min(a, j), max(b, j + 1)
        t0, t1 = float(at[a]), float(at[b])
        drove = cd[b] - cd[a]
        more = np.interp(t1, ot, od) - np.interp(t0, ot, od) - drove
        saved = (t1 - t0) - (b - a) / HZ
        if more > 40 and saved > 0.25:
            out.append(dict(a=a, b=b, t0=a / HZ, t1=b / HZ, h0=t0, h1=t1, s0=cs[a], s1=cs[b],
                            skips=cs[b] - cs[a] - drove, more=float(more), saved=saved))
        i = b + 1
    return sorted(out, key=lambda c: -c["saved"])


def facing(p, k, normal, air):
    """Nine-value frames for a lap that is positions only."""
    n = len(p)
    up = normal[k].copy()
    air = np.array(air[:n], dtype=bool)
    if air.any() and not air.all():             # carried across a jump, not read
        good = np.flatnonzero(~air)             # off road it is not touching
        up = np.stack([np.interp(np.arange(n), good, up[good, j]) for j in range(3)], 1)
    ker = np.array([1, 2, 3, 2, 1]) / 9.0
    sm = lambda a: np.stack([np.convolve(np.pad(a[:, j], 2, mode="edge"), ker, "valid")
                             for j in range(3)], 1)
    up = sm(up)
    v = sm(np.gradient(p, axis=0))
    out, last, q0 = [], None, None
    for i in range(n):
        u = up[i] / np.linalg.norm(up[i])
        if last is None or np.linalg.norm(v[i]) > 0.08:
            last = v[i]
        f = last - u * (last @ u)
        f /= np.linalg.norm(f) or 1
        r = np.cross(f, u)
        q = quat(np.stack([r, u, -f], 1))
        if q0 is not None and q @ q0 < 0:
            q = -q                              # the replay blends them by parts
        q0 = q
        out.append([*map(float, p[i]), *map(float, q), 2 if air[i] else 0, 1])
    return out


def quat(m):
    """A rotation matrix (columns are the axes) as x, y, z, w."""
    K = np.array([
        [m[0, 0] - m[1, 1] - m[2, 2], 0, 0, 0],
        [m[1, 0] + m[0, 1], m[1, 1] - m[0, 0] - m[2, 2], 0, 0],
        [m[2, 0] + m[0, 2], m[2, 1] + m[1, 2], m[2, 2] - m[0, 0] - m[1, 1], 0],
        [m[2, 1] - m[1, 2], m[0, 2] - m[2, 0], m[1, 0] - m[0, 1], np.trace(m)]]) / 3
    return np.linalg.eigh(K)[1][:, -1]


def roll_on(frames, ms, until):
    """The car carries on over the line and coasts, so it is not blinked out of
    the shot while the other one is still coming."""
    f = [list(x) for x in frames[:int(ms / 1000 * HZ) + 1]]
    a, b = np.array(f[-3][:3]), np.array(f[-1][:3])
    v = (b - a) / 2 * HZ
    n0 = len(f)
    while len(f) < until * HZ + 3:
        t = (len(f) - n0 + 1) / HZ
        f.append([*map(float, b + v * 3 * (1 - math.exp(-t / 3))), *f[n0 - 1][3:]])
    return f


def shot(a, b, ride, note=None, rate=1.0, view="chase", hide=(), join=False, tag=None):
    """One piece of film. `ride` is the car the camera is with, 0 for Claude;
    `join` carries straight on from the last one, at another speed perhaps."""
    return dict(a=float(a), b=float(b), ride=ride, note=note, rate=rate, view=view,
                hide=list(hide), join=join, tag=tag)


def behind(gap, a, b, ct):
    """Which car to ride with: the one that is behind for most of it, so that
    neither is behind the camera."""
    i = int(a * 60)
    return 0 if float(np.mean(gap[i:max(i + 1, int(min(b, ct) * 60))])) < 0 else 1


def finish(gap, ct, ot):
    """The run to the flag, or two of them when the cars are too far apart for
    one picture to hold both."""
    end = max(ct, ot) + OVER
    if abs(ot - ct) < 1.5:
        a = end - FINISH - OVER
        return [shot(a, end, behind(gap, a, end, ct), "To the finish")]
    first, last = (0, 1) if ct < ot else (1, 0)
    lo, hi = min(ct, ot), max(ct, ot)
    return [shot(lo - 2.6, lo + OVER, first, "To the finish"),
            shot(hi - min(2.2, hi - lo - OVER), hi + OVER, last,
                 "%.3fs later" % (hi - lo), hide=[first])]


def cut_shots(cuts, who):
    """The shortcut: with Claude through it, then again from above with the road
    it missed marked and the other car still on that road, then the next one."""
    best = next(c for c in cuts if c["saved"] > 0.8 * cuts[0]["saved"])
    rest = [c for c in cuts if c["t0"] > best["t1"] + 1 and c["saved"] > 0.5 * best["saved"]][:1]
    out = []
    for n, c in enumerate([best] + rest):
        both = c["skips"] - c["more"] > 30       # the other car cut some of it too
        near = 10 * round((c["more"] if both else c["skips"]) / 10)
        note = ("Claude leaves the road" if n == 0 else
                "And again: about %d units" % near)
        slow = 0.4 if c["t1"] - c["t0"] < 1.0 else 0.7 if c["t1"] - c["t0"] < 2.0 else 1.0
        say = None if slow == 1 else "slow motion"
        run = 1.6 if n == 0 else 1.1
        out.append(shot(c["t0"] - run, c["t0"] - 0.15, 0, "The shortcut" if n == 0 else note))
        out.append(shot(c["t0"] - 0.15, c["t1"] + 0.15, 0, note, rate=slow, join=True, tag=say))
        out.append(shot(c["t1"] + 0.15, c["t1"] + 1.0, 0, note, join=True))
        if n == 0:
            a, b = c["t0"] - 1.0, max(c["h1"], c["t1"]) + 0.5
            rate = max(1.0, round((b - a) / 7.0 * 2) / 2)
            out.append(shot(a, b, 0, "Claude skips about %d %sunits of road" % (
                near, "more " if both else ""), rate=rate, view="above",
                tag="again, from above" + (", %gx speed" % rate if rate > 1 else "")))
            out[-1]["cut"] = c
    return out


def plan(gap, sure, ct, ot, cuts=(), who=""):
    """The film: a list of `shot`s on the lap's clock."""
    end = max(ct, ot) + OVER
    if cuts:
        mid = cut_shots(cuts, who)
        head = min(3.2, mid[0]["a"] - 0.5)
        fin = finish(gap, ct, ot)
        fin[0]["a"] = max(fin[0]["a"], max(m["b"] for m in mid if m["view"] == "chase"))
        return [shot(0, head, behind(gap, 0, head, ct))] + mid + fin
    if end <= START + GAIN + FINISH + 4.5:
        spans = [(0.0, end, None)]              # short enough to show whole
    else:
        f0 = end - FINISH - OVER
        ts = np.arange(START + 0.5, f0 - GAIN, 0.1)
        won = [gap[int((t + GAIN) * 60)] - gap[int(t * 60)] for t in ts]
        t = float(ts[int(np.argmax(won))])
        most = "Claude gains %.2fs here" % max(won) if max(won) > 0.005 else None
        if sure[int(t * 60):int((t + GAIN) * 60)].mean() < 0.75:
            most = None                         # not a number to put in words
        spans = [(0.0, START, None), (t, t + GAIN, most), (f0, end, "To the finish")]
        # A jump of under a second or two reads as a fault, so it is filled in.
        if f0 - (t + GAIN) < 2:
            spans[1:] = [(t, end, most)]
        if t - START < 2:
            spans[:2] = [(0.0, spans[1][1], None)]
    return [shot(a, b, behind(gap, a, b, ct), note) for a, b, note in spans]


def overhead(points):
    """A camera high over `points`, near enough to fill the part of the frame
    that has no writing on it, and the height to slice the world off at."""
    P = np.array(points, float)
    mid = (P.min(0) + P.max(0)) / 2
    tan = math.tan(math.radians(50) / 2)        # up and down; the sides are 9/16 of it
    best = None
    for az in np.radians(np.arange(0, 360, 15)):
        pit = math.radians(66)
        back = np.array([math.cos(pit) * math.cos(az), math.sin(pit), math.cos(pit) * math.sin(az)])
        right = np.cross([0, 1, 0], back)
        right /= np.linalg.norm(right)
        up = np.cross(back, right)
        for d in np.arange(40, 900, 5):
            eye = mid + back * d
            q = P - eye
            z = -(q @ back)
            if z.min() < 12:
                continue
            x, y = q @ right / z / (tan * 9 / 16), q @ up / z / tan
            # Of the frame's height, from under the gap to above the caption.
            if np.ptp(x) < 1.6 and np.ptp(y) < 0.78:
                break
        else:
            continue
        if best is None or d < best[0]:
            # Slid so the middle of it is in the middle of the clear part.
            sx = (x.max() + x.min()) / 2 * tan * 9 / 16 * d
            sy = ((y.max() + y.min()) / 2 - 0.02) * tan * d
            eye = eye + right * sx + up * sy
            best = (d, eye, eye - back * d)
    _, eye, look = best
    return dict(eye=[*map(float, eye)], look=[*map(float, look)], near=2.0, top=float(P[:, 1].max() + 5), fov=50)


# ---------------------------------------------------------------------------
# The page
# ---------------------------------------------------------------------------

EXPOSE = "\nwindow.__reel = { S, startReplay, THREE };\n"

SETUP = r"""
async (a) => {
  const { S, startReplay } = window.__reel;
  document.head.insertAdjacentHTML('beforeend', `<style>
    body > *:not(#gl) { display: none !important; }
    @font-face { font-family:"RT"; font-weight:900;
                 src:url(data:font/woff2;base64,${a.font}) format("woff2"); }</style>`);
  await document.fonts.load('900 40px RT');
  // The effects and never the songs, which are other people's. Headless Chrome
  // says it has no focus, and the game goes quiet for that.
  document.hasFocus = () => true;
  S.sound.musicOn = false; S.sound.enabled = true;
  S.sound.start();
  if (S.sound._burst) {       // a noise from the unseen run-up to a cut is not in the film
    const burst = S.sound._burst.bind(S.sound);
    S.sound._burst = (...x) => { if (window.__rec) return burst(...x); };
  }
  // A puff every step is four a film frame, and they add up to a white slab.
  const puff = S.renderer.smoke.bind(S.renderer);
  let puffs = 0;
  S.renderer.smoke = (...x) => { if (puffs++ % (x[2] === 'dust' ? 40 : 10) === 0) puff(...x); };
  startReplay(a.cars, { title: 'reel' });
  S.watch.cars.forEach(c => c.view.setLabel(null));
  const gl = S.renderer.renderer, draw = gl.render.bind(gl);
  // One picture a film frame: the camera's other steps move it and draw nothing.
  // And the overhead shots' own camera, put in at the last moment.
  gl.render = (...x) => {
    if (!window.__draw) return;
    const v = window.__above, cam = S.renderer.camera;
    if (v && x[1] === cam) {
      cam.position.set(...v.eye); cam.up.set(0, 1, 0); cam.lookAt(...v.look);
      cam.near = v.near; cam.fov = v.fov; cam.updateProjectionMatrix(); cam.updateMatrixWorld();
      if (S.renderer.sky) S.renderer.sky.position.copy(cam.position);
    }
    else if (window.__clear && x[1] === cam) {
      // Off the road there are hillsides, and the chase camera goes through
      // them: come in along the line to the car until it can be seen.
      const T = window.__reel.THREE, v = S.watch.cars[S.watch.at].view.group;
      const from = v.position.clone().add(new T.Vector3(0, 1.6, 0).applyQuaternion(v.quaternion));
      const to = cam.position.clone().sub(from), far = to.length();
      const ray = new T.Raycaster(from, to.clone().normalize(), 0.5, far + 1);
      const hit = ray.intersectObject(S.renderer.trackGroup, true)
        .find(h => h.object.visible && h.object.isMesh && !h.object.material.transparent);
      const want = hit ? Math.max(3.2, hit.distance - 1) / far : 1;
      window.__k = Math.min(1, want < window.__k ? want : window.__k + (want - window.__k) * 0.08);
      if (window.__k < 0.999) {
        cam.position.copy(from).addScaledVector(to, window.__k); cam.updateMatrixWorld();
      }
    }
    draw(...x);
  };
  const cv = document.createElement('canvas');
  cv.width = a.w; cv.height = a.h;
  window.__cv = cv; window.__hud = a.hud;
  return [S.renderer.renderer.domElement.width, S.renderer.renderer.domElement.height];
}"""

CUT = r"""
(a) => {
  const { S } = window.__reel, w = S.watch, sc = S.renderer.scene, cam = S.renderer.camera;
  if (!window.__fog && sc.fog) window.__fog = { near: sc.fog.near, far: sc.fog.far, density: sc.fog.density };
  if (sc.fog) Object.assign(sc.fog, window.__fog, a.above
    ? (sc.fog.density != null ? { density: 0 } : { near: 1e5, far: 2e5 }) : {});
  window.__above = a.above || null; window.__paths = a.paths || null;
  // From above, the world is sliced level just over the cars: no roof, no road
  // overhead, and nothing half cut away.
  S.renderer.renderer.clippingPlanes = a.above
    ? [new window.__reel.THREE.Plane(new window.__reel.THREE.Vector3(0, -1, 0), a.above.top)] : [];
  window.__clear = !!a.clear; window.__k = 1;
  cam.near = 0.4; cam.updateProjectionMatrix();
  w.rate = 1; window.__up = null;
  w.at = a.ride; w.t = a.from; w.playing = a.from < a.to;
  w.cars.forEach(c => { c.prev = null; c.smooth = null; });
  S.renderer.started = false;
  window.__draw = false;
  // Facing the right way before easing begins, or a cut swings in from the last.
  const f = w.cars[w.at].g.at(a.from), T = window.__reel.THREE;
  const q = new T.Quaternion(f[3], f[4], f[5], f[6]).normalize();
  S.renderer.camFwd.set(0, 0, -1).applyQuaternion(q);
  S.renderer.camUp.set(0, 1, 0).applyQuaternion(q);
  const n = Math.max(30, Math.round((a.to - a.from) * 60));
  for (let i = 0; i < n; i++) window.__pump(a.from < a.to ? (a.to - a.from) * 1000 / n : 1000 / 60);
  w.t = a.to; window.__tags = null;
}"""

# One film frame: step, draw, label, and hand back a JPEG.
FRAME = r"""
(a) => {
  const { S, THREE } = window.__reel, w = S.watch, cam = S.renderer.camera, H = window.__hud;
  w.playing = !a.hold; w.rate = a.rate;
  // The record's car is see-through while the two are in the same place, as the
  // game draws a ghost, and solid once they are apart.
  const [C, O] = w.cars;
  const near = C.view.group.position.distanceTo(O.view.group.position);
  const op = Math.round((0.38 + 0.62 * Math.max(0, Math.min(1, (near - 2.5) / 3))) * 50) / 50;
  if (op !== window.__op) {
    for (const m of O.view._mats) {
      if (m.transparent !== (op < 1)) { m.transparent = op < 1; m.needsUpdate = true; }
      m.opacity = op;
    }
    window.__op = op;
  }
  for (let i = 0; i < a.sub; i++) { window.__draw = false;
    if (i === a.sub - 1) {
      window.__draw = !a.skip;
      const keep = S.renderer.renderer.render;
      S.renderer.renderer.render = (...x) => {
        a.hide.forEach(k => { w.cars[k].view.group.visible = false; });
        keep(...x);
      };
      window.__pump(a.ms / a.sub);
      S.renderer.renderer.render = keep;
    } else window.__pump(a.ms / a.sub);
  }
  if (a.skip) return '';
  const g = window.__cv.getContext('2d'), W = window.__cv.width, HH = window.__cv.height;
  g.imageSmoothingQuality = 'high';
  g.drawImage(S.renderer.renderer.domElement, 0, 0, W, HH);

  const F = (px) => { g.font = '900 ' + px + 'px RT'; };
  const box = (x, y, ww, h, r, c) => { g.fillStyle = c; g.beginPath(); g.roundRect(x, y, ww, h, r); g.fill(); };
  const INK = 'rgba(8,4,20,.66)', OR = '#ff9a5c', BL = '#7db4ff';
  const text = (s, x, y, px, c, al, max) => {
    F(px); while (max && g.measureText(s).width > max && px > 20) F(--px);
    g.textAlign = al || 'left'; g.textBaseline = 'middle'; g.fillStyle = c; g.fillText(s, x, y);
  };

  cam.updateMatrixWorld();
  const at = (q) => { const v = new THREE.Vector3(q[0], q[1], q[2]).project(cam);
                      return [(v.x + 1) / 2 * W, (1 - v.y) / 2 * HH]; };
  const path = (pts, col, px, dash) => {
    if (pts.length < 2) return;
    g.strokeStyle = col; g.lineWidth = px; g.lineCap = dash ? 'butt' : 'round'; g.lineJoin = 'round';
    g.setLineDash(dash || []); g.beginPath();
    pts.forEach((q, i) => { const [x, y] = at(q); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.stroke(); g.setLineDash([]);
  };
  // --- from above: the road that was missed, and the way each car went
  if (window.__paths && !a.card) {
    const P = window.__paths, upto = (l) => l.filter(q => q[3] <= w.t);
    path(P.skip, 'rgba(8,4,20,.55)', 30);
    path(P.skip, 'rgba(255,217,61,.85)', 16, [30, 16]);
    path(upto(P.b), 'rgba(125,180,255,.95)', 8);
    path(upto(P.a), 'rgba(255,154,92,1)', 10);
    w.cars.forEach((c, i) => {
      const [x, y] = at(c.view.group.position.toArray());
      g.fillStyle = i ? BL : OR; g.strokeStyle = '#fff'; g.lineWidth = 5;
      g.beginPath(); g.arc(x, y, 15, 0, 7); g.fill(); g.stroke();
    });
  }

  // --- names over the cars
  const tag = (c, name, col) => {
    const p = c.view.group.position.clone()
      .add(new THREE.Vector3(0, 1.9, 0).applyQuaternion(c.view.group.quaternion)).project(cam);
    if (p.z > 1 || !c.view.group.visible || Math.abs(p.x) > 1.02) return null;
    F(38);
    const ww = g.measureText(name).width + 36;
    return { x: (p.x + 1) / 2 * W, y: (1 - p.y) / 2 * HH, ww, name, col, d: c.view.group.position.distanceTo(cam.position) };
  };
  if (!a.card) {
    const T = [tag(C, H.a, OR), tag(O, H.b, BL)];
    const top = 560, low = 1500;
    const pos = T.map(t => t && ({ x: Math.max(t.ww / 2 + 16, Math.min(W - t.ww / 2 - 16, t.x)), y: t.y - 74 }));
    if (T[0] && T[1]) {
      // Never on top of each other: the car further off has its name higher, and
      // that only changes hands once it is clearly the other one.
      let up = window.__up; const dd = T[0].d - T[1].d;
      if (up == null || Math.abs(dd) > 1.5) up = window.__up = dd > 0 ? 0 : 1;
      if (Math.abs(pos[0].x - pos[1].x) < (T[0].ww + T[1].ww) / 2 + 14)
        pos[up].y = Math.min(pos[up].y, pos[1 - up].y - 66);
    }
    const was = window.__tags || [];
    pos.forEach((p, i) => {
      if (!p) return;
      if (was[i]) { p.lift = was[i].lift + ((T[i].y - p.y) - was[i].lift) * 0.3; p.y = T[i].y - p.lift; }
      else p.lift = T[i].y - p.y;
      p.y = Math.max(top, Math.min(low, p.y));
    });
    window.__tags = pos;
    T.forEach((t, i) => {               // both lines first, so neither crosses a name
      const p = pos[i]; if (!t || t.y <= p.y + 34) return;
      g.strokeStyle = t.col; g.lineWidth = 4; g.beginPath();
      g.moveTo(p.x, p.y + 26); g.lineTo(t.x, t.y - 4); g.stroke();
    });
    T.forEach((t, i) => {
      const p = pos[i]; if (!t) return;
      box(p.x - t.ww / 2, p.y - 28, t.ww, 56, 14, 'rgba(8,4,20,.78)');
      text(t.name, p.x, p.y + 2, 38, t.col, 'center');
    });
  }

  // --- the board across the top, clear of the app's own chrome
  if (!a.card) {
    F(50); const nm = H.track, w1 = g.measureText(nm).width;
    F(38); const w2 = g.measureText('drive.cgovind.com').width;
    const tw = w1 + w2 + 34 + 72;
    box((W - tw) / 2, 150, tw, 84, 18, INK);
    text(nm, (W - tw) / 2 + 36, 194, 50, '#ffd96b');
    text('drive.cgovind.com', (W + tw) / 2 - 36, 195, 38, '#fff', 'right');

    box(50, 250, W - 100, 178, 22, INK);
    text(H.a, 84, 298, 54, OR, 'left', 330);
    text(H.aSub, 84, 346, 30, '#fff', 'left', 330);
    text(a.aEnd || 'driving', 84, 392, 34, a.aEnd ? '#fff' : 'rgba(255,255,255,.55)');
    text(H.b, W - 84, 298, 54, BL, 'right', 330);
    text(H.bSub, W - 84, 346, 30, '#fff', 'right', 330);
    text(a.bEnd || 'driving', W - 84, 392, 34, a.bEnd ? '#fff' : 'rgba(255,255,255,.55)', 'right');
    text(a.clock, W / 2 - 98, 338, 72, '#fff');       // held still while it runs

    F(48); const gw = g.measureText(a.gap).width + 68;
    box((W - gw) / 2, 444, gw, 78, 18, a.lead > 0 ? '#c9521c' : a.lead < 0 ? '#1f5fd0' : INK);
    text(a.gap, W / 2, 485, 48, '#fff', 'center');
    if (a.tag) {
      F(36); const tw2 = g.measureText(a.tag).width + 48;
      box((W - tw2) / 2, 1376, tw2, 54, 14, 'rgba(8,4,20,.7)');
      text(a.tag, W / 2, 1405, 36, '#fff', 'center');
    }
    if (a.note) {
      F(46); while (g.measureText(a.note).width > W - 140) F(parseInt(g.font.slice(4)) - 1);
      const nw = g.measureText(a.note).width + 60;
      g.globalAlpha = a.noteOn;
      box((W - nw) / 2, 1440, nw, 80, 18, 'rgba(8,4,20,.78)');
      text(a.note, W / 2, 1482, 46, '#ffd96b', 'center', W - 140);
      g.globalAlpha = 1;
    }
  }
  if (a.card) card(a.card);
  function card(on) {
    g.globalAlpha = on;
    g.fillStyle = 'rgba(8,4,20,.74)'; g.fillRect(0, 0, W, HH);
    text(H.track, W / 2, 470, 124, '#fff', 'center', W - 120);
    text(H.verdict, W / 2, 610, 66, '#ffd96b', 'center', W - 120);
    const row = (y, n, s, t, c) => {
      box(70, y, W - 140, 170, 24, 'rgba(255,255,255,.09)');
      text(n, 110, y + 64, 62, c, 'left', 440);
      text(s, 110, y + 122, 34, '#fff', 'left', 520);
      text(t, W - 110, y + 86, 78, '#fff', 'right');
    };
    row(700, H.a, H.aLong, H.aTime, OR); row(890, H.b, H.bLong, H.bTime, BL);
    H.fine.forEach((s, i) => text(s, W / 2, 1130 + i * 50, 36, 'rgba(255,255,255,.85)', 'center', W - 120));
    text(H.url, W / 2, 1310, 52, '#fff', 'center', W - 120);
    g.globalAlpha = 1;
  }
  return window.__cv.toDataURL('image/jpeg', 0.93).slice(23);
}"""


def chrome():
    """Launch options, for a machine whose browser is not the build this
    playwright would download: any headless shell under its browsers folder."""
    root = os.environ.get("PLAYWRIGHT_BROWSERS_PATH")
    found = sorted(glob.glob(os.path.join(root, "chromium_headless_shell-*", "*",
                                          "chrome-headless-shell"))) if root else []
    return dict(args=GL_FLAGS, **({"executable_path": found[-1]} if found else {}))


def wire(page, base):
    """Only the server started here, with the page's module opened up."""
    def handler(route):
        url = route.request.url
        if not url.startswith((base + "/", "data:", "blob:")):
            return route.abort()
        if re.search(r"/static/js/game\.js", url):
            r = route.fetch()
            return route.fulfill(response=r, body=r.text() + EXPOSE)
        return route.continue_()
    page.route("**/*", handler)


def clock(t):
    t = max(0.0, t)
    return "%d:%04.1f" % (t // 60, math.floor(t % 60 * 10) / 10)


def film(browser, base, slug, name, lap, hot, dst, gl_w, look=0):
    ct, ot = lap["time"] / 1000.0, hot["time_ms"] / 1000.0
    who = hot.get("who") or "a player"
    record = hot.get("why") == "record"
    until = max(ct, ot) + OVER + 0.5
    secs = 60
    ctx = browser.new_context(viewport={"width": gl_w, "height": gl_w * 16 // 9},
                              service_workers="block")
    page = ctx.new_page()
    page.set_default_timeout(240000)
    wire(page, base)
    page.add_init_script(OFFLINE_AUDIO % (int(secs * SR), SR))
    wav = dst + ".wav"
    enc = None
    try:
        page.goto("%s/solo/%s" % (base, slug), wait_until="load")
        page.wait_for_function("() => window.__reel && window.__reel.S.built && window.__reel.S.car")
        page.wait_for_timeout(2500)                 # fonts, sponsor boards, textures
        page.evaluate(PUMP)
        page.evaluate(CLOCK)
        L = page.evaluate("""() => { const b = window.__reel.S.built;
          return { p: b.line.map(q => [...q.p, ...q.n, q.hw]), s: [...b.s] }; }""")
        A = np.array(L["p"], float)
        line, normal, hw, dist = A[:, :3], A[:, 3:6], A[:, 6], np.array(L["s"], float)
        cp = np.array([f[:3] for f in lap["ghost"]], float)
        op = np.array(hot["p"], float)
        gap, sure = gap_curve(cp, ct, op, ot)
        found = shortcuts(cp, op, line, dist, hw)
        for c in found:
            print("  %s: at %.1fs %.0f units of road skipped, %.0f shorter than %s, worth %.2fs" % (
                slug, c["t0"], c["skips"], c["more"], who, c["saved"]))
        shots = plan(gap, sure, ct, ot, found, who)
        other = facing(op, along(op, line, dist)[2], normal, hot["air"])
        won = ot - ct
        hud = dict(
            track=name, a="Claude", b=who, aSub="computer-driven",
            bSub="human, the record" if record else "human, saved lap",
            aLong="computer-driven, by an AI",
            bLong="human, the record" if record else "human, saved lap (not the record)",
            aTime=fmt(lap["time"]), bTime=fmt(hot["time_ms"]),
            verdict=("Claude by %.3fs" % won) if won > 0 else
                    ("%s by %.3fs" % (who, -won)) if won < 0 else "A dead heat",
            fine=["Both laps on the same clock",
                  "%s saved %s" % ("Record" if record else "Lap", day(hot["captured"]))]
                 if hot.get("captured") else ["Both laps on the same clock"],
            url="drive.cgovind.com/solo/" + slug)
        size = page.evaluate(SETUP, dict(
            font=_b64(os.path.join(DRIVE, "static", "fonts", "titillium-900.woff2")),
            w=W, h=H, hud=hud, cars=[
                dict(frames=roll_on(lap["ghost"], lap["time"], min(until, ct + 2)), hz=HZ, name="Claude",
                     color=CLAUDE["body"], livery=CLAUDE, ms=lap["time"], splits=lap["splits"]),
                dict(frames=roll_on(other, hot["time_ms"], min(until, ot + 2)), hz=HZ, name=who,
                     color=OTHER["body"], livery=OTHER, ms=hot["time_ms"])]))
        print("  %s: drawn at %dx%d, cuts %s" % (slug, *size, ", ".join(
            "%.1f to %.1f %s" % (c["a"], c["b"], "from above" if c["view"] == "above" else
                                 "behind " + (who if c["ride"] else "Claude")) for c in shots)), flush=True)

        secs = HOLD + sum((c["b"] - c["a"]) / c["rate"] for c in shots) + CARD
        rate = int(PREVIEW_BYTES * 8 / secs) - 54000         # the size is the requirement
        enc = None if look else subprocess.Popen(
            ["ffmpeg", "-v", "error", "-y", "-f", "image2pipe", "-c:v", "mjpeg",
             "-framerate", str(FPS), "-i", "-", "-c:v", "libx264", "-profile:v", "high",
             "-pix_fmt", "yuv420p", "-crf", "21", "-preset", "fast", "-r", str(FPS),
             "-an", dst + ".v.mp4",
             "-vf", "scale=540:960", "-c:v", "libx264", "-profile:v", "high",
             "-pix_fmt", "yuv420p", "-preset", "fast", "-b:v", str(rate),
             "-maxrate", str(int(rate * 1.6)), "-bufsize", str(rate * 3), "-r", str(FPS),
             "-an", dst + ".p.mp4"], stdin=subprocess.PIPE)
        n = 0

        jpg, stills = b"", []

        def shoot(t, hold=False, card=0.0, note=None, note_on=1.0, rate=1.0, hide=(), tag=None):
            nonlocal n, jpg
            g = float(gap[min(len(gap) - 1, int(max(0, t) * 60))])
            done = t >= max(ct, ot)
            if t >= ct:
                g = won
            shown = ("%.3f" if done else "%.2f") % abs(g)
            about = "" if done or t >= ct or sure[min(len(sure) - 1, int(max(0, t) * 60))] else "about "
            lead = 0 if float(shown) == 0 else (1 if g > 0 else -1)
            jpg = base64.b64decode(page.evaluate(FRAME, dict(
                skip=bool(look) and n % look != 0, hold=hold, rate=rate, hide=list(hide), tag=tag, ms=1000.0 / FPS, sub=1 if card else SUBSTEPS, card=card,
                clock=clock(min(t, max(ct, ot))), lead=lead, note=note, noteOn=note_on,
                gap="Level" if lead == 0 else "%s %s %s%ss" % (
                    "Claude" if lead > 0 else who, "wins by" if done else "ahead by", about,
                    shown),
                aEnd=fmt(lap["time"]) if t >= ct else None,
                bEnd=fmt(hot["time_ms"]) if t >= ot else None)))
            if not look:
                enc.stdin.write(jpg)
            elif jpg:
                stills.append(jpg)
            n += 1

        t0 = time.time()
        for i, c in enumerate(shots):
            a, b, note = c["a"], c["b"], c["note"]
            if not c["join"]:
                extra = {"clear": bool(found) and c["ride"] == 0 and c["view"] == "chase"}
                if c["view"] == "above":
                    k = c["cut"]
                    road = (dist >= k["s0"]) & (dist <= k["s1"])
                    skip = line[road]
                    trail = lambda p: [[*map(float, q), j / HZ] for j, q in enumerate(p)
                                       if a - 0.3 <= j / HZ <= b + 0.1]
                    extra = dict(above=overhead(np.concatenate([skip, cp[k["a"] - 8:k["b"] + 8]])),
                                 paths=dict(skip=skip.tolist(), a=trail(cp), b=trail(op)))
                page.evaluate("() => { window.__rec = false; }")
                page.evaluate(CUT, {"ride": c["ride"], "from": max(0.0, a - WARM), "to": a, **extra})
                page.evaluate("() => { window.__rec = true; }")
                since = 0.0
                # A caption is up for its first few seconds, or for all of a cut.
                stay = 2.4 if not found or i in (0, len(shots) - 1) else 99
            if i == 0:
                for _ in range(int(HOLD * FPS)):
                    shoot(0.0, hold=True, note="Same track, same start")
            count = int(round((b - a) / c["rate"] * FPS))
            for f in range(count):
                left = stay - since
                shoot(a + (f + 1) / count * (b - a), note=note if left > 0 else None,
                      note_on=min(1.0, max(0.05, left / 0.3)), rate=(b - a) * FPS / count,
                      hide=c["hide"], tag=c["tag"])
                since += 1 / FPS
        end = shots[-1]["b"]
        # Held, and drawn afresh only while the card fades in.
        fade = int(0.4 * FPS)
        for f in range(fade):
            shoot(end, hold=True, card=(f + 1) / fade, hide=shots[-1]["hide"])
        drawn = n
        for _ in range(0 if look else int(CARD * FPS) - fade):
            enc.stdin.write(jpg)
            n += 1
        if look:
            sheet(stills, dst + "-look.jpg")
            return None
        spent = time.time() - t0
        page.evaluate("() => { window.__audioT += %f; }" % CARD)
        with open(wav, "wb") as fh:
            fh.write(base64.b64decode(page.evaluate(RENDER_AUDIO)))
        err = page.evaluate("() => window.__err || null")
        if err:
            print("  ! page error: %s" % err)
        enc.stdin.close()
        if enc.wait():
            raise RuntimeError("ffmpeg could not write the frames")
        total = n / FPS
        ff("-i", wav, "-af", "atrim=0:%.3f,loudnorm=I=-14:TP=-1.5:LRA=11,"
           "afade=t=out:st=%.2f:d=0.6,apad" % (total, total - CARD),
           "-t", "%.3f" % total, "-ar", str(SR), dst + ".a.wav")
        for v, out, sound in ((".v.mp4", ".mp4", ["128k"]), (".p.mp4", "-preview.mp4", ["48k", "-ac", "1"])):
            ff("-i", dst + v, "-i", dst + ".a.wav", "-map", "0:v", "-map", "1:a", "-c:v", "copy",
               "-c:a", "aac", "-b:a", *sound, "-t", "%.3f" % total,
               "-movflags", "+faststart", dst + ".tmp.mp4")
            os.replace(dst + ".tmp.mp4", dst + out)
        return dict(frames=n, secs=round(total, 2), cuts=[[c["a"], c["b"], c["view"]] for c in shots],
                    skipped=[round(c["more"]) for c in found],
                    cut=next((c["note"] for c in shots if c["view"] == "above"), None),
                    per_frame=round(spent / drawn, 3), record=record, who=who)
    finally:
        if enc and enc.poll() is None:
            with contextlib.suppress(OSError):
                enc.stdin.close()
            enc.wait()
        ctx.close()
        for x in (".wav", ".a.wav", ".v.mp4", ".p.mp4", ".tmp.mp4"):
            with contextlib.suppress(FileNotFoundError):
                os.remove(dst + x)


def sheet(jpgs, out, cols=10, w=270):
    from io import BytesIO
    from PIL import Image
    h = w * 16 // 9
    im = Image.new("RGB", (cols * w, -(-len(jpgs) // cols) * h))
    for i, j in enumerate(jpgs):
        im.paste(Image.open(BytesIO(j)).resize((w, h)), (i % cols * w, i // cols * h))
    im.save(out, quality=90)


def ff(*args):
    p = subprocess.run(["ffmpeg", "-v", "error", "-y", *args], capture_output=True, text=True)
    if p.returncode:
        raise RuntimeError("ffmpeg: " + p.stderr[-1500:])


def day(iso):
    y, m, d = iso[:10].split("-")
    return "%s %d, %s" % ("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()[int(m) - 1], int(d), y)


def caption(name, slug, lap, hot, cut=None):
    record, who = hot.get("why") == "record", hot.get("who") or "a player"
    won = (hot["time_ms"] - lap["time"]) / 1000.0
    theirs = "%s's record" % who if record else "a saved lap by %s" % who
    head = ("Claude beats %s on %s by %.3fs" % (theirs, name, won) if won > 0 else
            "Claude chases %s on %s and misses by %.3fs" % (theirs, name, -won))
    notes = ["Claude's lap is computer-driven: an AI searched for it on the game's own physics."]
    if cut:
        notes.insert(0, cut + ".")
    if record:
        if hot.get("captured"):
            notes.append("The record is the one saved on %s." % day(hot["captured"]))
    else:
        notes.append("%s's lap is not the fastest on this track's board." % who)
    return ("%s\n\nClaude %s\n%s %s\n\n%s\n\nRace it yourself, free in your browser: "
            "drive.cgovind.com/solo/%s\n\n#racinggame #browsergame #indiegame #gaming #ai\n"
            % (head, fmt(lap["time"]), who, fmt(hot["time_ms"]), " ".join(notes), slug))


# ---------------------------------------------------------------------------

def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("laps")
    ap.add_argument("out")
    ap.add_argument("slugs", nargs="*")
    ap.add_argument("--force", action="store_true", help="make it again even if nothing changed")
    ap.add_argument("--slower", action="store_true", help="also film laps that did not beat the other car")
    ap.add_argument("--gl", type=int, default=720, help="width the game is drawn at, before scaling")
    ap.add_argument("--look", type=int, default=0, metavar="N",
                    help="no film: every Nth frame of it on one sheet, <slug>-look.jpg")
    args = ap.parse_args()
    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)
    slugs = args.slugs or sorted(f[:-5] for f in os.listdir(args.laps) if f.endswith(".json"))

    todo = []
    for slug in slugs:
        src = os.path.join(args.laps, slug + ".json")
        hotf = os.path.join(DRIVE, "tracks", slug, "hotlap.json")
        if not os.path.exists(src) or not os.path.exists(hotf):
            print("%s: skipped, no %s" % (slug, "human lap to race" if os.path.exists(src) else "lap"))
            continue
        with open(src) as f:
            lap = json.load(f)
        with open(hotf) as f:
            hot = json.load(f)
        if not (lap.get("verify") or {}).get("ok"):
            print("%s: skipped, the lap has not passed the anti-cheat" % slug)
            continue
        if lap["time"] >= hot["time_ms"] and not args.slower:
            print("%s: skipped, Claude is %.3fs slower" % (slug, (lap["time"] - hot["time_ms"]) / 1000))
            continue
        key = hashlib.sha256(json.dumps([VERSION, args.gl, lap["time"], lap["ghost"], hot],
                                        sort_keys=True).encode()).hexdigest()[:16]
        dst = os.path.join(out, slug)
        try:
            with open(dst + ".json") as f:
                same = json.load(f).get("key") == key
        except (OSError, ValueError):
            same = False
        if same and not args.force and not args.look and all(
                os.path.exists(dst + x) for x in (".mp4", "-preview.mp4", ".txt")):
            print("%s: up to date" % slug)
            continue
        todo.append((slug, lap, hot, key, dst))
    if not todo:
        return

    # Stopped from outside: close the browser and the server on the way out.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    import tracks as tracks_mod
    tmp = tempfile.mkdtemp(prefix="reels-")
    # Set, never inherited: with none, the app would open the site's shared file.
    os.environ["DATABASE_URL"] = "sqlite:///" + os.path.join(tmp, "empty.db")
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    # The app takes 5s to start, and over 40s with a search on every core.
    wait = _shots.wait_for_server
    _shots.wait_for_server = lambda url, timeout=0: wait(url, 240)
    failed = []
    try:
        with sync_playwright() as pw:
            for slug, lap, hot, key, dst in todo:
                t0 = time.time()
                name = tracks_mod.get(slug)["name"]
                # A browser and a server each, so one that dies costs one track.
                browser = pw.chromium.launch(**chrome())
                try:
                    with serving(port) as base:
                        made = film(browser, base, slug, name, lap, hot, dst, args.gl, args.look)
                    if not made:
                        continue
                    with open(dst + ".txt", "w") as f:
                        f.write(caption(name, slug, lap, hot, made["cut"]))
                    took = time.time() - t0
                    with open(dst + ".json", "w") as f:
                        json.dump(dict(made, key=key, slug=slug, name=name, claude_ms=lap["time"],
                                       other_ms=hot["time_ms"], took=round(took)), f, indent=1)
                    print("  %s: %.1fs film in %ds (%.2fs a frame), %.1f MB, preview %.2f MB" % (
                        slug, made["secs"], took, made["per_frame"],
                        os.path.getsize(dst + ".mp4") / 1e6,
                        os.path.getsize(dst + "-preview.mp4") / 1e6), flush=True)
                except Exception as e:
                    failed.append(slug)
                    print("  %s: FAILED: %s" % (slug, str(e)[:600]), flush=True)
                finally:
                    with contextlib.suppress(Exception):
                        browser.close()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    if failed:
        raise SystemExit("failed: " + " ".join(failed))


if __name__ == "__main__":
    main()
