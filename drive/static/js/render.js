// Everything you see. Deliberately plain: flat shading, no textures, no shadow
// maps, one merged mesh for the track. The look comes from the geometry and a
// two-colour sky, which is also why it holds 60fps on a laptop.
//
// The camera is the part worth reading. It orbits in the *car's* frame rather
// than the world's - its up vector and its idea of "behind" both come from the
// car - so a loop looks like a loop from the driver's seat instead of the world
// flipping over. Everything about it is exponentially smoothed, and the
// smoothing is frame-rate independent, so it never whips or judders. The two
// views you can hold a key for are the same orbit asked two questions: where the
// eye sits, and which way it looks.

import * as THREE from './vendor/three.module.js';
import { mulberry, MeshBuf } from './trackmesh.js';

const BRAKE_OFF = 0x521218;
const BRAKE_ON = 0xff2b2b;
// The colour the record is drawn in on the medals card, and so the only colour
// the record's own badge can be. Kept in step with `garage.RECORD_GREEN` by
// `test_garage.py`, because a badge in a different green from the record it is
// about is a badge about nothing.
const RECORD_GREEN = 0x55e08a;
// What each badge is drawn in. Its own colour each, so the mark says what kind of
// thing was earned and not merely that something was: a gold sunburst for having
// won everything, bronze steps for having been on a lot of podiums, the record's
// own green for the three that are about records.
const BADGE_COLOR = {
  laurel: RECORD_GREEN,
  crown: RECORD_GREEN,
  chevrons: RECORD_GREEN,
  sunburst: 0xe8c34a,      // gold
  podium: 0xc98b4b,        // bronze
  ribbon: 0xd8dee8,        // road grey
  shield: 0xc9ced6,        // silver
  newyear: 0xffbe28,       // the 2027, lit gold
  hundred: 0xffffff,       // the 100 itself; its ring is a rainbow until a color is picked
  // The one badge that is two colours. Its dark squares take the colour - so a
  // picked colour gives you red-and-white checkers - and the light ones are always
  // white, because a chequered flag with two custom colours is not one.
  checkers: 0x141821,
};
const CHECKER_LIGHT = 0xf2f4f8;
// How see-through a car is when it is not something you can hit. The ghost, a
// replay and a rival you are about to drive through are all the same statement
// - this car is not solid - so they are one number rather than three amounts
// of see-through.
const GHOST_OPACITY = 0.42;

/**
 * A livery, from whatever the caller had.
 *
 * **A bare colour string is still a livery**, and that is not a courtesy - it is
 * what keeps every path that predates the garage working untouched: a ghost from
 * the board, a car in a replay saved last month, a rival on a client that has
 * not reloaded. Those all hand over a hex string and get exactly the car Drive
 * has always drawn them.
 *
 * Every `null` below means "whatever the renderer did before anybody could
 * choose", not a colour that happens to match - so an account with no garage row
 * is byte-identical to one from before the garage existed, rather than merely
 * similar. `test_garage.py` pins that from the Python side and
 * `test_garage_js.py` from this one.
 */
function liveryOf(spec) {
  if (spec == null || typeof spec === 'string') spec = { body: spec || '#8899aa' };
  const body = new THREE.Color(spec.body || '#8899aa');
  const trim = spec.trim ? new THREE.Color(spec.trim) : body.clone().multiplyScalar(0.55);
  return {
    body, trim,
    glass: new THREE.Color(spec.glass || 0x2b3240),
    rim: new THREE.Color(spec.rim || 0xc9ced6),
    // **Whether a rim colour was chosen at all**, which the resolved colour above
    // cannot answer because it has a default baked into it. It is what lets
    // `stock` have a paintable outer lip without every car in the game growing
    // one: no colour, no lip, and an untouched car is byte-identical to the car
    // it was before this existed. The other five styles have a rim face whatever
    // you do, so it only ever decides anything for stock.
    rimSet: spec.rim != null,
    stripe: spec.stripe ? new THREE.Color(spec.stripe) : trim.clone(),
    finish: spec.finish || 'matte',
    livery: spec.livery || 'none',
    rimStyle: spec.rim_style || 'stock',
    // The cabin's own colour, or null for "the same as the body". Replaced the
    // `two_tone` boolean, which could only put the roof in the *trim* colour - so a
    // two-tone was always spoiler-coloured, and a white roof on a red car with a
    // black wing was not expressible at all.
    roof: spec.roof ? new THREE.Color(spec.roof) : null,
    // `null` means the badge's own colour (`BADGE_COLOR`), which is what keeps a
    // record's badge green for anybody who has not gone looking for the picker.
    badgeColor: spec.badge_color ? new THREE.Color(spec.badge_color) : null,
    badge: spec.badge || 'none',
    // Which body, out of `CAR_BODIES`. Anything unknown is the classic car.
    model: spec.model || 'classic',
    // The decoration: Christmas lights ('white', 'color', 'golden', `lightString`)
    // or 'sparklers'. Or 'off'.
    lights: spec.lights || 'off',
    // What it leaves in the air behind it: 'none' or 'confetti'.
    trail: spec.trail || 'none',
    // What stands on the roof: 'none', 'party' or 'imperial' (`roofHat`).
    hat: spec.hat || 'none',
  };
}

// How the paint catches the light. Matte is `MeshLambertMaterial`, which is what
// every car was until now and so is the only one that may be the default.
//
// The other three are `MeshPhongMaterial` and deliberately **not**
// `MeshStandardMaterial`: standard needs an environment map to read as metal and
// without one it goes flat and dark, and there is no env map here on purpose -
// the whole look is flat shading and no textures. Phong's specular highlight is
// the honest way to say "shiny" in a scene lit by one sun and a hemisphere.
//
// **A specular alone is not enough, and the reason is the look.** This car is
// `flatShading: true` boxes lit by one directional light, so a face has one
// normal and the specular term is *constant across it*: nothing travels, nothing
// reflects, and the whole of what a shiny finish did was make a sunlit panel
// slightly lighter. Four finishes that differ only in how much lighter are four
// finishes nobody can tell apart, which is what they were.
//
// So each one also says what it does to **the paint**. Metal is lighter and
// less saturated than the same colour in flat paint; pearl is lighter still with
// a colour that is not quite the one underneath it. Those are the differences the
// eye actually uses on a real car, they survive flat shading because they are in
// the albedo rather than in the lighting, and they leave the colour recognisably
// the one you picked.
//
// `mat` and `paint` are separate keys because `mat()` spreads its half straight
// into the material options, and a stray `lighten` on a `MeshPhongMaterial` is
// junk three.js would silently keep.
const FINISH = {
  // Untouched, and it has to be: `matte` is the default, so a car wearing it
  // must come out byte-identical to a car from before finishes existed.
  matte:    null,
  // **Wet paint, and not merely a harder highlight.** Gloss carries the whole idea
  // of a shiny car on its own now that metallic and pearl are gone, and a specular
  // on a flat-shaded face is a uniform brightening that is easy to miss - so it
  // deepens and enriches the colour as well, which is what wet paint actually does
  // to it. Darker rather than lighter, deliberately: lighter is what metallic was,
  // and the two would have been the same finish again.
  gloss:    { mat: { shininess: 110, specular: 0x8b9096 },
              paint: { darken: 0.13, saturate: 0.22 } },
  // **These two are set against each other, not against matte.** Telling either
  // from a flat car was the easy half; the pair started out both "a bit lighter
  // and slightly off-hue" and were nearly indistinguishable *from one another*,
  // which is a finish with two names. So metallic went less pale and more grey
  // and pearl went the other way: on a #3d8bfd body they are now #6893d3 (steel)
  // against #85aafe (pale and bright), which reads at a glance.
  // **Retired, and kept anyway.** Neither is offered any more - `garage.FINISHES`
  // is two, so `validate` turns a posted one into matte - but a *stored replay*
  // carries the livery it was driven in, unvalidated, and a replay is a record of
  // an afternoon. Deleting these would repaint every car in every race recorded
  // before today, which is the same rule that keeps a replay's livery stored with
  // it rather than looked up.
  // **The four earned ones, each different in a way flat shading keeps.** Chrome
  // is nearly silver with your colour only as a tint, and a hard white
  // highlight. Rusted is dull and browned. Glow lights itself, so a face in
  // shadow stays bright, which on a night track reads as neon. Radiant shifts
  // hue face by face with the angle you see it at, so the facets flash colours
  // as the car turns: the one finish the low-poly look helps rather than hides.
  chrome:   { mat: { shininess: 240, specular: 0xffffff },
              paint: { lighten: 0.5, desat: 0.72 } },
  rusted:   { mat: { shininess: 3, specular: 0x0c0c0c },
              paint: { desat: 0.6, tint: 0x8a4320, amt: 0.84, darken: 0.1 } },
  glow:     { mat: { shininess: 60, specular: 0x555a60 }, glow: 1.25,
              paint: { saturate: 0.45 } },
  radiant:  { mat: { shininess: 140, specular: 0xffffff }, irid: true },
  metallic: { mat: { shininess: 190, specular: 0xcfd4dc },
              paint: { lighten: 0.10, desat: 0.38 } },
  pearl:    { mat: { shininess: 120, specular: 0xf2e6ff },
              paint: { lighten: 0.22, tint: 0xc9b6ff, amt: 0.30 } },
};

// One soft round spot, white in the middle to nothing at the edge, shared by
// every glowing car and tinted per car by its material colour.
let _glowTex = null;
function glowTexture() {
  if (_glowTex) return _glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  _glowTex = new THREE.CanvasTexture(c);
  return _glowTex;
}

// The radiant finish: after lighting, each face's colour is pushed round
// the hue wheel by how edge-on it is to the camera. Flat shading gives one
// normal per face, so it is one colour per facet, which is the look.
function iridesce(m) {
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>', `
      float iriF = 1.0 - abs(dot(normal, normalize(vViewPosition)));
      vec3 iriS = 0.5 + 0.5 * cos(6.2831 * (iriF * 1.1 + vec3(0.0, 0.33, 0.67)));
      outgoingLight = mix(outgoingLight, outgoingLight * iriS * 1.9, 0.75);
      #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => 'radiant';
}

