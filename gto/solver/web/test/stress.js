// node stress.js NATIVE_BINARY [spots] [seed]: random spots, each solved in Chromium in fresh workers and by the
// native binary for the same number of iterations. Exploitability must agree (vector widths round differently, and where
// many strategies are equally good one run can sit a third above another, which two native builds do too), and random walks through the solution must add up.
const { chromium } = require("playwright"), serve = require("./serve.js"), fs = require("fs"), os = require("os"), path = require("path"), { execFileSync } = require("child_process");
const [, , native, N = 200, seed = 1] = process.argv; let z = +seed; const rnd = () => { z = (z + 0x6D2B79F5) | 0; let t = Math.imul(z ^ (z >>> 15), 1 | z); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }, ri = (a, b) => a + Math.floor(rnd() * (b - a + 1)), one = a => a[ri(0, a.length - 1)];
const R = "23456789TJQKA";
function range(k) { const t = []; for (let i = 0; i < 13; i++) for (let j = 0; j <= i; j++) for (const s of i === j ? [""] : ["s", "o"]) if (rnd() < k) t.push(R[i] + R[j] + s + one(["", "", ":0.5", ":0.13"])); if (rnd() < .2) t.push("AhKd:0.7", "7c6c"); return t.join(",") || "AA,KK,72o"; }
function spot(i) {
  const u = rnd(), n = u < .5 ? 5 : u < .85 ? 4 : 3, deck = [...Array(52).keys()].sort(() => rnd() - .5).slice(0, n).map(c => R[c >> 2] + "cdhs"[c & 3]), pot = ri(1, 400), k = n === 3 ? .12 : one([.05, .3, .6, 1]), l = [`board ${deck.join("")}`, `pot ${pot}`, `stack ${one([0, 1, ri(1, 50), ri(50, 2000), ri(1000, 20000)])}`, `oop ${range(k)}`, `ip ${range(k)}`];
  if (rnd() < .3) l.push(`rake 0.05 ${ri(1, 20)}`); if (rnd() < .3) l.push(`winbonus ${ri(0, 100)} ${ri(0, 100)}`); if (rnd() < .1) l.push(`losebonus ${-ri(0, 30)} 0`);
  for (const s of ["flop", "turn", "river"].slice(n - 3)) for (const p of ["oop", "ip"]) l.push(`${s}.${p}.bet ${n === 3 ? "66" : one(["", "50", "33,75", "25,60,150,a"])}`, `${s}.${p}.raise ${n === 3 ? "" : one(["", "60", "a", "50,100"])}`);
  l.push(`raise_cap ${ri(1, 3)}`, `add_allin ${one([0, 1.5])}`, `force_allin ${one([0, .15])}`); return { text: l.join("\n") + "\n", iters: [ri(5, 30), ri(10, 60), ri(20, 400)][n - 3], n, plain: !l.some(x => /^rake|bonus/.test(x)), pot, workers: ri(1, 4), force: rnd() < .3 ? "plain" : "" };
}
(async () => {
  const s = await serve(), b = await chromium.launch(), p = await b.newPage(); await p.goto(s.url + "/test/bare.html"); const f = path.join(os.tmpdir(), "stress-" + process.pid + ".spot"); let ran = 0, wrong = 0, refused = 0, worst = 0, looks = 0; const rel = [], by = { 3: 0, 4: 0, 5: 0 };
  p.on("crash", () => { console.log("PAGE CRASHED"); process.exit(1); });
  for (let i = 0; ran < +N; i++) {
    const q = spot(i); fs.writeFileSync(f, q.text); let nat = null, err = ""; try { if (JSON.parse(execFileSync(native, ["size", f], { stdio: ["ignore", "pipe", "pipe"] })).mb > (q.n === 3 ? 400 : 60)) continue; } catch {} try { nat = JSON.parse(execFileSync(native, ["solve", f, "--threads", "1", "--iters", q.iters, "--check", q.iters, "--target", "-1e9", "--quiet"], { stdio: ["ignore", "pipe", "pipe"] })); } catch (e) { err = String(e.stderr); }
    const r = await p.evaluate(async q => {
      let end; const done = new Promise((y, n) => end = [y, n]), S = new Solve(q.text, { done: d => end[0](d), fail: m => end[1](Error(m)) }); done.catch(() => {});
      try {
        await S.open({ pot: q.pot, plain: q.plain }, q.force); if (S.info.bytes > 1.5e9) return { skip: 1 }; await S.hold(q.workers); S.solve({ target: -1e9, iters: q.iters }); const d = await done; let bad = 0, looks = 0; const board = q.text.match(/^board (\S+)/)[1].match(/../g).map(c => "23456789TJQKA".indexOf(c[0]) * 4 + "cdhs".indexOf(c[1])); let root = null;
        for (let w = 0; w < 6; w++) { let n = S.node(0); const c = [-1, -1]; for (;;) { if (n.kind === "chance" && !n.runout) { let x; do x = Math.random() * 52 | 0; while (board.includes(x) || x === c[0]); c[n.street] = x; n = S.node(n.actions[0].child); continue; } if (n.kind !== "act") break; const v = await S.look(n.id, c[0], c[1]); looks++; if (!n.id) root = v.avg; if (v.share < 1e-4) break; if (![v.avg[0], v.avg[1]].every(Number.isFinite) || (q.plain && Math.abs(v.avg[0] + v.avg[1] - q.pot - n.c[0] - n.c[1]) > .004 * (q.pot + n.c[0] + n.c[1]))) bad++; n = S.node(n.actions[Math.random() * n.actions.length | 0].child); } }
        return { pct: d.pct, iter: d.iter, bad, looks, root, bytes: S.info.bytes };
      } catch (e) { return { error: e.message }; } finally { S.close(); }
    }, q);
    if (r.skip) continue; ran++; by[q.n]++;
    if (!nat || r.error) { if (!nat && r.error && err.includes(r.error)) refused++; else { wrong++; console.log("DIFFERENT END", JSON.stringify(r), err, "\n" + q.text, JSON.stringify(q)); } continue; }
    looks += r.looks; const d = Math.abs(r.pct - nat.exploit_pct), tol = .02 + .4 * Math.abs(nat.exploit_pct); worst = Math.max(worst, d / tol); rel.push(d / Math.max(.05, Math.abs(nat.exploit_pct))); const ev = r.root ? Math.abs(r.root[0] - q.pot / 2 - nat.ev[0]) : 0;
    if (!(d <= tol) || r.bad || r.iter !== nat.iters || ev > .02 * q.pot + .5) { wrong++; console.log("WRONG", JSON.stringify(r), nat.exploit_pct, nat.ev, nat.iters, "\n" + q.text, q.workers, q.force); }
    if (ran % 10 === 0) console.log(ran, "done", wrong, "wrong", (process.uptime()).toFixed(0) + "s");
  }
  console.log(JSON.stringify({ ran, wrong, refusedByBoth: refused, rivers: by[5], turns: by[4], flops: by[3], looks, medianDifference: +rel.sort((a, b) => a - b)[rel.length >> 1]?.toFixed(4), p95Difference: +rel[rel.length * .95 | 0]?.toFixed(4), worstShareOfTolerance: +worst.toFixed(3) })); fs.unlinkSync(f); await b.close(); s.close(); process.exit(wrong ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
