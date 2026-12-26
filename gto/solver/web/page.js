"use strict";
{
const $ = id => document.getElementById(id), RK = "23456789TJQKA", SU = "cdhs", SYM = ["♣", "♦", "♥", "♠"], STREET = ["flop", "turn", "river"];
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const cardName = c => RK[c >> 2] + SU[c & 3], parseCard = s => RK.indexOf(s[0]) * 4 + SU.indexOf(s[1]), cards = s => (s.match(/../g) || []).map(parseCard);
const face = c => c == null ? el("div", { className: "card none", ariaLabel: "no card yet" }) : el("div", { className: "card s" + (c & 3), ariaLabel: cardName(c) }, RK[c >> 2].replace("T", "10"), el("span", { textContent: SYM[c & 3] }));
const CHIP = 100, bb = x => (x / CHIP), fmt = (x, d = 2) => (Math.abs(x) < 5e-3 ? 0 : x).toFixed(d).replace(/\.0+$|(\.\d*[1-9])0+$/, "$1").replace("-", "−"), pct = (x, d = 0) => (100 * x).toFixed(d) + "%";
const size = b => b < 1e6 ? "under 1 MB" : b < 1e9 ? Math.round(b / 1e6) + " MB" : (b / 1e9).toFixed(1) + " GB";
const shuffle = a => { for (let i = a.length; i-- > 1;) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };

// ---- ranges: weights by combo (a > b, a*52+b), the same grammar as src/cards.h
const CLS = (r, c) => { const a = 12 - r, b = 12 - c; return a === b ? RK[a] + RK[a] : c > r ? RK[a] + RK[b] + "s" : RK[b] + RK[a] + "o"; };
const combosOf = (() => { const memo = {}; return n => memo[n] ||= (() => { const h = RK.indexOf(n[0]), l = RK.indexOf(n[1]), k = n[2], out = []; for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) if (h === l ? i > j : k === "s" ? i === j : i !== j) out.push((h * 4 + i) * 52 + l * 4 + j); return out; })(); })();
const classOf = (a, b) => { const x = a >> 2, y = b >> 2; return x === y ? RK[x] + RK[x] : RK[x] + RK[y] + ((a & 3) === (b & 3) ? "s" : "o"); };
function readRange(text) {
  const w = new Map(), set = (n, v) => { for (const k of combosOf(n)) v ? w.set(k, v) : w.delete(k); }, R = c => { const i = RK.indexOf(c); if (i < 0 || !c) throw 0; return i; };
  const cls = (s, t) => { if (!/^[2-9TJQKA]{2}[so]?$/.test(s)) throw Error(`"${t}" is not a hand or a range I can read. Try AA, 77+, AJo, K9s-K6s or AhKd, each with an optional weight such as AJo:0.5.`); let h = R(s[0]), l = R(s[1]); if (h < l) [h, l] = [l, h]; if (h === l && s[2]) throw Error(`"${t}": a pair cannot be suited or offsuit.`); return [h, l, s[2] || ""]; };
  const put = (h, l, k, v) => { if (h === l) set(RK[h] + RK[l], v); else for (const x of k || "so") set(RK[h] + RK[l] + x, v); };
  for (const raw of text.replace(/\bany\b|\brandom\b/gi, "22+,A2+,K2+,Q2+,J2+,T2+,92+,82+,72+,62+,52+,42+,32").split(/[\s,;]+/)) {
    if (!raw) continue; const [s0, ws] = raw.split(":"), v = ws === undefined ? 1 : +ws; if (!(v >= 0 && v <= 1)) throw Error(`"${raw}": a weight goes from 0 to 1.`);
    if (/^([2-9TJQKA][cdhs]){2}$/.test(s0)) { const [x, y] = cards(s0); if (x === y) throw Error(`"${raw}" is the same card twice.`); const k = Math.max(x, y) * 52 + Math.min(x, y); v ? w.set(k, v) : w.delete(k); continue; }
    if (s0.endsWith("+")) { const [h, l, k] = cls(s0.slice(0, -1), raw); if (h === l) for (let r = h; r < 13; r++) put(r, r, k, v); else for (let r = l; r < h; r++) put(h, r, k, v); }
    else if (s0.includes("-")) { const [p, q] = s0.split("-"), [h, l, k] = cls(p, raw), [h2, l2, k2] = cls(q, raw); if (k !== k2 || (h === l) !== (h2 === l2) || (h !== l && h !== h2)) throw Error(`"${raw}": both ends of a run need the same high card and the same s or o.`); if (h === l) for (let r = Math.min(h, h2); r <= Math.max(h, h2); r++) put(r, r, k, v); else for (let r = Math.min(l, l2); r <= Math.max(l, l2); r++) put(h, r, k, v); }
    else put(...cls(s0, raw), v);
  }
  return w;
}
function writeRange(w) {
  const at = n => { const c = combosOf(n), v = w.get(c[0]) || 0; return c.every(k => (w.get(k) || 0) === v) ? v : null; }, out = [], odd = [], num = v => v === 1 ? "" : ":" + +v.toFixed(3);
  const row = names => { for (let i = 0, j; i < names.length; i = j + 1) { const v = at(names[i]); j = i; if (v === null) { for (const k of combosOf(names[i])) if (w.get(k)) odd.push(cardName(k / 52 | 0) + cardName(k % 52) + num(w.get(k))); continue; } while (j + 1 < names.length && at(names[j + 1]) === v) j++; if (v) out.push((i === j ? names[i] : i === 0 ? names[j] + "+" : names[i] + "-" + names[j]) + num(v)); } };
  const D = [...RK].reverse(); row(D.map(r => r + r)); for (const k of "so") D.slice(0, 12).forEach((h, i) => row(D.slice(i + 1).map(l => h + l + k)));
  return out.concat(odd).join(",");
}