// Under the water of a track whose road goes beneath it (`Water.submerged`):
// every lit or unlit mesh is tinted by how much water lies between it and the
// camera along the view ray - so from above the road fades out with depth, and
// from below distance is murk - and anything under the surface gets caustics.
// Patched only on such a track; `uSubOn` switches it off again on the next.
const SUB_FRAG = `
if (uSubOn > 0.5) {
  float cy = cameraPosition.y, fy = vSubW.y, sd = distance(cameraPosition, vSubW);
  float path = 0.0;
  if (cy < uSubY && fy < uSubY) path = sd;
  else if (fy < uSubY) path = sd * (uSubY - fy) / max(cy - fy, 1e-3);
  else if (cy < uSubY) path = sd * (uSubY - cy) / max(fy - cy, 1e-3);
  if (fy < uSubY) {
    vec2 q = vSubW.xz * 0.16;
    float ca = sin(q.x + sin(q.y * 1.3 + uSubT * 0.9) + uSubT * 0.4);
    float cb = sin(q.y * 1.1 + sin(q.x * 0.8 - uSubT * 0.7) - uSubT * 0.3);
    float cs = pow(1.0 - abs(ca + cb) * 0.5, 8.0);
    gl_FragColor.rgb += vec3(0.75, 0.95, 1.0) * cs * 0.35 * exp(-(uSubY - fy) / 22.0);
  }
  gl_FragColor.rgb = mix(gl_FragColor.rgb, uSubFog, 1.0 - exp(-path * uSubK));
}`;
// How fast the water swallows light, per unit of path: ~150 units to murk.
const SUB_K = 0.02;
function submerge(m, U) {
  if (!m || m.userData.sub || !(m.isMeshBasicMaterial || m.isMeshLambertMaterial
      || m.isMeshStandardMaterial || m.isMeshPhongMaterial)) return;
  m.userData.sub = true;
  const prev = m.onBeforeCompile, prevKey = prev && m.customProgramCacheKey;
  m.onBeforeCompile = (sh, r) => {
    if (prev) prev.call(m, sh, r);
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSubW;')
      .replace('#include <fog_vertex>', `#include <fog_vertex>
        { vec4 sw = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          sw = instanceMatrix * sw;
        #endif
          vSubW = (modelMatrix * sw).xyz; }`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vSubW;
        uniform float uSubOn, uSubY, uSubT, uSubK;
        uniform vec3 uSubFog;`)
      .replace('#include <fog_fragment>', '#include <fog_fragment>\n' + SUB_FRAG);
  };
  m.customProgramCacheKey = () => (prevKey ? prevKey.call(m) : '') + '|sub';
  m.needsUpdate = true;
}

const _paint = new THREE.Color();
const WHITE = new THREE.Color(0xffffff);
const _grey = new THREE.Color();
const _tint = new THREE.Color();

/**
 * The colour a finish paints itself in, given the colour you chose.
 *
 * Applied to the body and the trim and to **nothing else** - see the two calls.
 * Not folded into `mat()`, because the decal material is painted too and is
 * `0xffffff` with `vertexColors`: a pearl tint applied there would multiply
 * every stripe and every badge on the car by a lilac, which is not what "my
 * paint is pearl" means.
 *
 * `L.body` itself is never touched, so the swatch in the garage and the dot on
 * the minimap still show the colour that was chosen rather than the colour the
 * finish made of it.
 */
function paintOf(color, finish) {
  const p = (FINISH[finish] || {}).paint;
  if (!p) return color;
  _paint.copy(color);
  // Toward white, which is the whole of what "lighter" means here - a metallic
  // is a pale version of its own colour and not a different hue.
  if (p.lighten) _paint.lerp(WHITE, p.lighten);
  // Toward its own grey, keeping the luminance it just gained. Flake scatters
  // light back at every angle, and the visible result of that is a colour with
  // the chroma knocked out of it rather than a brighter one.
  if (p.desat) {
    const g = _paint.r * 0.299 + _paint.g * 0.587 + _paint.b * 0.114;
    _paint.lerp(_grey.setRGB(g, g, g), p.desat);
  }
  // Away from white, which deepens a colour without moving its hue - the mirror of
  // `lighten` and the reason gloss cannot be mistaken for the metallic that was
  // here.
  if (p.darken) _paint.multiplyScalar(1 - p.darken);
  // Away from its own grey, which is `desat` run backwards: wet paint reads as more
  // of the colour it is, not less.
  if (p.saturate) {
    const g = _paint.r * 0.299 + _paint.g * 0.587 + _paint.b * 0.114;
    _paint.lerp(_grey.setRGB(g, g, g), -p.saturate);
  }
  if (p.tint) _paint.lerp(_tint.setHex(p.tint), p.amt);
  // Cloned: the scratch colour is reused on the next call, and the caller is
  // handing this straight to a material that keeps it.
  return _paint.clone();
}

/**
 * The face of a wheel, as one geometry.
 *
 * Everything is white: the colour comes from the material, so all five styles
 * share this code and a rim colour is a material change rather than a rebuild of
 * the buffer. Drawn in the wheel's own frame (X is the axle), a hair proud of
 * the tyre's outer face so it cannot z-fight with it.
 */
function rimGeometry(style) {
  const buf = new MeshBuf();
  const R = 0.40, W = 0.012, C = 0xffffff;
  // The centre boss, common to every style: a short polygon disc.
  const disc = (radius, seg) => {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      buf.tri([W, 0, 0],
              [W, Math.sin(a0) * radius, Math.cos(a0) * radius],
              [W, Math.sin(a1) * radius, Math.cos(a1) * radius], C);
    }
  };
  // One spoke: a thin slab from the boss out to the rim, at `ang`.
  const spoke = (ang, half) => {
    const s = Math.sin(ang), c = Math.cos(ang);
    const p = (r, t) => [W, s * r - c * t, c * r + s * t];
    buf.quad(p(0.10, -half), p(R, -half), p(R, half), p(0.10, half), C);
  };
  const ring = (seg, inner) => {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const P = (a, r) => [W, Math.sin(a) * r, Math.cos(a) * r];
      buf.quad(P(a0, inner), P(a1, inner), P(a1, R), P(a0, R), C);
    }
  };
  if (style === 'stock') {
    // **A lip and nothing else** - no boss, no spokes. Stock is the plain
    // cylinder the wheel has always been, and the point of this is that its
    // outer edge can be painted, not that it quietly becomes a fifth wheel
    // design. Drawn at all only when a rim colour was actually chosen, so an
    // untouched car is exactly the car it was: see `hasRim`.
    ring(16, R - 0.045);
  } else if (style === 'dish') {
    disc(R, 16);                                   // solid: a moon disc
  } else if (style === 'mesh') {
    ring(16, R - 0.05); disc(0.13, 12);
    for (let i = 0; i < 10; i++) spoke((i / 10) * Math.PI * 2, 0.018);
  } else if (style === 'forged') {
    ring(16, R - 0.04); disc(0.14, 12);
    for (let i = 0; i < 5; i++) {                  // split five: paired blades
      const a = (i / 5) * Math.PI * 2;
      spoke(a - 0.14, 0.030); spoke(a + 0.14, 0.030);
    }
  } else {                                         // spoke5, and the fallback
    const n = style === 'spoke6' ? 6 : 5;
    ring(16, R - 0.04); disc(0.13, 12);
    for (let i = 0; i < n; i++) spoke((i / n) * Math.PI * 2, 0.055);
  }
  return buf.toGeometry();
}

// **A vertex colour is not a hex colour.** three.js has colour management on:
// `new THREE.Color(0x55e08a)` is read as sRGB and converted into the linear
// working space, and the renderer encodes back to sRGB on the way out, so a
// `Color` round-trips and comes out as the value you typed. A raw colour
// *attribute* is assumed to already be linear and gets only the encode out - so
// writing 0x55e08a straight into one draws it as roughly 0x9cf0c0, a pale wash
// instead of the record green.
//
// Every decal on the car goes through here, which means **a stripe now matches
// the swatch it was picked from**. It did not before: stripe colours were written
// raw and drew about twice as bright as the chip in the garage. That was liveable
// while a stripe was any old colour, and stopped being liveable when a badge had
// to be recognisably *bronze* rather than recognisably tan.
//
// `MeshBuf` itself is deliberately left alone. The twelve track palettes were
// picked by eye against the unmanaged pipeline, so "fixing" it there would restyle
// every track in the game; the car's decals are a different consumer of the same
// buffer and are the only ones that have to match a managed colour.
const _lin = new THREE.Color();

function linear(hex) {
  _lin.setHex(hex);
  return (Math.round(_lin.r * 255) << 16) | (Math.round(_lin.g * 255) << 8)
       | Math.round(_lin.b * 255);
}

/**
 * Every decal on the car - stripes and the badge - as one `MeshBuf`, or null.
 *
 * **One buffer, so a badge is free.** It used to be its own mesh with its own
 * material, which is a whole draw call for a shape the size of a hand; folded in
 * here it costs nothing at all, because a badge *is* a decal on the bonnet in
 * exactly the way a stripe is.
 *
 * Decals sit `LIFT` above the panel they decorate. That number is the whole of
 * why this is not a texture: at this scale a hundredth of a unit is invisible
 * and is far more than enough to keep two coplanar surfaces from tearing into
 * each other, and the renderer has no textures anywhere else.
 *
 * `fade` is the reason all of this goes through `MeshBuf` rather than a handful
 * of boxes: the buffer carries a colour per vertex, so a gradient is a lerp
 * written into the attribute and costs nothing. A texture would have been the
 * only other way, in a renderer whose entire look is that it has none.
 */
/**
 * The three decal surfaces of a lofted body, in the shape `decalMesh` already
 * draws with: `deck`/`roof` take x in the classic car's units (0.94 is the edge
 * of its bonnet, 0.76 of its roof) and scale them to the loft's width at each
 * z; `flank` lies between the sill and the shoulder. All three follow the
 * surface from station to station, so a stripe goes over a sloping bonnet and
 * down a fastback rather than floating off it.
 */
function loftDecals(buf, K, LIFT) {
  const at = (list, z, f) => {
    if (z <= list[0][0]) return f(list[0]);
    for (let i = 0; i + 1 < list.length; i++) {
      const a = list[i], b = list[i + 1];
      if (z <= b[0]) {
        const t = (z - a[0]) / (b[0] - a[0] || 1), A = f(a), B = f(b);
        return A.map((v, k) => v + (B[k] - v) * t);
      }
    }
    return f(list[list.length - 1]);
  };
  const cuts = (list, z0, z1) =>
    [z0, ...list.map((s) => s[0]).filter((z) => z > z0 && z < z1), z1];
  const face = (a, b, c, d, color, dir) => {
    for (const [p, q, r] of [[a, b, c], [a, c, d]]) {
      const ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2];
      const vx = r[0] - p[0], vy = r[1] - p[1], vz = r[2] - p[2];
      const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      if (n[0] * dir[0] + n[1] * dir[1] + n[2] * dir[2] >= 0) buf.tri(p, q, r, color);
      else buf.tri(p, r, q, color);
    }
  };
  const B = K.body, C = K.cabin;
  const top = (z) => at(B, z, (s) => [s[9], s[10]]);
  const deck = (x0, x1, z0, z1, color) => {
    z0 = Math.max(z0, K.nose); z1 = Math.min(z1, K.tail);
    if (z1 <= z0) return;
    const zs = cuts(B, z0, z1);
    const P = (x, z) => { const [y, w] = top(z); return [x / 0.94 * w * 0.96, y + LIFT, z]; };
    for (let i = 0; i + 1 < zs.length; i++) {
      face(P(x0, zs[i]), P(x1, zs[i]), P(x1, zs[i + 1]), P(x0, zs[i + 1]), color, [0, 1, 0]);
    }
  };
  const roof = (x0, x1, z0, z1, color) => {
    for (let i = 0; i + 1 < C.length; i++) {
      if (C[i][5][0] === 'g') continue;
      const a = Math.max(z0, C[i][0]), b = Math.min(z1, C[i + 1][0]);
      if (b - a < 0.02) continue;
      const seg = [C[i], C[i + 1]];
      const P = (x, z) => {
        const [y, w] = at(seg, z, (c) => [c[3], c[4]]);
        return [x / 0.76 * w * 0.94, y + LIFT, z];
      };
      face(P(x0, a), P(x1, a), P(x1, b), P(x0, b), color, [0, 1, 0]);
    }
  };
  const flank = (z0, z1, _y0, _y1, color) => {
    let spans = [[Math.max(z0, K.fz0), Math.min(z1, K.fz1)]];
    for (const [g0, g1] of K.gaps) {
      spans = spans.flatMap(([a, b]) => [[a, Math.min(b, g0)], [Math.max(a, g1), b]]);
    }
    const P = (z, t, sx) => {
      const [x1, y1, xb, yb] = at(B, z, (s) => [s[4], s[3], s[6], s[5]]);
      const u = 0.12 + 0.76 * t;
      return [sx * (x1 + (xb - x1) * u + LIFT * 1.5), y1 + (yb - y1) * u, z];
    };
    for (const [a, b] of spans) {
      if (b - a <= 0.05) continue;
      const zs = cuts(B, a, b);
      for (let i = 0; i + 1 < zs.length; i++) {
        for (const sx of [1, -1]) {
          face(P(zs[i], 0, sx), P(zs[i], 1, sx), P(zs[i + 1], 1, sx), P(zs[i + 1], 0, sx),
               color, [sx, 0, 0]);
        }
      }
    }
  };
  return { deck, roof, flank, badgeY: (z) => top(z)[0] + 2 * LIFT };
}

function decalMesh(L, K = CLASSIC_PANEL) {
  const striped = L.livery && L.livery !== 'none';
  // The 2027 is lit and has a height, so it is not a decal: see `raisedYear`.
  const badged = L.badge && L.badge !== 'none' && L.badge !== 'newyear' && L.badge !== 'hundred';
  if (!striped && !badged) return null;
  const buf = new MeshBuf();
  const S = linear(L.stripe.getHex()), B = linear(L.body.getHex());
  const LIFT = 0.01;
  // The two panels a stripe can lie on, from the chassis boxes above, and **the
  // extent of each of them**. These are named rather than typed out at each case
  // because they are not free numbers - they are the bonnet and the roof, and
  // when either of those changed shape every literal that quietly encoded the old
  // one became a stripe running off the end of the panel it decorates. Both have
  // moved once already: the bonnet now reaches the nose at -2.2 because the body
  // does, and the roof starts at -0.15 because the front of the cabin became a
  // raked windscreen. Written out, the roof stripes hung half a unit past the
  // front of the roof, floating in the air over the screen.
  const DECK = K.deck + LIFT, ROOF = K.roof + LIFT;
  const NOSE = K.nose, TAIL = K.tail;       // the bonnet, end to end
  const RF = K.rf, RB = K.rb;               // the roof, front and back
  // Every x below was written for the classic car's 0.94 deck and 0.76 roof, so
  // another body scales them to its own panels. Exactly 1 on the classic car.
  const KD = K.dw / 0.94, KR = K.rw / 0.76;
  // **The third panel: the car's sides.** Added because two of the liveries can
  // only be themselves with it. A hoop that stops at the roofline is not a hoop,
  // and a car painted in halves along a line nobody can see from beside it is
  // not painted in halves - which is what both of them were.
  //
  // `FX` is the flank plane, `FY0`/`FY1` its top and bottom. Inset a little
  // inside the `lower` box's own 0.005..0.555 so a decal cannot hang over the
  // edge onto the underside or up over the deck, where it would read as a fold.
  const FX = K.fx + LIFT;
  const FY0 = K.fy0, FY1 = K.fy1;
  // The middle of the car, derived rather than typed so it follows the bonnet.
  // `halves` splits here, which is the only split worth calling halves: at the
  // windscreen's foot it was 28% of the car, and the name is a claim about
  // proportion. The stretch from here forward to the cabin passes under the
  // screen and the cabin and simply is not seen, which is what happens to every
  // full-length stripe already.
  const MID = K.mid == null ? (NOSE + TAIL) / 2 : K.mid;
  // Wound anticlockwise seen from above, so `computeVertexNormals` gives these
  // an upward normal. The obvious order is the other one and it is silently
  // wrong: the decal still draws, and it is lit from underneath, so a bright
  // stripe comes out as a dark smear on the one surface the sun is hitting.
  let deck = (x0, x1, z0, z1, color) => {
    x0 *= KD; x1 *= KD; z1 = Math.min(z1, TAIL);
    if (z1 > z0) buf.quad([x0, DECK, z0], [x0, DECK, z1], [x1, DECK, z1], [x1, DECK, z0], color);
  };
  let roof = (x0, x1, z0, z1, color) => {
    if (!K.rw) return;                      // an open car has no roof to paint
    x0 *= KR; x1 *= KR;
    buf.quad([x0, ROOF, z0], [x0, ROOF, z1], [x1, ROOF, z1], [x1, ROOF, z0], color);
  };
  /**
   * Both sides at once, wound so each one's normal points *out of* the car.
   *
   * Which is the same trap the two above carry a warning about, arrived at from
   * a new direction: the winding that lights the right flank correctly lights
   * the left one from inside the bodywork, so the two cannot share an order -
   * they are mirror images. Getting it wrong is silent in the same way. The
   * decal draws, and one side of the car is a bright stripe while the other is a
   * dark smear.
   */
  const side = (z0, z1, y0, y1, color) => {
    buf.quad([FX, y0, z0], [FX, y1, z0], [FX, y1, z1], [FX, y0, z1], color);
    buf.quad([-FX, y0, z1], [-FX, y1, z1], [-FX, y1, z0], [-FX, y0, z0], color);
  };
  // Clipped to the body's own side and cut round any wheel standing in it; the
  // classic car has neither, so it is the one quad it always was.
  let flank = (z0, z1, y0, y1, color) => {
    let spans = [[Math.max(z0, K.fz0), Math.min(z1, K.fz1)]];
    for (const [g0, g1] of K.gaps) {
      spans = spans.flatMap(([a, b]) => [[a, Math.min(b, g0)], [Math.max(a, g1), b]]);
    }
    for (const [a, b] of spans) if (b - a > 0.05) side(a, b, y0, y1, color);
  };

  // Wrapped, because a badge with no livery still wants a buffer - the whole
  // point of folding them together is that either one alone is enough to be worth
  // a mesh, and neither costs a second one.
  let badgeY = DECK + LIFT;
  if (K.loft) ({ deck, roof, flank, badgeY } = loftDecals(buf, K, LIFT));
  if (striped) {
    switch (L.livery) {
      case 'centre':
        deck(-0.17, 0.17, NOSE, TAIL, S); roof(-0.17, 0.17, RF, RB, S); break;
      case 'twin':
        for (const x of [-0.42, 0.14]) {
          deck(x, x + 0.28, NOSE, TAIL, S); roof(x, x + 0.28, RF, RB, S);
        }
        break;
      case 'band':
        deck(-0.45, 0.45, NOSE, TAIL, S); roof(-0.45, 0.45, RF, RB, S); break;
      // **Across the car rather than along it, and now actually across it.** This
      // used to be a full-width band on the deck at z 0.35..0.85 plus the *whole*
      // roof. The cabin stands on the deck from -0.15 to 0.9 and is 1.55 wide
      // against the body's 1.9, so all the band ever showed was two strips of deck
      // 0.175 wide either side of the roof: what you saw was a painted roof with a
      // pair of tabs beside it, which is not a hoop by any reading.
      //
      // A band at one z up the flank, over the roof and down the other side is the
      // thing the name always meant. The deck between flank and cabin stays bare at
      // that z because the cabin is standing on it, which is what a real hoop does
      // too.
      case 'hoop': {
        const H0 = K.hoop - 0.2, H1 = K.hoop + 0.2;
        roof(-0.76, 0.76, H0, H1, S); flank(H0, H1, FY0, FY1, S); break;
      }
      // The front half of the car in the second colour, **sides included**. It used
      // to be the bonnet alone, painted full-width back to z 0.05 - which put the
      // line where the two colours meet underneath the windscreen, so all you could
      // see was a car with a differently coloured bonnet and no join anywhere. With
      // the flanks the join is a vertical line down the middle of the side, which is
      // the thing that makes a two-tone read as one.
      //
      // Not the front *face*: the headlights sit 0.01 proud of it and a decal there
      // would be coplanar with their lenses and z-fight them.
      case 'halves':
        deck(-0.94, 0.94, NOSE, MID, S); flank(NOSE, MID, FY0, FY1, S); break;
      case 'pinstripe':                     // gated: two hairlines, deliberately fine
        for (const x of [-0.5, 0.44]) {
          deck(x, x + 0.06, NOSE, TAIL, S); roof(x, x + 0.06, RF, RB, S);
        }
        break;
      case 'fade': {
        // Baked into the vertices: nose in the stripe colour, tail in the body's.
        // Lerped between the *managed* colours and linearised after, not between
        // `S` and `B` - those are already linear, and reading one back in through
        // `THREE.Color` would convert it a second time and bend the ramp.
        const N = 10, LEN = TAIL - NOSE;
        for (let i = 0; i < N; i++) {
          const z0 = NOSE + (LEN * i) / N, z1 = NOSE + (LEN * (i + 1)) / N;
          const c = L.stripe.clone().lerp(L.body, i / (N - 1));
          deck(-0.94, 0.94, z0, z1, linear(c.getHex()));
        }
        break;
      }
      default: break;
    }
  }

  if (badged) {
    const own = BADGE_COLOR[L.badge];
    // **A badge sits a second `LIFT` up, above the stripes and not level with
    // them.** Every decal here clears the *bodywork* by `LIFT`, which is what
    // stops a stripe tearing into the panel it is painted on - but the badge is
    // on the bonnet and so are `centre`, `twin`, `band`, `halves`, `fade` and
    // `pinstripe`, so drawn at the same y the badge was coplanar with whichever
    // of those was under it. Two coplanar surfaces is exactly the case `LIFT`
    // exists for, arriving from the other direction: it was the badge and the
    // stripe tearing into *each other*, which at speed reads as the badge
    // flickering on and off rather than as z-fighting.
    //
    // A hundredth again is invisible from any angle and is the whole fix. The
    // ordering is not arbitrary either - a badge is a thing bolted onto the
    // paint, so it belongs on top of the paint.
    badgeShape(buf, L.badge, badgeY, K.bz, K.bk,
               linear(L.badgeColor ? L.badgeColor.getHex()
                                   : (own == null ? RECORD_GREEN : own)), K.bface);
  }
  // A livery or badge value this renderer has never heard of - a client that has
  // not reloaded since the vocabulary grew - draws nothing rather than an empty
  // mesh with a material attached to it.
  return buf.pos.length ? buf : null;
}

// Where the badge sits and how big it is. The clear bonnet is the stretch ahead
// of the windscreen's foot, z -1.7 to -0.75, so this is its middle.
//
// **`STRETCH` is the one number here that is not about the shape.** A badge lies
// flat on the bonnet and the camera you actually see it from is behind and above,
// so everything is foreshortened along z - the axis the icons treat as up. Drawn
// square, a crown came out as a blob and a podium's three steps read as one
// smear, because the whole of what distinguishes them is height. So the icons are
// described square and stretched along z on the way out, which is a single number
// rather than a bias baked into eight sets of coordinates.
//
// **Which way is up: toward the tail.** A badge on a bonnet is read by somebody
// standing in front of the car, the way every real one is - so the top of the icon
// has to be the end nearest the windscreen. Pointing it at the nose instead put
// every badge upside down to anyone looking at the front of the car, which is the
// only angle a hood badge is really *for*.
// The two are set together, and the ceiling is the bonnet: it is 1.88 across and
// only 0.95 long, so the *length* is what binds. A round badge stretched to appear
// square therefore tops out at 0.95 long and 0.95/1.28 wide, and these are that
// with a little margin. Going wider is free and going longer is not.
const BADGE_Z = -1.2, BADGE_RAD = 0.34, STRETCH = 1.28;
const TAU = Math.PI * 2;

/**
 * One badge, drawn flat on the bonnet, in icon coordinates.
 *
 * `u` is right across the car and `v` is **up toward the nose**, so a shape
 * described the way you would sketch it comes out the right way up to the driver
 * and to the chase camera looking down at the bonnet.
 *
 * `tri2` fixes its own winding, and that is deliberate rather than lazy. A decal
 * wound the wrong way still draws and is lit from underneath, so it comes out as
 * a dark smear on the one surface the sun is hitting - and seven hand-drawn
 * shapes made of arcs and fans is a lot of chances to get an order backwards for
 * no gain. Describing the corners is the interesting part; their order is not.
 */
// `face`, when a body has one ([z, y]), stands the badge upright on a front face
// at that z and height instead of laying it on the bonnet: the box truck's
// bonnet is a short slope, and its grille is where a badge goes on a truck.
function badgeShape(buf, badge, y, bz, bk, C, face = null) {
  // Icon space is **as the badge is read**, and both axes are mapped for that
  // rather than one. A badge on a bonnet is read from in front of the car, and the
  // front camera sits at negative z looking toward +z - so its screen-right is
  // world **-x**, not +x. Sending `u` straight through therefore mirrored every
  // chiral shape: the laurel's numeral came out as a back-to-front 1, and it is the
  // only badge in the case that can show it, because the other seven are all
  // symmetric about their own centreline. `v` is negated for the matching reason
  // one step further on (`BADGE_Z + v`, tail-up).
  //
  // So: in here, +u is right and +v is up, *from the reading position*. Anything
  // added later can be described the way it would be drawn on paper.
  const P = ([u, v]) => {
    if (face) return [-u * bk, face[1] + v * bk, face[0]];
    const z = bz + v * STRETCH * bk;
    return [-u * bk, typeof y === 'function' ? y(z) : y, z];
  };
  const tri2 = (a, b, c, color) => {
    const A = P(a), B = P(b), D = P(c);
    // The y of (B-A) x (D-A), in **world** space rather than in icon space. That
    // matters: icon-space handedness depends on which way `P` maps v, so the
    // icon-space test silently inverted the moment the badges were turned round to
    // face the front of the car, and every one of them would have gone dark.
    const ny = face ? (B[1] - A[1]) * (D[0] - A[0]) - (B[0] - A[0]) * (D[1] - A[1])
                    : (B[2] - A[2]) * (D[0] - A[0]) - (B[0] - A[0]) * (D[2] - A[2]);
    const col = color == null ? C : color;
    if (ny >= 0) buf.tri(A, B, D, col);
    else buf.tri(A, D, B, col);
  };
  const quad2 = (a, b, c, d, color) => {
    tri2(a, b, c, color); tri2(a, c, d, color);
  };
  const ring = (r, a) => [Math.cos(a) * r, Math.sin(a) * r];
  const R = BADGE_RAD;

  switch (badge) {
    // A closed wreath of leaves with a 1 standing in it. Closed rather than the
    // two open sprigs a laurel usually is, because at this size the gap at the top
    // read as a broken circle rather than as two branches.
    //
    // **One continuous scalloped ring**, not nine separate leaves. Separate leaves
    // were tried twice - as triangles and as four-cornered leaf shapes - and both
    // times the gaps between them were bigger than the leaves at this size, so it
    // came out as a scatter of green specks rather than as a wreath. A ring whose
    // outer edge rises and falls in nine lobes reads as foliage *and* reads as a
    // ring, which is the thing that has to survive being small.
    case 'laurel': {
      const SEG = 36, LOBES = 9, R0 = R * 0.60;
      const out = (a) => R * (0.84 + 0.16 * Math.abs(Math.sin(a * LOBES / 2)));
      const lobe = (a) => [Math.cos(a) * out(a), Math.sin(a) * out(a)];
      for (let i = 0; i < SEG; i++) {
        const a0 = (i / SEG) * TAU, a1 = ((i + 1) / SEG) * TAU;
        quad2(ring(R0, a0), ring(R0, a1), lobe(a1), lobe(a0));
      }
      // The numeral, narrow and tall so it stays a 1 rather than a blob: a stem,
      // the little flag off the top left, and a foot.
      quad2([-0.030, -0.10], [0.030, -0.10], [0.030, 0.17], [-0.030, 0.17]);
      tri2([-0.085, 0.085], [-0.030, 0.085], [-0.030, 0.17]);
      quad2([-0.080, -0.15], [0.080, -0.15], [0.080, -0.10], [-0.080, -0.10]);
      break;
    }
    // **All sixteen squares, in two colours.** The light ones used to be bare
    // bodywork, which is cheaper and is not a chequered flag: on a white car it was
    // half a flag, and on a green one it was green-and-green. So the dark squares
    // take the badge's colour and the light ones are always white - a flag with two
    // custom colours is not the thing the flag means.
    case 'checkers': {
      const W = R * 0.42;
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          const u0 = -2 * W + c * W, v0 = 2 * W - (r + 1) * W;
          // `+ 1` compensates for `P` mirroring u: without it the flag comes out
          // with the light and dark squares swapped, which is still a chequered
          // flag but is a visual change nobody asked for.
          quad2([u0, v0], [u0 + W, v0], [u0 + W, v0 + W], [u0, v0 + W],
                (r + c + 1) % 2 ? linear(CHECKER_LIGHT) : C);
        }
      }
      break;
    }
    case 'chevrons': {
      const W = R * 0.82, H = 0.15, T = 0.075;
      for (let k = 0; k < 3; k++) {
        const v0 = -0.2 + k * 0.145;
        quad2([-W, v0], [0, v0 + H], [0, v0 + H - T], [-W, v0 - T]);
        quad2([0, v0 + H], [W, v0], [W, v0 - T], [0, v0 + H - T]);
      }
      break;
    }
    // **Two pieces with the paint between them: the circlet, then the crest.**
    //
    // Getting here took three goes and the history is the useful part. It was a
    // thin band with three narrow spikes standing off it, on the theory that "the
    // gaps are the crown" - and the gaps *were* wide, but they were gaps between
    // three separate triangles and a bar, so it read as three trees on a wire
    // rather than as one object. What made that hard to see from inside the code is
    // foreshortening: the front camera sits at a pitch of 0.14, so the v axis is
    // squashed hard on screen and a band 0.09 of icon space tall came out a couple
    // of pixels thick. **A band has to be thick in v to be a band at all** - the
    // axis that reads as height is the one the camera has almost none of.
    //
    // Welding the two together fixes the "unconnected" complaint and loses the
    // badge: a crown is only a crown because of the *line* between its band and its
    // points, and in one colour there is no line, so band-plus-points is a
    // silhouette with three bumps on it, which is a row of hills. So the line is a
    // **gap**, the trick the shield already uses. Two deliberate pieces read as one
    // object; four incidental ones read as a mistake, which is what the spikes were.
    //
    // **And then it is curved, which is the thing that finally made it a crown
    // rather than a diagram of one.** Three straight-sided triangles on a straight
    // bar is heraldry drawn with a ruler. Two curves do the work:
    //
    // - **`arc`**, a shallow rise toward the middle that the whole badge is built
    //   against - both edges of the circlet, the crest's base, and every tip. A
    //   flat band is a bar; a band that lifts in the middle is something that goes
    //   round a head. It costs the badge nothing in width and about `BOW` in
    //   height, which is why `HI` came down to pay for it.
    // - **concave flanks on the tines.** Each span of the top edge is eased with a
    //   square rather than a straight line, which is flat where it leaves a notch
    //   and steep as it reaches a tip - so a valley is a rounded scoop and a point
    //   is a point. Straight lines between the same control points give a zigzag,
    //   and a zigzag with the tips foreshortened is a row of shark's teeth.
    //
    // Both are sampled rather than analytic, because everything here is triangles:
    // `SEG` per span is what makes a curve a curve instead of a chamfer.
    case 'crown': {
      const W = R * 0.78;
      const BOT = -0.34, RIM = -0.17;       // the circlet, bottom and top
      const FOOT = -0.10;                   // the crest's base, above the gap
      const HI = 0.28, LO = 0.20, NOTCH = 0.01;
      const BOW = 0.05;                     // how much the arc lifts at the middle
      const SEG = 8;
      // Held to the same ceiling as everything else: the clear bonnet runs to
      // v 0.35, and `HI + BOW` is 0.33.
      const arc = (u) => BOW * (1 - (u / W) * (u / W));

      // The circlet: a strip of quads between two copies of the arc, so the band
      // keeps one thickness the whole way round rather than tapering at the ends.
      for (let i = 0; i < SEG * 2; i++) {
        const u0 = -W + (i / SEG) * W, u1 = -W + ((i + 1) / SEG) * W;
        quad2([u0, BOT + arc(u0)], [u1, BOT + arc(u1)],
              [u1, RIM + arc(u1)], [u0, RIM + arc(u0)]);
      }

      // The crest, as one block so the three tines share a continuous base - the
      // notches stop at `NOTCH`, well above `FOOT`, which is what stops them being
      // three separate spikes again.
      const key = [[-W, FOOT], [-2 * W / 3, LO], [-W / 3, NOTCH], [0, HI],
                   [W / 3, NOTCH], [2 * W / 3, LO], [W, FOOT]];
      const base = (u) => FOOT + arc(u);
      for (let k = 0; k < key.length - 1; k++) {
        const [ua, va] = key[k], [ub, vb] = key[k + 1];
        // Eased from whichever end of this span is *lower*, so the curve is flat
        // in the valley and steep at the tip whichever way the edge is climbing.
        const up = vb > va;
        const at = (t) => {
          const s = up ? t : 1 - t;
          return (up ? va : vb) + Math.abs(vb - va) * s * s;
        };
        for (let i = 0; i < SEG; i++) {
          const t0 = i / SEG, t1 = (i + 1) / SEG;
          const u0 = ua + (ub - ua) * t0, u1 = ua + (ub - ua) * t1;
          const b0 = base(u0), b1 = base(u1);
          const c0 = at(t0) + arc(u0), c1 = at(t1) + arc(u1);
          // The outer spans start (or finish) *on* the base, so the end sample of
          // each is a trapezoid with no height - emitted as a quad it carries a
          // **zero-area** triangle, which has no normal and therefore no facing at
          // all. `test_every_decal_faces_away_from_the_car` is what says so, and
          // it is silent to look at: the thing draws and nothing is wrong.
          const f0 = Math.abs(c0 - b0) < 1e-9, f1 = Math.abs(c1 - b1) < 1e-9;
          if (f0 && f1) continue;
          if (f0) tri2([u0, b0], [u1, b1], [u1, c1]);
          else if (f1) tri2([u0, b0], [u1, b1], [u0, c0]);
          else quad2([u0, b0], [u1, b1], [u1, c1], [u0, c0]);
        }
      }
      break;
    }
    // **Three bars on a common baseline**, in the order a podium is: second on the
    // left, first in the middle and tallest, third on the right and shortest.
    //
    // This went the long way round. Bars were the first attempt and were rejected
    // as "a bar chart", then it was a staircase, then three discs of different
    // *sizes* on the reasoning that a decal lying flat has no up in it and size is
    // the one thing foreshortening keeps. Two things were wrong with that. The
    // discs read as three dots and not as a podium at all, so the cleverness bought
    // nothing; and the premise was overstated - the axis is squashed, not gone, and
    // three bars sharing one baseline are read as a group by their *tops*, which is
    // exactly the comparison a podium is. It reads as a bar chart because a podium
    // and a bar chart are the same picture.
    //
    // The bars are separated (the gap is a third of a bar) rather than touching, or
    // the three tops read as one stepped block.
    case 'podium': {
      const W = R * 0.80, BW = 0.144, GAP = 0.056, BASE = -0.26;
      // Left to right *as read*, which is what icon space means here - so this
      // list is the order somebody standing at the nose sees.
      const TOPS = [0.10, 0.26, 0.00];      // 2nd, 1st, 3rd
      for (let k = 0; k < 3; k++) {
        const l = -W + k * (BW + GAP), r = l + BW;
        quad2([l, BASE], [r, BASE], [r, TOPS[k]], [l, TOPS[k]]);
      }
      break;
    }
    case 'sunburst': {
      const R0 = R * 0.33, N = 12, HALF = 0.055, HUB = R * 0.30;
      for (let i = 0; i < N; i++) {
        const a = (i / N) * TAU;
        tri2(ring(R0, a - HALF), ring(R0, a + HALF), ring(R, a));
      }
      for (let i = 0; i < 10; i++) {
        tri2([0, 0], ring(HUB, (i / 10) * TAU), ring(HUB, ((i + 1) / 10) * TAU));
      }
      break;
    }
    // A road going away from you: a tapering strip with a dashed centre line. The
    // first go was a winding one, a sine narrowing as it went, and at this size it
    // read as a squiggle - the curve ate the taper, and the taper is the only thing
    // saying "distance". Straight and tapered says it in one shape, and the dashes
    // are what stop it reading as an arrowhead.
    // Drawn as its *markings* rather than as its surface - two edge lines
    // converging away from you and a dashed centre line - because the badge is one
    // colour, and a solid road with dashes painted on it in the same colour is a
    // solid road. Converging lines are also what actually says distance; the first
    // go filled the whole strip in and read as an arrowhead.
    // **It converges toward the nose, not toward the windscreen.** It was the other
    // way, which is the road you have already driven receding behind you - and every
    // other badge here faces the reader, so a vanishing point pointing away from
    // them was the one shape on the car aimed at nobody. Narrow end at the bottom
    // as read, wide end at the top, so it opens out toward you.
    case 'ribbon': {
      const BOT = -0.24, TOP = 0.26, WB = 0.06, WT = 0.21;
      const vAt = (t) => BOT + (TOP - BOT) * t;
      // The markings widen with the road, or the near end is a thick stub on a
      // hairline and the taper stops reading as distance.
      const wAt = (t) => 0.020 + 0.030 * t;
      const strip = (t0, t1, at, scale) => {
        const w0 = wAt(t0) * scale, w1 = wAt(t1) * scale;
        quad2([at(t0) - w0, vAt(t0)], [at(t0) + w0, vAt(t0)],
              [at(t1) + w1, vAt(t1)], [at(t1) - w1, vAt(t1)]);
      };
      for (const side of [-1, 1]) {
        strip(0, 1, (t) => side * (WB + (WT - WB) * t), 1);
      }
      for (let i = 0; i < 4; i++) {
        strip(i / 4 + 0.05, (i + 1) / 4 - 0.11, () => 0, 0.85);
      }
      break;
    }
    // A crest: flat across the top, shoulders, and a point at the bottom. Chosen
    // for its silhouette being the crown's turned upside down - flat top and one
    // point below against a spiked top and a flat base - which is about as far
    // apart as two shapes get while both still reading as heraldry.
    case 'shield': {
      // A crest, drawn as **two** pieces with the paint showing between them: the
      // chief across the top and the field under it. As one solid outline it was
      // the only badge here with no internal structure at all - a grey blob, which
      // a screenshot from the front is the only thing that says out loud. The split
      // is a *gap* rather than a second colour on purpose: `checkers` needing two
      // is an exception the flag forces, not a pattern to spread, and a gap keeps
      // the whole badge one recolourable thing.
      const W = R * 0.62, TOP = 0.26, WAIST = -0.02, TIP = -0.30;
      const CHIEF = 0.15, GAP = 0.055;      // GAP is wide for the usual reason
      // The silhouette tapers from TOP to WAIST, so both pieces have to read off
      // the same edge or the crest comes out as a box sitting on a spade.
      const hw = (v) => W * (1 - 0.14 * (TOP - v) / (TOP - WAIST));
      quad2([-W, TOP], [W, TOP], [hw(CHIEF), CHIEF], [-hw(CHIEF), CHIEF]);
      const F = CHIEF - GAP;
      quad2([-hw(F), F], [hw(F), F], [hw(WAIST), WAIST], [-hw(WAIST), WAIST]);
      tri2([-hw(WAIST), WAIST], [hw(WAIST), WAIST], [0, TIP]);
      break;
    }
    default: break;
  }
}

// ---------------------------------------------------------------------------
// The bodies
// ---------------------------------------------------------------------------
// **Every car is drawn and none of them is simulated.** The physics car is the
// same 3.4-long box under all of them (`tuning.py`), and contact is two 1.25
// spheres along it, so a body may fill about 3.9 x 2.4 before rivals visibly
// sink into each other ahead of the bump. Nothing here may be read by `Car`.
//
// A body is **lofted**: a list of cross-sections down the car, joined face to
// face. A body station is `[z, y0,w0, y1,w1, yb,wb, yf,wf, yt,wt]` - five
// points up the right-hand side, mirrored: the bottom corner, the top of the
// sill, the shoulder (the widest line), the crown of the wing, and the edge of
// the bonnet or deck. Over a wheel the sill is pulled in under the tyre and the
// shoulder pushed out over it, which is what makes an arch with the tyre in it
// rather than a block with a wheel stuck through it. A crown higher than the
// deck between them is a bonnet sitting down between its wings.
//
// The greenhouse is a second loft on top, `[z, yB,wB, yT,wT, flags]`, whose
// two flag letters say what the segment *to the next station* is made of, top
// then sides: `g` glass, `r` the roof colour, `b` the body colour. So a
// windscreen is a `gg` segment, a roof `rg`, a van's cargo box `rb`.
//
// `parts` are the small things - wings, splitters, mirrors, lamps - as convex
// side-profile prisms `[material, [[z, y]...], hw, cx]`, a pair at +-cx when
// cx is given. -z is the nose and y = 0 the road, as for the classic car.
const CLASSIC_PANEL = {
  deck: 0.555, roof: 1.03, nose: -1.7, tail: 1.7, rf: -0.15, rb: 0.9,
  dw: 0.94, rw: 0.76, fx: 0.95, fy0: 0.03, fy1: 0.53, hoop: 0.4, mid: null,
  fz0: -Infinity, fz1: Infinity, gaps: [], bz: BADGE_Z, bk: 1,
};

function car(spec) {
  const wheels = spec.wheels.flatMap((w) =>
    [[w.zf, true], [w.zr, false]].filter(([z]) => z != null)
      .map(([z, front]) => ({ r: w.r, w: w.w, x: w.x, z, front })));
  const panel = Object.assign({ fz0: -Infinity, fz1: Infinity, mid: 0, bk: 1,
    deck: 0, roof: 0, rf: 0, rb: 0, dw: 1, rw: 0, fx: 1, fy0: 0, fy1: 0 }, spec.panel);
  if (spec.body) {
    // A lofted car: its liveries are laid on the loft itself (`decalMesh`).
    const cab = spec.cabin || [];
    const painted = cab.slice(0, -1).filter((c) => c[5][0] !== 'g').map((c) => c[0]);
    Object.assign(panel, { loft: true, body: spec.body, cabin: cab,
      rw: cab.length ? 1 : 0,
      rf: cab.length ? cab[0][0] : 0, rb: cab.length ? cab[cab.length - 1][0] : 0,
      fz0: spec.body[0][0] + 0.1, fz1: spec.body[spec.body.length - 1][0] - 0.1 });
    if (panel.hoop == null) {
      panel.hoop = painted.length ? (Math.min(...painted) + Math.max(...painted)) / 2 + 0.2 : 0;
    }
    // Every tyre sits in an arch, and a flank stripe stops either side of it.
    panel.gaps = (spec.panel && spec.panel.gaps) ||
      wheels.map((w) => [w.z - w.r - 0.14, w.z + w.r + 0.14]).sort((a, b) => a[0] - b[0]);
  } else {
    if (panel.hoop == null) panel.hoop = (panel.rf + panel.rb) / 2;
    panel.gaps = wheels.filter((w) => w.x - w.w / 2 < panel.fx + 0.02)
      .map((w) => [w.z - w.r - 0.05, w.z + w.r + 0.05]).sort((a, b) => a[0] - b[0]);
  }
  return Object.assign({ shadow: 1.65, bubble: 2.1, bubbleY: 0.6, plate: 2.5 },
                       spec, { wheels, panel });
}

// Front lamps, a pair on a face at `z` (negative), proud by 0.015.
const headPair = (z, y0, y1, cx, hw) =>
  ['lamp', [[z - 0.015, y0], [z - 0.015, y1], [z + 0.03, y1], [z + 0.03, y0]], hw, cx];
const brakePair = (z, y0, y1, cx, hw) =>
  ['brake', [[z - 0.03, y0], [z - 0.03, y1], [z + 0.015, y1], [z + 0.015, y0]], hw, cx];
// A flat box in profile, z0..z1 by y0..y1.
const slab = (z0, z1, y0, y1) => [[z0, y0], [z0, y1], [z1, y1], [z1, y0]];
// A door mirror: a stalk and a head, the head leaning back.
const mirrors = (z, y, x, mat = 'body') => [
  ['dark', slab(z + 0.04, z + 0.1, y - 0.06, y + 0.04), 0.06, x - 0.04],
  [mat, [[z, y + 0.03], [z + 0.02, y + 0.14], [z + 0.15, y + 0.13], [z + 0.15, y + 0.03]], 0.07, x + 0.06],
];

// Station shorthands. An arch over a wheel of radius `r` at hub height `h`,
// tyre outer face at `x`: the sill tucked in under the tyre and the wing
// flared out over it, its lip just clear of the tread.
const arch = (z, r, x, yf, wf, yt, wt, lip = 0) => {
  const yb = 2 * r + 0.06 + lip;
  return [z, r * 1.1, x - 0.36, 2 * r + lip, x - 0.34, yb, x + 0.03,
          Math.max(yf, yb + 0.04), wf, yt, wt];
};
// A closed wheel pod, a prototype's: the wall comes down outboard of the tyre
// to `y`, so only the bottom of the wheel shows - which is how a Le Mans car
// carries them. The tyre's outer face is at 1.2; the wall at 1.24.
const pod = (z, y, yb, yf, yt, wt) =>
  [z, y, 0.82, y, 1.24, yb, 1.24, yf, 1.06, yt, wt];
// The two ends of an arch, where the wing comes back down toward the sill.
const archEnd = (z, r, x, yf, wf, yt, wt) => {
  const yb = 2 * r - 0.06;
  return [z, r * 0.8, x - 0.36, r * 1.5, x - 0.34, yb, x + 0.02,
          Math.max(yf, yb + 0.04), wf, yt, wt];
};

// A round wheel opening cut into a smooth, unflared side: a run of stations
// across the wheel whose lower edge follows a semicircle over it, so the hole
// is an arch and not a slot. `base` is the station the side is everywhere
// else; only its bottom is lifted.
const roundArch = (zc, r, base) => [-1, -0.8, -0.5, 0, 0.5, 0.8, 1].map((u) => {
  const d = u * (r + 0.07);
  const y = r + Math.sqrt(Math.max(0, (r + 0.07) ** 2 - d * d)) * 0.92;
  const st = base.slice();
  st[0] = zc + d; st[1] = y; st[2] = base[4] - 0.3; st[3] = y + 0.02;
  st[5] = Math.max(base[5], y + 0.04);
  return st;
});

// The Beetle's roof, worked out rather than typed: one half-ellipse from the
// windscreen to the tail, its peak over the doors, with height and width both
// following the same curve so the dome is smooth instead of creased where a
// hand-typed section changed its mind. The windows are bands in it.
const beetleDome = () => {
  const peak = 0.1, front = 0.95, back = 1.82;
  const zs = [-0.85, -0.78, -0.68, -0.55, -0.4, -0.2, 0.02, 0.1, 0.18, 0.4, 0.58,
              0.72, 0.9, 1.1, 1.3, 1.55, 1.75, 1.92];
  return zs.map((z) => {
    // In front an ellipse, which stands the windscreen up; behind a cosine,
    // which keeps a slope all the way to the tail instead of ending in a wall.
    const t = Math.min(1, z < peak ? (peak - z) / front : (z - peak) / back);
    const h = z < peak ? Math.sqrt(Math.max(0, 1 - t * t)) : Math.cos(t * Math.PI / 2);
    const yB = z > 0.7 ? 0.9 - (z - 0.7) * 0.32 : 0.88 + Math.min(0.02, (z + 0.85) * 0.05);
    const yT = Math.max(yB + 0.02, 0.9 + 0.62 * h);
    const wB = z > 1.2 ? 0.84 - (z - 1.2) * 0.45 : 0.84;
    const wT = Math.min(wB - 0.04, 0.4 + 0.2 * h);
    // Windscreen, door window, pillar, quarter window, then painted all the
    // way down: the small rear window is its own pane on the slope (a part on
    // the Beetle's entry), narrower than the roof, as the real one is.
    const f = z < -0.4 ? 'gb' : z < 0.02 ? 'rg' : z < 0.1 ? 'rb' : z < 0.58 ? 'rg'
      : z < 0.72 ? 'rb' : 'bb';
    return [z, yB, wB, yT, wT, f];
  });
};

// A box truck's cab, its side flat and its arch a square hole in it, and its
// box, whose floor clears the rear wheels so they show underneath.
const vanCab = (z, top, arch = false) =>
  [z, arch ? 0.78 : 0.28, arch ? 0.6 : 0.9, arch ? 0.8 : 0.36, 0.94,
   top - 0.14, 0.95, top - 0.03, 0.94, top, 0.88];
const vanBox = (z) => [z, 0.78, 0.96, 0.8, 1.0, 2.08, 1.0, 2.14, 0.98, 2.16, 0.94];

// A body's whole entry - loft, wheels, parts, panel, eye - `k` times the size.
const scaled = (k, v) => typeof v === 'number' ? v * k
  : Array.isArray(v) ? v.map((x) => scaled(k, x))
  : v && typeof v === 'object'
    ? Object.fromEntries(Object.entries(v).map(([n, x]) => [n, scaled(k, x)])) : v;

const CAR_BODIES = {
  // Rear-engined GT, a 911 GT3 more than anything: the round-shouldered
  // fastback, the wings standing proud of a low bonnet, swan-neck wing.
  gt: car({
    eye: [0.99, 0.22],
    wheels: [{ r: 0.36, w: 0.32, x: 1.0, zf: -1.2 }, { r: 0.37, w: 0.36, x: 1.02, zr: 1.25 }],
    body: [
      [-1.94, 0.16, 0.78, 0.2, 0.86, 0.3, 0.9, 0.36, 0.84, 0.36, 0.66],
      [-1.82, 0.11, 0.9, 0.18, 0.98, 0.38, 1.04, 0.5, 1.0, 0.46, 0.74],
      archEnd(-1.62, 0.36, 1.18, 0.7, 1.06, 0.54, 0.72),
      arch(-1.38, 0.36, 1.18, 0.8, 1.06, 0.6, 0.7),
      arch(-1.02, 0.36, 1.18, 0.81, 1.04, 0.64, 0.7),
      archEnd(-0.8, 0.36, 1.18, 0.78, 1.0, 0.68, 0.72),
      [-0.62, 0.14, 0.94, 0.26, 1.03, 0.56, 1.07, 0.68, 0.98, 0.7, 0.8],
      [0.6, 0.14, 0.96, 0.26, 1.05, 0.58, 1.1, 0.7, 1.02, 0.72, 0.82],
      archEnd(0.84, 0.37, 1.22, 0.8, 1.08, 0.74, 0.86),
      arch(1.08, 0.37, 1.22, 0.86, 1.1, 0.76, 0.86),
      arch(1.44, 0.37, 1.22, 0.84, 1.08, 0.76, 0.86),
      archEnd(1.66, 0.37, 1.22, 0.78, 1.06, 0.74, 0.86),
      [1.84, 0.16, 0.96, 0.26, 1.04, 0.54, 1.06, 0.68, 0.98, 0.7, 0.84],
      [1.94, 0.22, 0.9, 0.28, 0.96, 0.48, 0.98, 0.62, 0.92, 0.64, 0.8],
    ],
    cabin: [
      [-0.62, 0.68, 0.8, 0.68, 0.78, 'gg'],
      [-0.08, 0.7, 0.82, 1.12, 0.64, 'rg'],
      [0.5, 0.71, 0.84, 1.12, 0.66, 'gg'],
      [1.15, 0.73, 0.86, 0.86, 0.78, 'bb'],
      [1.7, 0.74, 0.84, 0.76, 0.8, 'bb'],
    ],
    parts: [
      ['dark', slab(-2.0, -1.6, 0.08, 0.13), 1.0],
      ...mirrors(-0.5, 0.7, 0.9),
      ['dark', [[1.58, 1.08], [1.58, 1.14], [1.98, 1.16], [1.98, 1.1]], 1.04],
      ['dark', [[1.62, 0.74], [1.72, 1.12], [1.8, 1.12], [1.74, 0.74]], 0.03, 0.42],
      ['dark', slab(1.82, 1.98, 0.96, 1.2), 0.02, 1.06],
      ['dark', slab(0.28, 0.64, 0.34, 0.5), 0.02, 1.08],
      ['dark', slab(1.9, 1.99, 0.18, 0.26), 0.07, 0.22],
      ['dark', slab(-1.96, -1.84, 0.2, 0.3), 0.34],
      ['lamp', [[-1.78, 0.5], [-1.72, 0.66], [-1.6, 0.7], [-1.62, 0.5]], 0.13, 0.92],
      ['brake', slab(1.93, 1.96, 0.52, 0.58), 0.86],
    ],
    panel: { nose: -1.82, tail: 1.9, bz: -1.2, bk: 0.9, mid: 0.1 },
  }),

  // A Group B / WRC hatch: short, tall, square-backed, box-flared arches, a
  // scoop on the roof, a wing on the tailgate, a light pod on the bumper.
  rally: car({
    eye: [1.25, 0.11],
    wheels: [{ r: 0.38, w: 0.32, x: 0.98, zf: -1.12, zr: 1.12 }],
    body: [
      [-1.8, 0.24, 0.86, 0.3, 0.94, 0.52, 0.98, 0.62, 0.92, 0.62, 0.8],
      [-1.66, 0.2, 0.92, 0.3, 1.0, 0.62, 1.04, 0.74, 0.98, 0.72, 0.84],
      archEnd(-1.56, 0.38, 1.16, 0.8, 1.06, 0.75, 0.84),
      arch(-1.3, 0.38, 1.16, 0.86, 1.08, 0.77, 0.84, 0.04),
      arch(-0.94, 0.38, 1.16, 0.86, 1.08, 0.79, 0.84, 0.04),
      archEnd(-0.68, 0.38, 1.16, 0.84, 1.04, 0.8, 0.84),
      [-0.58, 0.2, 0.94, 0.3, 1.02, 0.66, 1.06, 0.8, 0.98, 0.82, 0.86],
      [0.58, 0.2, 0.94, 0.3, 1.02, 0.66, 1.06, 0.8, 0.98, 0.82, 0.86],
      archEnd(0.68, 0.38, 1.16, 0.84, 1.04, 0.82, 0.86),
      arch(0.94, 0.38, 1.16, 0.86, 1.08, 0.82, 0.86, 0.04),
      arch(1.3, 0.38, 1.16, 0.86, 1.08, 0.82, 0.86, 0.04),
      archEnd(1.56, 0.38, 1.16, 0.84, 1.04, 0.82, 0.86),
      [1.68, 0.2, 0.94, 0.3, 1.02, 0.62, 1.05, 0.78, 0.98, 0.8, 0.86],
      [1.8, 0.24, 0.9, 0.3, 0.96, 0.56, 0.98, 0.74, 0.92, 0.76, 0.84],
    ],
    cabin: [
      [-0.58, 0.8, 0.86, 0.8, 0.84, 'gg'],
      [0.0, 0.82, 0.86, 1.38, 0.74, 'rg'],
      [1.5, 0.8, 0.88, 1.38, 0.76, 'gg'],
      [1.76, 0.76, 0.86, 0.8, 0.84, 'gg'],
    ],
    parts: [
      ['dark', [[0.1, 1.37], [0.12, 1.47], [0.46, 1.47], [0.58, 1.37]], 0.22],
      ['dark', [[1.38, 1.36], [1.38, 1.42], [1.86, 1.4], [1.86, 1.34]], 0.82],
      ['dark', slab(1.6, 1.66, 0.04, 0.4), 0.15, 0.98],
      // The Delta S4's face: a black band right across the nose with four
      // round lamps in a row, over a black air dam.
      ['glass', slab(-1.85, -1.79, 0.42, 0.6), 0.84],
      ['glass', slab(-1.9, -1.76, 0.14, 0.32), 0.94],
      ['dark', slab(1.76, 1.88, 0.18, 0.4), 1.0],
      ...mirrors(-0.5, 0.82, 0.94, 'dark'),
      ['dark', slab(1.82, 1.92, 0.22, 0.3), 0.06, 0.6],
      headPair(-1.85, 0.45, 0.57, 0.64, 0.085),
      headPair(-1.85, 0.45, 0.57, 0.41, 0.085),
      brakePair(1.8, 0.5, 0.7, 0.74, 0.12),
    ],
    panel: { nose: -1.64, tail: 1.78, bz: -1.12, bk: 0.85, mid: 0 },
    shadow: 1.55, plate: 2.8, bubbleY: 0.7,
  }),

  // A '69 fastback: long flat hood, straight sides, hips over the back wheels,
  // chrome bumpers, a ducktail and the tail lamps across the whole back.
  muscle: car({
    eye: [1.02, 0.03],
    wheels: [{ r: 0.38, w: 0.34, x: 0.96, zf: -1.12 }, { r: 0.38, w: 0.36, x: 1.0, zr: 1.28 }],
    body: [
      [-1.94, 0.18, 0.96, 0.26, 1.02, 0.58, 1.04, 0.66, 0.98, 0.68, 0.86],
      [-1.84, 0.16, 0.98, 0.26, 1.04, 0.6, 1.06, 0.7, 1.0, 0.7, 0.86],
      archEnd(-1.66, 0.38, 1.18, 0.76, 1.06, 0.74, 0.86),
      arch(-1.36, 0.38, 1.2, 0.86, 1.06, 0.8, 0.84),
      arch(-0.88, 0.38, 1.2, 0.86, 1.06, 0.8, 0.84),
      archEnd(-0.56, 0.38, 1.18, 0.76, 1.04, 0.74, 0.86),
      [-0.46, 0.16, 0.98, 0.26, 1.06, 0.62, 1.08, 0.72, 1.02, 0.72, 0.88],
      [0.7, 0.16, 0.98, 0.26, 1.06, 0.62, 1.1, 0.74, 1.04, 0.72, 0.88],
      archEnd(0.86, 0.38, 1.2, 0.8, 1.1, 0.74, 0.88),
      arch(1.1, 0.38, 1.2, 0.88, 1.1, 0.8, 0.86),
      arch(1.46, 0.38, 1.2, 0.88, 1.1, 0.8, 0.86),
      archEnd(1.7, 0.38, 1.2, 0.78, 1.08, 0.74, 0.88),
      [1.84, 0.16, 0.98, 0.26, 1.06, 0.6, 1.08, 0.72, 1.02, 0.72, 0.9],
      [1.94, 0.2, 0.96, 0.26, 1.02, 0.56, 1.04, 0.7, 0.98, 0.72, 0.88],
    ],
    cabin: [
      [-0.38, 0.7, 0.86, 0.7, 0.84, 'gg'],
      [0.08, 0.72, 0.88, 1.15, 0.74, 'rg'],
      [1.02, 0.74, 0.9, 1.13, 0.76, 'gg'],
      [1.62, 0.74, 0.9, 0.78, 0.86, 'gg'],
    ],
    parts: [
      ['dark', [[1.66, 0.72], [1.66, 0.8], [1.95, 0.84], [1.95, 0.72]], 0.94],
      ['dark', slab(-2.0, -1.93, 0.2, 0.32), 1.04],
      ['dark', slab(1.93, 2.0, 0.2, 0.32), 1.04],
      ['dark', slab(-1.96, -1.92, 0.38, 0.6), 0.84],
      ...mirrors(-0.3, 0.72, 0.94),
      ['dark', slab(1.92, 2.0, 0.12, 0.2), 0.06, 0.62],
      headPair(-1.96, 0.44, 0.56, 0.7, 0.1),
      headPair(-1.96, 0.44, 0.56, 0.44, 0.08),
      // The tail: a black panel the width of the car with three upright
      // lamps a side in it, the way a '69 fastback wears them.
      ['dark', slab(1.93, 1.955, 0.4, 0.64), 0.86],
      brakePair(1.955, 0.44, 0.6, 0.76, 0.055),
      brakePair(1.955, 0.44, 0.6, 0.6, 0.055),
      brakePair(1.955, 0.44, 0.6, 0.44, 0.055),
    ],
    panel: { nose: -1.8, tail: 1.9, bz: -1.18, bk: 0.95, mid: 0 },
  }),

  // A sixties endurance racer, GT40 and 250 GTO between them: everything round,
  // the wings standing up either side of a low bonnet, a bubble of a cabin and
  // a cut-off Kamm tail.
  sixties: car({
    eye: [0.88, 0.19],
    wheels: [{ r: 0.37, w: 0.3, x: 0.95, zf: -1.15, zr: 1.2 }],
    body: [
      [-1.88, 0.22, 0.56, 0.25, 0.66, 0.32, 0.72, 0.38, 0.62, 0.38, 0.44],
      [-1.78, 0.15, 0.78, 0.2, 0.88, 0.4, 0.95, 0.5, 0.88, 0.48, 0.62],
      archEnd(-1.56, 0.37, 1.11, 0.68, 1.0, 0.54, 0.66),
      arch(-1.33, 0.37, 1.11, 0.8, 1.0, 0.57, 0.64),
      arch(-0.97, 0.37, 1.11, 0.8, 1.0, 0.6, 0.64),
      archEnd(-0.74, 0.37, 1.11, 0.74, 0.98, 0.62, 0.68),
      [-0.62, 0.14, 0.88, 0.24, 0.98, 0.52, 1.02, 0.66, 0.94, 0.64, 0.76],
      [0.66, 0.14, 0.9, 0.24, 1.0, 0.54, 1.04, 0.68, 0.96, 0.66, 0.78],
      archEnd(0.79, 0.37, 1.12, 0.76, 1.02, 0.66, 0.74),
      arch(1.02, 0.37, 1.12, 0.84, 1.03, 0.66, 0.72),
      arch(1.38, 0.37, 1.12, 0.84, 1.03, 0.66, 0.72),
      archEnd(1.6, 0.37, 1.12, 0.76, 1.0, 0.66, 0.74),
      [1.76, 0.16, 0.84, 0.24, 0.94, 0.48, 0.98, 0.62, 0.88, 0.64, 0.72],
      [1.86, 0.22, 0.72, 0.28, 0.8, 0.42, 0.84, 0.56, 0.76, 0.58, 0.62],
    ],
    cabin: [
      [-0.55, 0.63, 0.74, 0.63, 0.72, 'gg'],
      [-0.05, 0.65, 0.76, 1.0, 0.56, 'rg'],
      [0.5, 0.66, 0.78, 1.0, 0.58, 'gg'],
      [1.3, 0.66, 0.76, 0.72, 0.7, 'bb'],
      [1.8, 0.62, 0.74, 0.62, 0.72, 'bb'],
    ],
    parts: [
      ['dark', slab(-1.92, -1.84, 0.2, 0.27), 0.62],
      ['dark', slab(1.84, 1.92, 0.22, 0.29), 0.7],
      ['dark', slab(0.2, 0.5, 0.36, 0.5), 0.02, 1.02],
      ...mirrors(-0.42, 0.64, 0.84),
      ['dark', slab(1.85, 1.95, 0.16, 0.24), 0.05, 0.3],
      ['lamp', [[-1.72, 0.42], [-1.66, 0.6], [-1.54, 0.64], [-1.56, 0.42]], 0.11, 0.8],
      brakePair(1.86, 0.36, 0.46, 0.62, 0.07),
      brakePair(1.86, 0.36, 0.46, 0.42, 0.07),
    ],
    panel: { nose: -1.76, tail: 1.84, bz: -1.18, bk: 0.82, mid: 0 },
    shadow: 1.55,
  }),

  // A modern Le Mans hypercar: a low tub between two long wheel pods, a
  // canopy, a shark fin running into a full-width wing.
  proto: car({
    eye: [0.85, 0.36],
    wheels: [{ r: 0.38, w: 0.24, x: 1.08, zf: -1.2, zr: 1.25 }],
    body: [
      [-1.96, 0.1, 0.96, 0.14, 1.04, 0.2, 1.08, 0.26, 1.0, 0.22, 0.72],
      [-1.84, 0.1, 1.0, 0.16, 1.08, 0.3, 1.12, 0.44, 1.02, 0.28, 0.66],
      pod(-1.68, 0.3, 0.68, 0.76, 0.34, 0.6),
      pod(-1.44, 0.3, 0.8, 0.86, 0.43, 0.58),
      pod(-0.96, 0.3, 0.8, 0.86, 0.44, 0.58),
      pod(-0.7, 0.3, 0.74, 0.8, 0.42, 0.58),
      [-0.58, 0.12, 0.96, 0.2, 1.04, 0.48, 1.08, 0.64, 1.0, 0.44, 0.58],
      [0.66, 0.12, 0.98, 0.2, 1.06, 0.5, 1.1, 0.66, 1.02, 0.46, 0.6],
      pod(0.86, 0.3, 0.76, 0.82, 0.46, 0.6),
      pod(1.08, 0.3, 0.82, 0.88, 0.46, 0.6),
      pod(1.42, 0.3, 0.82, 0.88, 0.46, 0.6),
      pod(1.7, 0.3, 0.76, 0.82, 0.46, 0.6),
      [1.94, 0.12, 0.98, 0.2, 1.06, 0.48, 1.1, 0.66, 1.0, 0.46, 0.64],
    ],
    cabin: [
      [-0.82, 0.42, 0.5, 0.42, 0.48, 'gg'],
      [-0.25, 0.43, 0.54, 0.98, 0.4, 'rg'],
      [0.3, 0.45, 0.56, 0.98, 0.42, 'bb'],
      [1.2, 0.46, 0.56, 0.54, 0.46, 'bb'],
    ],
    parts: [
      ['body', [[0.3, 0.96], [0.3, 1.02], [1.84, 1.16], [1.84, 0.46]], 0.025],
      ['dark', [[1.62, 1.06], [1.62, 1.13], [1.99, 1.17], [1.99, 1.1]], 1.04],
      ['dark', slab(1.6, 1.99, 0.62, 1.2), 0.02, 1.04],
      ['dark', slab(-2.0, -1.5, 0.05, 0.1), 1.1],
      ['dark', slab(0.0, 0.5, 0.24, 0.42), 0.02, 1.1],
      ...mirrors(-0.66, 0.44, 0.62),
      headPair(-1.96, 0.15, 0.2, 0.7, 0.26),
      // The tail: a black panel, a full-width light strip across its top with
      // its ends turned down into a C each side, and a diffuser's fins under it.
      ['glass', slab(1.94, 1.955, 0.24, 0.6), 0.94],
      ['brake', slab(1.95, 1.975, 0.5, 0.56), 0.92],
      ['brake', slab(1.95, 1.975, 0.3, 0.56), 0.04, 0.88],
      ...[0.2, 0.45, 0.7].map((x) => ['dark', slab(1.7, 1.97, 0.08, 0.26), 0.015, x]),
    ],
    panel: { nose: -1.8, tail: 1.9, bz: -1.36, bk: 0.72, mid: 0 },
    plate: 2.35, bubbleY: 0.5,
  }),

  // A current Formula car: needle nose, sidepods with a coke-bottle waist, an
  // airbox over the driver's head, the halo, a floor, and wings both ends.
  f1: car({
    eye: [0.92, -0.15],
    wheels: [{ r: 0.38, w: 0.34, x: 1.0, zf: -1.12 }, { r: 0.43, w: 0.42, x: 0.98, zr: 1.3 }],
    body: [
      [-1.9, 0.14, 0.08, 0.18, 0.12, 0.24, 0.13, 0.28, 0.1, 0.28, 0.06],
      [-1.4, 0.14, 0.13, 0.19, 0.19, 0.34, 0.21, 0.4, 0.17, 0.41, 0.12],
      [-0.72, 0.12, 0.2, 0.18, 0.27, 0.46, 0.31, 0.54, 0.27, 0.55, 0.2],
      [-0.34, 0.1, 0.28, 0.16, 0.6, 0.44, 0.64, 0.52, 0.4, 0.58, 0.24],
      [0.4, 0.1, 0.3, 0.16, 0.66, 0.42, 0.7, 0.52, 0.42, 0.6, 0.24],
      [1.2, 0.1, 0.22, 0.14, 0.34, 0.3, 0.36, 0.4, 0.28, 0.46, 0.18],
      [1.62, 0.12, 0.14, 0.16, 0.18, 0.28, 0.2, 0.34, 0.16, 0.38, 0.12],
    ],
    cabin: [
      [-0.06, 0.56, 0.22, 0.56, 0.2, 'rb'],
      [0.12, 0.57, 0.22, 1.0, 0.15, 'rb'],
      [0.46, 0.59, 0.22, 0.98, 0.13, 'rb'],
      [1.55, 0.38, 0.14, 0.42, 0.08, 'rb'],
    ],
    parts: [
      ['dark', slab(-0.66, -0.06, 0.5, 0.58), 0.18],
      ['cabin', [[-0.42, 0.56], [-0.42, 0.78], [-0.36, 0.84], [-0.16, 0.84], [-0.12, 0.56]], 0.13],
      ['dark', slab(-0.5, 0.0, 0.84, 0.88), 0.025, 0.2],
      ['dark', [[-0.66, 0.52], [-0.58, 0.88], [-0.5, 0.88], [-0.56, 0.52]], 0.035],
      ['dark', slab(-0.6, 1.6, 0.05, 0.1), 0.86],
      ['dark', slab(-2.0, -1.6, 0.06, 0.12), 1.12],
      ['dark', [[-1.86, 0.12], [-1.86, 0.17], [-1.62, 0.2], [-1.62, 0.15]], 1.0],
      ['dark', slab(-2.0, -1.6, 0.06, 0.32), 0.02, 1.13],
      ['dark', [[1.58, 0.94], [1.58, 1.04], [1.96, 1.08], [1.96, 0.98]], 0.74],
      ['dark', [[1.62, 0.78], [1.62, 0.84], [1.94, 0.86], [1.94, 0.8]], 0.74],
      ['dark', slab(1.52, 1.98, 0.4, 1.12), 0.02, 0.76],
      ...mirrors(-0.3, 0.5, 0.36, 'dark'),
      // The suspension: an upper and a lower arm to each wheel, so the wheels
      // hang off the car rather than float beside it.
      ['dark', slab(-1.17, -1.07, 0.27, 0.31), 0.92],
      ['dark', slab(-1.15, -1.09, 0.44, 0.47), 0.92],
      ['dark', [[-1.14, 0.3], [-1.12, 0.36], [-0.86, 0.56], [-0.88, 0.5]], 0.03, 0.55],
      ['dark', slab(1.24, 1.36, 0.3, 0.34), 0.86],
      ['dark', slab(1.27, 1.33, 0.48, 0.51), 0.86],
      brakePair(1.62, 0.26, 0.38, 0, 0.07),
    ],
    panel: { nose: -1.86, tail: 1.58, bz: -1.38, bk: 0.38, mid: 0.2, hoop: 0.5 },
    shadow: 1.7, plate: 2.35, bubbleY: 0.5,
  }),

  // A pickup on its tyres: square nose and grille, a cab, an open bed.
  pickup: car({
    eye: [1.38, 0.45],
    wheels: [{ r: 0.43, w: 0.34, x: 1.0, zf: -1.22, zr: 1.22 }],
    body: [
      [-1.94, 0.3, 0.94, 0.36, 1.0, 0.76, 1.02, 0.88, 0.98, 0.9, 0.88],
      [-1.8, 0.28, 0.96, 0.36, 1.02, 0.8, 1.04, 0.92, 1.0, 0.92, 0.88],
      archEnd(-1.66, 0.43, 1.18, 0.94, 1.04, 0.92, 0.88),
      arch(-1.4, 0.43, 1.18, 0.98, 1.04, 0.93, 0.88, 0.04),
      arch(-1.04, 0.43, 1.18, 0.98, 1.04, 0.94, 0.88, 0.04),
      archEnd(-0.78, 0.43, 1.18, 0.96, 1.02, 0.94, 0.88),
      [-0.66, 0.28, 0.96, 0.36, 1.03, 0.8, 1.05, 0.94, 1.0, 0.94, 0.9],
      [0.38, 0.28, 0.96, 0.36, 1.03, 0.8, 1.05, 0.94, 1.0, 0.94, 0.9],
      archEnd(0.78, 0.43, 1.18, 0.96, 1.02, 0.94, 0.9),
      arch(1.04, 0.43, 1.18, 0.98, 1.04, 0.94, 0.9, 0.04),
      arch(1.4, 0.43, 1.18, 0.98, 1.04, 0.94, 0.9, 0.04),
      archEnd(1.66, 0.43, 1.18, 0.96, 1.02, 0.94, 0.9),
      [1.8, 0.28, 0.96, 0.36, 1.02, 0.8, 1.04, 0.94, 1.0, 0.94, 0.9],
      [1.94, 0.3, 0.94, 0.36, 1.0, 0.8, 1.02, 0.92, 0.98, 0.92, 0.88],
    ],
    cabin: [
      [-0.72, 0.92, 0.9, 0.92, 0.88, 'gg'],
      [-0.4, 0.93, 0.9, 1.52, 0.84, 'rg'],
      [0.32, 0.93, 0.9, 1.52, 0.84, 'gg'],
      [0.4, 0.93, 0.9, 1.44, 0.86, 'gg'],
    ],
    parts: [
      ['body', slab(0.42, 1.94, 0.92, 1.18), 0.06, 0.92],
      ['body', slab(1.84, 1.94, 0.92, 1.18), 0.92],
      ['body', slab(0.42, 0.52, 0.92, 1.18), 0.92],
      ['dark', slab(0.52, 1.84, 0.92, 0.96), 0.86],
      ['dark', slab(-0.38, -0.18, 1.52, 1.58), 0.72],
      ['dark', slab(-1.98, -1.93, 0.42, 0.84), 0.74],
      ['dark', slab(-2.0, -1.92, 0.26, 0.42), 1.02],
      ['dark', slab(1.92, 2.0, 0.28, 0.42), 1.02],
      ...mirrors(-0.66, 0.94, 1.0, 'dark'),
      ['dark', slab(1.9, 2.0, 0.24, 0.3), 0.05, 0.6],
      headPair(-1.94, 0.62, 0.78, 0.84, 0.11),
      brakePair(1.94, 0.62, 0.94, 0.95, 0.05),
    ],
    panel: { nose: -1.8, tail: 0.36, bz: -1.26, bk: 1.0, mid: 0, hoop: 0.1 },
    shadow: 1.75, plate: 3.0, bubble: 2.25, bubbleY: 0.8,
  }),

  // A Beetle: a round front lid falling to the bumper between two separate
  // fenders, running boards, the domed cabin, the engine lid sloping off the
  // back, the lamps out on the fenders.
  beetle: car({
    rim: 0.8,
    bulge: 0.14,
    eye: [1.28, 0.5],
    wheels: [{ r: 0.38, w: 0.3, x: 0.95, zf: -1.25, zr: 1.28 }],
    body: [
      [-1.96, 0.3, 0.4, 0.34, 0.56, 0.44, 0.64, 0.52, 0.56, 0.54, 0.36],
      [-1.86, 0.24, 0.56, 0.28, 0.74, 0.48, 0.82, 0.62, 0.72, 0.66, 0.5],
      archEnd(-1.68, 0.38, 1.1, 0.74, 0.92, 0.74, 0.58),
      arch(-1.44, 0.38, 1.12, 0.84, 0.96, 0.8, 0.64),
      arch(-1.06, 0.38, 1.12, 0.86, 0.96, 0.85, 0.7),
      archEnd(-0.82, 0.38, 1.1, 0.86, 0.92, 0.88, 0.76),
      [-0.72, 0.2, 0.82, 0.28, 0.92, 0.5, 0.94, 0.84, 0.88, 0.88, 0.82],
      [0.7, 0.2, 0.82, 0.28, 0.92, 0.5, 0.94, 0.84, 0.88, 0.9, 0.82],
      archEnd(0.82, 0.38, 1.1, 0.86, 0.92, 0.88, 0.78),
      arch(1.08, 0.38, 1.12, 0.86, 0.96, 0.84, 0.7),
      arch(1.48, 0.38, 1.12, 0.82, 0.96, 0.74, 0.62),
      archEnd(1.72, 0.38, 1.1, 0.72, 0.92, 0.64, 0.52),
      [1.86, 0.24, 0.6, 0.3, 0.76, 0.48, 0.82, 0.58, 0.7, 0.6, 0.48],
      [1.96, 0.3, 0.4, 0.34, 0.56, 0.44, 0.64, 0.5, 0.56, 0.52, 0.36],
    ],
    cabin: beetleDome(),
    parts: [
      // The rear window: a small pane laid on the slope of the dome, about
      // half its width, rather than a band across the whole roof.
      ['glass', [[0.72, 1.448], [1.12, 1.31], [1.12, 1.29], [0.72, 1.428]], 0.27],
      ['dark', slab(-2.0, -1.92, 0.3, 0.38), 1.0],
      ['dark', slab(1.92, 2.0, 0.3, 0.38), 1.0],
      ['lamp', [[-1.74, 0.62], [-1.7, 0.78], [-1.62, 0.8], [-1.64, 0.62]], 0.1, 0.86],
      brakePair(1.78, 0.58, 0.72, 0.86, 0.06),
      // Overriders on the rear bumper and the plate lamp's hood over the plate.
      ['dark', slab(1.86, 2.0, 0.26, 0.48), 0.05, 0.5],
      ['dark', slab(1.83, 1.9, 0.5, 0.56), 0.2],
      ...mirrors(-0.66, 0.9, 0.86),
    ],
    panel: { nose: -1.84, tail: -0.8, bz: -1.4, bk: 0.6, mid: 0 },
    shadow: 1.6,
  }),

  // A bubble car, the BMW Isetta: as tall as it is wide, an egg in profile,
  // the whole front a door with the windscreen in it and the handle across it,
  // headlamps in pods bolted onto the sides of the body, and the back drawn in
  // hard to rear wheels that sit close together (48cm apart on the real car).
  bubble: car({
    rim: 0.72,
    bulge: 0.2,
    eye: [1.45, 1.28],
    wheels: [{ r: 0.3, w: 0.22, x: 0.86, zf: -0.95 }, { r: 0.3, w: 0.2, x: 0.58, zr: 1.0 }],
    // Plain round cut-outs for the wheels rather than flared arches, and the
    // painted body up to half the car's height, as on the real thing.
    body: [
      [-1.62, 0.3, 0.5, 0.34, 0.7, 0.46, 0.8, 0.56, 0.74, 0.58, 0.64],
      [-1.52, 0.22, 0.7, 0.26, 0.88, 0.5, 0.95, 0.62, 0.92, 0.66, 0.84],
      [-1.42, 0.2, 0.8, 0.26, 0.94, 0.52, 0.98, 0.8, 0.94, 0.86, 0.86],
      ...roundArch(-0.95, 0.3, [0, 0.16, 0.8, 0.2, 0.95, 0.5, 0.98, 0.82, 0.94, 0.88, 0.87]),
      [-0.5, 0.16, 0.8, 0.2, 0.94, 0.5, 0.98, 0.84, 0.94, 0.9, 0.88],
      [0.6, 0.16, 0.7, 0.2, 0.84, 0.5, 0.88, 0.84, 0.84, 0.9, 0.8],
      ...roundArch(1.0, 0.3, [0, 0.16, 0.6, 0.2, 0.8, 0.5, 0.84, 0.82, 0.78, 0.88, 0.72]),
      [1.4, 0.2, 0.5, 0.26, 0.68, 0.46, 0.72, 0.7, 0.66, 0.78, 0.58],
      [1.52, 0.26, 0.4, 0.3, 0.56, 0.44, 0.6, 0.62, 0.54, 0.7, 0.46],
      [1.62, 0.32, 0.28, 0.36, 0.42, 0.46, 0.46, 0.56, 0.4, 0.6, 0.34],
    ],
    // The front is the door: one tall rounded face from the bumper to the
    // roof, the windscreen in its top half. Then a long side window running
    // from just behind the door nearly to the back, a short quarter, and the
    // roof curving down to the tail.
    cabin: [
      [-1.62, 0.58, 0.64, 0.62, 0.62, 'bb'],
      [-1.56, 0.62, 0.8, 0.98, 0.74, 'bb'],
      [-1.48, 0.7, 0.86, 1.3, 0.72, 'gb'],
      [-1.32, 0.82, 0.9, 1.6, 0.68, 'gb'],
      [-1.08, 0.88, 0.92, 1.78, 0.64, 'rg'],
      [-0.6, 0.9, 0.9, 1.86, 0.62, 'rg'],
      [0.0, 0.9, 0.86, 1.84, 0.6, 'rg'],
      [0.4, 0.9, 0.8, 1.74, 0.58, 'rb'],
      [0.62, 0.9, 0.78, 1.6, 0.56, 'gb'],
      [0.9, 0.88, 0.72, 1.34, 0.52, 'bb'],
      [1.2, 0.84, 0.62, 1.02, 0.46, 'bb'],
      [1.5, 0.76, 0.5, 0.82, 0.4, 'bb'],
    ],
    parts: [
      // The headlamp pods, bolted onto the sides of the nose, and their lenses.
      ['body', [[-1.52, 0.64], [-1.52, 0.8], [-1.3, 0.83], [-1.2, 0.74], [-1.3, 0.64]], 0.09, 0.98],
      ['lamp', slab(-1.535, -1.515, 0.67, 0.78), 0.065, 0.98],
      ['dark', slab(-1.72, -1.64, 0.3, 0.38), 0.7],
      ['dark', slab(1.58, 1.66, 0.3, 0.38), 0.44],
      // The door handle across the front, on the door below the screen.
      ['dark', slab(-1.59, -1.55, 0.8, 0.84), 0.2],
      brakePair(1.61, 0.48, 0.58, 0.3, 0.05),
      ...mirrors(-1.2, 0.98, 0.94),
    ],
    panel: { nose: -1.52, tail: -1.4, bz: -1.48, bk: 0.22, mid: 0,
             bface: [-1.635, 0.58] },
    shadow: 1.35, bubble: 2.0, bubbleY: 0.9,
  }),

  // A monster truck: a pickup shell way up on giant tyres, the axles, frame
  // and shocks all out in the open under it, a tube bumper each end.
  monster: car({
    eye: [2.2, 0.38],
    wheels: [{ r: 0.62, w: 0.5, x: 0.95, zf: -1.25, zr: 1.25 }],
    body: [
      [-1.9, 1.36, 0.7, 1.4, 0.8, 1.66, 0.84, 1.78, 0.8, 1.8, 0.7],
      [-1.78, 1.28, 0.8, 1.32, 0.86, 1.68, 0.88, 1.82, 0.86, 1.86, 0.78],
      [-0.6, 1.28, 0.82, 1.32, 0.88, 1.7, 0.9, 1.84, 0.88, 1.88, 0.8],
      [1.8, 1.28, 0.82, 1.32, 0.88, 1.7, 0.9, 1.84, 0.88, 1.86, 0.8],
      [1.92, 1.32, 0.74, 1.36, 0.82, 1.66, 0.86, 1.8, 0.82, 1.82, 0.74],
    ],
    cabin: [
      [-0.62, 1.86, 0.84, 1.88, 0.82, 'gb'],
      [-0.32, 1.87, 0.84, 2.34, 0.76, 'rg'],
      [0.36, 1.87, 0.84, 2.34, 0.76, 'gb'],
      [0.42, 1.87, 0.84, 2.26, 0.78, 'gg'],
    ],
    parts: [
      ['dark', slab(-1.72, 1.72, 0.66, 0.84), 0.1, 0.48],
      ['dark', slab(-1.31, -1.19, 0.56, 0.68), 0.7],
      ['dark', slab(1.19, 1.31, 0.56, 0.68), 0.7],
      ...[-1.5, -1.0, 1.0, 1.5].map((z) => ['dark', slab(z - 0.04, z + 0.04, 0.66, 1.3), 0.05, 0.6]),
      ['dark', slab(-2.0, -1.9, 1.08, 1.2), 0.74],
      ['dark', slab(1.9, 2.0, 1.08, 1.2), 0.74],
      ['body', slab(0.42, 1.92, 1.86, 2.04), 0.06, 0.84],
      ['body', slab(1.82, 1.92, 1.86, 2.04), 0.84],
      ['body', slab(0.42, 0.5, 1.86, 2.04), 0.84],
      ['dark', slab(0.5, 1.82, 1.86, 1.9), 0.78],
      ['lamp', slab(-0.3, -0.22, 2.34, 2.4), 0.56],
      headPair(-1.9, 1.5, 1.62, 0.6, 0.1),
      brakePair(1.92, 1.5, 1.68, 0.7, 0.06),
      ...mirrors(-0.5, 1.9, 0.86, 'dark'),
    ],
    panel: { nose: -1.78, tail: -0.62, bz: -1.2, bk: 0.6, mid: 0 },
    shadow: 1.75, bubble: 2.7, bubbleY: 1.4, plate: 3.5,
  }),

  // A big rig: a long-nose tractor unit with no trailer. The hood, the tall
  // cab and its sleeper, chimney stacks behind it, and the fifth wheel out on
  // the frame over two rear axles.
  bigrig: car({
    eye: [1.95, 0.32],
    wheels: [{ r: 0.42, w: 0.3, x: 0.86, zf: -1.3 }, { r: 0.42, w: 0.4, x: 0.82, zr: 0.86 },
             { r: 0.42, w: 0.4, x: 0.82, zr: 1.5 }],
    body: [
      [-1.96, 0.42, 0.7, 0.46, 0.8, 1.2, 0.82, 1.36, 0.78, 1.4, 0.66],
      [-1.86, 0.4, 0.76, 0.44, 0.84, 1.24, 0.86, 1.4, 0.84, 1.44, 0.72],
      archEnd(-1.78, 0.42, 1.06, 1.3, 0.86, 1.45, 0.74),
      arch(-1.52, 0.42, 1.06, 1.32, 0.86, 1.46, 0.74),
      arch(-1.08, 0.42, 1.06, 1.34, 0.86, 1.48, 0.74),
      archEnd(-0.82, 0.42, 1.06, 1.36, 0.86, 1.49, 0.76),
      [-0.72, 0.38, 0.8, 0.44, 0.86, 1.24, 0.88, 1.44, 0.86, 1.5, 0.76],
      [-0.5, 0.38, 0.84, 0.44, 0.9, 1.3, 0.92, 1.5, 0.9, 1.52, 0.86],
      [0.52, 0.38, 0.84, 0.44, 0.9, 1.3, 0.92, 1.5, 0.9, 1.52, 0.86],
      [0.56, 0.42, 0.8, 0.46, 0.86, 1.28, 0.88, 1.48, 0.86, 1.5, 0.82],
    ],
    cabin: [
      [-0.5, 1.5, 0.86, 1.52, 0.84, 'gb'],
      [-0.3, 1.52, 0.86, 2.1, 0.8, 'rg'],
      [0.1, 1.52, 0.86, 2.12, 0.8, 'rb'],
      [0.14, 1.52, 0.86, 2.38, 0.8, 'rb'],
      [0.54, 1.52, 0.86, 2.38, 0.8, 'bb'],
    ],
    parts: [
      ['dark', slab(-1.99, -1.95, 0.6, 1.34), 0.5],
      ...[0.74, 0.88, 1.02, 1.16].map((y) => ['body', slab(-1.99, -1.97, y, y + 0.04), 0.48]),
      ['dark', slab(-2.0, -1.9, 0.34, 0.56), 0.98],
      headPair(-1.96, 0.9, 1.04, 0.7, 0.1),
      ['dark', slab(0.56, 0.64, 1.2, 2.56), 0.05, 0.8],
      ['dark', slab(0.5, 1.9, 0.5, 0.7), 0.1, 0.45],
      // The deck plate behind the cab and the fifth wheel on it.
      ['dark', slab(0.56, 0.92, 0.7, 0.74), 0.44],
      ['glass', slab(0.92, 1.46, 0.7, 0.8), 0.4],
      ['glass', slab(1.28, 1.48, 0.79, 0.81), 0.06],
      // Cab extenders down the back of the sleeper, and its little window.
      ['body', slab(0.54, 0.76, 1.28, 2.36), 0.03, 0.83],
      ['glass', slab(0.54, 0.56, 1.88, 2.1), 0.28],
      // A quarter fender over each rear axle.
      ...[0.86, 1.5].map((z) => ['body', [[z - 0.5, 0.84], [z - 0.36, 0.98], [z + 0.36, 0.98],
                                          [z + 0.5, 0.84]], 0.21, 0.82]),
      // Black flaps behind the wheels (the glass material: near-black, and no
      // extra mesh), and the light bar across the frame.
      ['glass', slab(1.93, 1.96, 0.16, 0.66), 0.17, 0.82],
      ['dark', slab(1.88, 1.97, 0.56, 0.74), 0.86],
      brakePair(1.97, 0.58, 0.72, 0.7, 0.1),
      ...[0, 0.12].map((x) => ['brake', slab(1.94, 1.985, 0.62, 0.68), 0.03, x]),
      ...mirrors(-0.42, 1.6, 0.92, 'dark'),
    ],
    panel: { nose: -1.86, tail: -0.62, bz: -1.3, bk: 0.5, mid: 0,
             bface: [-1.997, 1.0], gaps: [[-1.86, -0.74]] },
    shadow: 1.8, bubble: 2.7, bubbleY: 1.3, plate: 3.4,
  }),

  // A rental box truck, a U-Haul more than anything: a short-nosed cab, a tall
  // box behind it with the overhang over the cab roof, and the back wheels out
  // in the open under the box on the chassis rails.
  van: car({
    eye: [1.42, 1.19],
    wheels: [{ r: 0.36, w: 0.26, x: 0.84, zf: -1.3 }, { r: 0.36, w: 0.4, x: 0.8, zr: 1.08 }],
    body: [
      [-1.96, 0.3, 0.84, 0.36, 0.9, 0.62, 0.92, 0.78, 0.88, 0.82, 0.78],
      [-1.86, 0.28, 0.88, 0.36, 0.94, 0.72, 0.95, 0.9, 0.93, 0.96, 0.82],
      vanCab(-1.74, 1.0), vanCab(-1.72, 1.0, true), vanCab(-0.88, 1.12, true),
      vanCab(-0.86, 1.12), vanCab(-0.57, 1.12),
      vanBox(-0.55), vanBox(1.9),
      [1.96, 0.8, 0.94, 0.82, 0.98, 2.06, 0.98, 2.12, 0.96, 2.14, 0.92],
    ],
    cabin: [
      [-1.46, 1.04, 0.9, 1.06, 0.88, 'gg'],
      [-1.12, 1.08, 0.92, 1.56, 0.84, 'rg'],
      [-0.56, 1.12, 0.92, 1.56, 0.86, 'rb'],
    ],
    parts: [
      // The box's overhang over the cab, raked at the front.
      ['body', [[-0.55, 1.6], [-1.02, 1.6], [-1.16, 1.72], [-1.16, 2.04], [-1.04, 2.15], [-0.55, 2.16]], 0.97],
      ['dark', slab(-0.55, 1.84, 0.42, 0.78), 0.1, 0.5],
      ['dark', slab(1.56, 1.6, 0.16, 0.66), 0.26, 0.82],
      ['dark', slab(-0.4, 0.3, 0.46, 0.72), 0.24, 0.72],
      // The step bumper, right under the box.
      ['dark', slab(1.84, 2.0, 0.56, 0.74), 0.94],
      ['dark', slab(-2.0, -1.9, 0.2, 0.36), 0.96],
      ['dark', slab(-1.985, -1.94, 0.42, 0.74), 0.42],
      // The roll-up door: its two edges, the ribs across it, the handle.
      ['dark', slab(1.962, 1.976, 0.82, 2.06), 0.016, 0.84],
      ...[1.0, 1.2, 1.4, 1.6, 1.8].map((y) => ['dark', slab(1.962, 1.972, y, y + 0.018), 0.82]),
      ['dark', slab(1.962, 1.99, 0.88, 0.92), 0.14],
      ...mirrors(-1.36, 1.14, 1.0, 'dark'),
      headPair(-1.96, 0.6, 0.76, 0.66, 0.12),
      brakePair(1.96, 0.86, 1.3, 0.92, 0.035),
    ],
    panel: { nose: -1.86, tail: -1.5, bz: -1.8, bk: 0.4, mid: 0.3, hoop: 0.6,
             bface: [-1.992, 0.58], gaps: [[-1.8, -0.8]] },
    shadow: 1.8, bubble: 2.4, bubbleY: 1.1, plate: 3.3,
  }),

  // A kart, drawn at its own size and then blown up to fill the hitbox every
  // car shares, so it does not touch things with a gap showing.
  kart: car(scaled(1.25, {
    eye: [1.0, 0.0],
    wheels: [{ r: 0.24, w: 0.24, x: 0.8, zf: -0.78 }, { r: 0.27, w: 0.3, x: 0.8, zr: 0.86 }],
    body: [
      [-1.34, 0.1, 0.4, 0.13, 0.48, 0.22, 0.52, 0.28, 0.48, 0.28, 0.38],
      [-1.16, 0.09, 0.5, 0.14, 0.56, 0.3, 0.6, 0.38, 0.56, 0.38, 0.44],
      [-0.86, 0.09, 0.44, 0.14, 0.48, 0.32, 0.5, 0.42, 0.46, 0.42, 0.36],
      [-0.6, 0.09, 0.3, 0.14, 0.34, 0.3, 0.36, 0.38, 0.32, 0.38, 0.24],
    ],
    parts: [
      ['dark', slab(-1.0, 1.1, 0.08, 0.13), 0.5],
      ['dark', slab(-0.9, 1.05, 0.1, 0.15), 0.03, 0.66],
      ['body', [[-0.46, 0.12], [-0.42, 0.28], [-0.3, 0.32], [0.42, 0.32], [0.56, 0.12]], 0.12, 0.62],
      ['dark', [[0.02, 0.13], [0.1, 0.66], [0.38, 0.66], [0.44, 0.13]], 0.26],
      ['dark', [[-0.24, 0.3], [-0.16, 0.82], [0.12, 0.84], [0.2, 0.3]], 0.2],
      ['dark', [[-0.36, 0.4], [-0.3, 0.6], [-0.18, 0.62], [-0.18, 0.5]], 0.05, 0.22],
      ['cabin', [[-0.18, 0.84], [-0.16, 1.06], [-0.08, 1.14], [0.08, 1.14], [0.16, 1.06], [0.16, 0.84]], 0.15],
      ['glass', slab(-0.19, -0.12, 0.92, 1.03), 0.12],
      ['dark', [[-0.5, 0.46], [-0.44, 0.62], [-0.4, 0.62], [-0.46, 0.46]], 0.15],
      ['dark', slab(0.5, 0.86, 0.14, 0.42), 0.12, 0.3],
      ['dark', slab(0.86, 1.2, 0.3, 0.36), 0.04, 0.3],
      ['dark', slab(1.12, 1.3, 0.12, 0.22), 0.86],
      brakePair(1.3, 0.13, 0.21, 0.45, 0.1),
    ],
    panel: { nose: -1.3, tail: -0.62, bz: -0.96, bk: 0.42, mid: -0.3, hoop: -1.0 },
    shadow: 1.15, bubble: 1.5, bubbleY: 0.5, plate: 1.9,
  })),
};

/** One triangle, wound so it faces away from `ref` (a point inside the solid). */
function orientTri(buf, a, b, c, ref) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  if (nx * (a[0] - ref[0]) + ny * (a[1] - ref[1]) + nz * (a[2] - ref[2]) >= 0) {
    buf.tri(a, b, c, 0xffffff);
  } else {
    buf.tri(a, c, b, 0xffffff);
  }
}

// A body station's ring: five points up the right side, then the same down the
// left. Edge 1 (and its mirror, 7) is the flank; edge 4 is the deck.
function bodyRing(s) {
  const R = [[s[2], s[1]], [s[4], s[3]], [s[6], s[5]], [s[8], s[7]], [s[10], s[9]]];
  return R.concat(R.slice().reverse().map(([x, y]) => [-x, y]));
}
// A greenhouse station's ring: right side, top, left side, and the bottom, which
// is buried in the body and never drawn.
function cabinRing(c) {
  return [[c[2], c[1]], [c[4], c[3]], [-c[4], c[3]], [-c[2], c[1]]];
}

// A cabin ring with a roof rim and, optionally, rounded sides. Each side is
// broken at fraction `g` of the way up, so the glass is a band with painted
// roof above it rather than running to the roof edge; `bulge` pushes the side
// out in a curve between bottom and top, so a round car's cabin is round in
// section instead of a trapezoid with flat sides. `kinds` names each edge -
// window band, rim, roof or the (unbuilt) bottom - for whoever paints it.
const cabinShape = (g, bulge = 0) => {
  const fr = bulge ? [0.35, g] : [g];
  const ring = (c) => {
    const h = c[3] - c[1];
    const right = [[c[2], c[1]]];
    for (const t of fr) {
      right.push([c[2] + (c[4] - c[2]) * t + bulge * h * Math.sin(Math.PI * t), c[1] + h * t]);
    }
    right.push([c[4], c[3]]);
    return right.concat(right.slice().reverse().map(([x, y]) => [-x, y]));
  };
  const side = fr.map((_, k) => (k === 0 ? 0 : fr[k - 1]) < g ? 'side' : 'band')
    .concat(['band']);
  const kinds = side.concat(['top'], side.slice().reverse(), ['bottom']);
  return { ring, kinds };
};

/**
 * Join a list of stations face to face. `pick(edge, segment)` names the buffer
 * each face goes in, or null to leave it out; the two end caps are edge -1,
 * segments 0 and -1. Every face is wound away from the loft's own axis, which
 * holds for anything star-shaped about it - a bonnet sitting down between its
 * wings included, which a convex test would get wrong.
 */
function loft(stations, ringOf, pick) {
  const rings = stations.map((st) => ringOf(st).map(([x, y]) => [x, y, st[0]]));
  const n = rings[0].length;
  const mid = (R) => [0, R.reduce((t, p) => t + p[1], 0) / R.length, R[0][2]];
  for (let i = 0; i + 1 < rings.length; i++) {
    const A = rings[i], B = rings[i + 1], ca = mid(A), cb = mid(B);
    const ref = [0, (ca[1] + cb[1]) / 2, (ca[2] + cb[2]) / 2];
    for (let k = 0; k < n; k++) {
      const buf = pick(k, i);
      if (!buf) continue;
      const k2 = (k + 1) % n;
      // The ring runs anticlockwise, so an edge's outward side is its own
      // direction turned clockwise. Asked of the edge rather than of a centre,
      // because a bonnet between its wings is concave and a centre gets it
      // backwards there - that drew the bonnets hollow.
      const dx = A[k2][0] - A[k][0] + B[k2][0] - B[k][0];
      const dy = A[k2][1] - A[k][1] + B[k2][1] - B[k][1];
      const P = (dx * dx + dy * dy > 1e-8)
        ? [A[k][0] - dy, A[k][1] + dx, A[k][2]] : ref;
      orientTri(buf, A[k], A[k2], B[k2], P);
      orientTri(buf, A[k], B[k2], B[k], P);
    }
  }
  const L = rings.length;
  for (const [R, O, seg] of [[rings[0], rings[1], 0], [rings[L - 1], rings[L - 2], -1]]) {
    const buf = pick(-1, seg);
    if (!buf) continue;
    const c = mid(R), ref = mid(O);
    for (let k = 0; k < n; k++) orientTri(buf, c, R[k], R[(k + 1) % n], ref);
  }
}

/** One convex side-profile polygon, extruded across x. See `CAR_BODIES`. */
function prism(buf, pts, hw, cx) {
  let cz = 0, cy = 0;
  for (const [z, y] of pts) { cz += z; cy += y; }
  cz /= pts.length; cy /= pts.length;
  const face = (a, b, c) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * (a[0] - cx) + ny * (a[1] - cy) + nz * (a[2] - cz) >= 0) buf.tri(a, b, c, 0xffffff);
    else buf.tri(a, c, b, 0xffffff);
  };
  const n = pts.length;
  const P = (i, s) => [cx + s * hw, pts[i][1], pts[i][0]];
  for (const s of [-1, 1]) for (let i = 1; i < n - 1; i++) face(P(0, s), P(i, s), P(i + 1, s));
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    face(P(i, -1), P(i, 1), P(j, 1)); face(P(i, -1), P(j, 1), P(j, -1));
  }
}

// A string's colours in order, and warm white for the plain one.
// Deeper than they look: an unlit colour is lifted on its way to the screen.
// White is a cool one so that nobody takes it for gold across a grid.
const LIGHT_COLORS = {
  white: [0xd4e2ff],
  color: [0xff0a0a, 0x05b81e, 0x0a3cff, 0xffa200, 0xff1484],
  golden: [0xff8408],
};

/**
 * Where the bulbs go on a car, whatever body it has.
 *
 * Nothing is typed per body. The shell's own triangles are cut across at a run
 * of stations from nose to tail, and at each one the string sits on the point
 * furthest out in a fixed direction: nearly sideways for the string along the
 * flank, up and out for the one along the roof edge. So a new body is lit the
 * day it is added, and a string follows a wheel arch or a windscreen because
 * the metal does.
 */
function lightString(shell, kind) {
  const colors = LIGHT_COLORS[kind] || LIGHT_COLORS.white;
  const seg = [];
  let z0 = Infinity, z1 = -Infinity;
  for (const b of shell) {
    for (let i = 0; i + 8 < b.pos.length; i += 9) {
      const t = b.pos.slice(i, i + 9);
      seg.push(t);
      for (const k of [2, 5, 8]) { z0 = Math.min(z0, t[k]); z1 = Math.max(z1, t[k]); }
    }
  }
  /** The point of the car's cross-section at `z` furthest along (dx, dy). */
  const reach = (z, dx, dy) => {
    let best = null, bd = -Infinity;
    for (const t of seg) {
      for (let k = 0; k < 3; k++) {
        const a = k * 3, b = ((k + 1) % 3) * 3;
        const za = t[a + 2], zb = t[b + 2];
        if ((za - z) * (zb - z) > 0 || za === zb) continue;
        const u = (z - za) / (zb - za);
        const x = Math.abs(t[a] + (t[b] - t[a]) * u), y = t[a + 1] + (t[b + 1] - t[a + 1]) * u;
        const d = x * dx + y * dy;
        if (d > bd) { bd = d; best = [x, y]; }
      }
    }
    return best;
  };
  const run = (dx, dy, out) => {
    const pts = [], n = 44;
    for (let k = 0; k <= n; k++) {
      const z = z0 + 0.03 + (z1 - z0 - 0.06) * k / n, q = reach(z, dx, dy);
      if (q) pts.push([q[0] + dx * out, q[1] + dy * out, z]);
    }
    return pts;
  };
  const wire = new MeshBuf();
  const bulbs = [0, 1].map(() => ({ buf: new MeshBuf(), halo: new MeshBuf() }));
  let n = 0;
  const hang = (pts, gap = 0.27) => {
    let owed = gap * 0.5;
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1], b = pts[k];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      if (len < 1e-6) continue;
      wire.quad(a, b, [b[0], b[1] + 0.028, b[2]], [a[0], a[1] + 0.028, a[2]], 0xffffff);
      while (owed <= len) {
        const u = owed / len, c = colors[n % colors.length], B = bulbs[n % 2];
        const x = a[0] + (b[0] - a[0]) * u, y = a[1] + (b[1] - a[1]) * u - 0.03,
              z = a[2] + (b[2] - a[2]) * u;
        const gold = kind === 'golden', w = gold ? 0.054 : 0.048;
        B.buf.box(x, y, z, w, gold ? 0.066 : 0.062, w, c);
        // The glow: a dim diamond in each of the three planes, added to
        // whatever is behind it, so it reads from any side with no texture.
        // Gold's is round, smaller and much fainter, a warmth and not a sparkle.
        const r = gold ? 0.12 : 0.15, dim = mixTo(c, gold ? 0.1 : 0.42);
        glowFan(B.halo, x, y, z, r, dim, gold ? 10 : 4);
        n++;
        owed += gap;
      }
      owed -= len;
    }
  };
  const flank = run(0.97, 0.24, 0.035), roof = run(0.45, 0.89, 0.035);
  const mirror = (pts, s) => pts.map((q) => [q[0] * s, q[1], q[2]]);
  for (const s of [-1, 1]) { hang(mirror(flank, s)); hang(mirror(roof, s)); }
  // Across the two ends, hanging a little in the middle.
  for (const [q, d] of [[flank[0], -0.05], [flank[flank.length - 1], 0.05]]) {
    if (!q) continue;
    const pts = [];
    for (let k = 0; k <= 8; k++) {
      const u = k / 4 - 1;
      pts.push([q[0] * u, q[1] - 0.09 * (1 - u * u), q[2] + d]);
    }
    hang(pts);
  }
  return { bulbs, wire };
}

/** The classic car's outline, which is meshes rather than a `CAR_BODIES` loft. */
function classicShell() {
  const b = new MeshBuf();
  b.box(0, 0.28, 0, 0.95, 0.275, 1.7, 0);
  b.box(0, 0.78, 0.375, 0.775, 0.25, 0.525, 0);
  b.quad([-0.75, 0.55, -0.75], [0.75, 0.55, -0.75], [0.75, 1.03, -0.15],
         [-0.75, 1.03, -0.15], 0);
  return [b];
}

// A scrap's two triangles, as corners.
const SCRAP = [1, 1, 1, -1, -1, -1, 1, 1, -1, -1, -1, 1];
const CONFETTI = [0xe8352c, 0xf2b21c, 0x1fa53a, 0x2478e0, 0xa03ad0, 0xffffff, 0xff5aa8];

/** Points all over the shell's skin, close enough together to measure it by. */
function skin(shell) {
  const out = [], N = 8;
  for (const { pos: p } of shell) {
    for (let i = 0; i + 8 < p.length; i += 9) {
      for (let a = 0; a <= N; a++) {
        for (let b = 0; a + b <= N; b++) {
          const u = a / N, v = b / N, w = 1 - u - v;
          out.push([0, 1, 2].map((k) => p[i + k] * w + p[i + 3 + k] * u + p[i + 6 + k] * v));
        }
      }
    }
  }
  return out;
}

/** The 2027 badge: on the bonnet where every badge goes (`badgeShape` has the
 *  axes), but in blocks that stand a little proud of it, and lit. */
function raisedYear(K, color) {
  const year = new MeshBuf(), glow = new MeshBuf(), side = mixTo(color, 0.3);
  const y = K.loft ? loftDecals(year, K, 0.01).badgeY : () => K.deck + 0.02;
  const k = K.bk, tall = 0.085 * Math.max(k, 0.55), w = 0.086 * k, h = 0.096 * k;
  const P = (u, v, up) => {
    if (K.bface) return [-u, K.bface[1] + v, K.bface[0] - up];
    const z = K.bz + v * STRETCH;
    return [-u, y(z) + up, z];
  };
  const rows = { 2: '###..#####..###', 0: '####.##.##.####', 7: '###..#..#..#..#' };
  [...'2027'].forEach((d, n) => {
    for (let i = 0; i < 15; i++) {
      if (rows[d][i] !== '#') continue;
      const u = (n * 4 + i % 3 - 7.5) * w, v = (1.5 - Math.floor(i / 3)) * h;
      const at = [[u, v], [u + w, v], [u + w, v + h], [u, v + h]];
      year.quad(...at.map(([a, b]) => P(a, b, tall)), color);
      for (let e = 0; e < 4; e++) {
        const [a, b] = at[e], [c, f] = at[(e + 1) % 4];
        year.quad(P(a, b, 0), P(c, f, 0), P(c, f, tall), P(a, b, tall), side);
      }
    }
  });
  // The light it throws on the paint round it, and a little into the air.
  const N = 24, R = [0, 0.35, 0.7, 1], lit = [0.32, 0.2, 0.06, 0].map((q) => mixTo(color, q));
  for (let e = 0; e < N; e++) {
    const q = (r, t) => P(Math.cos(t / N * TAU) * r * 0.95 * k, Math.sin(t / N * TAU) * r * 0.5 * k, tall * 0.3);
    for (let r = 0; r < 3; r++) {
      glow.quadV(q(R[r], e), q(R[r], e + 1), q(R[r + 1], e + 1), q(R[r + 1], e),
                 lit[r], lit[r], lit[r + 1], lit[r + 1]);
    }
  }
  const [cx, cy, cz] = P(0, 0, tall);
  glowFan(glow, cx, cy, cz, 0.6 * k, mixTo(color, 0.02), N, 1);
  return { year, glow };
}

const HUNDRED = { 1: '.#.##..#..#.###', 0: '####.##.##.####' };

/** The 100 badge: the number in a portal, standing a little proud of the bonnet.
 *  `picked` colors the ring, which is a rainbow otherwise. */
function raisedHundred(K, picked) {
  const buf = new MeshBuf(), k = K.bk, tall = 0.07 * Math.max(k, 0.55);
  const y = K.loft ? loftDecals(buf, K, 0.01).badgeY : () => K.deck + 0.02;
  const P = (u, v, up) => {
    if (K.bface) return [-u, K.bface[1] + v, K.bface[0] - up];
    const z = K.bz + v;
    return [-u, y(z) + up, z];
  };
  // Round the color wheel once: 255 at a channel's own third, 51 opposite.
  const wheel = (f) => [0, 1 / 3, 2 / 3].reduce((c, at) => {
    const d = Math.abs(((f - at + 1.5) % 1) - 0.5);
    return c * 256 + Math.round(51 + 204 * Math.min(1, Math.max(0, 2 - 6 * d)));
  }, 0);
  const N = 42, RX = 0.74 * k, RY = 0.43 * k;
  const at = (t, r, up) => P(Math.cos(t / N * TAU) * RX * r, Math.sin(t / N * TAU) * RY * r, up);
  for (let e = 0; e < N; e++) {
    const c = linear(picked ? picked.getHex() : wheel(e / N)), side = mixTo(c, 0.6);
    buf.quad(at(e, 1, tall), at(e + 1, 1, tall), at(e + 1, 0.83, tall), at(e, 0.83, tall), c);
    for (const r of [1, 0.83]) buf.quad(at(e, r, 0), at(e + 1, r, 0), at(e + 1, r, tall), at(e, r, tall), side);
    buf.tri(P(0, 0, tall * 0.25), at(e, 0.84, tall * 0.25), at(e + 1, 0.84, tall * 0.25), linear(0x1a0f3c));
  }
  const w = 0.076 * k, h = 0.095 * k, hi = tall * 0.95;
  [...'100'].forEach((d, n) => {
    for (let i = 0; i < 15; i++) {
      if (HUNDRED[d][i] !== '#') continue;
      const u = (n * 4 + i % 3 - 5.5) * w, v = (1.5 - Math.floor(i / 3)) * h;
      const q = [[u, v], [u + w, v], [u + w, v + h], [u, v + h]];
      buf.quad(...q.map(([a, b]) => P(a, b, hi)), 0xffffff);
      for (let e = 0; e < 4; e++) {
        const [a, b] = q[e], [c, f] = q[(e + 1) % 4];
        buf.quad(P(a, b, 0), P(c, f, 0), P(c, f, hi), P(a, b, hi), 0x8a86a0);
      }
    }
  });
  return buf;
}

/**
 * Daily #100's two hats, stood on the highest part of the body over the driver,
 * and how high they reach. Nothing is placed per body: the seat is measured off
 * the shell, so a new body can wear one the day it is added.
 */
function roofHat(shell, kind, eye) {
  const near = eye ? Math.min(eye[1] + 0.1, 0.5) : 0.37;
  const over = skin(shell).filter((p) => Math.abs(p[0]) < 0.25 && Math.abs(p[2] - near) < 0.45);
  const Y = over.length ? Math.max(...over.map((p) => p[1])) : 1;
  const flat = over.filter((p) => p[1] > Y - 0.03).map((p) => p[2]);
  const Z = flat.length ? (Math.min(...flat) + Math.max(...flat)) / 2 : near;
  const S = 0.72, buf = new MeshBuf();
  let top = 0;
  const at = (x, y, z) => { top = Math.max(top, Y + y * S); return [x * S, Y - 0.02 + y * S, Z + z * S]; };
  const round = (t, r, y) => at(Math.cos(t) * r, y, Math.sin(t) * r);
  /** A surface of revolution through `[radius, height]` pairs. */
  const lathe = (prof, n, color) => {
    for (let k = 0; k + 1 < prof.length; k++) {
      for (let j = 0; j < n; j++) {
        const a = j / n * TAU, b = (j + 1) / n * TAU, [r0, y0] = prof[k], [r1, y1] = prof[k + 1];
        buf.quad(round(a, r0, y0), round(a, r1, y1), round(b, r1, y1), round(b, r0, y0),
                 typeof color === 'function' ? color(k, j) : color);
      }
    }
  };
  /** A bead: `n` 4 is a cut gem, more is rounder. */
  const bead = (x, y, z, r, color, n = 6) => {
    const rows = n === 4 ? [[0, -1], [1, 0], [0, 1]] : [[0, -1], [0.87, -0.5], [0.87, 0.5], [0, 1]];
    for (let k = 0; k + 1 < rows.length; k++) {
      for (let j = 0; j < n; j++) {
        const p = (i, [q, h]) => at(x + Math.cos(i / n * TAU) * q * r, y + h * r, z + Math.sin(i / n * TAU) * q * r);
        buf.quad(p(j, rows[k]), p(j, rows[k + 1]), p(j + 1, rows[k + 1]), p(j + 1, rows[k]), color);
      }
    }
  };
  const block = (x, y, z, hx, hy, hz, color) => {
    const c = at(x, y, z);
    at(x, y + hy, z);
    buf.box(c[0], c[1], c[2], hx * S, hy * S, hz * S, color);
  };
  const ring = (n, r, y, size, color, sides) => {
    for (let i = 0; i < n; i++) {
      const t = i / n * TAU - Math.PI / 2;
      bead(Math.cos(t) * r, y, Math.sin(t) * r, size, typeof color === 'function' ? color(i) : color, sides);
    }
  };
  const gold = linear(0xffc22e), deep = linear(0xd8921a), pearl = 0xf2f2f2;
  if (kind === 'party') {
    const R = 0.52, H = 1.3;
    lathe([[R, 0], [0, H]], 24, linear(0x6a35e0));
    ring(18, R, 0.05, 0.095, gold);
    // The 100, on the slope in front.
    const w = 0.05, h = 0.085, lean = R / H;
    [...'100'].forEach((d, n) => {
      for (let i = 0; i < 15; i++) {
        if (HUNDRED[d][i] !== '#') continue;
        const x = -(n * 4 + i % 3 - 5) * w, y = 0.53 - Math.floor(i / 3) * h;
        block(x, y, -(R - y * lean) - 0.005, w / 2, h / 2, 0.045, gold);
      }
    });
    // The star on top, front and back with an edge between.
    const P = (i, z) => {
      const t = i / 10 * TAU + Math.PI / 2, r = i % 2 ? 0.1 : 0.24;
      return at(Math.cos(t) * r, 1.4 + Math.sin(t) * r, z);
    };
    for (let i = 0; i < 10; i++) {
      for (const z of [-0.04, 0.04]) buf.tri(at(0, 1.4, z * 1.8), P(i, z), P(i + 1, z), i % 2 ? gold : deep);
      buf.quad(P(i, -0.04), P(i + 1, -0.04), P(i + 1, 0.04), P(i, 0.04), deep);
    }
    return { buf, top };
  }
  // The imperial crown: ermine, a jeweled band, velvet, two arches, an orb and cross.
  const R = 0.56, gems = [0xe0183c, 0x1f6bff, 0x12b35a].map(linear);
  ring(24, R, 0.06, 0.1, pearl);
  for (let i = 0; i < 12; i++) {
    const t = (i + 0.5) / 12 * TAU;
    bead(Math.cos(t) * (R + 0.085), 0.08, Math.sin(t) * (R + 0.085), 0.03, 0x08080a);
  }
  lathe([[R, 0.1], [R + 0.04, 0.12], [R + 0.04, 0.16], [R, 0.18], [R, 0.34], [R + 0.035, 0.36],
         [R + 0.035, 0.39], [R - 0.03, 0.41]], 32, (k) => (k === 3 ? deep : gold));
  ring(12, R + 0.03, 0.26, 0.075, (i) => gems[i % 3], 4);
  lathe([0, 1, 2, 3, 4, 5].map((i) => [Math.cos(i / 5 * Math.PI / 2) * 0.5, 0.36 + Math.sin(i / 5 * Math.PI / 2) * 0.46]),
        20, linear(0x8a1234));
  for (let i = 0; i < 8; i++) {          // the small points between the arches
    const t = i / 8 * TAU, d = Math.PI / 8 * 0.95;
    buf.tri(round(t - d, R, 0.38), round(t, R * 1.06, 0.6), round(t + d, R, 0.38), i % 2 ? gold : deep);
    bead(Math.cos(t) * R * 1.06, 0.62, Math.sin(t) * R * 1.06, 0.05, pearl);
  }
  for (const turn of [Math.PI / 4, -Math.PI / 4]) {
    const c = Math.cos(turn), s = Math.sin(turn), N = 14;
    const q = (i, r, side) => {
      const t = i / N * Math.PI, x = Math.cos(t) * r;
      return at(x * c - side * s, 0.38 + Math.sin(t) * r * 1.05, x * s + side * c);
    };
    for (let i = 0; i < N; i++) {
      for (const [r0, s0, r1, s1, col] of [[R + 0.03, -0.05, R + 0.03, 0.05, gold], [R - 0.04, -0.05, R - 0.04, 0.05, deep],
                                           [R + 0.03, -0.05, R - 0.04, -0.05, gold], [R + 0.03, 0.05, R - 0.04, 0.05, gold]]) {
        buf.quad(q(i, r0, s0), q(i + 1, r0, s0), q(i + 1, r1, s1), q(i, r1, s1), col);
      }
      if (i > 1 && i < N - 1) {
        const t = i / N * Math.PI, x = Math.cos(t) * (R + 0.06);
        bead(x * c, 0.38 + Math.sin(t) * (R + 0.06) * 1.05, x * s, 0.045, pearl);
      }
    }
  }
  bead(0, 1.1, 0, 0.13, gold, 8);
  block(0, 1.34, 0, 0.032, 0.15, 0.032, gold);
  block(0, 1.37, 0, 0.11, 0.032, 0.032, gold);
  bead(0, 1.37, -0.04, 0.05, gems[0], 4);
  return { buf, top };
}

/** Two sparklers stood on the tail, and four bursts for them to flicker through. */
function sparklers(shell) {
  const pts = skin(shell), rnd = mulberry(2027);
  const back = Math.max(...pts.map((p) => p[2])) - 0.3;
  const near = pts.filter((p) => Math.abs(p[2] - back) < 0.2 && Math.abs(p[0]) < 0.8);
  const y0 = near.length ? Math.max(...near.map((p) => p[1])) : 0.5;
  const sticks = new MeshBuf(), glow = new MeshBuf();
  const bursts = [0, 1, 2, 3].map(() => new MeshBuf());
  for (const s of [-1, 1]) {
    const x = s * 0.6, y = y0 + 0.75;
    sticks.box(x, y0 + 0.35, back, 0.016, 0.4, 0.016, 0x6c727c);
    glowFan(glow, x, y, back, 0.8, mixTo(0xff8a20, 0.03), 18, 2);
    glowFan(glow, x, y, back, 0.42, mixTo(0xff8a20, 0.12), 18, 2);
    for (const b of bursts) {
      for (let i = 0; i < 30; i++) {
        const t = rnd() * Math.PI * 2, h = rnd() * 2 - 1, q = Math.sqrt(1 - h * h);
        const d = [q * Math.cos(t), h, q * Math.sin(t)], l = 0.2 + rnd() * 0.42, w = 0.011;
        const at = (r) => [x + d[0] * r, y + d[1] * r, back + d[2] * r];
        const a = at(l * 0.25), e = at(l), col = rnd() < 0.4 ? 0xffffff : 0xffc040;
        // Two crossed slivers, so a spark has a width from every side.
        const u = [-Math.sin(t) * w, 0, Math.cos(t) * w];
        const v = [-h * Math.cos(t) * w, q * w, -h * Math.sin(t) * w];
        for (const k of [u, v]) {
          b.tri([a[0] - k[0], a[1] - k[1], a[2] - k[2]],
                [a[0] + k[0], a[1] + k[1], a[2] + k[2]], e, col);
        }
      }
    }
  }
  return { sticks, glow, bursts };
}

/** Two party poppers low on the tail, like a pair of exhausts, and where each
 *  one's mouth is. */
function poppers(shell) {
  const all = skin(shell), high = 0.68 * Math.max(...all.map((p) => p[1]));
  // Below the driver's head, which on a kart is the furthest back there is.
  const pts = all.filter((p) => Math.abs(p[0]) < 0.6 && p[1] < high), buf = new MeshBuf();
  const tail = Math.max(...pts.map((p) => p[2]));
  const y0 = Math.min(...pts.filter((p) => p[2] > tail - 0.12).map((p) => p[1])) + 0.12;
  const N = 10, long = 0.36, rise = 0.12, mouths = [];
  for (const s of [-1, 1]) {
    const x = s * 0.42, z = tail - 0.06;
    const ring = (u, e) => {
      const r = 0.05 + 0.085 * u, t = e / N * Math.PI * 2;
      return [x + Math.cos(t) * r, y0 + rise * u + Math.sin(t) * r, z + long * u];
    };
    for (let e = 0; e < N; e++) {
      for (let k = 0; k < 4; k++) {
        buf.quad(ring(k / 4, e), ring(k / 4, e + 1), ring((k + 1) / 4, e + 1),
                 ring((k + 1) / 4, e), k % 2 ? 0xffffff : 0xe89a10);
      }
      buf.tri([x, y0 + rise * 0.8, z + long * 0.8], ring(0.98, e), ring(0.98, e + 1), 0x2a1a08);
    }
    mouths.push([x, y0 + rise, z + long]);
  }
  return { buf, mouths };
}

/**
 * The winner's confetti: fired out of the two poppers and left hanging there.
 *
 * In the world and not on the car, so the trail bends round the corner you just
 * took. A piece leaves the mouth small and at the car's own speed, and it is the
 * air that takes it away: given a slower start it was simply there, behind you.
 * One mesh whose corners are moved, so it is one draw however much is in the
 * air. Kept low, small and short-lived: it goes past your own camera and the
 * driver behind has to see the road through it.
 */
class Confetti {
  constructor(material, mouths, count = 900) {
    this.mouths = mouths;
    this.bits = Array.from({ length: count }, () => ({ life: 0, p: [0, 0, 0], v: [0, 0, 0] }));
    const buf = new MeshBuf(), o = [0, 0, 0];
    for (let i = 0; i < count; i++) buf.quad(o, o, o, o, CONFETTI[i % CONFETTI.length]);
    this.mesh = buf.toMesh(material);
    this.mesh.frustumCulled = false;
    this.next = 0;
    this.owed = 0;
    this.last = null;
  }

  update(car) {
    const now = performance.now() / 1000, c = car.position;
    const L = this.last || { t: now, x: c.x, y: c.y, z: c.z };
    const dt = Math.min(0.05, Math.max(0, now - L.t));
    this.last = { t: now, x: c.x, y: c.y, z: c.z };
    if (!dt) return;
    const move = [c.x - L.x, c.y - L.y, c.z - L.z];
    const far = Math.hypot(...move);
    const back = new THREE.Vector3(0, 0, 1).applyQuaternion(car.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(car.quaternion);
    const side = new THREE.Vector3(1, 0, 0).applyQuaternion(car.quaternion);
    // Further than a car goes in a frame is a respawn: no paper along the way.
    const drive = far < 8 ? Math.min(1, far / dt / 30) : 0;
    this.owed += dt * (50 + 560 * drive);
    for (; this.owed >= 1; this.owed--) {
      const b = this.bits[this.next = (this.next + 1) % this.bits.length];
      const s = Math.random() * 2 - 1, h = Math.random(), u = far < 8 ? Math.random() : 0;
      const m = this.mouths[this.next % this.mouths.length], kick = 4 + Math.random() * 4;
      b.life = b.full = 1 + Math.random() * 0.55;
      b.turn = Math.random() * 6.3;
      b.rate = 5 + Math.random() * 9;
      ['x', 'y', 'z'].forEach((k, i) => {
        b.v[i] = (far < 8 ? move[i] / dt : 0) + back[k] * kick + side[k] * (s * 3.4 + m[0])
          + up[k] * (0.8 + h * 4);
        // Let go `u` of a frame ago, so it is out of the mouth by that much.
        b.p[i] = c[k] - move[i] * u + side[k] * m[0] + up[k] * m[1] + back[k] * m[2]
          + b.v[i] * u * dt;
      });
    }
    const pos = this.mesh.geometry.attributes.position, A = pos.array;
    this.bits.forEach((b, i) => {
      b.life -= dt;
      const r = b.life > 0 ? 0.1 * Math.min(1, b.life * 5, 0.25 + (b.full - b.life) * 5) : 0;
      if (r) {
        b.turn += b.rate * dt;
        for (let k = 0; k < 3; k++) { b.v[k] *= 1 - 3.2 * dt; b.p[k] += b.v[k] * dt; }
        b.v[1] -= 3 * dt;
      }
      const s = Math.sin(b.turn || 0) * r, t = Math.cos(b.turn || 0) * r;
      const g = Math.sin((b.turn || 0) * 0.6) * r, h = Math.cos((b.turn || 0) * 0.6) * r;
      // Corners of a tumbling scrap: +-(t, s, 0) and +-(-g/2, 0, h) from its middle.
      for (let q = 0; q < 6; q++) {
        const m = SCRAP[q * 2], n = SCRAP[q * 2 + 1], o = i * 18 + q * 3;
        A[o] = b.p[0] + t * m - g * 0.6 * n;
        A[o + 1] = b.p[1] + s * m;
        A[o + 2] = b.p[2] + h * 0.6 * n;
      }
    });
    pos.needsUpdate = true;
  }
}

/** A soft round glow with no texture: a fan in each of the three planes, or two to
 *  leave out the flat one (a streak from behind), or one to face front. */
function glowFan(buf, x, y, z, r, c, N, planes = 3) {
  const P = [[r, 0, 0], [0, r, 0], [0, 0, r]];
  for (const [i, j] of [[0, 1], [1, 2], [0, 2]].slice(0, planes)) {
    const q = [];
    for (let e = 0; e < N; e++) {
      const s = Math.cos(e / N * Math.PI * 2), t = Math.sin(e / N * Math.PI * 2);
      q.push([x + P[i][0] * s + P[j][0] * t, y + P[i][1] * s + P[j][1] * t,
              z + P[i][2] * s + P[j][2] * t]);
    }
    for (let e = 0; e < N; e++) buf.triV([x, y, z], q[e], q[(e + 1) % N], c, 0, 0);
  }
}

/** `c` scaled toward black by `k`, for something drawn additively. */
function mixTo(c, k) {
  return (Math.round(((c >> 16) & 255) * k) << 16) | (Math.round(((c >> 8) & 255) * k) << 8)
    | Math.round((c & 255) * k);
}

/**
 * Everything but the decals, for a car out of `CAR_BODIES`: one merged mesh per
 * material, then the wheels. The cabin shares the body's mesh when the roof is
 * not its own colour, which is the one-material case the classic car has too.
 */
function buildBody(view, M, L, m) {
  const solid = view._solid, ghost = m.ghost;
  const bufs = {};
  const B = (k) => {
    const key = k === 'cabin' && m.cabin === m.body ? 'body' : k;
    return bufs[key] || (bufs[key] = new MeshBuf());
  };
  if (M.body) loft(M.body, bodyRing, () => B('body'));
  if (M.cabin) {
    const C = M.cabin;
    const rim = M.rim != null;
    const shape = rim ? cabinShape(M.rim, M.bulge || 0) : null;
    loft(C, rim ? shape.ring : cabinRing, (k, i) => {
      const kind = rim ? shape.kinds[k] : ['side', 'top', 'side', 'bottom'][k];
      if (kind === 'bottom') return null;
      const f = C[i === -1 ? C.length - 2 : i][5];
      const top = kind === 'top', band = kind === 'band';
      // The rim is never glass: over a side window it is roof, and beside a
      // windscreen or a rear window it is the pillar - glass there ran the
      // screen straight into the side windows.
      const ch = band ? (f[0] === 'r' ? 'r' : 'b') : top ? f[0] : f[1];
      return B(ch === 'g' ? 'glass' : ch === 'r' ? 'cabin' : 'body');
    });
  }
  for (const [k, pts, hw, cx] of M.parts) {
    const buf = B(k);
    if (cx) { prism(buf, pts, hw, cx); prism(buf, pts, hw, -cx); }
    else prism(buf, pts, hw, 0);
  }
  const basic = (c) => {
    const mm = new THREE.MeshBasicMaterial({ color: c, transparent: ghost, opacity: solid });
    view._mats.push(mm);
    return mm;
  };
  const brake = bufs.brake ? basic(BRAKE_OFF) : null;
  const mats = { body: m.body, cabin: m.cabin, dark: m.dark, glass: m.glass,
                 lamp: bufs.lamp ? basic(0xffeccc) : null, brake };
  for (const k of Object.keys(bufs)) view.body.add(bufs[k].toMesh(mats[k]));
  // What the Christmas lights are strung over: the shell, not the wing or lamps.
  view._shell = [bufs.body, bufs.cabin, bufs.glass].filter(Boolean);
  view.brakeMats = brake ? [brake] : [];

  const hasRim = !!L.rimStyle && (L.rimStyle !== 'stock' || L.rimSet);
  const rimGeo = hasRim ? rimGeometry(L.rimStyle) : null;
  const rimMat = hasRim ? m.mat(L.rim, { side: THREE.DoubleSide }, true) : null;
  view.wheels = [];
  view.steered = [];
  const geos = {};
  for (const W of M.wheels) {
    const gk = W.r + '|' + W.w;
    let geo = geos[gk];
    if (!geo) {
      geo = geos[gk] = new THREE.CylinderGeometry(W.r, W.r, W.w, 14);
      geo.rotateZ(Math.PI / 2);
    }
    const z = W.z, front = W.front;
    {
      for (const s of [-1, 1]) {
        const hub = new THREE.Group();
        hub.position.set(s * W.x, W.r - 0.02, z);
        const w = new THREE.Mesh(geo, m.tyre);
        hub.add(w);
        if (rimGeo) {
          const r = new THREE.Mesh(rimGeo, rimMat);
          r.position.x = s * (W.w / 2 + 0.005);
          r.rotation.y = s < 0 ? Math.PI : 0;
          r.scale.set(1, W.r / 0.42, W.r / 0.42);
          w.add(r);
        }
        view.body.add(hub);
        view.wheels.push(w);
        if (front) view.steered.push(hub);
      }
    }
  }
}

export class CarView {
  constructor(scene, livery, opts = {}) {
    this.group = new THREE.Group();
    this.body = new THREE.Group();
    this.group.add(this.body);
    const ghost = !!opts.ghost;
    const L = liveryOf(livery);
    this.livery = L;
    const col = L.body;

    // Every material the car is built from, kept so it can be turned
    // translucent and back at run time - see setGhostly. The label is
    // deliberately not one of them: a name has to stay readable whatever the
    // car under it is doing.
    //
    // `_solid` is what "not translucent" means for *this* car, which is not
    // always opaque: a ghost is born translucent, so making one solid because a
    // phase changed would turn the ghost into a fifth real-looking car.
    this._mats = [];
    this._solid = ghost ? GHOST_OPACITY : 1;
    // `painted` picks the finish; everything that is not paint - glass, tyres,
    // the lamps - stays matte whatever the car is wearing, because a shiny tyre
    // is not a thing and a glossy lamp lens fights the one signal on the car
    // that has to be unambiguous.
    const mat = (c, extra = {}, painted = false) => {
      const spec = painted ? FINISH[L.finish] : null;
      const opt = Object.assign({ color: c, flatShading: true,
                                  transparent: ghost, opacity: this._solid },
                                (spec && spec.mat) || {}, extra);
      if (spec && spec.glow) opt.emissive = new THREE.Color(c).multiplyScalar(spec.glow);
      const m = spec ? new THREE.MeshPhongMaterial(opt)
                     : new THREE.MeshLambertMaterial(opt);
      if (spec && spec.irid) iridesce(m);
      this._mats.push(m);
      return m;
    };

    // The finish's *paint* half, here and only here - the decal material below is
    // painted too and would tint every stripe on the car. See `paintOf`.
    const bodyMat = mat(paintOf(col, L.finish), {}, true);
    const darkMat = mat(paintOf(L.trim, L.finish), {}, true);
    // The roof is `bodyMat` when nobody has picked a colour for it, which is the
    // one-material case and the common one; a chosen colour is a third painted
    // material and the only thing on the car that costs one.
    const cabinMat = L.roof ? mat(paintOf(L.roof, L.finish), {}, true) : bodyMat;
    const glassMat = mat(L.glass);
    const tyreMat = mat(0x1c1f26);

    // chassis: a wedge-ish stack of boxes, Polytrack-simple
    //
    // **The body is the whole car and its front face is the front of the car.**
    // There is no nose piece, no bumper slab and nothing standing out in front:
    // three separate attempts at a front all read worse than nothing, because a
    // separate panel meeting the bonnet draws a line across the widest, flattest,
    // best-lit surface on the car, and the two sides of that line catch the light
    // differently however carefully the pieces are aligned. Sloped it is a
    // crease, flat it is a step, inset it is a step down the flanks too.
    //
    // So the only things on the front are the lamps, and they sit **flush** in the
    // face rather than proud of it. The overhang goes with the bumper, which
    // leaves the front about as short as the rear already was - the car reads as
    // symmetrical now rather than as a long nose with no tail.
    const M = CAR_BODIES[L.model];
    this.model = M ? L.model : 'classic';
    // Where the driver's eye is in this body, for the in-car view.
    this.eye = M ? M.eye : null;
    if (M) {
      buildBody(this, M, L, { body: bodyMat, cabin: cabinMat, dark: darkMat,
                              glass: glassMat, tyre: tyreMat, mat, ghost });
    } else {
    const lower = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.55, 3.4), bodyMat);
    lower.position.y = 0.28;
    this.body.add(lower);
    // Shorter than the body it sits on, because the front of it is the windscreen
    // rather than a wall - see below.
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.5, 1.05), cabinMat);
    cabin.position.set(0, 0.78, 0.375);
    this.body.add(cabin);
    // **The raked windscreen.** The cabin used to be a plain box, so the front of
    // it was a dead-vertical wall rising 0.475 straight out of the bonnet, which
    // no car has. This is a slab lying along the line from the deck at z = -0.75
    // up to the roof at z = -0.15: a rise of 0.475 over 0.6, about 52 degrees off
    // vertical.
    //
    // It replaces the old glass box rather than joining it, so the cabin costs no
    // more than it did. That box was 1.42 wide inside a 1.55 cabin, so its sides
    // were buried and the only part of it anybody ever saw *was* the windscreen
    // face - which is exactly what this is, at the right angle.
    //
    // **Positioned by its top face, not its centre.** A slab has thickness, and
    // the thing that has to land on the line from the deck to the roof is the pane
    // you can see, so the centre sits half a thickness under that line along its
    // own normal. Put the centre on the line instead and the leading edge stands
    // an eighth of a unit proud of the bonnet, drawing a dark fin up out of the
    // paint rather than a windscreen.
    const screen = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.34, 0.765), glassMat);
    screen.position.set(0, 0.656, -0.345);
    screen.rotation.x = -0.667;
    this.body.add(screen);
    // Headlights: one mesh, one material, and **the colour is not yours**. The
    // reasoning is the brake lamps' own, a screen down: the lamps are the only
    // thing another driver reads off your car, which is why the amber drift state
    // was taken out again. A headlight somebody can paint black is the same
    // mistake with a settings page in front of it.
    //
    // Unlit and built by hand rather than through `mat()`, for the same reason the
    // brake lamps are: `mat()` makes a lit material and takes the finish, so a
    // lens would go glossy with the paint and darken on the side away from the
    // sun. A lamp is a lamp at every angle. One `MeshBuf` rather than two meshes
    // because, unlike the brake lamps, these never change independently.
    //
    // **Flush, which means 0.01 proud and not 0.** The body's front face is at
    // z = -1.7; a lens whose own face is at exactly -1.7 is coplanar with it and
    // the two z-fight into a flicker, and a lens set even a thousandth *behind* it
    // vanishes inside the bodywork. A hundredth is the same trick the livery
    // decals use for the same reason, and it is invisible at this scale.
    const lamps = new MeshBuf();
    for (const s of [-1, 1]) lamps.box(s * 0.53, 0.36, -1.67, 0.25, 0.07, 0.04, 0xffeccc);
    const headMat = new THREE.MeshBasicMaterial({
      color: 0xffeccc, transparent: ghost, opacity: this._solid });
    this._mats.push(headMat);
    this.body.add(lamps.toMesh(headMat));
    const wing = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.12, 0.42), darkMat);
    wing.position.set(0, 0.92, 1.72);
    this.body.add(wing);
    for (const s of [-1, 1]) {
      const stay = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.34, 0.12), darkMat);
      stay.position.set(s * 0.7, 0.74, 1.72);
      this.body.add(stay);
    }

    // wheels
    const wheelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.34, 10);
    wheelGeo.rotateZ(Math.PI / 2);
    // A rim is **one geometry for the whole face**, built once here and shared by
    // all four wheels, not a disc plus N spoke meshes. That is a draw-call
    // decision rather than a tidiness one: five spokes as separate meshes is
    // twenty-four extra meshes on one car and nearly two hundred on a full grid,
    // which is real cost on a phone. Merged, the wheels go from four meshes to
    // eight whatever style is on them.
    //
    // Built with `MeshBuf`, which is the project's own triangle accumulator and
    // already does exactly this for the entire track. `mergeGeometries` is a
    // three.js addon and is deliberately not vendored here.
    // Stock earns a rim face only once somebody paints it - see `rimSet`. So the
    // default car still costs 14 meshes and 7 materials, and a painted stock
    // wheel costs the 4 meshes, 1 material and 1 geometry that choosing any other
    // wheel style already costs.
    const hasRim = !!L.rimStyle && (L.rimStyle !== 'stock' || L.rimSet);
    const rimGeo = hasRim ? rimGeometry(L.rimStyle) : null;
    // Double-sided on purpose: a rim is a flat plate on the outboard face of
    // each wheel, and the left pair are mirrored, so one of the two sides would
    // otherwise be facing away and draw nothing at all.
    const rimMat = hasRim ? mat(L.rim, { side: THREE.DoubleSide }, true) : null;
    this.wheels = [];
    this.steered = [];
    for (const [x, z, front] of [[-1.0, -1.15, true], [1.0, -1.15, true],
                                 [-1.0, 1.25, false], [1.0, 1.25, false]]) {
      const hub = new THREE.Group();
      hub.position.set(x, 0.4, z);
      const w = new THREE.Mesh(wheelGeo, tyreMat);
      hub.add(w);
      if (rimGeo) {
        // One rim per wheel, on the outboard face, and it spins with the tyre -
        // so it is parented to the wheel rather than to the hub. A rim that
        // stayed still while the tyre turned would be the only part of the car
        // that is obviously wrong at any speed.
        const r = new THREE.Mesh(rimGeo, rimMat);
        r.position.x = (x < 0 ? -1 : 1) * 0.175;
        r.rotation.y = x < 0 ? Math.PI : 0;
        w.add(r);
      }
      this.body.add(hub);
      this.wheels.push(w);
      if (front) this.steered.push(hub);
    }

    // Every decal on the car as one mesh - however many stripes the livery is
    // made of, **and the badge with them**. The same trick pays for `fade`, which
    // is a colour ramp baked straight into the vertices rather than a texture the
    // rest of this renderer does not have; and it is what makes a badge free,
    // where it used to be a whole draw call for a shape the size of a hand.
    }
    const deco = decalMesh(L, M ? M.panel : undefined);
    if (deco) {
      const decoMat = mat(0xffffff, { vertexColors: true }, true);
      const m = deco.toMesh(decoMat);
      this.body.add(m);
    }
    if (L.badge === 'newyear' || L.trail === 'confetti' || L.lights === 'sparklers') this._dressUp(L, M);
    if (L.lights !== 'off' && L.lights !== 'sparklers') this._hangLights(L, M);
    this._plateY = M ? M.plate : 2.5;
    if (L.badge === 'hundred') {
      const paint = this._unlit({ color: 0xffffff, vertexColors: true, side: THREE.DoubleSide });
      this.body.add(raisedHundred(M ? M.panel : CLASSIC_PANEL, L.badgeColor).toMesh(paint));
    }
    if (L.hat !== 'none') this._wearHat(L.hat, M);
    this._bubbleR = M ? M.bubble : 1.85;
    this._bubbleY = M ? M.bubbleY : 0.55;

    // contact shadow: one dark disc laid on the surface under the car
    this._shadowOpacity = ghost ? 0.1 : 0.24;
    this.shadow = new THREE.Mesh(
      new THREE.CircleGeometry(M ? M.shadow : 1.5, 14),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true,
                                    opacity: this._shadowOpacity, depthWrite: false }));
    this.shadow.rotation.x = -Math.PI / 2;
    scene.add(this.shadow);
    // A glow finish gives off light: a slightly larger see-through copy of the
    // painted shell that adds light around the car's outline, and a soft halo
    // that always faces the camera. The paint itself is lit from inside
    // (`glow` in FINISH), so the shading cannot dim it either.
    if (!ghost && L.finish === 'glow') {
      const tint = new THREE.Color(L.body);
      const hull = new THREE.MeshBasicMaterial({ color: tint, side: THREE.BackSide,
        transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false });
      for (const m of [...this.body.children]) {
        if (m.material !== bodyMat && m.material !== cabinMat) continue;
        const shell = new THREE.Mesh(m.geometry, hull);
        shell.scale.set(1.06, 1.08, 1.04);
        shell.position.y = -0.04;
        this.body.add(shell);
      }
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: tint,
        transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false }));
      // Kept clear of the road: a flat disc facing the camera that dips below
      // the surface gets cut off by it into a half circle.
      halo.scale.set(6.2, 2.5, 1);
      halo.position.y = 1.3;
      this.body.add(halo);
    }

    // Brake lights. Two panels on the tail, unlit material so they read as
    // emissive without a second light in the scene: dark red at rest, full red
    // the instant you touch the brakes. They are on the *car*, not the HUD, so
    // you can see the driver ahead of you braking - which is the only reason a
    // detail like this is worth any geometry at all.
    //
    // Two states and no third one. Drifting had an amber state for a while and
    // it is gone: the handbrake counts as braking, so a slide meant the lamps
    // changed colour rather than coming on, and a car that goes yellow every
    // time it steps out reads as a fault rather than as a driver.
    if (!M) {
    this.brakeMats = [];
    for (const s of [-1, 1]) {
      const m = new THREE.MeshBasicMaterial({
        color: BRAKE_OFF, transparent: ghost, opacity: this._solid });
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.22, 0.1), m);
      lamp.position.set(s * 0.6, 0.5, 1.73);
      this.body.add(lamp);
      this.brakeMats.push(m);
      this._mats.push(m);
    }
    }
    // **The nameplate is the car's colour and nothing else.** It used to turn the
    // record green for anybody wearing the laurel, which was worth it while the
    // badge was a bar on the bumper that nothing could see: a decal on a low-poly
    // car is invisible at the distance you actually see rivals from, and the name
    // over it is legible from anywhere.
    //
    // It stopped being worth it when the badge became a case of seven. Green would
    // then mean "wearing one of the three green ones", which is not a fact worth a
    // colour; and the alternative - a plate per badge - takes away the one thing
    // the plate is good at, which is being that driver's colour. The badge is on
    // the bonnet now and says what it says by itself.
    //
    // `setLabel(text, color)` stays, so a caller can still override a plate; it
    // simply has nothing to override any more. `test_rules_js.py` pins that
    // nobody does.
    this.plateColor = '#' + col.getHexString();

    this._braking = false;
    this._ghostly = ghost;
    this._shield = false;
    this._bubbleHue = 0;
    this._bubbleBase = 0.22;

    scene.add(this.group);
    if (this.confetti) scene.add(this.confetti.mesh);
    this.scene = scene;
    this.color = '#' + col.getHexString();
    this.label = null;
  }

  setLabel(text, color) {
    if (this.label) { this.group.remove(this.label); this.label.material.map.dispose(); }
    if (!text) { this.label = null; return; }
    const c = document.createElement('canvas');
    c.width = 256; c.height = 64;
    const g = c.getContext('2d');
    g.font = 'bold 34px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 7;
    g.strokeStyle = 'rgba(0,0,0,.75)';
    g.strokeText(text, 128, 34);
    // The badge speaks through the plate when the caller has no opinion, which
    // is what makes a record holder recognisable from behind at racing distance.
    g.fillStyle = color || this.plateColor || '#fff';
    g.fillText(text, 128, 34);
    const tex = new THREE.CanvasTexture(c);
    const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true,
                                                           depthTest: false }));
    spr.scale.set(4.2, 1.05, 1);
    spr.position.set(0, this._plateY || 2.5, 0);
    this.group.add(spr);
    this.label = spr;
  }

  /** Pose from the simulation, plus the cosmetic lean/squash. */
  update(pos, quat, opts = {}) {
    this.group.position.copy(pos);
    this.group.quaternion.copy(quat);
    const lean = opts.lean || 0;
    const steer = opts.steer || 0;
    this.body.rotation.z = lean;
    this.body.rotation.x = (opts.pitch || 0);
    for (const hub of this.steered) hub.rotation.y = -steer * 0.42;
    if (opts.spin != null) for (const w of this.wheels) w.rotation.x = -opts.spin;
    if (opts.groundY != null) {
      this.shadow.visible = true;
      this.shadow.position.set(pos.x, opts.groundY + 0.03, pos.z);
      if (opts.groundN) {
        this.shadow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), opts.groundN);
      }
      const fade = Math.max(0, 1 - Math.abs(pos.y - opts.groundY) / 7);
      this.shadow.material.opacity = this._shadowOpacity * fade;
    } else {
      this.shadow.visible = false;
    }
    const braking = !!opts.braking;
    if (braking !== this._braking) {
      this._braking = braking;
      for (const m of this.brakeMats) m.color.setHex(braking ? BRAKE_ON : BRAKE_OFF);
    }
    if (this._bulbs && !this._steady) {
      // Two circuits taking turns, the way a cheap string does. Never fully off.
      const t = performance.now() * 0.0032;
      this._bulbs.forEach((m, k) => {
        const v = 0.62 + 0.38 * Math.sin(t + k * Math.PI);
        for (const x of m) x.color.setScalar(v);
      });
    }
    if (this._bursts) {
      // One burst at a time, swapped fast: that is the whole of the fizz.
      const k = Math.floor(performance.now() / 55) % this._bursts.length;
      this._bursts.forEach((m, i) => { m.visible = i === k; });
    }
    if (this.confetti) this.confetti.update(this.group);
    this.setShield(!!opts.shield, !!opts.star);
    if (this.bubble && this.bubble.visible) {
      // Turning slowly, so one on a car sitting still still reads as on - and
      // **shimmering**, because a bubble at a constant 22% is a smudge on the
      // paint. Opacity and size breathe together and slightly out of phase, so
      // it reads as a surface with something moving over it rather than as a
      // light being turned up and down. The star's is faster and brighter: it
      // is the louder of the two items and should look it.
      const star = this._bubbleHue === 0xffd23d;
      const t = performance.now() * (star ? 0.009 : 0.005);
      this.bubble.rotation.y += star ? 0.05 : 0.02;
      this.bubble.material.opacity = this._bubbleBase * (1 + Math.sin(t) * 0.45);
      const k = 1 + Math.sin(t * 0.8 + 1) * 0.06;
      this.bubble.scale.setScalar(k);
    }
  }

  /** An unlit material `setGhostly` can reach. */
  _unlit(opt) {
    const m = new THREE.MeshBasicMaterial(Object.assign(
      { transparent: this._solid < 1, opacity: this._solid }, opt));
    this._mats.push(m);
    return m;
  }

  /** One mesh and one material, whichever hat it is. */
  _wearHat(kind, M) {
    const { buf, top } = roofHat(this._shell || classicShell(), kind, M && M.eye);
    const m = new THREE.MeshPhongMaterial({
      color: 0xffffff, vertexColors: true, flatShading: true, side: THREE.DoubleSide,
      shininess: 60, specular: kind === 'imperial' ? 0x8a7440 : 0x1c1c1c,
      transparent: this._solid < 1, opacity: this._solid });
    this._mats.push(m);
    this.body.add(buf.toMesh(m));
    this._plateY = Math.max(this._plateY, top + 0.5);     // the name clears it
  }

  /** The New Year's three: the badge, the sparklers and the trail. */
  _dressUp(L, M) {
    const paint = this._unlit({ color: 0xffffff, vertexColors: true, side: THREE.DoubleSide });
    const shell = this._shell || classicShell();
    if (L.trail === 'confetti') {
      const { buf, mouths } = poppers(shell);
      this.body.add(buf.toMesh(paint));
      this.confetti = new Confetti(paint, mouths);
    }
    if (L.badge !== 'newyear' && L.lights !== 'sparklers') return;
    const add = this._unlit({ color: 0xffffff, vertexColors: true, side: THREE.DoubleSide,
                              blending: THREE.AdditiveBlending, depthWrite: false });
    const hang = (buf, mat) => {
      const m = buf.toMesh(mat);
      this.body.add(m);
      return m;
    };
    if (L.badge === 'newyear') {
      const c = linear(L.badgeColor ? L.badgeColor.getHex() : BADGE_COLOR.newyear);
      const { year, glow } = raisedYear(M ? M.panel : CLASSIC_PANEL, c);
      hang(year, paint);
      hang(glow, add);
    }
    if (L.lights === 'sparklers') {
      const { sticks, glow, bursts } = sparklers(shell);
      hang(sticks, paint);
      hang(glow, add);
      this._bursts = bursts.map((b) => hang(b, paint));
    }
  }

  /**
   * A string of Christmas lights over the car: one along each side, one along
   * each edge of the roof, and a swag across the nose and the tail.
   *
   * Drawn and nothing else, like every other cosmetic. Two materials' worth of
   * bulbs, because they blink in turn, one wire, and one glow per circuit.
   */
  _hangLights(L, M) {
    const { bulbs, wire } = lightString(this._shell || classicShell(), L.lights);
    const own = (opt) => this._unlit(opt);
    this.body.add(wire.toMesh(own({ color: 0x1c3a26, side: THREE.DoubleSide })));
    // Gold is the prize and burns steadily: blinking, it read as glitter.
    this._steady = L.lights === 'golden';
    this._bulbs = bulbs.map(({ buf, halo }) => {
      const lit = own({ color: 0xffffff, vertexColors: true });
      this.body.add(buf.toMesh(lit));
      const glow = own({ color: 0xffffff, vertexColors: true, side: THREE.DoubleSide,
                         blending: THREE.AdditiveBlending, depthWrite: false });
      this.body.add(halo.toMesh(glow));
      return [lit, glow];
    });
  }

  /**
   * The bubble, which is a fact about a car and so is drawn on the car.
   *
   * A shield you cannot see is a shield you forget you are holding, and - more
   * to the point - one the driver behind cannot see either, which turns a
   * wasted shell into a mystery. Made on the first one rather than in the
   * constructor: most cars in most races never hold one, and this is a sphere
   * per car that would otherwise exist for all eight for the whole race.
   */
  setShield(on, star) {
    on = on || star;
    // **The star wears the same bubble in gold**, which is the whole of what
    // makes it visible: it is otherwise a car that is quick and cannot be
    // stopped, and neither of those is a thing you can see from behind. One
    // mesh for both, because a car can never have both at once - a star
    // ignores the hit a shield exists to eat.
    const hue = star ? 0xffd23d : 0x8fe0ff;
    if (on === this._shield && hue === this._bubbleHue) return;
    this._shield = on;
    this._bubbleHue = hue;
    if (!this.bubble) {
      if (!on) return;
      this.bubble = new THREE.Mesh(
        new THREE.IcosahedronGeometry(this._bubbleR || 1.85, 1),
        new THREE.MeshBasicMaterial({ color: 0x8fe0ff, transparent: true, opacity: 0.22,
                                      side: THREE.DoubleSide, depthWrite: false }));
      this.bubble.position.y = this._bubbleY || 0.55;
      this.group.add(this.bubble);
    }
    this.bubble.material.color.setHex(hue);
    this._bubbleBase = star ? 0.3 : 0.22;
    this.bubble.material.opacity = this._bubbleBase;
    this.bubble.visible = on;
  }

  /**
   * Solid, or a translucent shell of the same car.
   *
   * Colour is the whole of how you tell one rival from another, so it is not
   * touched: only opacity moves, and the name above the car does not fade at
   * all. `transparent` is part of a material's program key in three.js, so
   * flipping it recompiles a shader - hence the early return, since this is
   * called from the frame loop and the answer changes about twice a race.
   *
   * "Solid" is `_solid` rather than 1, because a ghost is born translucent and
   * turning one opaque would make it a fifth real-looking car.
   */
  setGhostly(on) {
    on = !!on;
    if (on === this._ghostly) return;
    this._ghostly = on;
    const o = on ? GHOST_OPACITY : this._solid;
    for (const m of this._mats) {
      m.transparent = o < 1;
      m.opacity = o;
      m.needsUpdate = true;
    }
    // Through the stored opacity, since `update` redraws the disc every frame
    // from it and would otherwise put it straight back.
    this._shadowOpacity = (on || this._solid < 1) ? 0.1 : 0.24;
    this.shadow.material.opacity = this._shadowOpacity;
  }

  setVisible(v) {
    this.group.visible = v;
    this.shadow.visible = v && this.shadow.visible;
    if (this.confetti) this.confetti.mesh.visible = v;
  }

  dispose() {
    this.scene.remove(this.group);
    this.scene.remove(this.shadow);
    if (this.confetti) {
      this.scene.remove(this.confetti.mesh);
      this.confetti.mesh.geometry.dispose();
    }
  }
}

// A pool of camera-facing quads used for tyre smoke, sparks and dust. One
// geometry, one draw call per particle - at these counts that is free, and it
// avoids shipping a particle library.
class Particles {
  constructor(scene, count = 160) {
    this.items = [];
    const geo = new THREE.PlaneGeometry(1, 1);
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0, depthWrite: false,
        blending: THREE.AdditiveBlending }));
      m.visible = false;
      scene.add(m);
      this.items.push({ mesh: m, life: 0, max: 1, vel: new THREE.Vector3(), grow: 1 });
    }
    this.next = 0;
  }
  spawn(pos, vel, color, size, life, grow = 2.2, blend = THREE.AdditiveBlending) {
    const p = this.items[this.next = (this.next + 1) % this.items.length];
    // **Additive for everything that glows, normal for everything that does
    // not.** Smoke, dust and sparks are all light being added to what is
    // behind them, which is why they can be pale over any track - and it is
    // also why soot cannot: additive black is nothing at all. A particle that
    // has to be *darker* than the road needs the other blend mode, and the
    // material is per particle, so it is one flag rather than a second pool.
    if (p.mesh.material.blending !== blend) {
      p.mesh.material.blending = blend;
      p.mesh.material.needsUpdate = true;
    }
    p.mesh.position.copy(pos);
    p.mesh.scale.setScalar(size);
    p.mesh.material.color.set(color);
    p.mesh.visible = true;
    p.life = p.max = life;
    p.grow = grow;
    p.vel.copy(vel);
    p.size = size;
  }
  update(dt, camera) {
    for (const p of this.items) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) { p.mesh.visible = false; p.mesh.material.opacity = 0; continue; }
      const u = p.life / p.max;
      p.mesh.position.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(1 - 1.8 * dt);
      p.mesh.scale.setScalar(p.size * (1 + (1 - u) * p.grow));
      p.mesh.material.opacity = u * 0.55;
      p.mesh.quaternion.copy(camera.quaternion);
    }
  }
}

/**
 * The slipstream, drawn round the car instead of on the HUD.
 *
 * The tow is a thing that happens to your car in the world - you are sitting in
 * a hole in the air - so it is drawn there, the way Mario Kart draws it: streaks
 * of air running past you, thickening as the tow fills and then going amber and
 * flat out when it pays. A bar in the corner said the same thing in a place you
 * cannot look at while you are two metres off somebody's bumper.
 *
 * Each streak is one camera-facing quad, and the whole trick is its
 * orientation: its long axis is the direction of flow (the car's own forward,
 * so this works upside down in a loop with no special case) and its face is
 * turned to whatever is left over pointing at the camera. Turning it to the
 * camera the ordinary way would spin the streak on screen and it would stop
 * reading as motion; leaving it unturned makes it vanish edge-on.
 *
 * They live in the car's frame rather than the world's - front to back, in a
 * ring that closes in slightly as it goes - which is what makes them read as
 * air going past *you* rather than as scenery you are going past.
 *
 * One of these belongs to your car and one to every rival, because a tow is a
 * thing that happens to a car and not a thing that happens to you: the driver
 * winding up behind your gearbox is the only person on the track who cannot see
 * it, and the whole of what makes it a move you can answer is watching somebody
 * else's air thicken. It reads whatever it is handed - position, the three axes,
 * speed and the two tow numbers - so a remote car is a car as far as this is
 * concerned, and it needed no idea that one of them is arriving over a wire.
 */
export class Draft {
  constructor(scene, count = 44) {
    this.scene = scene;
    this.items = [];
    const geo = this.geo = new THREE.PlaneGeometry(1, 1);
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0, depthWrite: false,
        blending: THREE.AdditiveBlending }));
      m.visible = false;
      scene.add(m);
      this.items.push({ mesh: m, t: 1, ang: 0, rad: 0, spd: 1, len: 1 });
    }
    this._m = new THREE.Matrix4();
    this._x = new THREE.Vector3();
    this._y = new THREE.Vector3();
    this._z = new THREE.Vector3();
    this._p = new THREE.Vector3();
  }

  _launch(p, boosting) {
    p.t = 0;
    // Over the top and round the sides, never underneath: the air under a car
    // is the road, and a streak drawn there is a bright bar lying on the
    // tarmac. The arc runs from just below one waistline to just below the
    // other, which is 0.64pi of the circle skipped and none of it missed.
    p.ang = -0.2 * Math.PI + Math.random() * 1.4 * Math.PI;
    // A slow curl about the car as it goes by, which is what stops the ring
    // reading as a cage of static rails. The boost curls harder.
    p.spin = (Math.random() < 0.5 ? -1 : 1) * (boosting ? 0.9 : 0.3)
             * (0.6 + Math.random() * 0.8);
    // The boost draws its air in tighter and longer: the same effect, harder.
    p.rad = (boosting ? 1.9 : 2.3) + Math.random() * (boosting ? 1.1 : 1.2);
    p.spd = 0.85 + Math.random() * 0.45;
    p.len = (boosting ? 2.4 : 1.4) + Math.random() * (boosting ? 2.0 : 1.4);
    p.hot = boosting;
    p.mesh.material.color.set(boosting ? 0xffc35a : 0xcfe9ff);
    p.mesh.visible = true;
  }

  update(car, dt, camera) {
    const T = car.T;
    /*
     * A boost pad draws the same air as a tow, because from inside the car it
     * is the same fact: more engine than you had a moment ago. It arrives with
     * no charge - a pad is not something you wind up - so it goes straight to
     * full and peters out, which is what the `Math.max` gets for free.
     *
     * A remote car has no `padBoost` and is not sent one. That is deliberate
     * rather than missing: a tow is invisible, so a rival winding one up has to
     * be drawn or nobody could answer it, where a pad is a lit strip of road
     * everybody can already see. Nothing on the wire has to say what the track
     * is saying.
     *
     * **An item boost is in here for the first reason and not the second.** It
     * is the same fact from inside the car, and it is the only one of the
     * three with nothing else to show for it - a tow has a car in front of it
     * and a pad is a lit strip of road, while a boost you tapped out of a box
     * has no evidence anywhere but here. It is `1` while it lasts rather than
     * a fraction of anything, because a tap is a tenth the length of a pad and
     * fading it in over that is a fade nobody sees; the streaks in the air
     * finish their run when it stops, the same way a pad's do.
     */
    const bf = Math.max(car.slipBoost > 0 ? Math.min(1, car.slipBoost / (T.SLIP_BOOST || 1.6)) : 0,
                        car.padBoost > 0 ? Math.min(1, car.padBoost / (T.PAD_BOOST || 1.3)) : 0,
                        car.itemBoost > 0 ? 1 : 0);
    const boosting = bf > 0;
    /*
     * One number drives the whole thing, and it is the bar this replaced:
     * while the tow fills it *is* the charge, so the air thickens around you
     * gradually and you can see the boost coming. When it pays it goes straight
     * to full and then peters out with the boost rather than being switched
     * off - the streaks already in the air finish their run either way.
     */
    const level = boosting ? Math.pow(bf, 0.45) : Math.min(1, car.slipCharge);
    const want = car.respawnIn > 0 ? 0
               : Math.round(level * this.items.length * (boosting ? 1 : 0.45));
    // Faster air the faster you are going, and much faster once it is paying.
    const flow = (boosting ? 3.2 : 1.3 + level * 0.9) * (0.55 + car.speed / 80);
    // It stops well short of the chase camera. Air blowing through the lens is
    // not a slipstream, it is a windscreen, and it hides the car it is about.
    const FRONT = 7.0, BACK = -5.5;

    let live = 0;
    for (const p of this.items) if (p.t < 1) live++;

    for (const p of this.items) {
      if (p.t >= 1) {
        if (live >= want) continue;
        this._launch(p, boosting);
        live++;
      }
      p.t += dt * flow * p.spd;
      if (p.t >= 1) { p.t = 1; p.mesh.visible = false; live--; continue; }

      /*
       * The cone. A streak comes in wide off the nose, is drawn in tight
       * against the flank as it passes the car, and spills out wide again
       * behind - which is both what air does around a body and the shape that
       * keeps it off the bodywork you are trying to look at. The waist is
       * about 1.1 units off centre at its narrowest, just outside the car.
       */
      const z = FRONT + (BACK - FRONT) * p.t;
      const r = p.rad * (1 - 0.42 * Math.sin(Math.PI * p.t));
      const a = p.ang + p.spin * p.t;
      const c = Math.cos(a), s = Math.sin(a);
      // The ring is an ellipse sitting a little high, because a car is wider
      // than it is tall and the interesting air goes over the roof.
      this._p.copy(car.pos)
        .addScaledVector(car.fwd, z)
        .addScaledVector(car.right, c * r)
        // Floored just under the sills: what the arc does not catch, this
        // does, and nothing is ever drawn through the road.
        .addScaledVector(car.up, Math.max(-0.15, s * r * 0.78) + 0.35);
      p.mesh.position.copy(this._p);

      // Long axis along the flow; face whatever is left over at the camera.
      this._y.copy(car.fwd);
      this._z.subVectors(camera.position, this._p);
      this._z.addScaledVector(this._y, -this._z.dot(this._y));
      if (this._z.lengthSq() < 1e-6) this._z.set(0, 0, 1);
      this._z.normalize();
      this._x.crossVectors(this._y, this._z);
      this._m.makeBasis(this._x, this._y, this._z);
      p.mesh.quaternion.setFromRotationMatrix(this._m);

      p.mesh.scale.set(p.hot ? 0.075 : 0.05, p.len, 1);
      /*
       * In at the front, out at the back: a streak that popped into existence
       * beside you would read as a flash rather than as air arriving. `level`
       * is on it as well, so the tail of a boost fades the air already flying.
       *
       * These are additive, so they stack: what looks discreet on its own is a
       * slab where four of them cross. The envelope is deliberately steeper
       * than a plain sine (squared) so each one is only briefly at full, which
       * is what keeps the effect a suggestion of air rather than a curtain.
       */
      const fade = Math.sin(Math.PI * p.t) ** 2;
      p.mesh.material.opacity = fade * (p.hot ? 0.5 : 0.3) * level;
    }
  }

  dispose() {
    for (const p of this.items) {
      this.scene.remove(p.mesh);
      p.mesh.material.dispose();
    }
    this.geo.dispose();
    this.items.length = 0;
  }
}

// A rival's air is thinner than your own: it is drawn at a distance, there can
// be seven of them, and the one whose tow you have to read is yours.
const RIVAL_STREAKS = 26;

// The driver's eye, in the car's own frame: at the top of the cabin, forward at
// the windscreen. It is *inside* the cabin rather than perched on the roof, and
// that is what keeps the view clear rather than something to work around - a box
// is invisible from within, so the roof, the glass and the pillars are simply not
// there from in here, and what is left is the bonnet and the road.
//
// Forward matters as much as up. Sat back at the cabin's middle, the eye is only
// 0.4 above a bonnet 1.9 wide that runs 1.9 in front of it, and the car's own
// bodywork takes a third of the screen - the view you asked for is mostly of the
// car you are sitting in. At the windscreen it is a fifth, which reads as a car
// rather than as an obstruction.
const EYE_UP = 0.98;
const EYE_FWD = 0.5;

// ---------------------------------------------------------------------------
// Rain
// ---------------------------------------------------------------------------
//
// Turned on by a `rain` block in a palette. Nothing else in the world moves, so
// this is the only animated scenery in the game and it is worth saying why it
// has to be.
//
// **Baked rain does not work, at all.** A field of world-fixed streaks slides
// past the car like a forest of thin poles - the parallax is the giveaway, and
// it reads as scenery rather than as weather. Rain has to fall, which means a
// per-frame update, which means it lives here and not in a `scenery.js`.
//
// Three things make it read, and only the first is obvious:
//
//  - **It falls**, at `speed`, wrapping inside a box that follows the camera.
//    The box is world-aligned and the wrap is relative to the camera, so drops
//    keep true parallax against the world while never running out around you.
//  - **The streaks lean slightly into the car's own motion** - a *fraction* of
//    the true apparent direction, not all of it. Physically a drop's direction
//    is its velocity minus yours, and the honest version of that leans 25
//    degrees at racing speed and reads as rain flying at the windscreen rather
//    than falling past it. Damped to `rake`, the wind sets the direction, the
//    weather keeps it, and the throttle just nudges it. The camera's velocity is
//    differenced from its own position here rather than passed in, so no call
//    site had to change.
//  - **Direction and length stay near enough constant.** Both were tried the
//    physical way first and both had to come down: rain that stretches and
//    swings as you accelerate stops being weather and becomes an effect.
//
// One geometry, one draw call, `LineSegments`. Line width is not settable in
// WebGL, and for rain that is the right width anyway.
class Rain {
  constructor(scene, cfg) {
    const c = cfg || {};
    this.count = Math.max(1, c.count != null ? c.count : 2600);
    this.speed = c.speed != null ? c.speed : 92;
    this.len = c.len != null ? c.len : 2.6;
    this.box = c.box != null ? c.box : 150;      // half-width of the follow box
    this.high = c.high != null ? c.high : 90;    // its height
    this.wind = c.wind || [5, 0];
    // How much of the car's own velocity leans the streaks. 1 is physically
    // right and looks like the rain is attacking you; see `update`.
    this.rake = c.rake != null ? c.rake : 0.18;
    this.head = new Float32Array(this.count * 3);
    this.verts = new Float32Array(this.count * 6);
    // Seeded so a replay and the lap it replays get the same weather. Nothing
    // depends on it, but a screenshot that changes every reload is a nuisance.
    let s = 0x9e3779b9;
    const rnd = () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let i = 0; i < this.count; i++) {
      this.head[i * 3] = (rnd() * 2 - 1) * this.box;
      this.head[i * 3 + 1] = rnd() * this.high;
      this.head[i * 3 + 2] = (rnd() * 2 - 1) * this.box;
    }
    const geo = new THREE.BufferGeometry();
    this.attr = new THREE.BufferAttribute(this.verts, 3);
    this.attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.attr);
    this.mesh = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
      color: c.color != null ? c.color : 0xa8c4e0,
      transparent: true,
      opacity: c.opacity != null ? c.opacity : 0.32,
      depthWrite: false,
    }));
    // The vertices are rewritten around the camera every frame, so three's own
    // bounding sphere is always a frame stale and would pop the whole field out
    // of view at the worst moment.
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.geo = geo;
    this.scene = scene;
    this.last = null;
    scene.add(this.mesh);
  }

  update(dt, camera) {
    if (!(dt > 0)) dt = 1 / 60;
    const cam = camera.position;
    // The camera's own velocity, differenced rather than asked for.
    if (!this.last) this.last = cam.clone();
    let vx = (cam.x - this.last.x) / dt;
    let vy = (cam.y - this.last.y) / dt;
    let vz = (cam.z - this.last.z) / dt;
    this.last.copy(cam);
    // A teleport - a respawn, a track switch, the replay scrubbing - is not
    // speed, and taking it as speed rakes every streak flat across the screen
    // for one frame.
    if (Math.abs(vx) > 400 || Math.abs(vy) > 400 || Math.abs(vz) > 400) vx = vy = vz = 0;

    // **The rake is deliberately a fraction of the real thing.** Physically a
    // drop's apparent direction is its velocity minus yours, and at 45 u/s
    // against a 95 u/s fall that is a 25-degree lean - which is correct, looks
    // wrong, and reads as the rain flying *at* the car rather than falling past
    // it. The eye expects weather to have one direction and to keep it, so the
    // velocity term is damped hard and the wind is left to set the lean. What
    // survives is just enough response to feel connected to the throttle.
    const rake = this.rake;
    const dx = this.wind[0] - vx * rake;
    const dy = -this.speed - vy * rake;
    const dz = (this.wind[1] || 0) - vz * rake;
    const mag = Math.hypot(dx, dy, dz) || 1;
    // Barely longer at speed, for the same reason. With the rake damped `mag`
    // hardly moves, so this is near enough constant - which is the point: a
    // streak that stretches as you accelerate is the other half of what made it
    // look like it was coming for you.
    const L = Math.min(this.len * 1.8, this.len + mag * 0.010);
    const ux = (dx / mag) * L, uy = (dy / mag) * L, uz = (dz / mag) * L;

    const B = this.box, H = this.high, h = this.head, v = this.verts;
    const fall = this.speed * dt, wx = this.wind[0] * dt, wz = (this.wind[1] || 0) * dt;
    for (let i = 0; i < this.count; i++) {
      const j = i * 3;
      let px = h[j] + wx, py = h[j + 1] - fall, pz = h[j + 2] + wz;
      // Wrap inside a box centred on the camera. Modulo rather than a single
      // step, so a drop still lands inside the box after a big jump.
      let o = px - cam.x;
      if (o > B || o < -B) px -= Math.floor((o + B) / (2 * B)) * 2 * B;
      o = pz - cam.z;
      if (o > B || o < -B) pz -= Math.floor((o + B) / (2 * B)) * 2 * B;
      o = py - (cam.y - H * 0.35);
      if (o > H || o < 0) py -= Math.floor(o / H) * H;
      h[j] = px; h[j + 1] = py; h[j + 2] = pz;
      const k = i * 6;
      v[k] = px; v[k + 1] = py; v[k + 2] = pz;
      v[k + 3] = px - ux; v[k + 4] = py - uy; v[k + 5] = pz - uz;
    }
    this.attr.needsUpdate = true;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.mesh.material.dispose();
  }
}

// Snowfall
//
// Turned on by a `snowfall` block in a palette (`snow` is already the white
// slab under Figure Eight). Rain's follow-box, but flakes rather than streaks:
// sprites of a six-armed crystal drawn once on a canvas, falling slowly and
// swaying on their own sine so the field flutters instead of dropping in step.
// Visual only, like the rain.
class Snowfall {
  constructor(scene, cfg) {
    const c = cfg || {};
    this.count = Math.max(1, c.count != null ? c.count : 1200);
    this.speed = c.speed != null ? c.speed : 4;
    this.box = c.box != null ? c.box : 90;
    this.high = c.high != null ? c.high : 50;
    this.wind = c.wind || [1.5, 0.6];
    this.sway = c.sway != null ? c.sway : 1.2;
    this.head = new Float32Array(this.count * 3);
    this.pos = new Float32Array(this.count * 3);
    this.ph = new Float32Array(this.count);
    let s = 0x5e0f1a4e;
    const rnd = () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let i = 0; i < this.count; i++) {
      this.head[i * 3] = (rnd() * 2 - 1) * this.box;
      this.head[i * 3 + 1] = rnd() * this.high;
      this.head[i * 3 + 2] = (rnd() * 2 - 1) * this.box;
      this.ph[i] = rnd() * 6.283;
    }
    const geo = new THREE.BufferGeometry();
    this.attr = new THREE.BufferAttribute(this.pos, 3);
    this.attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.attr);
    this.mesh = new THREE.Points(geo, new THREE.PointsMaterial({
      map: Snowfall.flake(), color: c.color != null ? c.color : 0xffffff,
      size: c.size != null ? c.size : 0.55, sizeAttenuation: true,
      transparent: true, opacity: c.opacity != null ? c.opacity : 0.95,
      depthWrite: false, alphaTest: 0.02,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.geo = geo;
    this.scene = scene;
    this.t = 0;
    scene.add(this.mesh);
  }

  /** A six-armed crystal with side branches, white on transparent. */
  static flake() {
    const N = 64, cv = document.createElement('canvas');
    cv.width = cv.height = N;
    const g = cv.getContext('2d');
    g.translate(N / 2, N / 2);
    g.strokeStyle = '#fff';
    g.lineCap = 'round';
    g.shadowColor = 'rgba(255,255,255,0.8)';
    g.shadowBlur = 3;
    const R = N * 0.42;
    for (let k = 0; k < 6; k++) {
      g.save();
      g.rotate(k * Math.PI / 3);
      g.lineWidth = 3.2;
      g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -R); g.stroke();
      g.lineWidth = 2.2;
      for (const [at, l] of [[0.45, 0.32], [0.72, 0.22]]) {
        g.beginPath();
        g.moveTo(-R * l, -R * at - R * l * 0.8); g.lineTo(0, -R * at);
        g.lineTo(R * l, -R * at - R * l * 0.8);
        g.stroke();
      }
      g.restore();
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  update(dt, camera) {
    if (!(dt > 0)) dt = 1 / 60;
    this.t += dt;
    const cam = camera.position, B = this.box, H = this.high, h = this.head, v = this.pos;
    const fall = this.speed * dt, wx = this.wind[0] * dt, wz = (this.wind[1] || 0) * dt;
    const t = this.t, sw = this.sway;
    for (let i = 0; i < this.count; i++) {
      const j = i * 3, f = this.ph[i];
      let px = h[j] + wx, py = h[j + 1] - fall * (0.7 + 0.3 * Math.sin(f * 3)), pz = h[j + 2] + wz;
      let o = px - cam.x;
      if (o > B || o < -B) px -= Math.floor((o + B) / (2 * B)) * 2 * B;
      o = pz - cam.z;
      if (o > B || o < -B) pz -= Math.floor((o + B) / (2 * B)) * 2 * B;
      o = py - (cam.y - H * 0.35);
      if (o > H || o < 0) py -= Math.floor(o / H) * H;
      h[j] = px; h[j + 1] = py; h[j + 2] = pz;
      // The sway is drawn, not integrated, so it cannot accumulate into drift.
      v[j] = px + Math.sin(t * 1.3 + f) * sw;
      v[j + 1] = py;
      v[j + 2] = pz + Math.cos(t * 1.1 + f * 1.7) * sw;
    }
    this.attr.needsUpdate = true;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.mesh.material.map.dispose();
    this.mesh.material.dispose();
  }
}

// Leaves
//
// Turned on by a `leaves` block in a palette (Harvest). Piles of fallen leaves
// lie on the road; the car the camera follows bursts one as it drives through,
// the leaves tumble up and flutter down, a few land on the lens and slide off,
// and the pile grows back. A light drift of leaves falls round the camera the
// whole time. It lives here beside `Rain` for rain's reason - it moves - and it
// is visual only: nothing is in the collider and `verify.py` has no renderer,
// so no lap and no medal moves.
//
// One InstancedMesh for every flying leaf and one for every pile, so the whole
// effect is two draw calls. The leaf on the lens is the same outline as the
// leaf in the world, drawn as an SVG over the canvas.
const LEAF_PTS = [[50, 2], [58, 22], [72, 14], [68, 36], [92, 30], [82, 46], [98, 54],
  [74, 62], [80, 78], [58, 70], [53, 98], [47, 98], [42, 70], [20, 78], [26, 62],
  [2, 54], [18, 46], [8, 30], [32, 36], [28, 14], [42, 22]];
const LEAF_SVG = (c) => '<svg viewBox="0 0 100 100" width="100%" height="100%">'
  + '<path fill="rgba(0,0,0,.3)" transform="translate(1 4)" d="M'
  + LEAF_PTS.map(p => p.join(' ')).join('L') + 'Z"/>'
  + '<path fill="' + c + '" d="M' + LEAF_PTS.map(p => p.join(' ')).join('L') + 'Z"/>'
  + '<path stroke="rgba(60,20,5,.45)" stroke-width="2.5" fill="none" '
  + 'd="M50 96L50 30M50 62L24 46M50 62L76 46M50 48L36 24M50 48L64 24"/></svg>';

// Leaves on the glass at once in a room, where every car is bursting piles.
// Solo is uncapped on purpose: a burst is meant to blind you.
const LENS_MAX = 8;

class Leaves {
  constructor(scene, cfg, line, canvas) {
    const c = cfg || {};
    this.scene = scene;
    this.canvas = canvas || null;
    this.drift = c.drift != null ? c.drift : 10;
    this.hex = c.colors || [0xc8321e, 0xe0661c, 0xf0a020, 0x9a3a1a];
    this.colors = this.hex.map(h => new THREE.Color(h));
    let s = 0x6c656166;
    this.rnd = () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const rnd = this.rnd;

    // Piles every `every` units, jittered, off the grid and never in the air.
    this.piles = [];
    const every = c.every || 55;
    let d = 0, next = c.skip != null ? c.skip : 80;
    for (let i = 1; line && i < line.length; i++) {
      const a = line[i - 1].p, b = line[i].p;
      d += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      if (d < next) continue;
      next = d + every * (0.7 + rnd() * 0.6);
      const e = line[i];
      if (e.air) continue;
      const o = (rnd() * 2 - 1) * e.hw * 0.55;
      this.piles.push({ x: e.p[0] + e.lat[0] * o, y: e.p[1] + e.lat[1] * o,
                        z: e.p[2] + e.lat[2] * o, yaw: rnd() * 6.28,
                        s: 1.3 + rnd() * 0.5, out: 0, grow: 1 });
    }
    // A mound: a squashed icosahedron, each facet its own shade, tinted per pile.
    const mound = new THREE.IcosahedronGeometry(1, 1).toNonIndexed();
    const pos = mound.attributes.position;
    const vc = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i += 3) {
      const k = 0.7 + rnd() * 0.5;
      for (let j = 0; j < 3; j++) vc.set([k, k, k], (i + j) * 3);
    }
    mound.setAttribute('color', new THREE.BufferAttribute(vc, 3));
    this.moundGeo = mound;
    this.pileMesh = new THREE.InstancedMesh(mound, new THREE.MeshLambertMaterial({
      vertexColors: true, flatShading: true }), Math.max(1, this.piles.length));
    this.pileMesh.count = this.piles.length;
    this.piles.forEach((p, i) => this.pileMesh.setColorAt(i, this.colors[i % this.colors.length]));
    this.pileMesh.frustumCulled = false;
    scene.add(this.pileMesh);

    // The flying leaves.
    const shape = new THREE.Shape();
    LEAF_PTS.forEach(([x, y], i) => (i ? shape.lineTo : shape.moveTo)
      .call(shape, (x - 50) / 100, (50 - y) / 100));
    this.leafGeo = new THREE.ShapeGeometry(shape);
    this.N = 500;
    this.leafMesh = new THREE.InstancedMesh(this.leafGeo, new THREE.MeshLambertMaterial({
      side: THREE.DoubleSide }), this.N);
    this.leafMesh.frustumCulled = false;
    this.leaf = [];
    for (let i = 0; i < this.N; i++) {
      this.leaf.push({ life: 0, max: 1, p: new THREE.Vector3(), v: new THREE.Vector3(),
                       q: new THREE.Quaternion(), w: new THREE.Vector3(), size: 1, floor: -Infinity,
                       ph: rnd() * 6.28 });
      this.leafMesh.setColorAt(i, this.colors[i % this.colors.length]);
    }
    this.next = 0;
    this.carry = 0;
    this.onLens = 0;
    this.mp = false;
    scene.add(this.leafMesh);

    // The leaves lying on each pile, so a pile reads as leaves and not as a
    // painted rock. Fixed poses, hidden with their pile when it bursts.
    const R = 16;
    this.rest = [];
    this.restMesh = new THREE.InstancedMesh(this.leafGeo, new THREE.MeshLambertMaterial({
      side: THREE.DoubleSide }), Math.max(1, this.piles.length * R));
    this.restMesh.count = this.piles.length * R;
    this.restMesh.frustumCulled = false;
    const tilt = new THREE.Quaternion();
    for (const p of this.piles) {
      for (let k = 0; k < R; k++) {
        const a = rnd() * 6.28, u = Math.sqrt(rnd()) * 1.15;
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * 6.28);
        tilt.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2 + (rnd() - 0.5) * 0.9);
        q.multiply(tilt);
        this.rest.push({ p, dx: Math.cos(a) * u * p.s, dz: Math.sin(a) * u * p.s,
                         dy: 0.55 * p.s * 0.6 * Math.max(0, 1 - u * u) + 0.04,
                         q, size: 0.55 + rnd() * 0.35 });
        this.restMesh.setColorAt(this.rest.length - 1, this.colors[Math.floor(rnd() * this.colors.length)]);
      }
    }
    scene.add(this.restMesh);
    this.m = new THREE.Matrix4();
    this.sc = new THREE.Vector3();
    this.dq = new THREE.Quaternion();
    this.up = new THREE.Vector3(0, 1, 0);
    this.fwd = new THREE.Vector3();
    this.at = new THREE.Vector3();
    this.eu = new THREE.Euler();
    this.flat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
    this.drawPiles();
  }

  spawn(x, y, z, vx, vy, vz, life, size, floor) {
    const L = this.leaf[this.next = (this.next + 1) % this.N], r = this.rnd;
    if (L.lens) this.onLens--;
    L.p.set(x, y, z);
    L.v.set(vx, vy, vz);
    L.q.setFromEuler(this.eu.set(r() * 6.28, r() * 6.28, r() * 6.28));
    L.w.set(r() - 0.5, r() - 0.5, r() - 0.5).multiplyScalar(14);
    L.life = L.max = life;
    L.size = size;
    L.floor = floor;
    L.lens = null;
    return L;
  }

  burst(p, car, camera, lens) {
    const r = this.rnd, cv = car.vel || { x: 0, y: 0, z: 0 };
    const life = this.mp ? 0.3 : 1;
    for (let k = 0; k < 40; k++) {
      const a = r() * 6.28, d = r() * p.s * 0.8;
      this.spawn(p.x + Math.cos(a) * d, p.y + 0.4 + r() * 0.6, p.z + Math.sin(a) * d,
                 cv.x * 0.45 + Math.cos(a) * (2 + r() * 5), 6 + r() * 9,
                 cv.z * 0.45 + Math.sin(a) * (2 + r() * 5),
                 (3 + r() * 2.5) * life, 0.5 + r() * 0.4, p.y + 0.05);
    }
    if (!lens || !this.canvas || typeof document === 'undefined') return;
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.height) return;
    const room = this.mp ? LENS_MAX - this.onLens : Infinity;
    for (let k = Math.min(room, 12 + Math.floor(r() * 7)); k > 0; k--) this.toLens(p, camera, rect);
  }

  /** Burst any standing pile `car` is driving through; only the followed car splats the lens. */
  hit(car, camera, lens) {
    const cp = car && car.pos;
    if (!cp || (car.speed || 0) < 3) return false;
    let any = false;
    for (const p of this.piles) {
      if (p.out > 0 || p.grow < 0.5) continue;
      const dx = cp.x - p.x, dz = cp.z - p.z;
      if (dx * dx + dz * dz < (p.s + 1.6) ** 2 && Math.abs(cp.y - p.y) < 3) {
        this.burst(p, car, camera, lens);
        p.out = 7;
        any = true;
      }
    }
    if (any) this.drawPiles();
    return any;
  }

  /**
   * One leaf out of the burst and onto the lens, as one continuous motion.
   *
   * The flight is worked out in *camera* space, because the camera is moving
   * at racing speed and a world-space throw would never catch it. It starts
   * where the pile is, arcs up, and ends just in front of the lens at the
   * screen spot, size and angle the leaf on the glass will have - so when the
   * 3D leaf is swapped for the flat one nothing on screen jumps.
   */
  toLens(p, camera, rect) {
    const r = this.rnd;
    const px = rect.height * (0.2 + r() * 0.25), angle = r() * 6.28;
    const nx = (r() * 2 - 1) * 0.95, ny = (r() * 2 - 1) * 0.9;
    const size = 0.55 + r() * 0.3;
    const tan = Math.tan(camera.fov * Math.PI / 360);
    const depth = size * rect.height / (2 * tan * px);
    const end = new THREE.Vector3(nx * depth * tan * camera.aspect, ny * depth * tan, -depth);
    const a = r() * 6.28, d = r() * p.s * 0.6;
    const start = camera.worldToLocal(new THREE.Vector3(
      p.x + Math.cos(a) * d, p.y + 0.6, p.z + Math.sin(a) * d));
    const mid = start.clone().lerp(end, 0.5);
    mid.y += 2.5 + r() * 2.5;
    const L = this.spawn(0, 0, 0, 0, 0, 0, 10, size, -Infinity);
    this.onLens++;
    L.lens = { t: 0, T: 0.45 + r() * 0.25, start, mid, end, angle, px, nx, ny, rect,
               q0: L.q.clone(), hex: this.hex[Math.floor(r() * this.hex.length)] };
    this.leafMesh.setColorAt(this.leaf.indexOf(L), new THREE.Color(L.lens.hex));
    this.leafMesh.instanceColor.needsUpdate = true;
  }

  flyLens(L, dt, camera) {
    const f = L.lens;
    f.t = Math.min(1, f.t + dt / f.T);
    const t = f.t, u = 1 - t;
    // A quadratic through the arc, eased so it speeds up toward the glass.
    const e = t * t * (3 - 2 * t) * 0.35 + t * t * 0.65;
    const w = 1 - e;
    this.at.set(w * w * f.start.x + 2 * w * e * f.mid.x + e * e * f.end.x,
                w * w * f.start.y + 2 * w * e * f.mid.y + e * e * f.end.y,
                w * w * f.start.z + 2 * w * e * f.mid.z + e * e * f.end.z);
    L.p.copy(camera.localToWorld(this.at));
    // Tumbling on the way, flat to the lens and at its final angle on arrival.
    this.dq.setFromAxisAngle(new THREE.Vector3(0, 0, 1), f.angle);
    const face = camera.quaternion.clone().multiply(this.dq);
    L.q.copy(f.q0).slerp(face, Math.min(1, e * 1.15));
    if (t >= 1) {
      L.life = 0;
      L.lens = null;
      this.splat(f);
    }
  }

  // A leaf on the lens: it lands where its flight ended, clings, and slides off.
  splat(f) {
    if (typeof document === 'undefined' || !document.body) { this.onLens--; return; }
    if (!this.box) {
      this.box = document.createElement('div');
      // Straight after the canvas and at z-index 0, so the HUD, which comes
      // later in the page, paints over the leaves.
      this.box.style.cssText = 'position:fixed;inset:0;pointer-events:none;overflow:hidden;z-index:0';
      this.canvas.after(this.box);
    }
    const r = this.rnd, rect = f.rect;
    const el = document.createElement('div');
    const x = rect.left + (f.nx + 1) / 2 * rect.width;
    const y = rect.top + (1 - f.ny) / 2 * rect.height;
    // three turns a leaf anticlockwise for a positive angle, CSS clockwise.
    const rot = -f.angle * 180 / Math.PI;
    el.innerHTML = LEAF_SVG('#' + f.hex.toString(16).padStart(6, '0'));
    el.style.cssText = 'position:absolute;width:' + f.px + 'px;height:' + f.px + 'px;left:'
      + (x - f.px / 2) + 'px;top:' + (y - f.px / 2) + 'px';
    this.box.appendChild(el);
    const slide = 120 + r() * 160, dx = (r() - 0.5) * 80;
    const T = (x, y, a, s) => `translate(${x}px,${y}px) rotate(${a}deg) scale(${s})`;
    const gone = () => { if (el.parentNode) { el.remove(); this.onLens--; } };
    if (!el.animate) { setTimeout(gone, 8000); return; }
    // The first frame is exactly the 3D leaf's last one; then a long cling,
    // and a slow slide off.
    el.animate([
      { transform: T(0, 0, rot, 1), opacity: 1 },
      { transform: T(dx * 0.1, 12, rot + 3, 1), opacity: 1, offset: 0.75 },
      { transform: T(dx, slide, rot + 35, 1), opacity: 0 },
    ], { duration: (6000 + r() * 3000) * (this.mp ? 0.3 : 1), easing: 'ease-in' }).onfinish = gone;
  }

  drawPiles() {
    this.piles.forEach((p, i) => {
      const g = p.out > 0 ? 0.001 : p.grow;
      this.dq.setFromAxisAngle(this.up, p.yaw);
      this.sc.set(p.s * g, 0.33 * p.s * g, p.s * g);
      this.m.compose(this.at.set(p.x, p.y - 0.15, p.z), this.dq, this.sc);
      this.pileMesh.setMatrixAt(i, this.m);
    });
    this.pileMesh.instanceMatrix.needsUpdate = true;
    if (this.pileMesh.instanceColor) this.pileMesh.instanceColor.needsUpdate = true;
    this.rest.forEach((L, i) => {
      const p = L.p, g = p.out > 0 ? 0 : p.grow;
      this.at.set(p.x + L.dx * g, p.y - 0.15 + L.dy * g + 0.12, p.z + L.dz * g);
      this.sc.setScalar(L.size * g);
      this.m.compose(this.at, L.q, this.sc);
      this.restMesh.setMatrixAt(i, this.m);
    });
    this.restMesh.instanceMatrix.needsUpdate = true;
    if (this.restMesh.instanceColor) this.restMesh.instanceColor.needsUpdate = true;
  }

  update(dt, camera, car) {
    if (!(dt > 0) || dt > 0.25) dt = 1 / 60;
    const cp = car && car.pos;
    let dirty = false;
    for (const p of this.piles) {
      if (p.out > 0) {
        p.out -= dt;
        if (p.out <= 0) { p.grow = 0.01; }
        dirty = true;
        continue;
      }
      if (p.grow < 1) { p.grow = Math.min(1, p.grow + dt * 0.8); dirty = true; }
    }
    if (!this.hit(car, camera, true) && dirty) this.drawPiles();

    // The drift: a few leaves a second, falling round the car and ahead of it.
    // Round the car rather than the camera, so a shot from overhead (the plan
    // view, a cover) has no leaf in front of the lens.
    const r = this.rnd;
    this.carry = cp ? this.carry + this.drift * dt : 0;
    camera.getWorldDirection(this.fwd);
    const fl = Math.hypot(this.fwd.x, this.fwd.z) || 1;
    const fx = this.fwd.x / fl, fz = this.fwd.z / fl;
    while (this.carry >= 1) {
      this.carry -= 1;
      const ahead = r() * 70, side = (r() - 0.5) * 70;
      this.spawn(cp.x + fx * ahead - fz * side, cp.y + 4 + r() * 14,
                 cp.z + fz * ahead + fx * side,
                 1.5 + r(), -1.5, 0.5, 8 + r() * 4, 0.45 + r() * 0.3, -Infinity);
    }

    const t = performance.now() / 1000;
    for (let i = 0; i < this.N; i++) {
      const L = this.leaf[i];
      if (L.life <= 0) { this.m.makeScale(0, 0, 0); this.leafMesh.setMatrixAt(i, this.m); continue; }
      if (L.lens) this.flyLens(L, dt, camera);
      else L.life -= dt;
      if (!L.lens && L.p.y > L.floor) {
        // Gravity, then air: a leaf falls at a couple of units a second, swaying.
        L.v.y -= 14 * dt;
        L.v.multiplyScalar(1 - Math.min(0.9, 2.4 * dt));
        if (L.v.y < -2.4) L.v.y = -2.4;
        L.p.addScaledVector(L.v, dt);
        L.p.x += Math.sin(t * 2.1 + L.ph) * 1.2 * dt;
        L.p.z += Math.cos(t * 1.7 + L.ph) * 1.2 * dt;
        this.dq.setFromEuler(this.eu.set(L.w.x * dt, L.w.y * dt, L.w.z * dt));
        L.q.multiply(this.dq);
        if (L.p.y <= L.floor) {
          L.p.y = L.floor;
          L.q.setFromAxisAngle(this.up, L.ph).multiply(this.flat);
        }
      }
      const fade = Math.min(1, L.life / 0.6);
      this.sc.setScalar(L.size * fade);
      this.m.compose(L.p, L.q, this.sc);
      this.leafMesh.setMatrixAt(i, this.m);
    }
    this.leafMesh.instanceMatrix.needsUpdate = true;
  }

  // Every leaf on the lens and every one still flying at it, gone at once.
  wipe() {
    if (this.box) this.box.replaceChildren();
    for (const L of this.leaf) if (L.lens) { L.lens = null; L.life = 0; }
    this.onLens = 0;
  }

  dispose() {
    this.scene.remove(this.pileMesh);
    this.scene.remove(this.leafMesh);
    this.scene.remove(this.restMesh);
    this.restMesh.material.dispose();
    this.moundGeo.dispose();
    this.leafGeo.dispose();
    this.pileMesh.material.dispose();
    this.leafMesh.material.dispose();
    if (this.box) this.box.remove();
  }
}

// Puddles
//
// A `mud` palette leaves standing water on the road (the pools `buildTrack` lays, in
// trackmesh.js, handed over as `built.puddles`). A car driving through one
// throws a spray of it up from the wheels. Beside `Leaves` for its reason: it
// moves, and it is visual only - nothing here is in the collider.
class Puddles {
  constructor(scene, spots, color, canvas) {
    this.scene = scene;
    this.canvas = canvas || null;
    this.spots = spots.map(p => ({ x: p[0], y: p[1], z: p[2], r: (p[3] || 1.5) + 0.7, cool: 0 }));
    this.N = 260;
    this.geo = new THREE.BoxGeometry(1, 1, 1);
    this.mesh = new THREE.InstancedMesh(this.geo, new THREE.MeshLambertMaterial({ color }), this.N);
    this.mesh.frustumCulled = false;
    this.drop = [];
    for (let i = 0; i < this.N; i++) {
      this.drop.push({ life: 0, max: 1, p: new THREE.Vector3(), v: new THREE.Vector3(), size: 0.2, floor: 0 });
    }
    this.next = 0;
    this.live = 0;
    this.onLens = 0;
    this.m = new THREE.Matrix4();
    this.q = new THREE.Quaternion();
    this.sc = new THREE.Vector3();
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < this.N; i++) this.mesh.setMatrixAt(i, this.m);
    scene.add(this.mesh);
  }

  /** Splash any puddle `car` is in. */
  hit(car, own) {
    const cp = car && car.pos, speed = (car && car.speed) || 0;
    if (!cp || Math.abs(speed) < 6) return;
    const cv = car.vel || { x: 0, y: 0, z: 0 };
    const vl = Math.hypot(cv.x, cv.z) || 1;
    const fx = cv.x / vl, fz = cv.z / vl;
    for (const p of this.spots) {
      if (p.cool > 0) continue;
      const dx = cp.x - p.x, dz = cp.z - p.z;
      if (dx * dx + dz * dz > p.r * p.r || Math.abs(cp.y - p.y) > 1.6) continue;
      p.cool = 0.3;
      const k = Math.min(1, Math.abs(speed) / 45);
      if (own && this.camera && this.canvas) {
        const rect = this.canvas.getBoundingClientRect();
        if (rect.height) for (let n = 4 + Math.round(4 * k); n > 0; n--) this.toLens(p, this.camera, rect);
      }
      for (let n = Math.round(10 + 16 * k); n > 0; n--) {
        const D = this.drop[this.next = (this.next + 1) % this.N];
        if (D.lens) continue;
        const side = Math.random() < 0.5 ? -1 : 1, out = (2 + Math.random() * 6) * (0.5 + k);
        D.p.set(cp.x - fz * side * 0.9 + (Math.random() - 0.5), p.y + 0.1,
                cp.z + fx * side * 0.9 + (Math.random() - 0.5));
        D.v.set(cv.x * 0.55 - fz * side * out, (3 + Math.random() * 7) * (0.5 + k),
                cv.z * 0.55 + fx * side * out);
        D.life = D.max = 0.45 + Math.random() * 0.45;
        D.size = 0.12 + Math.random() * 0.2;
        D.floor = p.y;
      }
      this.live = this.N;
    }
  }

  update(dt, car, camera) {
    if (!(dt > 0) || dt > 0.25) dt = 1 / 60;
    this.camera = camera || null;
    for (const p of this.spots) if (p.cool > 0) p.cool -= dt;
    this.hit(car, true);
    if (!this.live) return;
    let any = false;
    for (let i = 0; i < this.N; i++) {
      const D = this.drop[i];
      if (D.life <= 0) continue;
      if (D.lens) {
        const f = D.lens;
        any = true;
        f.t = Math.min(1, f.t + dt / f.T);
        const e = f.t * f.t, w = 1 - e;
        D.p.set(w * w * f.start.x + 2 * w * e * f.mid.x + e * e * f.end.x,
                w * w * f.start.y + 2 * w * e * f.mid.y + e * e * f.end.y,
                w * w * f.start.z + 2 * w * e * f.mid.z + e * e * f.end.z);
        if (camera) camera.localToWorld(D.p);
        if (f.t >= 1 || !camera) {
          D.life = 0; D.lens = null;
          this.m.makeScale(0, 0, 0);
          this.splat(f);
        } else {
          this.sc.setScalar(D.size);
          this.m.compose(D.p, camera.quaternion, this.sc);
        }
        this.mesh.setMatrixAt(i, this.m);
        continue;
      }
      D.life -= dt;
      D.v.y -= 26 * dt;
      D.p.addScaledVector(D.v, dt);
      if (D.p.y < D.floor) D.life = 0;
      if (D.life > 0) {
        any = true;
        this.sc.setScalar(D.size * Math.min(1, D.life / 0.2));
        this.m.compose(D.p, this.q, this.sc);
      } else {
        this.m.makeScale(0, 0, 0);
      }
      this.mesh.setMatrixAt(i, this.m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (!any) this.live = 0;
  }

  /**
   * One drop out of the splash and onto the lens, as one motion - the leaves'
   * trick (`Leaves.toLens`): the flight is in camera space and ends at the
   * screen spot and size the drop on the glass will have, so nothing jumps.
   */
  toLens(p, camera, rect) {
    if (this.onLens >= 14) return;
    const px = rect.height * (0.018 + Math.random() * 0.03);
    const nx = (Math.random() * 2 - 1) * 0.95, ny = Math.random() * 1.5 - 0.85;
    const size = 0.14;
    const tan = Math.tan(camera.fov * Math.PI / 360);
    const depth = size * rect.height / (2 * tan * px);
    const end = new THREE.Vector3(nx * depth * tan * camera.aspect, ny * depth * tan, -depth);
    const start = camera.worldToLocal(new THREE.Vector3(
      p.x + (Math.random() - 0.5) * 2, p.y + 0.3, p.z + (Math.random() - 0.5) * 2));
    const mid = start.clone().lerp(end, 0.5);
    mid.y += 1 + Math.random() * 1.5;
    const D = this.drop[this.next = (this.next + 1) % this.N];
    if (D.lens) return;
    D.life = D.max = 10; D.size = size; D.floor = -Infinity;
    D.lens = { t: 0, T: 0.22 + Math.random() * 0.2, start, mid, end, px, nx, ny, rect };
    this.onLens++;
    this.live = this.N;
  }

  splat(f) {
    const gone0 = () => { this.onLens--; };
    if (!this.canvas || typeof document === 'undefined' || !document.body) { gone0(); return; }
    if (!this.box) {
      this.box = document.createElement('div');
      this.box.style.cssText = 'position:fixed;inset:0;pointer-events:none;overflow:hidden;z-index:0';
      this.canvas.after(this.box);
    }
    const rect = f.rect, el = document.createElement('div');
    const x = rect.left + (f.nx + 1) / 2 * rect.width;
    const y = rect.top + (1 - f.ny) / 2 * rect.height;
    const w = f.px * (1.5 + Math.random()), h = w * (1 + Math.random() * 0.35);
    const rad = () => 38 + Math.random() * 24;
    el.style.cssText = 'position:absolute;left:' + (x - w / 2) + 'px;top:' + (y - h / 2) + 'px;width:' + w
      + 'px;height:' + h + 'px;border-radius:' + rad() + '% ' + rad() + '% ' + rad() + '% ' + rad() + '%;'
      + 'background:radial-gradient(circle at 32% 28%,rgba(255,255,255,.7),rgba(190,205,215,.34) 38%,rgba(110,125,135,.2) 72%,rgba(70,80,90,.3));'
      + 'box-shadow:0 1px 2px rgba(30,40,50,.25)';
    this.box.appendChild(el);
    const gone = () => { if (el.parentNode) { el.remove(); this.onLens--; } };
    if (!el.animate) { setTimeout(gone, 1500); return; }
    const run = 40 + Math.random() * 140, dx = (Math.random() - 0.5) * 14;
    el.animate([
      { transform: 'scale(1.5)', opacity: 0.95 },
      { transform: 'scale(1)', opacity: 0.9, offset: 0.08 },
      { transform: 'translate(' + dx * 0.2 + 'px,' + run * 0.08 + 'px) scale(1)', opacity: 0.85, offset: 0.5 },
      { transform: 'translate(' + dx + 'px,' + run + 'px) scale(.8,1.5)', opacity: 0 },
    ], { duration: 1500 + Math.random() * 1400, easing: 'ease-in' }).onfinish = gone;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.mesh.material.dispose();
    if (this.box) this.box.remove();
  }
}

// Fireworks
//
// Turned on by a `fireworks` block in a palette: `spots` are where the shells go
// up from, by fraction of the lap and signed offset, with a height and a spread.
// Every shell runs its own loop - a climb, a burst, a fall - off one clock, so
// nothing is random per load. The clock is all that is worked out here; the
// stars are one buffer of points moved in the vertex shader, one draw call.
// `lit` is what `Water` reflects. Visual only, like the rain.
const FW_COLORS = [[0xff3b30, 0xffd9a0], [0xffc247, 0xfff1c4], [0x3f8cff, 0xe8f2ff],
                   [0x37e08a, 0xf4ffd0], [0xc65bff, 0xffb0e8], [0xffffff, 0xffc861],
                   [0xff5fa2, 0x9fe4ff]];
const FW_RISE = 1.15;

class Fireworks {
  constructor(scene, cfg, line, y, density) {
    const n = line.length;
    this.shells = cfg.spots.map((s, k) => {
      const e = line[Math.max(0, Math.min(n - 1, Math.round(s.at * (n - 1))))];
      // `out` is further on past the station, for shells beyond the flag.
      const b = line[Math.max(0, Math.round(s.at * (n - 1)) - 1)], o = s.out || 0;
      const fx = e.p[0] - b.p[0], fz = e.p[2] - b.p[2], fl = Math.hypot(fx, fz) || 1;
      return { x: e.p[0] + e.lat[0] * s.off + fx / fl * o,
               z: e.p[2] + e.lat[2] * s.off + fz / fl * o, y,
               h: s.h, r: s.r, period: 4.3 + (k * 0.37) % 1.3, phase: k * 1.618 };
    });
    const S = this.shells.length;
    const stars = Math.max(30, Math.round((cfg.stars || 170) * density)), lags = 8;
    const N = S * stars * lags;
    const dir = new Float32Array(N * 3), info = new Float32Array(N * 3);
    let s0 = 0x2f0a27;
    const rnd = () => {
      s0 = (s0 + 0x6d2b79f5) | 0;
      let t = Math.imul(s0 ^ (s0 >>> 15), 1 | s0);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    let j = 0;
    for (let k = 0; k < S; k++) {
      for (let q = 0; q < stars; q++) {
        // An even spread over the sphere, nudged, so a burst reads as a ball.
        const v = 1 - 2 * (q + 0.5) / stars, a = q * 2.39996 + rnd() * 0.3;
        const c = Math.sqrt(1 - v * v), out = 0.92 + rnd() * 0.12, tag = rnd();
        for (let l = 0; l < lags; l++, j++) {
          dir[j * 3] = Math.cos(a) * c * out;
          dir[j * 3 + 1] = v * out;
          dir[j * 3 + 2] = Math.sin(a) * c * out;
          info[j * 3] = k; info[j * 3 + 1] = l / lags; info[j * 3 + 2] = tag;
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(dir, 3));
    geo.setAttribute('info', new THREE.BufferAttribute(info, 3));
    const vec = (C) => this.shells.map(() => new C());
    this.uniforms = {
      uBase: { value: this.shells.map(b => new THREE.Vector3(b.x, b.y, b.z)) },
      uApex: { value: vec(THREE.Vector4) },      // where it breaks, and its age
      uShape: { value: vec(THREE.Vector3) },     // spread, trail, how it falls
      uColA: { value: vec(THREE.Color) }, uColB: { value: vec(THREE.Color) },
      uPx: { value: 700 },
    };
    this.lit = { pos: vec(THREE.Vector4), col: vec(THREE.Color) };
    this.mesh = new THREE.Points(geo, new THREE.ShaderMaterial({
      uniforms: this.uniforms, defines: { SHELLS: S, RISE: FW_RISE.toFixed(2) },
      vertexShader: FW_VERT, fragmentShader: FW_FRAG,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.geo = geo;
    this.scene = scene;
    this.t = 20;
    this.onburst = null;
    this.cycle = this.shells.map(() => -1);
    scene.add(this.mesh);
    this.update(0, null, 700);
  }

  update(dt, camera, px) {
    if (dt > 0 && dt < 1) this.t += dt;
    const U = this.uniforms;
    U.uPx.value = px;
    this.shells.forEach((b, k) => {
      const at = this.t + b.phase, c = Math.floor(at / b.period);
      const age = at - c * b.period - FW_RISE;
      const h = (m) => { const q = Math.sin((c * 7 + k) * 12.9898 + m * 78.233) * 43758.5453;
                         return q - Math.floor(q); };
      const pair = FW_COLORS[Math.floor(h(1) * FW_COLORS.length)];
      const willow = h(2) < 0.3, r = b.r * (0.85 + h(3) * 0.35);
      const x = b.x + (h(4) - 0.5) * 22, z = b.z + (h(5) - 0.5) * 22;
      const y = b.y + b.h * (0.88 + h(6) * 0.24);
      U.uApex.value[k].set(x, y, z, age);
      U.uShape.value[k].set(r, willow ? 0.95 : 0.5, willow ? 5.5 : 2.6);
      U.uColA.value[k].setHex(willow ? 0xffb84a : pair[0]);
      U.uColB.value[k].setHex(willow ? 0xffe2a0 : pair[1]);
      const life = b.period - FW_RISE;
      const glow = age < 0 ? 0 : Math.min(1, age * 9) * Math.pow(1 - age / life, 1.6);
      this.lit.pos[k].set(x, y - 2 * age, z, r);
      this.lit.col[k].copy(U.uColA.value[k]).multiplyScalar(glow);
      if (age >= 0 && this.cycle[k] !== c) {
        if (this.cycle[k] >= 0 && camera && this.onburst) {
          this.onburst(Math.hypot(camera.position.x - x, camera.position.y - y,
                                  camera.position.z - z), willow);
        }
        this.cycle[k] = c;
      }
    });
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.mesh.material.dispose();
  }
}

const FW_VERT = `
uniform vec3 uBase[SHELLS], uShape[SHELLS], uColA[SHELLS], uColB[SHELLS];
uniform vec4 uApex[SHELLS];
uniform float uPx;
attribute vec3 info;
varying vec3 vCol;
void main() {
  int k = int(info.x + 0.5);
  vec4 apex = uApex[k];
  vec3 shape = uShape[k];
  float lag = info.y, tag = info.z, size = 0.0;
  vec3 p = apex.xyz;
  if (apex.w < 0.0) {
    // The climb: a few of the stars make its tail, the rest wait.
    float u = clamp(1.0 + apex.w / RISE - (lag + tag * 2.0) * 0.12, 0.0, 1.0);
    p = mix(uBase[k], apex.xyz, 1.0 - (1.0 - u) * (1.0 - u));
    p.xz += position.xz * lag * 0.5;
    if (tag < 0.12) size = 0.8 * (1.0 - lag);
    vCol = vec3(1.0, 0.72, 0.36);
  } else {
    float a = apex.w - lag * shape.y;
    float inner = step(0.68, tag);
    p += position * shape.x * mix(1.0, 0.5, inner) * (1.0 - exp(-2.3 * max(a, 0.0)));
    p.y -= shape.z * a * a * 0.5;
    float fade = pow(clamp(1.0 - apex.w / 3.1, 0.0, 1.0), 1.1);
    // The stars start to gutter as they die.
    float gutter = mix(1.0, 0.35 + 0.65 * step(0.5, fract(tag * 91.0 + apex.w * 7.0)),
                       smoothstep(1.4, 2.4, apex.w));
    size = a < 0.0 ? 0.0 : 1.55 * (1.0 - lag * 0.6) * (0.45 + 0.55 * fade);
    float flash = exp(-7.0 * apex.w);
    vCol = (mix(uColA[k], uColB[k], inner) + flash) * fade * gutter * (1.0 - lag * 0.7) * 1.25;
  }
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float px = size * uPx / max(1.0, -mv.z);
  // Under two pixels a star is dimmed instead of shrunk, or it flickers.
  gl_PointSize = clamp(px, 2.0, 22.0);
  vCol *= size > 0.0 ? clamp(px / 2.0, 0.25, 1.0) : 0.0;
  if (size <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

const FW_FRAG = `
varying vec3 vCol;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = max(0.0, 1.0 - d);
  gl_FragColor = vec4(vCol * (a * a * 1.3) + vCol.g * pow(a, 6.0) * 0.6, 1.0);
  #include <colorspace_fragment>
}`;

// Water
//
// A sea that moves, turned on by a `water` block in a palette. Every other
// surface in the world is baked into the track's one static buffer, which is
// exactly why water modelled there - faceted, foamed, coloured by depth - still
// read as a sculpture of water. What makes water read as water is all per frame
// and all per pixel, so it lives here beside `Rain`:
//
//  - **Gerstner waves** move the vertices, four of them summed, so crests are
//    sharp and troughs are broad the way swell actually is.
//  - **Ripples** perturb the normal per pixel, which is where the small detail
//    comes from without paying for it in triangles.
//  - **Fresnel**: looking down you see the dark body of the water, at a grazing
//    angle it is a mirror of the sky. That one term is most of the realism.
//  - **The glint** is a sharp highlight off the moving normals toward the sky's
//    own sun or moon, so the light breaks up into a path that follows you.
//
// The plane follows the camera, snapped to its finest cell so nothing swims,
// and is denser near the middle than at the edges, where the fog has it anyway.
// The surface sits at the kill line under the road (`deck` + `lift` below the
// lowest station, the same rule as `below.kill`), so touching it is the respawn
// it looks like. Visual only: `verify.py` has no renderer, and nothing here is
// in the collider.
class Water {
  constructor(scene, cfg, line, pal, segments, fireworks) {
    const c = cfg || {};
    let minY = Infinity;
    for (const e of line || []) minY = Math.min(minY, e.p[1]);
    if (!isFinite(minY)) minY = 0;
    const deck = c.deck != null ? c.deck : (pal.below && pal.below.deck != null ? pal.below.deck : 24);
    this.half = c.reach != null ? c.reach : 1400;
    // Spacing grows from the middle: f(u) = half * (a*u + (1-a)*u*|u|).
    const N = segments, A = 0.25;
    this.cell = this.half * A * 2 / N;
    const geo = new THREE.PlaneGeometry(2, 2, N, N);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const warp = (u) => this.half * (A * u + (1 - A) * u * Math.abs(u));
    for (let i = 0; i < pos.count; i++) {
      pos.setX(i, warp(pos.getX(i)));
      pos.setZ(i, warp(pos.getZ(i)));
    }
    geo.computeBoundingSphere();

    const spec = pal.sky && pal.sky.stops ? pal.sky : null;
    const horizon = spec ? sampleStops(spec.stops, 0.5) : new THREE.Color(pal.fog);
    const zenith = spec ? sampleStops(spec.stops, 1.0) : new THREE.Color(pal.sky || pal.fog);
    const sun = spec && spec.sun ? sunDir(spec.sun.az, spec.sun.el)
                                 : new THREE.Vector3(0.45, 1, 0.32).normalize();
    const col = (v, d) => new THREE.Color(v != null ? v : d);
    // [direction x, direction z, steepness, wavelength] - long swell first.
    // Wavelengths with no common multiple near the camera, or the swell tiles
    // into a lattice that the plan view shows at once.
    const waves = c.waves || [[1, 0.25, 0.14, 52], [0.35, 1, 0.11, 31.3],
                              [-0.7, 0.6, 0.08, 17.7], [0.85, -0.45, 0.06, 10.9]];
    const chop = c.chop != null ? c.chop : 1;
    // The tallest a crest can get, so foam can be "near the top" of this sea.
    let crest = 0;
    for (const w of waves) crest += w[2] * chop * w[3] / (2 * Math.PI);
    // **Never let a trough fall below `deck`.** Every scenery file builds its
    // islands, piers and pyramid down to exactly that plane, so a trough under
    // it opens a gap beneath them. The kill line stays where it is; the sea
    // just stands a little above it.
    // A track with its own sea already drawn (Sandy Cove, Marina Bay) names
    // that sea's height as `y` instead, and the troughs stay `lift` above it so
    // the old surface never shows through.
    this.y = c.y != null ? c.y + (c.lift != null ? c.lift : 0.1) + crest
                         : minY - deck + Math.max(c.lift != null ? c.lift : 0.6, crest + 0.15);
    // **Road under the surface makes it a sea you drive through**, not a floor:
    // see-through from above, a ceiling from below, murk in between (`submerge`).
    // No pool track has a station under its water, so none of them changes.
    this.submerged = (line || []).some(e => !e.air && e.p[1] < this.y - 1);
    const murk = col(c.shallow, 0x0f4652);
    this.murk = murk;
    this.uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      uTime: { value: 0 },
      uWave: { value: waves.map(w => new THREE.Vector4(w[0], w[1], w[2] * chop, w[3])) },
      uDeep: { value: col(c.deep, 0x02141c) },
      uShallow: { value: col(c.shallow, 0x0f4652) },
      uHorizon: { value: c.horizon != null ? new THREE.Color(c.horizon) : horizon },
      uZenith: { value: c.zenith != null ? new THREE.Color(c.zenith) : zenith },
      uGlint: { value: col(c.glint, spec && spec.sun ? spec.sun.color : 0xffffff) },
      uGlintPower: { value: c.glintPower != null ? c.glintPower : 420 },
      uFoam: { value: c.foam != null ? c.foam : 0.5 },
      uCrest: { value: Math.max(0.01, crest) },
      uRipple: { value: c.ripple != null ? c.ripple : 1 },
      uSun: { value: sun },
      // Holes the sea is not drawn over: [x, z, r], at most two - Harbor's
      // whirlpool is a funnel *below* the surface and would be covered.
      uHole: { value: [0, 1].map(i => {
        const h = (c.holes || [])[i];
        return h ? new THREE.Vector3(h[0], h[1], h[2]) : new THREE.Vector3(0, 0, -1);
      }) },
    }]);
    this.uniforms.uMurk = { value: murk.clone() };
    this.uniforms.uSubK = { value: SUB_K };
    const defines = this.submerged ? { SUBMERGED: '' } : {};
    // A lit city all round the horizon, mirrored as columns of light.
    if (c.city) {
      defines.CITY = '';
      this.uniforms.uCity = { value: c.city.h };
    }
    if (fireworks) {
      defines.FIREWORKS = fireworks.shells.length;
      this.uniforms.uFw = { value: fireworks.lit.pos };
      this.uniforms.uFwCol = { value: fireworks.lit.col };
    }
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms, fog: true,
      vertexShader: WATER_VERT, fragmentShader: WATER_FRAG,
      defines,
      ...(this.submerged ? { transparent: true, side: THREE.DoubleSide } : {}),
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.position.y = this.y;
    // The vertices move in the shader, so three's bounding sphere is a guess.
    this.mesh.frustumCulled = false;
    this.geo = geo;
    this.scene = scene;
    scene.add(this.mesh);
  }

  update(dt, camera) {
    if (dt > 0 && dt < 1) this.uniforms.uTime.value += dt;
    const s = this.cell;
    this.mesh.position.x = Math.round(camera.position.x / s) * s;
    this.mesh.position.z = Math.round(camera.position.z / s) * s;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.mesh.material.dispose();
  }
}

const WATER_VERT = `
uniform float uTime;
uniform vec4 uWave[4];
varying vec3 vWorld;
varying vec3 vNormal;
varying float vCrest;
#include <fog_pars_vertex>
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 p = wp.xyz;
  float dist = length(p.xz - cameraPosition.xz);
  // Far cells are coarse; flatten them before they alias into noise.
  float fade = 1.0 - smoothstep(350.0, 1100.0, dist);
  vec3 tan = vec3(1.0, 0.0, 0.0), bin = vec3(0.0, 0.0, 1.0), off = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec4 w = uWave[i];
    float k = 6.2831853 / w.w;
    float c = sqrt(9.8 / k);
    vec2 d = normalize(w.xy);
    float f = k * (dot(d, p.xz) - c * uTime);
    float s = w.z * fade;
    float a = s / k;
    float sf = sin(f), cf = cos(f);
    tan += vec3(-d.x * d.x * s * sf, d.x * s * cf, -d.x * d.y * s * sf);
    bin += vec3(-d.x * d.y * s * sf, d.y * s * cf, -d.y * d.y * s * sf);
    off += vec3(d.x * a * cf, a * sf, d.y * a * cf);
  }
  p += off;
  vWorld = p;
  vNormal = normalize(cross(bin, tan));
  vCrest = off.y;
  vec4 mvPosition = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const WATER_FRAG = `
uniform float uTime;
uniform vec3 uDeep, uShallow, uHorizon, uZenith, uGlint, uSun, uMurk;
uniform float uGlintPower, uFoam, uRipple, uCrest, uSubK;
uniform vec3 uHole[2];
#ifdef CITY
uniform float uCity;
#endif
#ifdef FIREWORKS
uniform vec4 uFw[FIREWORKS];
uniform vec3 uFwCol[FIREWORKS];
#endif
varying vec3 vWorld;
varying vec3 vNormal;
varying float vCrest;
#include <fog_pars_fragment>
// Gradient of a few travelling sines: small ripples for the normal only.
vec2 ripple(vec2 x, float t) {
  vec2 g = vec2(0.0);
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    float ang = fi * 2.399 + 0.7;
    vec2 d = vec2(cos(ang), sin(ang));
    float k = 0.55 * pow(1.55, fi);
    float a = 0.11 / pow(1.4, fi);
    g += d * (a * k * cos(dot(d, x) * k + t * (1.3 + fi * 0.45)));
  }
  return g;
}
void main() {
  for (int i = 0; i < 2; i++) {
    if (distance(vWorld.xz, uHole[i].xy) < uHole[i].z) discard;
  }
  vec3 toCam = cameraPosition - vWorld;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  vec2 g = ripple(vWorld.xz, uTime) * uRipple * (1.0 - smoothstep(25.0, 220.0, dist));
  vec3 N = normalize(vNormal + vec3(-g.x, 0.0, -g.y));
  float ndv = max(dot(N, V), 0.0);
  float fres = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  vec3 R = reflect(-V, N);
  vec3 sky = mix(uHorizon, uZenith, smoothstep(0.0, 0.6, max(R.y, 0.0)));
  // The body: deep looking down, lifted toward the shallow colour where a
  // crest is thin enough to see light through.
  vec3 body = mix(uDeep, uShallow, clamp(0.3 + 0.4 * vCrest / uCrest, 0.0, 1.0) * (1.0 - ndv * 0.5));
  vec3 col = mix(body, sky, fres);
  vec3 H = normalize(uSun + V);
  // A sharp glint off the ripples and a broad sheen under it, which is what
  // lays the path toward the moon once the ripples have faded out.
  float nh = max(dot(N, H), 0.0);
  col += uGlint * (pow(nh, uGlintPower) * 3.0 + pow(nh, uGlintPower * 0.08) * 0.22);
  col = mix(col, vec3(0.85, 0.9, 0.92), smoothstep(0.72, 0.95, vCrest / uCrest) * uFoam * 0.45);
#ifdef CITY
  // The mirrored ray's bearing picks a tower, and its height is where that ends.
  float cx = atan(R.z, R.x) * 34.0, id = floor(cx);
  float h1 = fract(sin(id * 12.9898) * 43758.5453), h2 = fract(sin(id * 78.233) * 24634.6345);
  float edge = 1.0 - abs(fract(cx) * 2.0 - 1.0);
  vec3 lamp = mix(vec3(1.0, 0.62, 0.28), vec3(0.55, 0.75, 1.0), step(0.72, h2));
  col += lamp * edge * h1 * h1 * (1.0 - smoothstep(0.0, uCity * (0.4 + h2), max(R.y, 0.0)))
       * (0.10 + 0.5 * fres);
#endif
#ifdef FIREWORKS
  // Each burst laid on the water as a streak toward the eye: tight across,
  // loose up and down, which is what small waves do to a mirror.
  vec2 Rh = normalize(R.xz + 1e-5);
  for (int i = 0; i < FIREWORKS; i++) {
    vec3 L = uFw[i].xyz - vWorld;
    float d = length(L), across = length(Rh - L.xz / max(length(L.xz), 1.0));
    float wide = 0.04 + 0.5 * uFw[i].w / d, up = (R.y - L.y / d) / 0.42;
    col += uFwCol[i] * exp(-across * across / (wide * wide) - up * up) * (0.10 + 0.5 * fres);
  }
#endif
  float alpha = 1.0;
#ifdef SUBMERGED
  if (!gl_FrontFacing) {
    // From underneath. Inside Snell's window (about 49 degrees of vertical)
    // the sky shows through, bent and bright; outside it the surface is a
    // mirror of the dark water below. The ripples wobble the window's edge.
    vec3 Nu = normalize(vec3(g.x, 0.0, g.y) * 0.6 - vNormal);
    float up = dot(-V, -Nu);
    float win = smoothstep(0.6, 0.72, up);
    vec3 skyU = mix(uHorizon, uZenith, smoothstep(0.7, 1.0, up)) * 1.15
              + uGlint * pow(max(dot(-V, uSun), 0.0), 60.0) * 1.5;
    // Outside the window the underside still moves: the ripples catch the
    // light as a crawling bright mesh, which is what says "surface" from below.
    float shimmer = 0.85 + 1.4 * pow(clamp(length(g) * 1.6, 0.0, 1.0), 2.0);
    col = mix(uMurk * 1.5 * shimmer, skyU, win);
    alpha = mix(1.0, 0.55, win);
    float fade = 1.0 - exp(-dist * uSubK);
    col = mix(col, uMurk, fade);
    alpha = mix(alpha, 1.0, fade);
  } else {
    // From above: see through it looking down, a mirror at a grazing angle.
    // What is under the surface tints itself by how much water it is behind.
    alpha = mix(0.3, 1.0, fres);
  }
#endif
  gl_FragColor = vec4(col, alpha);
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

// Lamps
//
// Local lights: candles in an abbey, a lamp over a doorway, anything that has to
// light the road near it rather than the whole world. Turned on by a `lamps`
// block in a palette, and it lives here beside `Rain` for the same reason -
// these are the two things in the world that are not baked into the track's one
// buffer, so they are torn down and rebuilt by `setTrack` when the switcher
// changes track without navigating.
//
// **Until this, the whole game had two lights: one directional, one hemisphere.**
// That was enough while every track was lit by the sky, and a night interior is
// the first thing that is not - the reference for The Vigil is a black nave with
// pools of candlelight in it, and there is no value of `hemi.ground` that says
// "bright here, dark four units away".
//
// Three things had to be true before this was worth doing, and all three are:
//
//  * **`MeshLambertMaterial` is per-fragment in three r169.** It was per-vertex
//    for years, and on a road whose stations are several units apart a point
//    light would have crawled between them and popped - which is presumably why
//    nobody tried. It shades per pixel now and a candle pool is smooth.
//  * **The light count is fixed.** three rebuilds the shader program when the
//    number of lights of a type changes, so a naive "add a light per candle"
//    both blows the uniform budget and recompiles mid-lap. Instead there is a
//    fixed pool, created once, and every frame it is *moved* to the nearest
//    emitters. A hundred candles cost the same as six.
//  * **It is visual only.** No light is in the collider, nothing about it
//    reaches `Car.step`, and `verify.py` never builds one - so a lit track and
//    an unlit one re-drive a lap identically, and no medal moves.
//
// **There are still no shadows** and this does not add them. A lamp makes a pool
// of brightness; it does not throw a shape. Shadow maps are a different and much
// larger change, and they would fight the flat-shaded look everywhere else.
/**
 * Lightning: a flash on the scene's own lights, and a thunder crack after it.
 *
 * **Fired by where the camera is, not by lap progress**, which is what keeps
 * this to one class and no plumbing. `render(dt)` is handed the frame and
 * nothing else - there is no `Run` in here and there should not be, because the
 * renderer is also what draws replays, the track switcher's previews and the
 * shot tool, none of which have one. A trigger point is authored the way a
 * lamp is (a fraction of the lap and an offset), turned into a world position
 * once, and armed again when the car leaves - so it fires on every lap, in a
 * replay, and for a rival's camera, without any of them knowing it exists.
 *
 * **Nothing here touches the collider, the ribbon or a medal time.** It is
 * light and sound over a track that drives identically without it, which is the
 * only way an effect can be added to a game whose anti-cheat re-drives laps in
 * QuickJS: `verify.py` has no renderer at all, so a flash that changed anything
 * a car could feel would make every lap on this track unverifiable.
 *
 * The shape of the flash is three spikes, not one ramp. A single envelope reads
 * as somebody turning a light on; real lightning is a strike, a stutter and a
 * longer return stroke, and 90ms apart is close enough that the eye reads the
 * three as one event with texture in it.
 */
// Scratch, so a frame of the lunge allocates nothing.
const _sv0 = new THREE.Vector3();
const _sv1 = new THREE.Vector3();

class Storm {
  constructor(scene, cfg, line, lights, movers) {
    const c = cfg || {};
    this.scene = scene;
    this.lights = lights;               // { sun, hemi }
    this.near = c.near != null ? c.near : 55;    // fires inside this
    this.rearm = c.rearm != null ? c.rearm : 95; // and arms again outside it
    this.gain = c.gain != null ? c.gain : 5.0;   // peak multiple of the key light
    this.sky = new THREE.Color(c.color || 0xdfe8ff);
    this.boom = c.boom != null ? c.boom : 0.42;  // seconds of light before sound
    this.onboom = null;                 // the play page hangs `sound.thunder` here
    this.spots = [];
    const n = line ? line.length : 0;
    for (const p of (c.at || [])) {
      if (!n) break;
      const e = line[Math.max(0, Math.min(n - 1, Math.round((p.f || 0) * n)))];
      const off = p.off || 0;
      // **Per spot, because one track wants two different frights.** The strike
      // over the chapel is half a mile off and the light beats the sound to
      // you; the thing at the gable is in the car with you, so it is white
      // rather than blue, over in half the time, and its `boom` is zero. The
      // `kind` is handed to `onboom` and the play page picks the sound - the
      // renderer has no `Sound` and should not get one.
      this.spots.push({ p: [e.p[0] + e.lat[0] * off, e.p[1], e.p[2] + e.lat[2] * off],
                        kind: p.kind || 'thunder',
                        near: p.near != null ? p.near : this.near,
                        rearm: p.rearm != null ? p.rearm : this.rearm,
                        gain: p.gain != null ? p.gain : this.gain,
                        boom: p.boom != null ? p.boom : this.boom,
                        color: new THREE.Color(p.color || (c.color || 0xdfe8ff)),
                        armed: true });
    }
    // **The jumpscare, and it is one of the track's own ghosts.**
    //
    // A mover flagged `scare` by the scenery - BOO! puts it in the crypt, and
    // wearing the nastiest of that track's four faces - is cloned here, once,
    // and parked invisible. When a `scare` spot fires, the clone is flown at
    // the camera. `Object3D.clone` shares the geometry and the material, so
    // this is one more draw call and no memory, and the original goes on
    // walking its segment in the crypt with nothing about it changed.
    //
    // Why a clone of a *mover* rather than a thing of its own: a scare that is
    // a new creature is just a picture. Flying the ghost you drove past two
    // minutes ago is the whole point, and it costs one flag on a list this file
    // already receives.
    //
    // Nothing in here touches the car. It is a mesh moved in front of a camera,
    // and `verify.py` re-drives the same lap in QuickJS with no renderer at
    // all - which is the only reason an effect can be put on the one jump where
    // a lap is won or lost.
    this.ghost = null;
    const gm = (movers && movers.list || []).find(m => m.scare && m.obj);
    if (gm) {
      this.ghost = gm.obj.clone();
      this.ghost.visible = false;
      this.scene.add(this.ghost);
    }
    this.jump = -1;                     // seconds into the lunge, <0 is idle
    this.t = -1;                        // seconds since the strike, <0 is idle
    this.pending = -1;                  // seconds until the crack
    this.pendKind = null;               // ...and which one it is
    this.hot = null;                    // the spot that is flashing
    // What the lights were before any of this, so the flash is always applied
    // to the palette's own values rather than to last frame's.
    this.base = { sun: lights.sun.intensity, hemi: lights.hemi.intensity,
                  sunC: lights.sun.color.clone(), hemiC: lights.hemi.color.clone() };
  }

  /** The three-spike envelope, 0..1, over about half a second. */
  _level(t) {
    if (t < 0) return 0;
    const spike = (at, w, h) => (t < at ? 0 : h * Math.exp(-(t - at) / w));
    return Math.min(1, spike(0, 0.055, 1.0) + spike(0.09, 0.03, 0.55)
                       + spike(0.19, 0.15, 0.75));
  }

  update(dt, camera) {
    const c = camera.position;
    for (const s of this.spots) {
      const d = Math.hypot(c.x - s.p[0], c.y - s.p[1], c.z - s.p[2]);
      if (s.armed && d < s.near) {
        s.armed = false;
        this.t = 0;
        this.hot = s;
        this.pending = s.boom;
        this.pendKind = s.kind;
        if (s.kind === 'scare' && this.ghost) this.jump = 0;
      } else if (!s.armed && d > s.rearm) {
        s.armed = true;
      }
    }
    if (this.pending >= 0) {
      this.pending -= dt;
      if (this.pending < 0 && this.onboom) this.onboom(this.pendKind);
    }
    if (this.jump >= 0) this._lunge(dt, camera);
    if (this.t < 0) return;
    this.t += dt;
    const k = this._level(this.t);
    if (k <= 0.002 && this.t > 0.6) {
      this.t = -1;
      this.lights.sun.intensity = this.base.sun;
      this.lights.hemi.intensity = this.base.hemi;
      this.lights.sun.color.copy(this.base.sunC);
      this.lights.hemi.color.copy(this.base.hemiC);
      return;
    }
    const g = this.hot ? this.hot.gain : this.gain;
    const col = this.hot ? this.hot.color : this.sky;
    this.lights.sun.intensity = this.base.sun + k * g;
    this.lights.hemi.intensity = this.base.hemi + k * g * 0.45;
    this.lights.sun.color.copy(this.base.sunC).lerp(col, k);
    this.lights.hemi.color.copy(this.base.hemiC).lerp(col, k);
  }

  /**
   * Put the ghost on the screen, shake it, and take it out through the top.
   *
   * **It is anchored to the camera every frame, not flown to a place in the
   * world**, and that is the fix for the first version rather than a flourish.
   * This fires as the wheels leave the gable, so the car is airborne at sixty
   * units a second and there is no collider on the thing: parked in the world
   * it was a shape you flew *through* about four frames after it appeared, and
   * what most people saw was a white flicker. Anchored, it rides in front of
   * the car for as long as it is wanted, which is the only way anybody gets to
   * see what it is.
   *
   * The beats, and they are short because the landing is coming: it swings up
   * from below the nose over the first fifth, shakes in your face for about
   * half a second, then leaves *upward* - accelerating, out through the top of
   * the frame rather than fading, because a thing that fades was never there.
   *
   * **Faced by yaw and not by `lookAt`.** A ghost wears its face on local +x,
   * because these walk across the road and `Movers.pose` yaws them onto their
   * own direction of travel - so pointing +z at the camera, which is what
   * `lookAt` does, would fly a blank white sheet at you.
   *
   * Getting on for twice the size it is in the crypt. The clone is scaled and
   * the mover is not, so the ghost you meet underground keeps the collision box
   * the lap was measured against - this one has no collider at all and can be
   * any size that frightens.
   */
  _lunge(dt, camera) {
    const DUR = 1.25, RISE = 0.66;      // when it starts leaving
    const DIST = 9.0;                   // how far out in front of the lens it rides
    this.jump += dt;
    const u = this.jump / DUR;
    if (u >= 1) { this.jump = -1; this.ghost.visible = false; return; }

    // **Where it sits relative to the camera, and the first number was inside
    // your own head.** A crypt ghost is about three and a half units across the
    // body before this scales it, so anchored two units ahead of the camera the
    // near wall of it was *behind* the lens: what you got was the inside of a
    // white box and then a flicker as it left. It has to stand clear of its own
    // depth plus the near plane, and then be scaled back up to fill the frame
    // from there. **Nine out at 1.7x, where it used to be six and a half at
    // 1.8** - it subtends about a quarter less of the screen, which is the
    // difference between a white shape filling the windscreen and a ghost you
    // can see the face of. Seeing the face is the whole point of flying the
    // crypt's own ghost at you rather than any white shape, and at the old
    // distance the frame cut its eyes off at the top on a short viewport.
    const k = Math.min(1, u / 0.2);                     // the swing up
    const up = -6.6 * (1 - k) * (1 - k)                  // from under the nose
             + (u > RISE ? 20.0 * Math.pow((u - RISE) / (1 - RISE), 2.1) : 0);
    // A shudder, and only while it is on the screen to shudder - at 26Hz, fast
    // enough to read as a thing vibrating rather than a thing swaying.
    const hold = u > 0.16 && u < RISE ? 1 : 0.2;
    const sh = 0.16 * hold * Math.sin(this.jump * 163);

    const fwd = camera.getWorldDirection(_sv0);
    const p = _sv1.copy(camera.position).addScaledVector(fwd, DIST);
    const gy = p.y + up - 0.9 + sh * 0.6;
    this.ghost.position.set(p.x + sh, gy, p.z - sh);
    // **It is tilted back to look up at you, and the tilt is measured rather
    // than picked.** The ghost hangs below the camera - under the nose at the
    // start of the swing, on the sight line by the hold - so left upright it
    // faces the horizon and you get the top of its head. The pitch is just the
    // angle from the ghost up to the lens, plus a token 0.05 - **measured, and
    // not a number chosen to look like a lot.** At +0.16 on top of the angle it
    // was fifteen degrees past level and what you saw was the underside of its
    // jaw; the whole of the effect here is a few degrees, because the thing is
    // close and scaled and a small tip shows a lot of chin.
    //
    // Capped, too. In the first fifth of the swing it is six units below the
    // lens and the true angle is forty degrees, which would have it lying on
    // its back as it comes up.
    //
    // It goes in the **z** slot and that is not a roll: the face is on local
    // +x, so a rotation about local z swings the face towards local +y. With
    // three's default XYZ order that z happens before the yaw, so it stays a
    // pitch however the camera is pointing. The sine on top of it is the same
    // nod it always had, now around the new angle.
    const pitch = Math.min(0.40, Math.atan2(camera.position.y - gy, DIST)) + 0.05;
    this.ghost.rotation.set(0, Math.atan2(-(camera.position.z - p.z),
                                          camera.position.x - p.x),
                            pitch + 0.13 * Math.sin(this.jump * 11) + sh);
    this.ghost.scale.setScalar(1.7 + 0.45 * u);
    this.ghost.visible = true;
  }

  dispose() {
    // The clone only ever borrowed its geometry and material from the mover it
    // came from, so it is removed and not disposed - freeing either would take
    // out the ghost still walking the crypt.
    if (this.ghost) { this.scene.remove(this.ghost); this.ghost = null; }
    this.lights.sun.intensity = this.base.sun;
    this.lights.hemi.intensity = this.base.hemi;
    this.lights.sun.color.copy(this.base.sunC);
    this.lights.hemi.color.copy(this.base.hemiC);
  }
}

class Lamps {
  constructor(scene, cfg, line, col) {
    const c = cfg || {};
    this.scene = scene;
    // Where the emitters are. Authored the way scenery placements are - a
    // fraction of the lap and an offset from the road - rather than as world
    // coordinates, so a lamp cannot end up somewhere the road no longer goes.
    // That is the rule `scenery_kit.js` is built on and it is the reason six of
    // the defects in `docs/track-defects.md` stopped being reachable.
    // Each spot is `[x, y, z, nx, nz]`: where the flame is, and the way the
    // candle faces - the unit vector back towards the road, which is what the
    // bracket is hung the other side of. A lamp authored with no side to it
    // (`off` of zero) gets a zero normal and is built as a free-standing
    // pricket instead of a sconce.
    this.spots = [];
    const n = line ? line.length : 0;
    for (const p of (c.at || [])) {
      if (!n) break;
      const e = line[Math.max(0, Math.min(n - 1, Math.round((p.f || 0) * n)))];
      const off = p.off || 0, up = p.up != null ? p.up : (c.up != null ? c.up : 7);
      const s = off > 0 ? -1 : (off < 0 ? 1 : 0);
      this.spots.push([e.p[0] + e.lat[0] * off, e.p[1] + up, e.p[2] + e.lat[2] * off,
                       e.lat[0] * s, e.lat[2] * s, p.bare ? 1 : 0]);
    }
    // And the automatic ones: every `n`th station of a span, both sides. This
    // is what an arcade of candles actually is, and authoring two hundred of
    // them by fraction would be authoring the nave twice.
    for (const r of (c.runs || [])) {
      if (!n) break;
      const a = Math.round((r.from || 0) * n), b = Math.round((r.to || 1) * n);
      const step = Math.max(1, Math.round(r.every || 24));
      const off = r.off != null ? r.off : 17;
      const up = r.up != null ? r.up : (c.up != null ? c.up : 7);
      for (let i = Math.max(0, a); i < Math.min(n, b); i += step) {
        const e = line[i];
        for (const s of (r.sides || [-1, 1])) {
          this.spots.push([e.p[0] + e.lat[0] * s * off, e.p[1] + up,
                           e.p[2] + e.lat[2] * s * off, -e.lat[0] * s, -e.lat[2] * s,
                           r.bare ? 1 : 0]);
        }
      }
    }

    // The pool. Six by default: enough that a corridor of candles reads as
    // continuous as you drive it, few enough to stay well inside the uniform
    // budget on the weakest thing this game is played on.
    const count = Math.max(1, Math.min(12, c.count != null ? c.count : 6));
    this.range = c.range != null ? c.range : 62;
    this.intensity = c.intensity != null ? c.intensity : 3.2;
    this.lights = [];
    for (let i = 0; i < count; i++) {
      const l = new THREE.PointLight(c.color != null ? c.color : 0xffc98a,
                                     0, this.range, c.decay != null ? c.decay : 1.6);
      // Never culled: it is moved every frame, so three's own bounds are always
      // a frame stale - the same reason `Rain` turns culling off.
      l.frustumCulled = false;
      scene.add(l);
      this.lights.push(l);
    }

    // **The candles themselves.** Until this there was nothing there: a pool of
    // light on a wall with no source in the middle of it, which reads as a
    // spotlight rather than as a flame, and is the thing that gave the nave its
    // "why is that glowing" look from the gallery.
    //
    // Every emitter gets one, all of them in a single buffer, because there are
    // a couple of hundred and they never move. The wax is built so its wick
    // lands exactly on the emitter - the flame and the light are the same point
    // in space, which is the only way the shading agrees with the picture.
    const wax = c.wax != null ? c.wax : 0xe9dcc0;
    const iron = c.iron != null ? c.iron : 0x17181c;
    const buf = new MeshBuf();
    for (const s of this.spots) {
      const [x, y, z, nx, nz, bare] = s;
      // **`bare` is a light with nothing on it**, which is what a run gets when
      // the place wants the pool and not the object: the crypt is lit by
      // candles it does not show you, because `scenery.js` already stands a
      // pricket on a third of the sarcophagi down there and a second set along
      // the road read as a runway. The light is unchanged; only the wax goes.
      if (bare) continue;
      // **A candle is only built where there is something to put it on**, and
      // the collider is what is asked. A lamp is authored as a fraction and an
      // offset - which is right for a *light*, since a pool of light in the air
      // is just a pool of light - but a candle hanging in mid-air four units off
      // the wall is a mistake you can see, and it was all over the nave.
      //
      // Two supports, in order: a wall within reach of a bracket, or a floor
      // within reach of a stand. Neither, and the emitter keeps its light and
      // gets no candle at all. Nothing here is authored per track: move a leg
      // and the candles follow the masonry, because the masonry is what was
      // asked.
      let wall = false;
      if (col && (nx || nz)) col.walls(x, y, z, 2.6, () => { wall = true; });
      const g = !wall && col ? col.ground(x, y, z, 0, 1, 0, 16) : null;
      const drop = g && g.hit && g.dist > 0.6 ? g.dist : 0;
      if (!wall && !drop) continue;

      buf.box(x, y - 1.05, z, 0.32, 0.95, 0.32, wax);                  // the candle
      buf.box(x, y - 2.10, z, 0.62, 0.18, 0.62, iron);                 // its drip pan
      if (wall) {
        // A sconce: a bracket back to the wall the probe found, and a reflector
        // plate behind the flame. Both are drawn *away* from the road, so
        // neither can end up between the car and the light.
        buf.box(x - nx * 0.55, y - 2.05, z - nz * 0.55, 0.62, 0.10, 0.62, iron);
        buf.box(x - nx * 0.95, y - 1.45, z - nz * 0.95, 0.72, 0.95, 0.72, iron);
      } else {
        // A pricket stand, and its height is the measured drop rather than a
        // number - so the same candle stands on the churchyard, on the chapel
        // floor and on the crypt floor without any of them being told about it.
        const h = (drop - 2.2) / 2;
        buf.box(x, y - 2.2 - h, z, 0.13, h, 0.13, iron);
        buf.box(x, y - drop + 0.12, z, 0.75, 0.14, 0.75, iron);
      }
    }
    this.wax = buf.toMesh(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
    this.wax.frustumCulled = false;
    scene.add(this.wax);

    // **The flames are the pool, not the candles.** There is one per *light*,
    // not one per candle, and it is parked on whichever emitter that light is
    // currently sitting on - so a flame lights as you come up on it and dies as
    // you leave, in step with the pool it belongs to, and the count stays at six
    // however many hundred candles a track has. That is also why it reads as the
    // candle catching rather than as a light being switched on: the flame grows
    // out of nothing on the same curve the light brightens on.
    // A teardrop, not a spike: a short cone sitting on a hemisphere of the same
    // radius. At the first size - a 0.85-tall cone - it read as a paper hat on
    // the candle rather than as a flame, which is what a cone on its own always
    // does. The halo over it is twice the width and half the height it would
    // be, because what gives a candle away at twenty units is the bloom, not
    // the shape of the flame itself.
    const fgeo = new THREE.ConeGeometry(0.17, 0.62, 7);
    fgeo.translate(0, 0.30, 0);
    // The bloom is a **sprite with a painted gradient**, not geometry. A
    // low-poly sphere with additive blending was the first try and it reads as
    // exactly what it is: a faceted grey ball round the flame, with an edge on
    // it. A radial gradient has no edge and always faces you, which is what a
    // glow is.
    const gc = document.createElement('canvas');
    gc.width = gc.height = 64;
    const g2 = gc.getContext('2d');
    const grad = g2.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,238,200,0.95)');
    grad.addColorStop(0.35, 'rgba(255,190,110,0.40)');
    grad.addColorStop(1, 'rgba(255,170,80,0)');
    g2.fillStyle = grad;
    g2.fillRect(0, 0, 64, 64);
    const gtex = new THREE.CanvasTexture(gc);
    this.flames = [];
    for (let i = 0; i < count; i++) {
      const core = new THREE.Mesh(fgeo, new THREE.MeshBasicMaterial({ color: 0xfff0c4 }));
      // The halo is what stops a flame being a yellow triangle. Additive and
      // depth-write off, so it lies over the candle behind it instead of
      // punching a hole in it.
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({
        map: gtex, color: c.color != null ? c.color : 0xffc98a, transparent: true,
        blending: THREE.AdditiveBlending, depthWrite: false }));
      for (const m of [core, halo]) { m.frustumCulled = false; m.visible = false; scene.add(m); }
      this.flames.push([core, halo]);
    }
    this.t = 0;
    // Which pool slots were alight last frame, so a flame *catching* can be told
    // from a flame that is simply still burning.
    this.lit = new Array(count).fill(false);
    this.onlight = null;                // the play page hangs `sound.candle` here
    this.quiet = 0;                     // seconds until another catch may be heard
  }

  update(camera, dt) {
    if (!this.spots.length) return;
    this.t += (dt || 0.016);
    this.quiet -= (dt || 0.016);
    const c = camera.position;
    // Nearest-first, and only the nearest `count` are lit. A full sort every
    // frame would be fine at this size, but the array is the whole world's
    // candles and this runs at 60Hz - so it is a partial selection instead,
    // which is linear and does not allocate.
    const k = this.lights.length;
    const bestD = new Array(k).fill(Infinity), bestI = new Array(k).fill(-1);
    for (let i = 0; i < this.spots.length; i++) {
      const s = this.spots[i];
      const dx = s[0] - c.x, dy = s[1] - c.y, dz = s[2] - c.z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d >= bestD[k - 1]) continue;
      let j = k - 1;
      while (j > 0 && bestD[j - 1] > d) { bestD[j] = bestD[j - 1]; bestI[j] = bestI[j - 1]; j--; }
      bestD[j] = d; bestI[j] = i;
    }
    for (let j = 0; j < k; j++) {
      const l = this.lights[j];
      const fl = this.flames[j];
      if (bestI[j] < 0) {
        l.intensity = 0;
        fl[0].visible = fl[1].visible = false;
        this.lit[j] = false;
        continue;
      }
      const s = this.spots[bestI[j]];
      l.position.set(s[0], s[1], s[2]);
      // **A bare emitter gets no flame either**, for the reason it has no
      // candle: a flame hanging on its own in mid-air is the same mistake as a
      // candle hanging in mid-air, and worse, because it is the bright thing in
      // the frame. The pool it throws is the whole point of the run, and down
      // in the crypt what the eye reads as its source is the prickets
      // `scenery.js` stands on the sarcophagi.
      if (s[5]) {
        fl[0].visible = fl[1].visible = false;
        this.lit[j] = false;
        const d0 = Math.sqrt(bestD[j]);
        const t0 = Math.max(0, Math.min(1, (this.range * 1.6 - d0) / (this.range * 0.6)));
        l.intensity = this.intensity * t0 * t0;
        continue;
      }
      // Faded out at the edge of its own range rather than switched off. A
      // light that appears at full strength the moment it becomes one of the
      // nearest six is a flicker every time the ranking changes, and the eye
      // reads that as the candle guttering - which would be a lovely effect and
      // is not one anybody asked for or could control.
      const d = Math.sqrt(bestD[j]);
      const t = Math.max(0, Math.min(1, (this.range * 1.6 - d) / (this.range * 0.6)));
      l.intensity = this.intensity * t * t;
      // The flame rides the same `t`, so it is alight exactly when its light
      // is. The flicker is two sines that do not share a period, which is the
      // cheapest thing that does not read as a pulse - and it is on the flame's
      // *height* only. The light itself is deliberately left smooth: a
      // guttering point light in a black nave is a strobe, and the fade in
      // `Lamps` was written to avoid exactly that.
      const f = 0.86 + 0.14 * Math.sin(this.t * 11.3 + j * 2.1)
                     + 0.07 * Math.sin(this.t * 27.7 + j);
      // **The catch, and it is an edge rather than a state.** A slot is alight
      // or it is not; the sound belongs to the one frame in which the flame was
      // not there and now is.
      //
      // Rate limited here rather than in `Sound`, because how often a candle
      // may be heard is a fact about the candles: eight slots over a nave with
      // one every thirty units means two or three catch every second at racing
      // speed, and without this the aisle is a crackle. One is heard and the
      // rest of that moment's catches are silent - the ear hears "a candle lit"
      // either way and cannot count them.
      const now = t > 0.02;
      if (now && !this.lit[j] && this.onlight && this.quiet <= 0) {
        this.quiet = 0.45;
        this.onlight();
      }
      this.lit[j] = now;
      fl[0].visible = fl[1].visible = now;
      fl[0].position.set(s[0], s[1] - 0.10, s[2]);
      fl[0].scale.set(t, t * f, t);
      // The bloom sits on the flame's middle and is round, so it takes the
      // flicker as a size rather than as a stretch - a sprite scaled taller
      // just looks like a different sprite.
      fl[1].position.set(s[0], s[1] + 0.20, s[2]);
      fl[1].scale.setScalar(t * (2.6 + 0.5 * (f - 1)));
    }
  }

  dispose() {
    for (const l of this.lights) this.scene.remove(l);
    for (const fl of this.flames) {
      for (const m of fl) { this.scene.remove(m); m.material.dispose(); }
      // The cone is ours; the halo is a `Sprite`, whose geometry is **shared by
      // every sprite in three** - disposing that one would take out anything
      // else on the page that is a sprite, now or later.
      fl[0].geometry.dispose();
    }
    this.flames.length = 0;
    this.scene.remove(this.wax);
    this.wax.geometry.dispose();
    this.wax.material.dispose();
    this.lights.length = 0;
  }
}

