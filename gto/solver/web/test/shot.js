// node shot.js OUTDIR: screenshots of the page, desktop, 720 and phone, after the first solve.
const { chromium } = require("playwright"), serve = require("./serve.js");
(async () => {
  const dir = process.argv[2] || require("os").tmpdir(), s = await serve(), b = await chromium.launch();
  for (const [name, width, height] of [["wide", 1360, 900], ["pane", 720, 900], ["phone", 390, 844]]) {
    const p = await (await b.newContext({ viewport: { width, height }, isMobile: name === "phone", hasTouch: name === "phone" })).newPage(); p.on("console", m => console.log(name, m.text())); p.on("pageerror", e => console.log(name, "ERROR", e.message)); await p.goto(s.url); await p.waitForFunction(() => /rounds in/.test(document.getElementById("progress").textContent), null, { timeout: 120000 }); await p.waitForTimeout(600);
    console.log(name, await p.textContent("#solved"), await p.textContent("#progress"), "sideways:", await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)); await p.screenshot({ path: `${dir}/${name}.png` }); await p.screenshot({ path: `${dir}/${name}-full.png`, fullPage: true }); await p.close();
  }
  await b.close(); s.close();
})().catch(e => { console.error(e); process.exit(1); });
