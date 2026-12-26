/* Solving a hand's streets in the player's own tab.
 *
 * The server sends the question (/api/review/<token>/spots) and this answers it
 * with the solver in ../solver/web: client.js owns the workers, this owns what
 * to ask and how to say the answer. **Nothing found here is sent anywhere.** A
 * number a browser worked out is a number a browser can make up, so it is shown
 * to the person whose browser it is and the record keeps the server's.
 *
 * The first street is solved from the ranges the server gives. Each one after it
 * starts from the ranges that solution leaves, which is why they are done in
 * order and why one that fails ends it.
 */
"use strict";
window.GTO_SOLVE = (() => {
  const phone = matchMedia("(pointer: coarse)").matches;
  const cores = navigator.hardwareConcurrency || 2;
  const WORKERS = Math.max(1, Math.min(phone ? 4 : 8, cores - 1));
  const BUDGET = phone ? 3e8 : Math.min(1.5e9, (navigator.deviceMemory || 4) * 2.5e8);
  const SECONDS = 60, TARGET = 0.5, WORST = 4;
  const RANKS = "23456789TJQKA", SUITS = "cdhs";
  const cardText = c => RANKS[c >> 2] + SUITS[c & 3];
  Solve.base = "/solver/";

  const up = a => a.name !== "fold" && a.name !== "check" && a.name !== "call";

  /** Which branch of the tree is what was actually done: the nearest size. */
  function match(node, kind, to) {
    const raise = kind === "bet" || kind === "raise";
    let best = -1, off = Infinity;
    node.actions.forEach((a, i) => {
      if (up(a) !== raise) return;
      const d = raise ? Math.abs(a.to - to) : a.name === kind ? 0 : Infinity;
      if (d < off) { off = d; best = i; }
    });
    // All in for no more than the bet is a call as far as the tree is concerned.
    if (best < 0 && raise) {
      best = node.actions.findIndex(a => a.name === "call" || a.name === "check");
      off = best < 0 ? 0 : Math.max(0, to - node.actions[best].to);
    }
    return [best, off === Infinity ? 0 : off];
  }

  /** The nearest size is another bet, not the one made: the same rule as
   *  `strayed` in spots.py. Nothing from here on may be read off the tree. */
  const strayed = (off, to, bb) => off > 0.10 * to && off > 0.5 * bb;

  /** The richest spot that fits what this browser can give. */
  async function open(texts, pot, mine) {
    for (let i = 0; i < texts.length; i++) {
      const s = new Solve(texts[i]);
      const { info } = await s.open({ pot, plain: !/^(win|lose)bonus .*[1-9]/m.test(texts[i]) });
      // Fits in memory, and can be gone over a couple of hundred times in the time.
      if (info.bytes <= BUDGET && info.bytes <= 12e6 * SECONDS * WORKERS) return [s, i];
      s.close();
      if (!mine()) break;
    }
    return [null, -1];
  }

  async function street(q, ranges, mine, say) {
    const texts = q.spots.map(t => t.replace("{hero}", ranges[0]).replace("{foe}", ranges[1]));
    const [s, pick] = await open(texts, q.pot, mine);
    if (!s) return null;
    try {
      let last = null;
      const done = new Promise((yes, no) => {
        s.on = { point: d => { last = d; say(`Solving the ${q.street} in this browser: within ${d.pct.toFixed(1)}% of the pot after ${d.secs.toFixed(0)}s.`); },
                 done: yes, fail: m => no(Error(m)) };
      });
      done.catch(() => {});
      await s.hold(s.info.bytes < 5e6 ? 1 : WORKERS);
      const watch = setInterval(() => { if (!mine()) s.close(); }, 300);
      s.solve({ target: TARGET, seconds: SECONDS });
      const gone = new Promise(yes => { const t = setInterval(() => { if (!mine()) { clearInterval(t); yes(null); } }, 300);
                                        done.then(() => clearInterval(t), () => clearInterval(t)); });
      const end = await Promise.race([done, gone]);
      clearInterval(watch);
      if (!end || !mine() || !last || !(last.pct <= WORST)) return null;

      const steps = [], hole = [0, 2].map(i => RANKS.indexOf(q.hole[i]) * 4 + SUITS.indexOf(q.hole[i + 1]));
      let id = 0, carried = null;
      for (let k = 0; k < q.line.length; k++) {
        const node = s.node(id);
        if (node.kind !== "act") break;
        const [took, off] = match(node, ...q.line[k]);
        if (took < 0) return null;
        if (strayed(off, q.line[k][1], q.bb)) { carried = null; break; }
        const r = await s.look(id), p = node.player, H = s.hands[p], n = H.length / 3;
        const share = Array(r.na).fill(0);
        let all = 0;
        for (let i = 0; i < n; i++) if (r.reach[p][i] > 0) {
          all += r.reach[p][i];
          for (let a = 0; a < r.na; a++) share[a] += r.reach[p][i] * r.freq[a * n + i];
        }
        const step = { player: p, took, off, node, share: share.map(x => all ? x / all : 0) };
        if (p === q.hero) {
          let j = -1;
          for (let i = 0; i < n; i++) if (hole.includes(H[i * 3]) && hole.includes(H[i * 3 + 1])) j = i;
          if (j < 0 || r.ev[p][j] < -1e8) return null;
          step.freq = node.actions.map((_, a) => r.freq[a * n + j]);
          step.ev = node.actions.map((_, a) => r.aev[a * n + j] - q.fold);
        }
        steps.push(step);
        const next = s.node(node.actions[took].child);
        if (next.kind === "chance" && !next.runout) {
          const list = who => {
            const G = s.hands[who], m = G.length / 3, w = [];
            let top = 0;
            for (let i = 0; i < m; i++) {
              w[i] = Math.max(0, r.reach[who][i]) * (who === p ? Math.max(0, r.freq[took * m + i]) : 1);
              top = Math.max(top, w[i]);
            }
            const out = [];
            for (let i = 0; i < m; i++) {
              let v = top ? w[i] / top : 0;
              // The hand actually held stays in, or the next street cannot be asked about it.
              if (who === q.hero && hole.includes(G[i * 3]) && hole.includes(G[i * 3 + 1])) v = Math.max(v, 0.05);
              if (v >= 0.0005) out.push(cardText(G[i * 3]) + cardText(G[i * 3 + 1]) + ":" + v.toFixed(4));
            }
            return out.join(",");
          };
          carried = [list(q.hero), list(1 - q.hero)];
        }
        id = node.actions[took].child;
      }
      return { steps, pick, pct: last.pct, secs: last.secs, carried };
    } finally { s.close(); }
  }

  const sign = v => (v >= 0 ? "+" : "\u2212") + Math.abs(v).toFixed(2);

  function word(a, q) {
    if (!up(a)) return a.name;
    if (a.name === "allin") return "all in";
    return a.name === "bet" ? `bet ${Math.round(100 * a.to / q.pot)}%` : `raise to ${(a.to / q.bb).toFixed(1)}bb`;
  }

  /** The line a mark shows, in the shape the server sends its own. */
  function lineFor(q, got, step, narrowed) {
    const ev = step.ev.map(v => Math.round(100 * v / q.bb) / 100 || 0), names = step.node.actions.map(a => word(a, q));
    let best = 0;
    ev.forEach((v, i) => { if (v > ev[best]) best = i; });
    const mix = names.map((n, i) => [n, step.freq[i]]).filter(x => x[1] >= 0.01)
      .sort((a, b) => b[1] - a[1]).map(([n, f]) => `${n} ${Math.round(100 * f)}%`).join(", ");
    const t = step.took;
    return {
      label: "Equilibrium", confidence: "solved",
      confidence_text: "solved in your browser: the equilibrium of a simplified game, to the accuracy stated",
      text: `Solved in your browser. With this hand it plays: ${mix}. Yours was worth `
        + `${sign(ev[t])}bb and the best was ${sign(ev[best])}bb.`,
      note: `The equilibrium of a simplified game, solved on this computer in ${got.secs.toFixed(0)} seconds because `
        + `the server had no room for it. Accuracy: a perfect opponent could still win ${got.pct.toFixed(2)}% of the pot `
        + `from it, ${(got.pct / 100 * q.pot / q.bb).toFixed(2)}bb. Bet sizes it was offered, as shares of the pot: `
        + `${q.menus[got.pick]}. Ranges: ${q.assumed}${narrowed ? "; both were then narrowed by the solution of the street before" : ""}.`
        + (step.off / q.bb >= 0.05 ? ` The size used was not one it had, so this is the nearest, ${(step.off / q.bb).toFixed(1)}bb away.` : "")
        + ` The verdict at the top was reached without it, and it is not kept in your record.`,
      chart: { kind: "solve", rows: names.map((name, i) => ({
        name, ev: ev[i], hand: Math.round(100 * step.freq[i]),
        range: Math.round(100 * step.share[i]), yours: i === t, best: i === best })) },
    };
  }

  /** Solve what the server could not. `put(i, line)` draws a line on mark `i`. */
  async function run(token, marks, mine, say, put) {
    try {
      say("Getting the flop ready to solve in this browser.");
      const res = await fetch("/api/review/" + token + "/spots");
      if (!res.ok) return say("");
      const { streets } = await res.json();
      const first = streets[0];
      // If the server solved the first street, it did everything after it too.
      if (!first || !first.decisions.some(i => marks[i] && marks[i].priced_by !== "solved")
          || first.street !== "flop") return say("");
      let ranges = ["", ""];
      for (let k = 0; k < streets.length && mine(); k++) {
        const q = streets[k], got = await street(q, ranges, mine, say);
        if (!mine()) return;
        if (!got) { if (!k) return say("This browser could not solve the flop either."); break; }
        got.steps.filter(x => x.player === q.hero).forEach((step, n) => {
          if (q.decisions[n] !== undefined) put(q.decisions[n], lineFor(q, got, step, k > 0));
        });
        if (!got.carried) break;
        ranges = got.carried;
      }
      say("");
    } catch (e) {
      say("This browser could not solve the flop: " + e.message);
    }
  }

  return { run, phone, match, strayed, can: () => typeof WebAssembly === "object" && typeof Worker === "function" };
})();