// Graphics quality: how many pixels are drawn, whether edges are smoothed and
// how dense the rain is. High is how the game always looked. Antialiasing is
// fixed when the canvas's context is made, so it only changes on the next load.
const QUALITY = {
  low: { ratio: () => 0.7, aa: false, rain: 0.25, water: 96 },
  medium: { ratio: () => 1, aa: true, rain: 0.5, water: 160 },
  high: { ratio: () => Math.min(window.devicePixelRatio || 1, 2), aa: true, rain: 1, water: 256 },
};

export class Renderer {
  constructor(canvas, quality = 'high') {
    this.quality = QUALITY[quality] ? quality : 'high';
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: QUALITY[this.quality].aa,
                                              powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(QUALITY[this.quality].ratio());
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(66, 1, 0.4, 2600);
    this.baseFov = 66;

    this.sun = new THREE.DirectionalLight(0xffffff, 1.65);
    this.lightDir = new THREE.Vector3(0.45, 1, 0.32).normalize().multiplyScalar(140);
    this.sun.position.copy(this.lightDir);
    this.scene.add(this.sun);
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x5a6172, 0.72);
    this.scene.add(this.hemi);

    this.sky = null;
    // One set for every patched material, so the cars keep theirs across tracks.
    this.subU = { uSubOn: { value: 0 }, uSubY: { value: 0 }, uSubT: { value: 0 },
                  uSubK: { value: SUB_K }, uSubFog: { value: new THREE.Color() } };
    this.subTick = 0;
    this.particles = new Particles(this.scene);
    this.draftFx = new Draft(this.scene);
    this.trackGroup = null;

