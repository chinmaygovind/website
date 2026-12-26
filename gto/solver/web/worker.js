// One worker holding one copy of the solver. The page talks to one of them, the
// lead, which holds the first street and some of the boards; the others hold the
// rest of the boards and only ever hear from the lead, over a MessagePort.
"use strict";
importScripts("engine.js");
let X, info, peers = [], owner = [], solving = null, dead = false, spent = 0, last = null, wantStop = false;
const CFR = 0, BEST = 1, AVG = 2;

function start(force) {
  const raw = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  let b = raw(self.ENGINE_relaxed), kind = "relaxed";
  if (force === "plain" || !WebAssembly.validate(b)) { b = raw(self.ENGINE_plain); kind = "plain"; }
  if (!WebAssembly.validate(b)) throw Error("This browser is too old to run the solver: it needs WebAssembly with SIMD (Chrome 91, Firefox 100, Safari 16.4 or later).");
  self.ENGINE_relaxed = self.ENGINE_plain = null;
  X = new WebAssembly.Instance(new WebAssembly.Module(b), { env: { emscripten_notify_memory_growth() {} } }).exports;
  X._initialize(); return kind;
}
// No view of the memory outlives the call that made it: any call can grow the memory, which detaches them all.
const text = () => new TextDecoder().decode(new Uint8Array(X.memory.buffer, X.out() >>> 0, X.outBytes() >>> 0));
const floats = () => new Float32Array(X.memory.buffer, X.out() >>> 0, (X.outBytes() >>> 0) / 4).slice();
const ints = () => new Int32Array(X.memory.buffer, X.out() >>> 0, (X.outBytes() >>> 0) / 4).slice();
function ok(r) { if (r) throw Error(text() || "the solver failed"); }
function put(a) {  // a typed array or a string, into the input buffer
  const b = typeof a === "string" ? new TextEncoder().encode(a) : new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const p = X.in(b.length) >>> 0; if (!p) throw Error("out of memory"); new Uint8Array(X.memory.buffer, p, b.length).set(b); return b.length;
}
const open = t => { ok(X.open(put(t))); return JSON.parse(text()); };
const hold = (first, list) => { put(Int32Array.from(list)); ok(X.hold(first, list.length)); };

// ---- the lead
// A pass: rows out to everyone, everyone's boards, sums back.
const read = {};  // which iteration each kind of pass last saw: the first street is looked at in what those left
let round = 0; const waiting = new Map();
const ask = (i, m, move) => new Promise((yes, no) => { m.id = ++round; waiting.set(m.id, [yes, no]); peers[i].postMessage(m, move || []); });
async function pass(m, p, iter) {
  ok(X.down(m, p)); const rows = floats(), all = peers.map((_, i) => { const r = rows.slice(); return ask(i, { t: "unit", m, p, iter, rows: r }, [r.buffer]); });
  put(rows); ok(X.unit(m, p)); const sum = floats();
  for (const r of all) { const a = (await r).sum; for (let i = 0; i < sum.length; i++) sum[i] += a[i]; }
  put(sum); ok(X.up(m, p)); read[m + "" + p] = X.iteration(); return X.result();
}
async function iterate(n) {
  if (!peers.length) return ok(X.iterate(n));
  while (n--) { const t = X.iteration(); ok(X.at(t)); await pass(CFR, 0, t); await pass(CFR, 1, t); }
}
async function exploit() {
  if (!peers.length) { ok(X.exploit()); return X.result(); }
  let g = await pass(BEST, 0) + await pass(BEST, 1); if (!info.plain) g -= await pass(AVG, 0) + await pass(AVG, 1);
  return g / 2 / info.pot * 100;
}
async function look(node, c1, c2, street) {
  if (!peers.length || !info.depth) { ok(X.look(node, c1, c2, 0)); return floats(); }
  if (street === 0) { for (const m of [AVG, BEST]) for (const p of [0, 1]) if (read[m + "" + p] !== X.iteration()) await pass(m, p); ok(X.look(node, c1, c2, 0)); return floats(); }
  const kid = X.boardOf(c1), who = owner[kid]; if (kid < 0) throw Error("that card is already on the board");
  if (!who) { ok(X.look(node, c1, c2, 0)); return floats(); }
  ok(X.down(AVG, 0)); const a = floats(); ok(X.down(AVG, 1)); const b = floats(), rows = new Float32Array(a.length + b.length); rows.set(a); rows.set(b, a.length);
  return (await ask(who - 1, { t: "look", node, c1, c2, rows }, [rows.buffer])).data;
}

const breathe = (() => { const c = new MessageChannel(); let f; c.port1.onmessage = () => f(); return () => new Promise(r => { f = r; c.port2.postMessage(0); }); })();
let turn = Promise.resolve();  // the solve loop and the looks take turns: both use the scratch memory
const exclusive = f => { const r = turn.then(f); turn = r.catch(() => {}); return r; };