// ---- spots
const pick = (game, name) => RANGES.find(r => r[0].startsWith(game) && r[1] === name)[2], EQ = "equal", HALF = "half";
const S33 = { flop: ["33", "60"], turn: ["66", "60"], river: ["33,75", "60"] }, copy = o => JSON.parse(JSON.stringify(o));
const HOME = { names: ["Big blind", "Button"], pot: 6, stack: 197.5, win: [0, 0], ranges: [pick(EQ, "BB calls a BTN open"), pick(EQ, "BTN opens")], sizes: S33, cap: 1, addallin: 0, target: .5 };
const PRESETS = [
  { id: "home", title: "Your home game: button opens, big blind calls", board: "Qs8h5h2c", ...HOME },
  { id: "streak", title: "Your home game: the same, button has won two in a row", board: "Qs8h5h2c", ...HOME, win: [0, STREAK[2]] },
  { id: "homeriver", title: "Your home game: a river after bets on flop and turn", board: "Qs8h5h2c9d", ...HOME, pot: 31, stack: 185, sizes: { flop: ["33", "60"], turn: ["66", "60"], river: ["33,75,150", "60"] }, cap: 2, target: .1 },
  { id: "std", title: "Standard 100bb: button opens, big blind calls", board: "Kd9s4h7c", names: ["Big blind", "Button"], pot: 5.5, stack: 97.5, win: [0, 0], ranges: [pick(HALF, "BB calls a BTN open"), pick(HALF, "BTN opens")], sizes: S33, cap: 1, addallin: 0, target: .5 },
  { id: "3bet", title: "Standard 100bb: big blind 3-bets, button calls, flop", board: "Jh7d3s", names: ["Big blind", "Button"], pot: 22.5, stack: 89, win: [0, 0], ranges: [pick(HALF, "BB 3-bets a BTN open"), pick(HALF, "BTN opens and calls a 3-bet")], sizes: { flop: ["33", ""], turn: ["66", ""], river: ["66", ""] }, cap: 0, addallin: 1.5, target: 1 },
];
let spot, side = 0, shown = null;  // `spot` is what the form holds, `shown` what the solver was given
const from = p => { const { title, ...s } = copy(p); s.board = cards(p.board); s.preset = p.id; s.from = title; return s; };
const chips = x => Math.round(x * CHIP), first = s => s.board.length - 3;
function spotText(s) {
  const l = ["board " + s.board.map(cardName).join(""), "pot " + chips(s.pot), "stack " + chips(s.stack), "oop " + s.ranges[0].replace(/\s+/g, ","), "ip " + s.ranges[1].replace(/\s+/g, ",")];
  if (s.win[0] || s.win[1]) l.push(`winbonus ${chips(s.win[0])} ${chips(s.win[1])}`);
  for (let i = first(s); i < 3; i++) ["oop", "ip"].forEach(p => { const [b, r] = s.sizes[STREET[i]]; l.push(`${STREET[i]}.${p}.bet ${b}`, `${STREET[i]}.${p}.raise ${r}`); });
  l.push("raise_cap " + (+s.cap + 1), "add_allin " + s.addallin, "force_allin 0.15"); return l.join("\n") + "\n";
}
function check(s) {  // null if it can be solved, else what is wrong in plain words
  if (s.board.length < 3) return `Pick ${3 - s.board.length} more card${s.board.length === 2 ? "" : "s"} for the board.`;
  if (!(s.pot > 0)) return "The pot has to be more than 0."; if (!(s.stack >= 0)) return "The stack behind has to be a number, 0 or more."; if (!(s.pot <= 1e5 && s.stack <= 1e5)) return "That is more than 100,000 big blinds.";
  if (s.win.some(x => !(x >= 0))) return "The bounty has to be a number, 0 or more.";
  for (const p of [0, 1]) { let w; try { w = readRange(s.ranges[p]); } catch (e) { return `${s.names[p]}: ${e.message}`; } if (![...w.keys()].some(k => !s.board.includes(k / 52 | 0) && !s.board.includes(k % 52))) return `${s.names[p]} has no hands left on this board.`; }
  for (let i = first(s); i < 3; i++) for (const t of s.sizes[STREET[i]]) for (const x of t.split(/[,\s]+/)) if (x && x !== "a" && !(+x > 0 && +x <= 2000)) return `"${x}" on the ${STREET[i]} is not a size. Use numbers such as 33, 75, or a for all-in.`;
  return null;
}
const offered = s => { const o = []; for (let i = first(s); i < 3; i++) { const [b, r] = s.sizes[STREET[i]].map(t => t.split(/[,\s]+/).filter(Boolean).map(x => x === "a" ? "all-in" : x + "%").join(", ")); o.push(`${STREET[i]} ${b ? "bet " + b : "no bets"}${r && s.cap > 0 ? ", raise " + r : ""}`); } return o.join("; ") + (s.cap > 0 ? `; ${s.cap >= 98 ? "any number of raises" : s.cap + (s.cap == 1 ? " raise" : " raises") + " a street"}` : "; no raises") + (s.addallin > 0 ? "; all-in added " + (s.addallin >= 1000 ? "always" : `up to ${s.addallin} pots`) : ""); };