    // camera state, all smoothed
    this.camPos = new THREE.Vector3();
    this.camUp = new THREE.Vector3(0, 1, 0);
    this.camLook = new THREE.Vector3();
    this.camFwd = new THREE.Vector3(0, 0, -1);
    this.shake = 0;
    this.started = false;
    // Which of the views the camera is in, so that follow() can tell a change of
    // view from a frame of the same one and cut rather than sweep.
    this.mode = 'chase';

    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
  }

  resize() {
    const c = this.renderer.domElement;
    const w = c.clientWidth || window.innerWidth;
    const h = c.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.shortScreen = h < 500;
    this.camera.updateProjectionMatrix();
  }

  setQuality(q) {
    if (!QUALITY[q]) return;
    this.quality = q;
    this.renderer.setPixelRatio(QUALITY[q].ratio());
    this.resize();
  }

  /** Whether this track's movers have a voice. See `_ghostsNear`. */
  setMoverVoice(on) { this.moverVoice = !!on; }

  setTrack(built) {
    if (this.trackGroup) {
      this.scene.remove(this.trackGroup);
      this.trackGroup.traverse(o => { if (o.geometry) o.geometry.dispose(); });
    }
    this.trackGroup = built.group;
    this.scene.add(built.group);

    const pal = built.palette;
    // Weather is per track and the switcher rebuilds the world without
    // navigating, so it has to be torn down here rather than at page load or a
    // switch off a wet track leaves it raining on a dry one.
    if (this.rain) { this.rain.dispose(); this.rain = null; }
    if (pal.rain) {
      const n = pal.rain.count != null ? pal.rain.count : 2600;
      this.rain = new Rain(this.scene, { ...pal.rain,
                                         count: Math.round(n * QUALITY[this.quality].rain) });
    }
    if (this.snowfall) { this.snowfall.dispose(); this.snowfall = null; }
    if (pal.snowfall) {
      const n = pal.snowfall.count != null ? pal.snowfall.count : 1200;
      this.snowfall = new Snowfall(this.scene, { ...pal.snowfall,
                                                 count: Math.round(n * QUALITY[this.quality].rain) });
    }
    // Same teardown rule as the rain, and for a sharper reason: a `PointLight`
    // left behind by the previous track is a pool of candlelight hanging in the
    // open air of the next one, at a world coordinate that means nothing there.
    if (this.lamps) { this.lamps.dispose(); this.lamps = null; }
    if (pal.lamps) this.lamps = new Lamps(this.scene, pal.lamps, built.line, built.collider);
    if (this.leaves) { this.leaves.dispose(); this.leaves = null; }
    if (pal.leaves) this.leaves = new Leaves(this.scene, pal.leaves, built.line,
                                             this.renderer.domElement);
    if (this.puddles) { this.puddles.dispose(); this.puddles = null; }
    if (pal.mud && built.puddles && built.puddles.length) {
      const base = pal.mud.puddle != null ? pal.mud.puddle : pal.road;
      this.puddles = new Puddles(this.scene, built.puddles,
                                 new THREE.Color(base).lerp(new THREE.Color(0xd9cdb8), 0.45),
                                 this.renderer.domElement);
    }
    const spec = (pal.sky && pal.sky.stops) ? pal.sky : null;
    // Fog is the haze the world dissolves into, so it has to be the colour of
    // the sky at the horizon or the join shows.
    this.scene.fog = new THREE.Fog(spec ? spec.fog : pal.fog,
                                   spec && spec.fogNear != null ? spec.fogNear : 190,
                                   spec && spec.fogFar != null ? spec.fogFar : 900);
    this.scene.background = new THREE.Color(spec ? spec.fog : pal.sky);
    if (this.sky) {
      this.scene.remove(this.sky);
      this.sky.traverse(o => { if (o.geometry) o.geometry.dispose(); });
    }
    this.sky = makeSky(pal);
    this.scene.add(this.sky);

    // Key light comes from the sun's own azimuth so the warm side of every
    // surface agrees with the warm side of the sky. Its *elevation* is the one
    // honest lie in here: a sun actually on the horizon lights nothing, so the
    // light is lifted well above where the disc is drawn.
    const L = spec && spec.light;
    this.sun.color.set(L ? L.color : 0xffffff);
    this.sun.intensity = L && L.intensity != null ? L.intensity : 1.65;
    this.lightDir.set(...(L ? L.dir : [0.45, 1, 0.32])).normalize().multiplyScalar(140);
    const H = spec && spec.hemi;
    this.hemi.color.set(H ? H.sky : 0xffffff);
    this.hemi.groundColor.set(H ? H.ground : 0x5a6172);
    this.hemi.intensity = H && H.intensity != null ? H.intensity : 0.72;
    // **After the lights, not with the rain and the lamps**, because a `Storm`
    // records what it is going to flash *from* - and two lines up those were
    // still the previous track's.
    if (this.storm) { this.storm.dispose(); this.storm = null; }
    if (pal.storm) {
      this.storm = new Storm(this.scene, pal.storm, built.line,
                             { sun: this.sun, hemi: this.hemi }, built.movers);
      this.storm.onboom = this.onThunder || null;
    }
    // **What the ghosts are heard by**, and it is the movers themselves rather
    // than a list of places: a mover walks, so a fixed trigger point would fire
    // where one used to be. Armed per mover, disarmed until you have left it
    // again, so one pass of one ghost is one sound whatever the camera does in
    // between.
    this.movers = built.movers || null;
    this.moverArmed = [];
    this.moverQuiet = 0;
    if (this.lamps) this.lamps.onlight = this.onCandle || null;
    if (this.water) { this.water.dispose(); this.water = null; }
    if (this.fireworks) { this.fireworks.dispose(); this.fireworks = null; }
    if (pal.fireworks) {
      const sea = pal.water && pal.water.y != null ? pal.water.y : 0;
      this.fireworks = new Fireworks(this.scene, pal.fireworks, built.line, sea + 2,
                                     QUALITY[this.quality].rain);
      this.fireworks.onburst = (d, long) => this.onFirework && this.onFirework(d, long);
    }
    if (pal.water) this.water = new Water(this.scene, pal.water, built.line, pal,
                                          QUALITY[this.quality].water, this.fireworks);
    const S = this.subU, w = this.water;
    S.uSubOn.value = w && w.submerged ? 1 : 0;
    if (S.uSubOn.value) {
      S.uSubY.value = w.y;
      // Builtin materials mix fog after the sRGB conversion, so they get the
      // colour as it reads on screen; the water shader mixes before it.
      S.uSubFog.value.copy(w.murk).convertLinearToSRGB();
      this._submergeAll();
    }
    this.started = false;
    this.precompile();
  }

  /**
   * Build every shader this world needs *now*, instead of during the first laps.
   *
   * WebGL compiles a program the first time a material is actually drawn, and
   * three.js does nothing to bring that forward - so a track whose scenery comes
   * over the horizon in pieces compiles in pieces, each one a stall on the frame
   * that first shows it. The result is a game that judders for the first several
   * seconds and is then perfect, which is the exact shape of the problem and the
   * reason it is so easy to miss: **Chrome caches compiled programs on disk, per
   * origin**, so the second load is smooth and every load after it is smooth.
   * Developing on one origin for months means never seeing the cold start that
   * every new player gets, and a game portal is by definition a cold origin with
   * a reviewer watching.
   *
   * `compile` walks the scene and prepares everything in it against the lights
   * that are in it, which is why this is called at the foot of `setTrack` rather
   * than in the constructor: it has to run once the world and its sun are in.
   * It is deliberately the blocking one and not `compileAsync` - this is load
   * time, where a few hundred milliseconds are invisible next to the download,
   * and the async version would hand the cost straight back to the first laps
   * for anything that had not finished.
   *
   * Cars, ghosts and rivals arrive later and are not covered here. That is a
   * handful of programs against the track's many, and they are added at moments
   * that are already not a hot lap.
   */
  precompile() {
    // Never fatal. A driver that cannot precompile still renders; it just
    // renders the way it did before this existed.
    try { this.renderer.compile(this.scene, this.camera); } catch (e) {}
  }

  /**
   * Draw everything there is once, on screen or not.
   *
   * `compile` builds the shaders and nothing else: a mesh's triangles and its picture
   * go to the GPU the first time it is *on camera*. On a big track that made the first look
   * behind you a hitch. Called behind the loading screen.
   */
  warm() {
    const culled = [];
    this.scene.traverse((o) => { if (o.frustumCulled) { culled.push(o); o.frustumCulled = false; } });
    try { this.renderer.render(this.scene, this.camera); } catch (e) {}
    for (const o of culled) o.frustumCulled = true;
  }

  /**
   * Chase camera. `car` is the local Car; dt is real seconds.
   *
   * `opts.first` and `opts.rear` are the two views you can hold a key for, and
   * they are two questions rather than a list of three cameras: `first` is where
   * you are sitting and `rear` is which way you are looking. Holding both is
   * therefore a glance over your shoulder from the driver's seat, which is the
   * only thing both keys at once could sensibly mean.
   */
  follow(car, dt, opts = {}) {
    this.target = car;
    const speed = car.speed;
    const first = !!opts.first;
    const dir = opts.rear ? -1 : 1;
    const back = 8.2 + Math.min(3.4, speed * 0.075);
    const up = 3.2 + Math.min(1.1, speed * 0.02);

    // Smooth the frame we orbit in, not the final position: that is what keeps a
    // loop from throwing the camera around while still following the car over it.
    // It is the *car's* frame, which is why it is the same frame in all four
    // views and why a view can be taken up mid-loop without the horizon moving.
    //
    // **Except while the car is being thrown about by something that is not
    // driving.** A car flipped by a shell rotates through 130 degrees in a
    // third of a second, and following that frame puts the lens through the
    // road and then at the sky - so for the length of a hit the frame is held
    // where it was and the car tumbles *inside* the shot. You watch it happen
    // instead of going with it. The caller says when (`opts.hold`); a cached
    // copy of this file has never heard of it and simply follows, which is the
    // behaviour this replaces rather than a broken page.
    const kf = opts.hold ? 0 : 1 - Math.exp(-(car.grounded ? 9 : 4.5) * dt);
    const ku = opts.hold ? 0 : 1 - Math.exp(-(car.grounded ? 7 : 3.0) * dt);
    this.camFwd.lerp(car.fwd, kf).normalize();
    this.camUp.lerp(car.up, ku).normalize();

    // Looking behind you moves the chase camera to the far side of the car
    // rather than turning it where it stands: reversed in place it would be
    // pointing away from the one thing that has to stay in the frame, which is
    // your own car - it is what everything back there is closing on. The seat
    // does not move when you look back out of it, so the driver's does not.
    const want = new THREE.Vector3().copy(car.pos);
    if (first) {
      // Each body has its own seat (`eye` on its entry in CAR_BODIES), just
      // behind its own windscreen at head height. Further back than that and
      // the bottom of the screen looks through the (invisible from inside)
      // cabin floor at the road, a strip of road under the bonnet.
      const [eu, ef] = opts.eye || [EYE_UP, EYE_FWD];
      want.addScaledVector(this.camFwd, ef).addScaledVector(this.camUp, eu);
    } else {
      want.addScaledVector(this.camFwd, -back * dir).addScaledVector(this.camUp, up);
    }

    const look = new THREE.Vector3().copy(first ? want : car.pos)
      .addScaledVector(this.camFwd, (7 + speed * 0.16) * dir)
      .addScaledVector(this.camUp, first ? 0 : 1.1);

    // Two reasons to put the camera where it goes instead of easing it there.
    // Changing view is a cut: the views are metres apart, and easing between
    // them drags the camera through the car and out through the road for a
    // glance that is over before it arrives. And the driver's seat is a fixed
    // point in the car, so it cannot trail the car - the smoothing below sits a
    // couple of metres behind its target at speed, which from in here would be
    // a couple of metres behind the driver.
    const view = (first ? 'first' : 'chase') + (dir < 0 ? '-rear' : '');
    const cut = !this.started || view !== this.mode;
    this.mode = view;
    this.started = true;
    if (cut || first) {
      this.camPos.copy(want);
      this.camLook.copy(look);
    } else {
      // Track the target position hard enough to feel connected, softly enough to
      // absorb kerbs. Faster = tighter, so high speed does not feel laggy.
      this.camPos.lerp(want, 1 - Math.exp(-(11 + speed * 0.16) * dt));
      this.camLook.lerp(look, 1 - Math.exp(-12 * dt));
    }

    this.camera.position.copy(this.camPos);
    if (this.shake > 0) {
      this.shake = Math.max(0, this.shake - dt * 2.4);
      const a = this.shake * 0.22;
      this.camera.position.x += (Math.random() - 0.5) * a;
      this.camera.position.y += (Math.random() - 0.5) * a;
      this.camera.position.z += (Math.random() - 0.5) * a;
    }
    this.camera.up.copy(this.camUp);
    this.camera.lookAt(this.camLook);

    // A little FOV with speed - cheap, and it does a lot. A boost adds a punch
    // of its own on top, which is most of what makes it feel like more speed
    // rather than a different number. A pad and a tow are worth the same kick
    // and never add up: two at once is one boost, not a fisheye.
    let fov = this.baseFov + Math.min(13, speed * 0.16)
            + (car.slipBoost > 0 || car.padBoost > 0 || car.itemBoost > 0 ? 7 : 0);
    // `fov` is vertical, so a phone held upright sees a slot of road and none
    // of the next corner. Opened up as the frame narrows, up to a point: all
    // the way back to a landscape width would be a fisheye.
    if (this.camera.aspect < 1) {
      const k = Math.min(1.45, 1 / this.camera.aspect);
      fov = Math.atan(Math.tan(fov * Math.PI / 360) * k) * 360 / Math.PI;
    }
    // A phone on its side is the other way round: 66 up and down is 109 across at 19.5:9,
    // and the road goes fisheye. Hold what 16:9 sees across. A short canvas only, so an
    // ultrawide monitor keeps the view it paid for.
    else if (this.shortScreen && this.camera.aspect > 16 / 9) {
      const k = 16 / 9 / Math.min(2.4, this.camera.aspect);
      fov = 2 * Math.atan(Math.tan(fov * Math.PI / 360) * k) * 180 / Math.PI;
    }
    if (Math.abs(this.camera.fov - fov) > 0.05) {
      this.camera.fov += (fov - this.camera.fov) * (1 - Math.exp(-6 * dt));
      this.camera.updateProjectionMatrix();
    }

    if (this.sky) this.sky.position.copy(this.camera.position);
    // Keep the sun near the action so the whole track is lit the same way.
    this.sun.position.copy(car.pos).add(this.lightDir);
    this.sun.target.position.copy(car.pos);
    this.sun.target.updateMatrixWorld();
  }

  kick(amount) { if (!this.noShake) this.shake = Math.min(2.2, this.shake + amount); }

  /**
   * The air round a car while its tow fills and while it pays out.
   *
   * Yours by default; a rival passes the effect it owns, since the streaks have
   * to fly their own run out and cannot be shared between cars.
   */
  draft(car, dt, fx) { (fx || this.draftFx).update(car, dt, this.camera); }

  /** A tow effect for somebody else's car, to be disposed of with it. */
  makeDraft() { return new Draft(this.scene, RIVAL_STREAKS); }

  /** Clear every leaf off the lens: a restart starts with a clean screen. */
  wipeLens() {
    if (this.leaves) this.leaves.wipe();
  }

  /** A rival driving through the leaves bursts the pile for everybody, and in a room they clear fast. */
  leafRival(car) {
    if (this.puddles) this.puddles.hit(car);
    if (!this.leaves) return;
    this.leaves.mp = true;
    this.leaves.hit(car, this.camera, false);
  }

  smoke(pos, vel, kind) {
    if (kind === 'spark') {
      for (let i = 0; i < 5; i++) {
        this.particles.spawn(pos, new THREE.Vector3(
          (Math.random() - 0.5) * 9, Math.random() * 5 + 1, (Math.random() - 0.5) * 9),
          0xffd27a, 0.3, 0.28, 1.2);
      }
    } else if (kind === 'dust') {
      this.particles.spawn(pos, vel, 0xd8cdb8, 0.9, 0.5);
    } else if (kind === 'soot') {
      // A hit car smoking. Dark, so it has to be blended normally - see
      // `Particles.spawn`. A cached copy of this file falls through to the
      // pale smoke below, which is a duller effect rather than a broken page.
      this.particles.spawn(pos, vel, 0x15161a, 0.7, 0.55, 1.4,
                           THREE.NormalBlending);
    } else {
      this.particles.spawn(pos, vel, 0xdfe6ef, 0.75, 0.42);
    }
  }

  /**
   * The ghosts you drive past, heard rather than seen.
   *
   * **The radius is measured from the camera, and the camera is not the car.**
   * The chase lens trails by about 11.6 units, so when the car is level with a
   * ghost the camera is already twelve away - at the 13 this first used, a
   * clean pass down the middle of the road often never crossed the threshold
   * and the ghost said nothing. 20 is that trail plus the width of the road,
   * so passing one speaks and the one two bays over does not. It still changes
   * lap to lap, because the herd is posed off the physics step and you arrive
   * at a different point in their walk every time.
   *
   * Two guards, and they are different questions. `armed` is per mover, so one
   * ghost cannot chatter while you sit beside it; `moverQuiet` is global, so
   * driving through a group of four is one voice rather than a chord. Nothing
   * in here touches the mover - it is not moved, not posed and not collided
   * with, and `verify.py` re-drives the lap with no renderer at all.
   */
  _ghostsNear(dt) {
    const list = this.movers && this.movers.list;
    if (!list || !list.length || !this.onGhostNear) return;
    // **Only where the movers are ghosts.** A mover is a thing that walks
    // across the road, and two tracks have some: a chapel full of Boos and a
    // herd of hadrosaurs. The laugh belongs to one of them, and Dino Park's
    // dinosaurs were doing it because this asked how *close* something was and
    // never what it is. The track says so (`pal.moverVoice`); anything that
    // does not say so crosses the road in silence.
    if (!this.moverVoice) return;
    this.moverQuiet -= dt;
    const c = this.camera.position;
    for (let i = 0; i < list.length; i++) {
      // **Only one ghost in four has a voice.** Every one of them laughing is a
      // funhouse; a track with thirty-two movers on it wants the sound to be
      // the exception that makes you look. Chosen by index rather than at
      // random, so it is the same ghosts every lap - which is what lets you
      // learn where they are, and is the difference between a haunting and a
      // slot machine.
      if (i % 4) continue;
      const o = list[i].obj;
      if (!o) continue;
      const d = Math.hypot(o.position.x - c.x, o.position.y - c.y, o.position.z - c.z);
      if (this.moverArmed[i] === false) {
        if (d > 34) this.moverArmed[i] = true;
        continue;
      }
      if (d < 20) {
        this.moverArmed[i] = false;
        if (this.moverQuiet <= 0) { this.moverQuiet = 2.5; this.onGhostNear(); }
      }
    }
  }

  render(dt) {
    this._ghostsNear(dt);
    this.particles.update(dt, this.camera);
    if (this.rain) this.rain.update(dt, this.camera);
    if (this.snowfall) this.snowfall.update(dt, this.camera);
    if (this.leaves) this.leaves.update(dt, this.camera, this.target);
    if (this.puddles) this.puddles.update(dt, this.target, this.camera);
    if (this.lamps) this.lamps.update(this.camera, dt);
    if (this.storm) this.storm.update(dt, this.camera);
    if (this.fireworks) {
      this.fireworks.update(dt, this.camera, this.renderer.domElement.height * 0.77);
    }
    if (this.water) this.water.update(dt, this.camera);
    if (this.subU.uSubOn.value) {
      const S = this.subU, w = this.water;
      S.uSubT.value = w.uniforms.uTime.value;
      // The deeper the camera, the darker the water it sees everything through.
      const dim = 1 - 0.55 * Math.min(1, Math.max(0, (w.y - this.camera.position.y) / 35));
      w.uniforms.uMurk.value.copy(w.murk).multiplyScalar(dim);
      S.uSubFog.value.copy(w.uniforms.uMurk.value).convertLinearToSRGB();
      // Cars and ghosts arrive after `setTrack`; catch them twice a second.
      if (++this.subTick % 30 === 0) this._submergeAll();
      this._splash(w.y);
      this.underwater = this.camera.position.y < w.y || !!this.carBelow;
    } else this.underwater = false;
    this.renderer.render(this.scene, this.camera);
  }

  // The followed car breaking the surface, either way: a crown of spray and a
  // sound (`onSplash`). A respawn teleports, so a jump of more than a few units
  // in a frame is not a crossing.
  _splash(y) {
    const car = this.target;
    if (!car || !car.pos) return;
    const below = car.pos.y < y, was = this.carBelow, lastY = this.carLastY;
    this.carBelow = below;
    this.carLastY = car.pos.y;
    if (was == null || was === below || Math.abs(car.pos.y - lastY) > 6) return;
    const k = Math.min(1, (car.speed || 0) / 40);
    const p = new THREE.Vector3(car.pos.x, y + 0.2, car.pos.z);
    for (let i = 0; i < 28; i++) {
      const a = Math.random() * Math.PI * 2, r = 2 + Math.random() * 6 * k;
      this.particles.spawn(p, new THREE.Vector3(Math.cos(a) * r, 4 + Math.random() * 9 * (0.4 + k),
                                                Math.sin(a) * r),
                           i % 3 ? 0xe8f6ff : 0x9fd8ee, 0.5 + Math.random() * 0.7,
                           0.5 + Math.random() * 0.5, 1.6);
    }
    this.kick(0.25 + 0.5 * k);
    if (this.onSplash) this.onSplash(k, below);
  }

  _submergeAll() {
    this.scene.traverse(o => {
      if (o.isMesh) for (const m of [].concat(o.material)) submerge(m, this.subU);
    });
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    this.renderer.dispose();
  }
}