async function solve({ target, seconds, iters }) {
  if (X.iteration() >= iters) iters = X.iteration() + 1;
  wantStop = false; let batch = 1, prev = last, next = 0, t0 = performance.now(), told = 0; const base = spent, clock = () => base + (performance.now() - t0) / 1000;
  const n0 = X.iteration(); next = Math.min(iters, n0 < 4 ? 4 : n0 + 1);
  for (;;) {
    await breathe(); if (wantStop) break;
    const a = performance.now(); await exclusive(() => iterate(Math.min(batch, next - X.iteration()))); const ms = performance.now() - a;
    batch = Math.max(1, Math.min(4096, Math.ceil(batch * Math.min(4, 25 / Math.max(ms, .1)))));
    const it = X.iteration(), end = clock() > seconds || it >= iters;
    if (it < next && !end) { if (performance.now() - told > 200) { told = performance.now(); postMessage({ t: "tick", iter: it, secs: clock() }); } continue; }
    const pct = await exclusive(exploit); spent = clock(); last = { iter: it, pct, secs: spent }; told = performance.now(); postMessage({ t: "point", ...last });
    if (pct <= target || end) { postMessage({ t: "done", ...last, why: pct <= target ? "target" : "limit" }); return; }
    // The error falls like a power of the iteration count: aim the next check at the target, but keep the number on screen moving.
    if (!(target > 0)) { next = Math.min(iters, Math.ceil(it * 1.35)); continue; }
    const pw = prev && prev.iter < it && prev.pct > pct ? Math.min(3, Math.max(.7, Math.log(prev.pct / pct) / Math.log(it / prev.iter))) : 1.3; prev = last;
    next = Math.min(iters, Math.max(it + 1, Math.ceil(Math.min(it * Math.pow(pct / (target * .985), 1 / pw) + 1, it * 1.35))));
  }
  spent = clock(); postMessage({ t: "done", ...(last || { iter: X.iteration(), pct: null }), secs: spent, why: "stopped" });
}

const fail = e => { if (e instanceof WebAssembly.RuntimeError || e instanceof RangeError) dead = true; return dead ? "The solver stopped unexpectedly (" + e.message + "). Press Solve to start again." : /memory/.test(e.message) ? "The browser would not give the solver enough memory. Try a smaller spot, or close other tabs." : e.message; };
async function lead(d) {
  try {
    if (d.t === "open") {
      const kind = start(d.force); info = Object.assign(open(d.text), d.known, { kind }); ok(X.tree()); const tree = ints(); ok(X.hands(0)); const h0 = floats(); ok(X.hands(1)); const h1 = floats();
      postMessage({ t: "open", info, tree, hands: [h0, h1] });
    } else if (d.t === "resize") { let bytes = null; try { ok(X.resize(put(d.text))); bytes = JSON.parse(text()).bytes; } catch {} postMessage({ t: "reply", id: d.id, bytes }); }
    else if (d.t === "hold") {  // d.ports: one per helper. Boards go to whoever has least so far.
      const n = (d.ports || []).length + 1, load = Array(n).fill(0), mine = Array.from({ length: n }, () => []); load[0] = info.top; owner = [];
      info.units.map((b, i) => [b, i]).sort((a, b) => b[0] - a[0]).forEach(([b, i]) => { const w = load.indexOf(Math.min(...load)); load[w] += b; mine[w].push(i); owner[i] = w; });
      peers = d.ports || []; peers.forEach(p => p.onmessage = ({ data: r }) => { const [yes, no] = waiting.get(r.id); waiting.delete(r.id); r.error ? no(Error(r.error)) : yes(r); });
      const others = peers.map((_, i) => ask(i, { t: "open", text: d.text, boards: mine[i + 1], force: d.force })); hold(1, mine[0]); await Promise.all(others); postMessage({ t: "held", workers: n });
    } else if (d.t === "solve") { if (!solving) solving = solve(d).finally(() => solving = null); await solving; }
    else if (d.t === "stop") wantStop = true;
    else if (d.t === "look") { const data = await exclusive(() => look(d.node, d.c1, d.c2, d.street)); postMessage({ t: "reply", id: d.id, data, iter: X.iteration() }, [data.buffer]); }
  } catch (e) { const error = fail(e); postMessage(d.id ? { t: "reply", id: d.id, error, dead } : { t: "fail", error, dead }); }
}
// ---- a helper
function help(port, d) {
  try {
    if (d.t === "open") { start(d.force); open(d.text); hold(0, d.boards); port.postMessage({ id: d.id }); }
    else if (d.t === "unit") { if (d.m === CFR) ok(X.at(d.iter)); put(d.rows); ok(X.unit(d.m, d.p)); const sum = floats(); port.postMessage({ id: d.id, sum }, [sum.buffer]); }
    else if (d.t === "look") { put(d.rows); ok(X.look(d.node, d.c1, d.c2, 1)); const data = floats(); port.postMessage({ id: d.id, data }, [data.buffer]); }
  } catch (e) { port.postMessage({ id: d.id, error: fail(e) }); }
}
onmessage = ({ data: d }) => { if (d.t === "help") d.port.onmessage = ({ data: m }) => help(d.port, m); else lead(d); };