// ---- the form
const mean = (w, n) => { const c = combosOf(n); let t = 0; for (const k of c) t += w.get(k) || 0; return t / c.length; };
let weights = [new Map(), new Map()], painting = null;
const segment = (id, list, now, on) => $(id).replaceChildren(...list.map(([v, t]) => el("button", { type: "button", textContent: t, onclick: () => on(v), ariaPressed: String(v === now) })));
function drawForm() {
  $("preset").value = spot.preset || ""; const n = spot.board.length, left = 5 - n;
  $("boardnote").textContent = n < 3 ? `Click ${3 - n} card${n === 2 ? "" : "s"} for the flop.` : n === 5 ? "River spot. Click a card to take it off." : `${n === 3 ? "Flop" : "Turn"} spot. Add ${left === 2 ? "a turn, or turn and river," : "a river"} to start later in the hand.`;
  for (const b of $("deck").children) { const on = spot.board.includes(+b.dataset.c); b.ariaPressed = String(on); b.disabled = !on && n === 5; }
  segment("side", [[0, spot.names[0] + ", acts first"], [1, spot.names[1]]], side, v => { side = v; drawForm(); });
  drawPaint(); if (document.activeElement !== $("rangetext")) $("rangetext").value = spot.ranges[side];
  for (const k of ["pot", "stack"]) if (document.activeElement !== $(k)) $(k).value = Number.isFinite(spot[k]) ? spot[k] : "";
  [0, 1].forEach(p => { $("winname" + p).textContent = spot.names[p]; const i = $("win" + p); if (document.activeElement !== i) i.value = spot.win[p]; const z = STREAK.indexOf(spot.win[p]); $("streak" + p).value = spot.win[p] === 0 ? "0" : z > 0 ? String(z) : "x"; });
  STREET.forEach((s, i) => [0, 1].forEach(k => { const e = $(`${s}${k}`); if (document.activeElement !== e) e.value = spot.sizes[s][k]; e.disabled = n >= 3 && i < n - 3; }));
  $("cap").value = spot.cap; $("addallin").value = spot.addallin; $("target").value = spot.target; estimate();
}
function drawPaint() {
  const w = weights[side], dead = new Set(spot.board); let t = 0;
  for (const b of $("paint").children) { const m = mean(w, b.dataset.n); b.style.background = m ? `linear-gradient(0deg, #c08f33 ${m * 100}%, #22262e 0)` : ""; b.classList.toggle("off", !m); b.title = `${b.dataset.n} ${pct(m)}`; }
  for (const [k, v] of w) if (!dead.has(k / 52 | 0) && !dead.has(k % 52)) t += v; let all = 0; for (const v of w.values()) all += v;
  $("rangenote").textContent = `${spot.names[side]}: ${all.toFixed(0)} combinations, ${(all / 13.26).toFixed(1)}% of hands; ${t.toFixed(0)} still possible on this board. Drag across the grid to paint.`;
}
function edit(f) { f(); spot.preset = ""; spot.from = "Your own spot"; drawForm(); save(); }
function load(s) { spot = s; for (const p of [0, 1]) try { weights[p] = readRange(s.ranges[p]); } catch { weights[p] = new Map(); } drawForm(); }
const save = () => { try { localStorage.setItem("holdem-solver-spot", JSON.stringify(spot)); } catch {} };

