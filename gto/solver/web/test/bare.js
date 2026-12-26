// node bare.js SPOT [workers] [target] [plain]: solve a spot in Chromium and compare with the native binary.
const { chromium } = require("playwright"), serve = require("./serve.js"), fs = require("fs"), { execFileSync } = require("child_process"), path = require("path");
(async () => {
  const [, , file, n = 1, target = .3, force = ""] = process.argv, s = await serve(), b = await chromium.launch(), p = await b.newPage(); p.on("console", m => console.log("page:", m.text())); await p.goto(s.url + "/test/bare.html");
  const r = await p.evaluate(async ([text, n, target, force, iters]) => {
    const kv = k => +(text.match(new RegExp("^" + k + " (\\S+)", "m")) || [])[1], pts = []; let end; const done = new Promise((y, no) => end = [y, no]);
    const t0 = performance.now(), q = new Solve(text, { point: d => pts.push([d.iter, +d.secs.toFixed(2), +d.pct.toFixed(4)]), done: d => end[0](d), fail: m => end[1](Error(m)) });
    await q.open({ pot: kv("pot"), plain: !/^(win|lose)bonus|^rake (?!0 )/m.test(text) }, force); const t1 = performance.now(); await q.hold(n); const t2 = performance.now(); q.solve({ target, iters }); const d = await done, l = performance.now(), v = await q.look(0), l1 = performance.now(); q.close();
    return { d, pts, open: t1 - t0, hold: t2 - t1, look: l1 - l, kind: q.info.kind, bytes: q.info.bytes, avg: v.avg, workers: q.workers };
  }, [fs.readFileSync(file, "utf8"), +n, +target, force, +(process.env.ITERS || 1e9)]);
  console.log(JSON.stringify(r)); await b.close(); s.close();
})().catch(e => { console.error(e); process.exit(1); });
