// node ev.js [NATIVE_LOOKS SPOT ITERS]...: the EVs the page is given. First a river solved by hand; then, for spots
// written by split_test --write, that the browser says what the native build says, with one worker and with three.
const { chromium } = require("playwright"), serve = require("./serve.js"), fs = require("fs"), assert = require("assert");
// The big blind has aces or air and may bet the pot; queens can only call or fold. Betting the aces with half as many
// bluffs leaves queens indifferent, and queens calling half the time leaves the bluffs indifferent. So aces are worth
// 100/2 + 200/2 = 150 bet and 100 checked, the air 0 either way, and queens facing a bet 0 either way.
const TOY = "board Ks7h7d2c3c\npot 100\nstack 100\noop AA,54s\nip QQ\nriver.oop.bet 100\nraise_cap 1\n";
(async () => {
  const s = await serve(), b = await chromium.launch(), p = await b.newPage(); await p.goto(s.url + "/test/bare.html");
  const run = (text, iters, workers, asks) => p.evaluate(async ([text, iters, workers, asks]) => {
    let end; const done = new Promise((y, n) => end = [y, n]), q = new Solve(text, { done: d => end[0](d), fail: m => end[1](Error(m)) }), kv = +text.match(/^pot (\d+)/m)[1];
    await q.open({ pot: kv, plain: !/^rake|bonus/m.test(text) }); await q.hold(workers); q.solve({ target: -1, iters }); await done;
    const out = []; for (const [n, c, d] of asks) { const r = await q.look(n, c, d); out.push({ avg: r.avg, reach: r.reach.map(x => [...x]), ev: r.ev.map(x => [...x]), freq: [...r.freq], aev: [...r.aev], player: r.player }); } const names = q.hands.map(h => Array.from({ length: h.length / 3 }, (_, i) => "23456789TJQKA"[h[i * 3] >> 2])); q.close(); return { out, names, workers: q.workers };
  }, [text, iters, workers, asks]);
  let near;
  // Two runs rounded differently drift apart on lines hardly anyone takes, where many answers are equally good. So: the
  // actions at least half a combination takes, against at least half a combination, and on average within 0.4% of the pot.
  const apart = (out, wants, text) => {
    let n = 0, far = 0, all = 0; const flat = x => [...x.reach[0], ...x.reach[1], ...x.ev[0], ...x.ev[1], ...x.freq, ...x.aev];
    out.forEach((x, k) => {
      const want = wants[k], got = flat(x), p = x.player, m = x.reach[p].length, at = got.length - x.aev.length; assert.equal(got.length, want.length); if (x.reach[1 - p].reduce((s, v) => s + Math.max(0, v), 0) < .5) return;
      for (let q = 0; q < x.aev.length; q += m) { let use = 0; for (let i = 0; i < m; i++) if (x.reach[p][i] > 0) use += x.reach[p][i] * x.freq[q + i]; if (use < .5) continue; for (let i = q; i < q + m; i++) { if (want[at + i] < -1e29) { assert(got[at + i] < -1e29); continue; } const d = Math.abs(got[at + i] - want[at + i]); n++; all += d; far = Math.max(far, d); } }
    });
    assert(n > 0); near(all / n, 0, .004 * +text.match(/^pot (\d+)/m)[1], "apart"); return [n, "action values compared, mean difference", (all / n).toFixed(3), "chips, furthest", far.toFixed(3)];
  };
  apart.flat = x => [...x.reach[0], ...x.reach[1], ...x.ev[0], ...x.ev[1], ...x.freq, ...x.aev];
  near = (x, y, t, w) => assert(Math.abs(x - y) <= t, `${w}: ${x}, should be ${y}`); const t = await run(TOY, 3000, 1, [[0, -1], [3, -1]]), [root, facing] = t.out, m = t.names[0].length;
  t.names[0].forEach((c, i) => { const ace = c === "A"; near(root.aev[i], ace ? 100 : 0, .1, c + " check"); near(root.aev[m + i], ace ? 150 : 0, .5, c + " bet"); near(root.freq[m + i], ace ? 1 : .75, .01, c + " bets this often"); near(root.ev[0][i], ace ? 150 : 0, .5, c + " worth"); });
  near(root.avg[0], 90, .2, "big blind"); near(root.avg[1], 10, .2, "queens"); facing.aev.forEach((v, i) => near(v, 0, .5, "queens facing a bet")); console.log("river by hand: ok");
  for (let a = 2; a + 2 < process.argv.length; a += 3) {
    const lines = fs.readFileSync(process.argv[a], "utf8").trim().split("\n").map(l => l.split(" ")), text = fs.readFileSync(process.argv[a + 1], "utf8"), asks = lines.map(l => [+l[0], l[1] === "-" ? -1 : "23456789TJQKA".indexOf(l[1][0]) * 4 + "cdhs".indexOf(l[1][1])]); 
    for (const w of [1, 3]) {
      const r = await run(text, +process.argv[a + 2], w, asks); const t = apart(r.out, lines.map(l => l.slice(4).map(Number)), text);
      console.log(process.argv[a + 1].split("/").pop(), r.workers, "workers:", ...t);
    }
  }
  // A flop cut up among workers says what one worker says, on every street.
  const FLOP = "board Qs8h5h\npot 60\nstack 200\noop AA:0.1,QJs,JTs,T8s,88,76s,A5s\nip QQ:0.3,99,AQs,KQs,JTs,65s,AKs\nflop.oop.bet 66\nflop.ip.bet 66\nturn.oop.bet 66\nturn.ip.bet 66\nriver.oop.bet 75\nriver.ip.bet 75\nraise_cap 1\n";
  const spots = await p.evaluate(async t => { const q = new Solve(t); await q.open({ pot: 60, plain: true }); const o = []; for (let i = 0; i < q.tree.length / 31; i++) { const n = q.node(i); if (n.kind === "act" && (n.street < 2 || i % 7 === 0)) o.push([i, n.street > 0 ? 3 : -1, n.street > 1 ? 41 : -1]); } q.close(); return o; }, FLOP);
  const one = await run(FLOP, 60, 1, spots); for (const w of [2, 4]) { const r = await run(FLOP, 60, w, spots); assert.equal(r.workers, w); console.log("flop,", w, "workers against one:", ...apart(r.out, one.out.map(apart.flat), FLOP)); }
  await b.close(); s.close();
})().catch(e => { console.error(e); process.exit(1); });