function build() {
  $("preset").append(el("option", { value: "", textContent: "Your own spot", hidden: true }), ...PRESETS.map(p => el("option", { value: p.id, textContent: p.title }))); $("preset").onchange = e => { load(from(PRESETS.find(p => p.id === e.target.value))); save(); };
  $("deck").append(...deck(c => edit(() => { const i = spot.board.indexOf(c); i < 0 ? spot.board.push(c) : spot.board.splice(i, 1); })));
  [["rndflop", 3], ["rndturn", 4], ["rndriver", 5], ["clear", 0]].forEach(([id, n]) => $(id).onclick = () => edit(() => spot.board = shuffle([...Array(52).keys()]).slice(0, n)));
  for (const g of new Set(RANGES.map(r => r[0]))) $("chart169").append(el("optgroup", { label: g }, ...RANGES.map((r, i) => r[0] === g ? el("option", { value: i, textContent: `${r[1]} (${r[3] === "solver" ? "published solution" : r[3]})` }) : "").filter(Boolean)));
  $("chart169").prepend(el("option", { value: "", textContent: "Choose a preflop chart" }), el("option", { value: "all", textContent: "Every hand" }), el("option", { value: "none", textContent: "Empty the grid" })); $("chart169").value = "";
  $("chart169").onchange = e => { const v = e.target.value; e.target.value = ""; if (v) edit(() => { spot.ranges[side] = v === "all" ? writeRange(readRange("any")) : v === "none" ? "" : RANGES[v][2]; weights[side] = readRange(spot.ranges[side]); }); };
  $("weight").oninput = e => $("weightout").textContent = e.target.value + "%";
  for (let r = 0; r < 13; r++) for (let c = 0; c < 13; c++) { const n = CLS(r, c), b = el("button", { type: "button", textContent: n }); b.dataset.n = n; $("paint").append(b); }
  const stroke = b => { if (!b?.dataset?.n || b.parentNode !== $("paint")) return; const w = weights[side]; for (const k of combosOf(b.dataset.n)) painting ? w.set(k, painting) : w.delete(k); drawPaint(); };
  const begin = b => { $("rangetext").blur(); const v = $("weight").value / 100, m = mean(weights[side], b.dataset.n); painting = Math.abs(m - v) < 1e-6 ? 0 : v; stroke(b); }, end = () => { if (painting === null) return; painting = null; edit(() => spot.ranges[side] = writeRange(weights[side])); };
  $("paint").onpointerdown = e => { if (e.target.dataset.n) { e.preventDefault(); begin(e.target); } }; addEventListener("pointermove", e => { if (painting !== null) stroke(document.elementFromPoint(e.clientX, e.clientY)); }); addEventListener("pointerup", end); addEventListener("pointercancel", end);
  $("paint").onkeydown = e => { if ((e.key === "Enter" || e.key === " ") && e.target.dataset.n) { e.preventDefault(); begin(e.target); end(); } };
  $("rangetext").oninput = e => { const v = e.target.value; try { weights[side] = readRange(v); } catch {} edit(() => spot.ranges[side] = v); };
  for (const k of ["pot", "stack"]) $(k).oninput = e => edit(() => spot[k] = e.target.value.trim() === "" ? NaN : +e.target.value.replace(",", "."));
  $("bounty").append(...[0, 1].flatMap(p => [el("div", {}, el("label", { htmlFor: "streak" + p, id: "winname" + p }), el("select", { id: "streak" + p, onchange: e => { if (e.target.value !== "x") edit(() => spot.win[p] = +e.target.value ? STREAK[e.target.value] : 0); } }, ...["No streak", "1 win", "2 wins", "3 wins", "4 or more", "Other amount"].map((t, i) => el("option", { value: i === 5 ? "x" : i, textContent: t }))), el("label", { textContent: "Worth, in bb" }, el("input", { id: "win" + p, inputMode: "decimal", oninput: e => edit(() => spot.win[p] = +e.target.value.replace(",", ".")) })))]));
  $("sizes").append(el("div", { className: "streets" }, el("span"), el("span", { className: "dim", textContent: "Bets" }), el("span", { className: "dim", textContent: "Raises" }), ...STREET.flatMap(s => [el("span", { textContent: s[0].toUpperCase() + s.slice(1) }), ...[0, 1].map(k => el("input", { id: s + k, ariaLabel: `${s} ${k ? "raise" : "bet"} sizes, percent of the pot`, autocomplete: "off", style: "width:100%", oninput: e => edit(() => spot.sizes[s][k] = e.target.value) }))])), el("p", { className: "dim small", style: "margin-top:8px", textContent: "Separate sizes with commas; a means all-in. Both players get the same sizes." }));
  for (const k of ["cap", "addallin", "target"]) $(k).onchange = e => edit(() => spot[k] = +e.target.value);
  $("go").onclick = () => { solve(copy(spot)); document.querySelector(".felt").scrollIntoView(); };
}
const deck = on => [...RK].reverse().length && [3, 2, 1, 0].flatMap(s => Array.from({ length: 13 }, (_, i) => { const c = (12 - i) * 4 + s, b = el("button", { type: "button", className: "s" + s, ariaLabel: cardName(c), onclick: () => on(c) }, RK[c >> 2], el("br"), SYM[s]); b.dataset.c = c; return b; }));

// ---- will it fit?
const phone = matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 800, ram = navigator.deviceMemory || (phone ? 3 : 8), BUDGET = Math.min(phone ? 1.2e9 : 12e9, ram * .6e9);
const WORKERS = Math.max(1, Math.min(phone ? 4 : 16, navigator.hardwareConcurrency || 2));
let sizer = null, sizing = 0, askLater;
const fits = i => i.bytes <= BUDGET && (i.depth ? Math.max(...i.units) + i.scratch * 2 : i.bytes) < 3.6e9 && i.bytes / Math.min(WORKERS, i.units.length || 1) < 3.4e9;
const CUTS = [["Offer no raises", s => s.cap = 0], ["Offer one raise a street", s => s.cap = Math.min(s.cap, 1)], ["One bet size on the river", s => s.sizes.river[0] = mid(s.sizes.river[0])], ["One bet size on the turn", s => s.sizes.turn[0] = mid(s.sizes.turn[0])], ["One bet size on every street", s => STREET.forEach(t => s.sizes[t][0] = mid(s.sizes[t][0]))], ["One bet size on every street, one raise", s => { STREET.forEach(t => s.sizes[t][0] = mid(s.sizes[t][0])); s.cap = Math.min(s.cap, 1); }], ["One bet size everywhere and no raises", s => { STREET.forEach(t => s.sizes[t][0] = mid(s.sizes[t][0])); s.cap = 0; }]];
const mid = t => { const a = t.split(/[,\s]+/).filter(Boolean); return a[a.length >> 1] || ""; };
function estimate() { clearTimeout(askLater); $("cuts").replaceChildren(); const why = check(spot); $("go").disabled = !!why; $("fit").classList.toggle("bad", !!why); $("fit").textContent = why || "Working out the size"; sizing++; if (!why) askLater = setTimeout(measure, 350); }
async function measure() {
  const id = sizing; sizer?.close(); const q = sizer = new Solve(spotText(spot)); const s = copy(spot);
  try {
    const { info } = await q.open({}); if (id !== sizing) return; const good = fits(info), n = info.decisions.reduce((a, b) => a + b);
    $("fit").classList.toggle("bad", !good); $("fit").textContent = good ? `Needs ${size(info.bytes)}: ${n.toLocaleString()} decisions for ${info.hands[0]} hands against ${info.hands[1]}. It fits.` : `Needs ${size(info.bytes)}. This ${phone ? "phone" : "browser"} can give about ${size(BUDGET)}. Take something out:`; $("go").disabled = !good;
    if (!good) await suggest(q, s, id);
  } catch (e) { if (id === sizing) { $("fit").classList.add("bad"); $("fit").textContent = plainly(e.message); $("go").disabled = true; } } finally { if (sizer === q) sizer = null; q.close(); }
}
async function suggest(q, s, id) {
  const seen = new Set(); const rows = [];
  for (const [name, f] of CUTS) { const c = copy(s); f(c); const t = spotText(c); if (t === spotText(s) || seen.has(t)) continue; seen.add(t); const b = await q.size(t); if (id !== sizing) return; if (b && b < q.info.bytes) rows.push([b, name, c]); }
  rows.sort((a, b) => b[0] - a[0]); const ok = rows.filter(r => r[0] <= BUDGET), use = ok.length ? ok.slice(0, 3) : rows.slice(-1);
  $("cuts").replaceChildren(...use.map(([b, name, c]) => el("button", { type: "button", textContent: `${name}: ${size(b)}${b <= BUDGET ? "" : ", still too big"}`, onclick: () => edit(() => { spot.sizes = c.sizes; spot.cap = c.cap; }) })), ...(s.board.length < 5 && !ok.length ? [el("p", { className: "small", textContent: s.board.length === 3 ? "Even then it is too big. Add the turn card, or make the ranges tighter." : "Even then it is too big. Add the river card, or make the ranges tighter." })] : []));
}
const plainly = m => /too big/.test(m) ? "That betting tree is too big to build. Offer fewer sizes or fewer raises." : /cannot both hold/.test(m) ? "The two ranges can never both be dealt on this board." : m;

