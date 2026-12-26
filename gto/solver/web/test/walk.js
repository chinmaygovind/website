// node walk.js OUTDIR: use the page as a person would, and complain about anything that is not there.
const { chromium } = require("playwright"), serve = require("./serve.js"), assert = require("assert");
(async () => {
  const dir = process.argv[2] || require("os").tmpdir(), s = await serve(), b = await chromium.launch(), c = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }), errs = [];
  const p = await c.newPage(); p.on("pageerror", e => errs.push(e.message)); p.on("console", m => m.type() === "error" && !/favicon/.test(m.text()) && errs.push(m.text())); await p.goto(s.url);
  const solved = () => p.waitForFunction(() => /rounds in/.test(document.getElementById("progress").textContent) && !document.querySelector(".view.old"), null, { timeout: 180000 }).then(() => p.waitForTimeout(400));
  await solved(); const step = t => p.locator(".step.now button", { hasText: t }).first().click();
  await step("Bet"); await p.waitForTimeout(500); assert.match(await p.textContent("#summary"), /Button to act/); await step("Raise"); await p.waitForTimeout(400); await step("Call"); await p.waitForTimeout(600); assert.equal(await p.locator(".step.dealt").count(), 1);
  await p.click(".step.dealt button"); await p.click("#runout button[aria-label=Ad]"); await p.waitForTimeout(600); assert.match(await p.innerHTML("#board"), /Ad/); await step("Check"); await p.waitForTimeout(400);
  await p.locator("#mode button", { hasText: "EV" }).click(); await p.locator("#grid button").nth(16).click(); await p.locator("#solution").screenshot({ path: dir + "/walk-ev.png" });
  await p.locator("#who button").first().click(); await p.locator("#mode button", { hasText: "Range" }).click(); await p.waitForTimeout(100); await step("Check"); assert.match(await p.textContent("#ended"), /Showdown/);
  // the form
  await p.selectOption("#preset", "3bet"); await p.waitForFunction(() => /It fits|Take something/.test(document.getElementById("fit").textContent), null, { timeout: 60000 }); console.log("3-bet flop:", await p.textContent("#fit"));
  await p.fill("#rangetext", "AA,KK,QQ+foo"); assert.match(await p.textContent("#fit"), /not a hand/); assert(await p.isDisabled("#go")); await p.fill("#rangetext", "AA,KK,AKs:0.5");
  await p.locator("#paint button[data-n=QQ]").click(); assert.match(await p.inputValue("#rangetext"), /QQ\+/); await p.selectOption("#streak1", "2"); assert.equal(await p.inputValue("#win1"), "28.5");
  await p.selectOption("#preset", "home"); await p.selectOption("#cap", "98"); await p.click("#deck button[aria-label='2c']"); for (const k of ["river0", "turn0", "flop0"]) await p.fill("#" + k, "25,50,75,100,150"); await p.waitForFunction(() => /too big|Take something/.test(document.getElementById("fit").textContent), null, { timeout: 60000 }); await p.waitForTimeout(4000);
  console.log("too big:", await p.textContent("#fit"), "|", await p.locator("#cuts").allInnerTexts()); await p.locator("#setup").screenshot({ path: dir + "/walk-big.png" });
  await p.selectOption("#preset", "streak"); await p.waitForFunction(() => /It fits/.test(document.getElementById("fit").textContent)); await p.click("#go"); await p.waitForFunction(() => /two in a row/.test(document.getElementById("spotName").textContent)); await solved(); console.log("streak:", await p.textContent("#solved"), await p.textContent("#money")); await p.screenshot({ path: dir + "/walk-streak.png" });
  await p.reload(); await solved(); assert.match(await p.textContent("#spotName"), /two in a row/); assert.deepEqual(errs, []); console.log("walk ok"); await b.close(); s.close();
})().catch(e => { console.error(e); process.exit(1); });