// ---------------------------------------------------------------------------
// Sky
// ---------------------------------------------------------------------------
//
// A sky here is three things, all of them vertex colours and flat quads - no
// shader, no texture, nothing loaded:
//
//   1. a dome whose colour is a list of stops down the vertical, plus a warm
//      glow smeared around the sun's *azimuth* rather than evenly round the
//      horizon. That last part is what makes a sunrise read as a sunrise: the
//      sky is only on fire in the direction the sun is coming from.
//   2. a sun, drawn as one sprite with a hot core and a soft halo.
//
// There is deliberately no cloud up here. Boxes seen from below at a shallow
// angle read as pale rectangles however they are shaded; cloud only works when
// you look *down* on it, which is what `cloudDeck` in trackmesh.js is for.
//
// Palettes without a `sky` spec fall back to the plain two-colour dome.

const R_SKY = 1800;

/** Direction the sun sits in, from an azimuth and an elevation in radians. */
function sunDir(az, el) {
  return new THREE.Vector3(Math.cos(el) * Math.sin(az), Math.sin(el),
                           Math.cos(el) * Math.cos(az));
}

/** Colour at height `u` (0 straight down, 0.5 horizon, 1 straight up). */
function sampleStops(stops, u) {
  if (u <= stops[0][0]) return new THREE.Color(stops[0][1]);
  const last = stops[stops.length - 1];
  if (u >= last[0]) return new THREE.Color(last[1]);
  for (let i = 1; i < stops.length; i++) {
    if (u <= stops[i][0]) {
      const a = stops[i - 1], b = stops[i];
      const f = (u - a[0]) / Math.max(1e-6, b[0] - a[0]);
      return new THREE.Color(a[1]).lerp(new THREE.Color(b[1]), f);
    }
  }
  return new THREE.Color(last[1]);
}