// ---- solving
let S = null, points = [], state = "", best = null, wantLook = 0, running = false;
async function solve(s) {
  S?.close(); shown = s; points = []; best = null; running = true; state = "Reading the spot"; path = []; runout = [null, null]; view = null; sel = null; chosen = false; trouble(""); drawTable(); drawMeter(); $("view").hidden = true; $("path").replaceChildren(); $("ended").hidden = $("runout").hidden = true;
  const why = check(s); if (why) return halt(why);
  const text = spotText(s), q = S = new Solve(text, { tick: d => { if (S === q) { state = `${d.iter} rounds, ${d.secs.toFixed(0)}s`; drawMeter(); } }, point: d => { if (S !== q) return; best = d; points.push([d.secs, d.pct]); state = `${d.iter} rounds, ${d.secs.toFixed(1)}s`; drawMeter(); refresh(); }, done: d => { if (S !== q) return; running = false; state = `${d.iter} rounds in ${d.secs.toFixed(1)}s${d.why === "stopped" ? ", stopped" : ""}`; drawMeter(); refresh(true); }, fail: m => { if (S === q) halt(m); } });
  try {
    const { info } = await q.open({ pot: chips(s.pot), plain: !s.win[0] && !s.win[1] }); if (S !== q) return;
    if (!fits(info)) { q.close(); return halt(`This spot needs ${size(info.bytes)} and the browser can give about ${size(BUDGET)}. Offer fewer bet sizes or raises, or add a card to the board.`); }
    state = "Taking " + size(info.bytes); drawMeter(); await q.hold(info.bytes < 5e6 ? 1 : WORKERS); if (S !== q) return; q.solve({ target: s.target }); draw();
  } catch (e) { if (S === q) halt(e.message); }
}
function halt(m) { running = false; state = "Not solved"; trouble(plainly(m)); drawMeter(); }
const trouble = m => { $("trouble").textContent = m; $("trouble").hidden = !m; };
function drawTable() {
  const s = shown, dealt = [...s.board, ...runout.filter(x => x != null)]; $("spotName").textContent = s.from; $("board").replaceChildren(...Array.from({ length: 5 }, (_, i) => face(dealt[i])));
  $("money").textContent = `Pot ${fmt(s.pot)}bb, ${fmt(s.stack)}bb behind` + (s.win[0] || s.win[1] ? `. Winning also pays ${[0, 1].filter(p => s.win[p]).map(p => `${s.names[p].toLowerCase()} ${fmt(s.win[p])}bb`).join(" and ")}` : "");
}
function drawMeter() {
  $("solved").textContent = best ? `Solved to ${best.pct < 1 ? best.pct.toFixed(2) : best.pct.toFixed(1)}% of the pot` : running ? "Solving" : "Not solved"; $("progress").textContent = state; $("stop").hidden = !running; $("more").hidden = running || !best; chart();
  $("honest").textContent = shown ? (best ? `Solved to ${best.pct.toFixed(2)}% of the pot: that is what a perfect opponent could gain against this strategy, averaged over the two seats. ` : "") + `Bet sizes offered: ${offered(shown)}. Bigger or smaller bets were not considered. EV is in big blinds won from this point on, playing the hand's best from there, so folding is worth 0.` + (shown.win[0] || shown.win[1] ? " It includes the bounty." : "") : "";
}
function chart() {
  const v = $("chart"), w = v.clientWidth, h = v.clientHeight; if (!w) return; const goal = shown?.target || .5, pts = points.length ? points : [[0, 100]], top = Math.max(100, pts[0][1]), low = Math.min(goal, ...pts.map(p => p[1])) * .7, T = Math.max(.05, pts.at(-1)[0]);
  const y = p => 8 + (h - 16) * Math.log(top / p) / Math.log(top / low), x = t => 46 + (w - 52) * t / T, gy = y(goal), ticks = [100, 10, 1, .1].filter(p => p > low && p <= top && Math.abs(y(p) - gy) > 16);
  v.setAttribute("viewBox", `0 0 ${w} ${h}`); v.innerHTML = ticks.map(p => `<line x1="46" x2="${w}" y1="${y(p)}" y2="${y(p)}" stroke="#fff" opacity=".16"/><text x="40" y="${y(p) + 4}" text-anchor="end">${p}%</text>`).join("") + `<line x1="46" x2="${w}" y1="${gy}" y2="${gy}" stroke="#e0b765" stroke-dasharray="5 5"/><text x="40" y="${gy + 4}" text-anchor="end" style="fill:#e0b765">${goal}%</text>` + (points.length ? `<polyline fill="none" stroke="#f2efe6" stroke-width="3" stroke-linejoin="round" points="${pts.map(p => x(p[0]).toFixed(1) + "," + y(p[1]).toFixed(1)).join(" ")}"/><circle cx="${x(pts.at(-1)[0])}" cy="${y(pts.at(-1)[1])}" r="5" fill="#f2efe6"/>` : "");
}
$("stop").onclick = () => S?.stop();
$("more").onclick = () => { if (!S || S.over) return solve(shown); shown.target = +(Math.min(best.pct, shown.target) / 2).toPrecision(2); running = true; drawMeter(); S.solve({ target: shown.target }); };

