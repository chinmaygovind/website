// The page's side of the workers: one Solve is one spot in one fresh set of workers.
// Fresh, because a WebAssembly memory never shrinks: dropping the worker is what gives it back.
"use strict";
class Solve {
  constructor(text, on = {}) {
    this.text = text; this.on = on; this.next = 0; this.wait = new Map(); this.helpers = []; this.over = false;
    this.w = new Worker(Solve.base + "worker.js"); this.w.onmessage = e => this.hear(e.data);
    this.w.onerror = e => { e.preventDefault?.(); this.die(e.message || "The solver could not start in this browser."); };
    this.opened = new Promise((yes, no) => { this.yes = yes; this.no = no; }); this.opened.catch(() => {});
  }
  open(known, force) { this.known = known; this.force = force; this.w.postMessage({ t: "open", text: this.text, known, force }); return this.opened; }
  hear(d) {
    if (this.over) return;
    if (d.t === "reply") { const [yes, no] = this.wait.get(d.id) || []; this.wait.delete(d.id); if (d.error) no?.(Error(d.error)); else yes?.(d); if (d.dead) this.die(d.error); }
    else if (d.t === "open") { Object.assign(this, { info: d.info, tree: d.tree, hands: d.hands }); this.yes(this); }
    else if (d.t === "held") { this.workers = d.workers; this.gotIt?.(); }
    else if (d.t === "fail") this.die(d.error);
    else this.on[d.t]?.(d);
  }
  die(m) { if (this.over) return; this.no(Error(m)); this.sorry?.(Error(m)); for (const [, no] of this.wait.values()) no(Error(m)); this.wait.clear(); this.close(); this.on.fail?.(m); }
  // Take the memory, shared out over n workers.
  hold(n = 1) {
    const ports = []; if (!this.info.depth) n = 1; n = Math.max(1, Math.min(n, this.info.units.length || 1));
    for (let i = 1; i < n; i++) { const c = new MessageChannel(), w = new Worker(Solve.base + "worker.js"); w.onerror = e => this.die(e.message || "A worker failed to start."); w.postMessage({ t: "help", port: c.port1 }, [c.port1]); ports.push(c.port2); this.helpers.push(w); }
    return new Promise((yes, no) => { this.gotIt = () => yes(this); this.sorry = no; this.w.postMessage({ t: "hold", ports, text: this.text, force: this.force }, ports); });
  }
  solve({ target = .3, seconds = 1e9, iters = 1e9 } = {}) { this.w.postMessage({ t: "solve", target, seconds, iters }); }
  stop() { this.w.postMessage({ t: "stop" }); }
  ask(m) { return new Promise((yes, no) => { if (this.over) return no(Error("closed")); m.id = ++this.next; this.wait.set(m.id, [yes, no]); this.w.postMessage(m); }); }
  async size(text) { return (await this.ask({ t: "resize", text })).bytes; }
  // The inside of a decision: see look() in src/wasm.cc for the layout.
  async look(node, c1 = -1, c2 = -1) {
    const street = this.tree[node * 31 + 1], { data: f, iter } = await this.ask({ t: "look", node, c1, c2, street }); const [player, na, n0, n1] = f, n = [n0, n1]; let i = 8; const take = k => f.subarray(i, i += k);
    const r = { iter, player, na, avg: [f[4], f[5]], share: f[6], reach: [], ev: [] }; for (const p of [0, 1]) { r.reach[p] = take(n[p]); r.ev[p] = take(n[p]); }
    r.freq = take(na * n[player]); r.aev = take(na * n[player]); return r;
  }
  node(id) {  // one row of the tree
    const t = this.tree.subarray(id * 31, id * 31 + 31), N = ["fold", "check", "call", "bet", "raise", "allin"];
    return { id, kind: ["act", "fold", "show", "chance"][t[0]], street: t[1], player: t[2], c: [t[3], t[4]], runout: !!t[5], actions: Array.from({ length: t[6] }, (_, a) => ({ child: t[7 + a], to: t[15 + a], name: N[t[23 + a]] })) };
  }
  close() { this.over = true; this.w.terminate(); for (const w of this.helpers) w.terminate(); }
}
Solve.base = "";