function skyDome(spec) {
  // Enough segments that the gradient and the glow are smooth; at ~1200 verts
  // this is still nothing.
  // Cloud wants resolution to break up in; a clear sky is a smooth gradient and
  // 48x26 is plenty for that.
  const geo = spec.clouds ? new THREE.SphereGeometry(R_SKY, 150, 84)
                          : new THREE.SphereGeometry(R_SKY, 48, 26);
  const pos = geo.attributes.position;
  const colors = [];
  const glow = spec.glow != null ? new THREE.Color(spec.glow) : null;
  const strength = spec.glowStrength != null ? spec.glowStrength : 0.8;
  const dir = spec.sun ? sunDir(spec.sun.az, spec.sun.el) : null;
  const sunXZ = dir ? new THREE.Vector3(dir.x, 0, dir.z).normalize() : null;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i));
    const u = Math.max(0, Math.min(1, v.y / R_SKY * 0.5 + 0.5));
    const c = sampleStops(spec.stops, u);
    if (glow && dir) {
      let g;
      if (spec.glowMode === 'radial') {
        // A tight halo around wherever the sun actually is. This is the one you
        // want for a sun up in the sky - the horizon smear below is only right
        // when the disc is sitting on the horizon.
        const len = v.length() || 1;
        const d = (v.x * dir.x + v.y * dir.y + v.z * dir.z) / len;
        g = Math.pow(Math.max(0, d), spec.glowFocus != null ? spec.glowFocus : 8);
      } else {
        // How much this direction faces the sun's bearing, sharpened so the glow
        // is a wedge rather than a wash, and faded out away from the horizon.
        const h = Math.hypot(v.x, v.z) || 1;
        const facing = Math.max(0, (v.x / h) * sunXZ.x + (v.z / h) * sunXZ.z);
        const band = Math.exp(-Math.pow((u - 0.5) * 5.2, 2));
        g = Math.pow(facing, 3.2) * band;
      }
      c.lerp(glow, g * strength);
    }
    // Cloud, as shading on the dome rather than as geometry in it.
    //
    // The pool's cloud decks are boxes, and they work because you look *down*
    // onto them from a floating track. Overhead the same boxes read as pale
    // rectangles however they are shaded, which is why there has never been any
    // in the dome. Overcast does not need geometry anyway: a broken sky is
    // mostly a brightness pattern, so this is smooth 3D noise driving a lerp
    // between a lit and a shadowed grey, densest overhead and thinning out into
    // the haze at the horizon where you would be seeing it edge-on.
    if (spec.clouds) {
      const cl = spec.clouds;
      const sc = (cl.scale != null ? cl.scale : 2.4) / R_SKY;
      const nx = v.x * sc, ny = v.y * sc, nz = v.z * sc;
      let s = 0, amp = 1, f = 1;
      for (let o = 0; o < 4; o++) {
        s += amp * Math.sin(nx * f + 1.3) * Math.sin(nz * f * 0.92 + 2.1)
                 * Math.sin(ny * f * 1.37 + 0.7);
        amp *= 0.52; f *= 2.07;
      }
      let t = Math.max(0, Math.min(1, s * (cl.amount != null ? cl.amount : 1.1) + 0.5));
      t = t * t * (3 - 2 * t);
      // Fade the pattern out toward the horizon, or the mottling marches down
      // into the fog band and reads as dirt on the lens. The ramp is gentle on
      // purpose: a chase camera spends almost all its time looking at the band
      // just above the horizon, so cloud that only exists overhead is cloud
      // nobody ever sees.
      // `fade` is how fast it comes in above the horizon: 1.7 is full cloud
      // only straight up, and at chase-camera heights a quarter of it. Baku
      // wants fair-weather cumulus you can see from the road, so it sets ~6.
      t *= Math.max(0, Math.min(1, (u - 0.5) * (cl.fade != null ? cl.fade : 1.7)));
      if (cl.dark != null) c.lerp(new THREE.Color(cl.dark), t);
      if (cl.light != null) c.lerp(new THREE.Color(cl.light), (1 - t) * (cl.lit || 0));
    }
    colors.push(c.r, c.g, c.b);
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
    vertexColors: true, side: THREE.BackSide, depthWrite: false, fog: false }));
  mesh.renderOrder = -1;
  return mesh;
}