// ---- browsing. `path` holds the decisions taken: {node, a}; `runout` the cards dealt after the board
let chosen = false, path = [], runout = [null, null], view = null, sel = null, mode = "play", who = null, picking = -1, lookMs = 0, lookedAt = 0, looking = 0;
const label = (n, a) => { const x = n.actions[a]; if (x.name === "fold" || x.name === "check") return x.name[0].toUpperCase() + x.name.slice(1); const to = fmt(bb(x.to - base(n)), 1), v = { call: "Call", bet: "Bet", raise: "Raise to", allin: "All-in" }[x.name]; return x.name === "call" ? `Call ${fmt(bb(x.to - n.c[n.player]), 1)}` : `${v} ${to}`; };
const base = n => { let id = 0; for (const s of path) { const m = S.node(s.node); if (m.street === n.street) { id = s.node; const z = S.node(id); return Math.min(...z.c); } } return Math.min(...n.c); };  // chips each had in when the street began
const colour = (n, a) => { const x = n.actions[a]; if (x.name === "fold") return "var(--fold)"; if (x.name === "check" || x.name === "call") return "var(--check)"; if (x.name === "allin") return "var(--allin)"; const up = n.actions.filter(y => y.name === "bet" || y.name === "raise"), i = up.indexOf(x); return up.length === 1 ? "var(--b2)" : `var(--b${Math.min(4, 1 + i + (up.length === 2 ? i : 0))})`; };
function place() {  // walk the path: where does it lead, and which streets were dealt on the way?
  let id = 0, steps = [], n = S.node(0); const deal = () => { while (n.kind === "chance") { if (n.runout) return true; const k = n.street; if (runout[k] == null) runout[k] = freshCard(k); steps.push({ card: k }); id = n.actions[0].child; n = S.node(id); } return false; };
  let out = deal(); for (const s of path) { steps.push({ node: s.node, a: s.a }); id = S.node(s.node).actions[s.a].child; n = S.node(id); out = deal(); } return { id, n, steps, out };
}
const freshCard = k => { const used = new Set([...shown.board, ...(k ? [runout[0]] : [])]); return shuffle([...Array(52).keys()].filter(c => !used.has(c)))[0]; };
const streetName = k => STREET[first(shown) + k + 1];
function draw() {  // everything that depends on where we are; asks the solver for what it has not got
  if (!S?.tree) return; const { id, n, steps, out } = place(), live = n.kind === "act"; for (let k = 0; k < 2; k++) if (!steps.some(s => s.card === k)) runout[k] = null; if (picking >= 0 && !steps.some(s => s.card === picking)) picking = -1; drawTable();
  const row = steps.map((s, i) => s.card !== undefined ? el("div", { className: "step dealt" }, el("b", { textContent: streetName(s.card)[0].toUpperCase() + streetName(s.card).slice(1) }), face(runout[s.card]), el("button", { type: "button", textContent: picking === s.card ? "Close" : "Change", onclick: () => { picking = picking === s.card ? -1 : s.card; draw(); } })) : decision(S.node(s.node), s.a, path.findIndex(p => p.node === s.node)));
  if (live) row.push(decision(n, -1, path.length)); const at = $("path").scrollLeft; $("path").replaceChildren(...row); if (moved) { $("path").scrollLeft = 1e6; moved = false; } else $("path").scrollLeft = at;
  drawPicker(); $("ended").hidden = live; if (!live) { const c = Math.min(...n.c), p = bb(chips(shown.pot) + 2 * c); $("ended").textContent = n.kind === "fold" ? `${shown.names[n.player]} folds. ${shown.names[1 - n.player]} takes ${fmt(p)}bb.` : out ? `Both players are all-in for a pot of ${fmt(p)}bb. The rest of the board is dealt with no more decisions.` : `Showdown for a pot of ${fmt(p)}bb.`; $("view").hidden = true; view = null; return; }
  if (!view || view.id !== id || view.at !== runout.join()) { $("view").classList.add("old"); ask(id, n); } else drawView();
}
let moved = false;
const go = (i, node, a) => { path = path.slice(0, i); path.push({ node, a }); who = null; moved = true; draw(); };
function decision(n, a, i) {
  const now = a < 0, f = now && view?.id === n.id ? view.mix : null, b = el("div", { className: "step" + (now ? " now" : "") }, el("b", { textContent: shown.names[n.player] }));
  n.actions.forEach((_, k) => b.append(el("button", { type: "button", ariaPressed: String(k === a), onclick: () => go(i, n.id, k) }, label(n, k), el("span", { textContent: f ? pct(f[k]) : "" })))); return b;
}
function drawPicker() {
  $("runout").hidden = picking < 0; if (picking < 0) return; const k = picking, used = new Set([...shown.board, ...(k ? [runout[0]] : [runout[1]])]), d = el("div", { className: "deck" }, ...deck(c => { runout[k] = c; picking = -1; draw(); })); for (const b of d.children) { b.disabled = used.has(+b.dataset.c); b.ariaPressed = String(+b.dataset.c === runout[k]); }
  $("runout").replaceChildren(el("p", { textContent: `Pick the ${streetName(k)}` }), d);
}
async function ask(id, n) {
  if (!best) return; const q = S, my = ++wantLook, at = runout.join(), t = performance.now(); looking++;
  try {
    const r = await q.look(id, runout[0] ?? -1, runout[1] ?? -1); if (S !== q || my !== wantLook) return;
    const h = q.hands[n.player], m = h.length / 3; let all = 0; const mix = Array(r.na).fill(0), aev = Array(r.na).fill(0);
    for (let i = 0; i < m; i++) if (r.reach[n.player][i] > 0) { all += r.reach[n.player][i]; for (let a = 0; a < r.na; a++) { const w = r.reach[n.player][i] * r.freq[a * m + i]; mix[a] += w; } }
    view = { id, n, at, r, mix: mix.map(x => all ? x / all : 0), all }; $("view").classList.remove("old"); drawView(); const last = $("path").lastElementChild; if (last?.classList.contains("now")) last.replaceWith(decision(n, -1, path.length)); $("view").hidden = false;
  } catch (e) { if (S === q && my === wantLook && !q.over) trouble(e.message); } finally { looking--; lookMs = performance.now() - t; lookedAt = performance.now(); }
}
function refresh(force) { if (!S?.tree) return; if (!view && !force) return draw(); if (force || (!looking && performance.now() - lookedAt > 5 * lookMs + 150)) { const { id, n } = place(); if (n.kind === "act") ask(id, n); } }
const NO = -1e29;
function drawView() {
  const { n, r } = view, pl = who ?? n.player, acting = pl === n.player, H = S.hands[pl], m = H.length / 3, na = r.na; let md = mode; if (md === "play" && !acting) md = "range";
  segment("who", [0, 1].map(p => [p, shown.names[p] + (p === n.player ? " to act" : "")]), pl, v => { who = v; drawView(); });
  for (const b of $("mode").children) { b.ariaPressed = String(b.dataset.v === md); b.disabled = b.dataset.v === "play" && !acting; b.onclick = () => { mode = b.dataset.v; drawView(); }; }
  const G = {}; for (let i = 0; i < m; i++) { const w = r.reach[pl][i]; if (w < 0) continue; const c = classOf(H[i * 3], H[i * 3 + 1]), g = G[c] ||= { w: 0, n: 0, ev: 0, we: 0, f: Array(na).fill(0), e: Array(na).fill(0), hands: [] }; g.n++; g.w += w; g.hands.push(i); if (acting) for (let a = 0; a < na; a++) g.f[a] += w * r.freq[a * m + i]; if (r.ev[pl][i] > NO) { g.we += w; g.ev += w * r.ev[pl][i]; if (acting) for (let a = 0; a < na; a++) g.e[a] += w * r.aev[a * m + i]; } }
  let top = 0, lo = 1e9, hi = -1e9; for (const g of Object.values(G)) { top = Math.max(top, g.w / g.n); if (g.we > 1e-4) { const e = g.ev / g.we; lo = Math.min(lo, e); hi = Math.max(hi, e); } }
  view.G = G; if (!$("grid").children.length) for (let y = 0; y < 13; y++) for (let x = 0; x < 13; x++) { const b = el("button", { type: "button" }); b.dataset.n = CLS(y, x); b.onclick = () => { sel = b.dataset.n; chosen = true; drawView(); }; $("grid").append(b); }
  if (!chosen || !(G[sel]?.w > 1e-4)) sel = Object.entries(G).filter(([, g]) => g.w > .5).sort((a, b) => interest(b[1]) - interest(a[1]))[0]?.[0] || Object.keys(G)[0];
  for (const b of $("grid").children) {
    const c = b.dataset.n, g = G[c], on = g && g.w / g.n > 1e-3; b.className = (on ? "" : "off") + (c === sel ? " on" : ""); b.replaceChildren(c); b.style.background = ""; if (!on) { b.ariaLabel = c + ", not in the range"; continue; } const share = Math.max(.12, g.w / g.n / top);
    if (md === "play") { let t = 0; const stops = []; for (let a = na; a-- > 0;) { const q = g.f[a] / g.w * 100; if (q > .2) { stops.push(`${colour(n, a)} ${t.toFixed(1)}% ${(t + q).toFixed(1)}%`); t += q; } } b.style.background = `linear-gradient(90deg, ${stops.join(",")}) bottom / 100% ${(share * 100).toFixed(0)}% no-repeat #22262e`; b.ariaLabel = c + ": " + n.actions.map((_, a) => `${label(n, a)} ${pct(g.f[a] / g.w)}`).join(", "); }
    else if (md === "ev") { if (g.we <= 1e-6) continue; const e = g.ev / g.we, z = hi > lo ? (e - lo) / (hi - lo) : .5; b.style.background = `hsl(${(6 + 34 * z).toFixed(0)} ${50 + 20 * z}% ${(17 + 27 * z).toFixed(0)}%)`; b.append(el("i", { textContent: fmt(bb(e), Math.abs(e) >= 1000 ? 0 : 1) })); b.ariaLabel = `${c}: EV ${fmt(bb(e))} big blinds`; }
    else { b.style.background = `linear-gradient(0deg, #c08f33 ${(100 * g.w / g.n).toFixed(0)}%, #22262e 0)`; b.ariaLabel = `${c}: ${pct(g.w / g.n)} of its combinations are here`; }
  }
  $("gridnote").textContent = { play: "Each square is split by how often the hand takes each action. Its height is how much of the hand gets here.", ev: "The number is what the hand wins from here on, on average, in big blinds.", range: "Filled by how much of the hand gets to this point." }[md];
  const all = Object.values(G).reduce((t, g) => t + g.w, 0), P = chips(shown.pot) + n.c[0] + n.c[1];
  $("summary").replaceChildren(el("p", { className: "big", textContent: acting ? `${shown.names[pl]} to act` : `${shown.names[pl]}, waiting` }), el("p", { className: "dim small", textContent: `${all.toFixed(0)} combinations, worth ${fmt(bb(r.avg[pl]))}bb on average of the ${fmt(bb(P))}bb in the middle. This point comes up in ${r.share * 100 < .1 ? "under 0.1" : (r.share * 100).toFixed(1)}% of deals${runout[0] != null ? " that bring these cards" : ""}.` }), ...(acting ? n.actions.map((_, a) => act(label(n, a), view.mix[a], colour(n, a), pct(view.mix[a], 1))) : []));
  drawDetail(G[sel], pl, acting, n, r, H, m);
}
const interest = g => { let t = 0; for (const f of g.f) { const p = f / g.w; if (p > 0) t -= p * Math.log(p); } return t * Math.min(1, g.w) + 1e-6 * g.w; };
const act = (name, w, c, text) => { const i = el("i"); i.style.setProperty("--w", pct(w, 1)); i.style.setProperty("--c", c); return el("div", { className: "act" }, name, i, text); };
function drawDetail(g, pl, acting, n, r, H, m) {
  const out = []; if (!g) return $("detail").replaceChildren(el("p", { className: "dim", textContent: "No hands here." })); const nice = i => el("span", { className: "hand" }, ...[H[i * 3], H[i * 3 + 1]].map(c => el("span", { className: "s" + (c & 3), textContent: RK[c >> 2] + SYM[c & 3] })));
  if (acting && g.we > 1e-6) { const e = g.e.map(x => x / g.we), k = e.indexOf(Math.max(...e)), rest = e.map((x, a) => [e[k] - x, a]).filter(x => x[1] !== k).sort((x, y) => x[0] - y[0]); const even = rest[0] && bb(rest[0][0]) < .01 + .002 * bb(chips(shown.pot) + n.c[0] + n.c[1]); const low = a => { const s = label(n, a); return s[0].toLowerCase() + s.slice(1); };
    out.push(el("p", { className: "big", textContent: `${sel}: ${even ? "close" : low(k)}` }), el("p", { className: "small", style: "margin-bottom:8px", textContent: even ? `${label(n, k)} and ${low(rest[0][1])} are worth the same to within ${fmt(Math.max(.01, bb(rest[0][0])))}bb, so mixing them costs nothing.` : `${label(n, k)} is worth ${fmt(bb(e[k]))}bb. ` + rest.slice(0, 3).map(([d, a]) => `${label(n, a)} gives up ${fmt(bb(d))}bb`).join(", ") + "." })); }
  else out.push(el("p", { className: "big", textContent: sel }));
  for (const i of g.hands.filter(i => r.reach[pl][i] > 1e-4).sort((a, b) => r.reach[pl][b] - r.reach[pl][a])) {
    const ev = r.ev[pl][i], d = el("div", { className: "combo" }, el("div", { className: "row" }, nice(i), el("span", { className: "dim small", textContent: `${pct(r.reach[pl][i])} gets here${ev > NO ? `, EV ${fmt(bb(ev))}bb` : ""}` })));
    if (acting) { const bar = el("div", { className: "bar" }), evs = el("div", { className: "evs" }); let k = 0; for (let a = 1; a < r.na; a++) if (r.aev[a * m + i] > r.aev[k * m + i]) k = a; for (let a = 0; a < r.na; a++) { const f = r.freq[a * m + i], s = el("i"); s.style.setProperty("--w", pct(f, 1)); s.style.setProperty("--c", colour(n, a)); bar.append(s); evs.append(el("span", { className: a === k && ev > NO ? "best" : "", textContent: `${label(n, a)} ${pct(f)}${ev > NO ? ` (${fmt(bb(r.aev[a * m + i]))}bb)` : ""}` })); } d.append(bar, evs); }
    out.push(d);
  }
  $("detail").replaceChildren(...out);
}

// ---- status, from a file the build keeps current
async function status() {
  try {
    const s = await (await fetch("status.json", { cache: "no-store" })).json(); $("headline").textContent = s.headline; $("updated").textContent = s.updated ? "Last measured " + s.updated : "";
    $("scores").tHead.replaceChildren(el("tr", {}, ...s.columns.map(c => el("th", { textContent: c })))); $("scores").tBodies[0].replaceChildren(...s.rows.map(r => el("tr", {}, ...r.map((c, i) => { const d = el("td", { textContent: c }); d.dataset.l = s.columns[i]; return d; }))));
    $("asks").replaceChildren(...s.needed.map(x => el("li", {}, el("b", { textContent: x.title }), x.detail)));
  } catch { $("headline").textContent = "The measurements could not be loaded."; }
}

const ro = new ResizeObserver(chart); ro.observe($("chart"));
build(); status();
const start = d => { let s = d?.spot; if (!s) try { s = JSON.parse(localStorage.getItem("holdem-solver-spot")); } catch {} let ok = false; try { ok = s && Array.isArray(s.board) && s.sizes?.river && s.ranges?.length === 2 && !check(s); } catch {} if (!ok) s = from(PRESETS[0]); load(s); solve(copy(s)); };
const hot = window.claude?.hot; hot?.snapshot?.(() => ({ spot })); hot?.ready ? hot.ready(start) : start(hot?.data);
}