/** One sprite: a hot core fading into a wide halo. */
function sunSprite(sun) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const col = new THREE.Color(sun.color);
  const rgb = (a) => `rgba(${Math.round(col.r * 255)},${Math.round(col.g * 255)},` +
                     `${Math.round(col.b * 255)},${a})`;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0.00, 'rgba(255,255,255,1)');
  grad.addColorStop(0.13, rgb(1));
  grad.addColorStop(0.20, rgb(0.72));
  grad.addColorStop(0.38, rgb(0.26));
  grad.addColorStop(0.66, rgb(0.07));
  grad.addColorStop(1.00, rgb(0));
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({
    map: new THREE.CanvasTexture(c), transparent: true, fog: false,
    depthWrite: false, blending: THREE.AdditiveBlending }));
  spr.scale.setScalar(sun.size || 420);
  spr.position.copy(sunDir(sun.az, sun.el)).multiplyScalar(R_SKY * 0.93);
  return spr;
}

/**
 * Stars, as one Points cloud just inside the dome.
 *
 * sizeAttenuation is off so a star is a fixed number of pixels however far away
 * it is - which is both what a star does and the only way it stays visible at
 * this distance. Biased to the upper hemisphere, because the lower half of the
 * dome is under the horizon on a track that has one, and looks wrong on one
 * that does not. `full` is for the tracks that have no horizon - a void floor
 * puts the whole dome in frame, and stopping the field just under the skyline
 * left a bare band beneath the ribbon. `count` stays a count of the ordinary
 * upper-dome field, so a full sphere gets proportionally more stars rather than
 * the same ones spread half as thin.
 */
function starfield(cfg) {
  const rnd = mulberry(cfg.seed != null ? cfg.seed : 5);
  const yLo = cfg.full ? -1 : -0.12, span = 1 - yLo;
  const n = Math.round((cfg.count != null ? cfg.count : 800) * span / 1.12);
  const pos = [], col = [];
  const warm = new THREE.Color(0xffe6c4), cold = new THREE.Color(0xcfe0ff);
  const white = new THREE.Color(0xffffff);
  for (let i = 0; i < n; i++) {
    const y = yLo + rnd() * span;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = rnd() * Math.PI * 2;
    const d = R_SKY * 0.97;
    pos.push(Math.cos(a) * r * d, y * d, Math.sin(a) * r * d);
    // a handful of coloured ones, the rest white at varying brightness
    const t = rnd();
    const c = (t < 0.08 ? warm : t < 0.18 ? cold : white).clone()
      .multiplyScalar(0.45 + rnd() * 0.55);
    col.push(c.r, c.g, c.b);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const m = new THREE.Points(geo, new THREE.PointsMaterial({
    size: cfg.size != null ? cfg.size : 2.2, sizeAttenuation: false,
    vertexColors: true, transparent: true, depthWrite: false, fog: false }));
  m.renderOrder = -1;
  return m;
}

function makeSky(pal) {
  const group = new THREE.Group();
  const spec = pal.sky && pal.sky.stops ? pal.sky : null;
  if (!spec) {
    // legacy two-colour dome, for palettes that have not been art-directed yet
    group.add(skyDome({ stops: [[0, pal.fog], [0.5, pal.fog], [1, pal.sky]] }));
    return group;
  }
  group.add(skyDome(spec));
  // A void track shows the underside of the dome, so its stars wrap all the way
  // round; anything with a ground plane hides that half anyway.
  const void_ = pal.below && pal.below.kind === 'void';
  if (spec.stars) group.add(starfield(
    void_ && spec.stars.full == null ? Object.assign({}, spec.stars, { full: true }) : spec.stars));
  if (spec.sun) group.add(sunSprite(spec.sun));
  return group;
}
