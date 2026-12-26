// Everything under the game view: the records, the status and the optional sections.
// Text from JSON only ever goes in through textContent.

export const fmt = (ms) => {
  ms = Math.round(ms);
  const m = Math.floor(ms / 60000), s = ((ms % 60000) / 1000).toFixed(3);
  return m ? m + ':' + s.padStart(6, '0') : s;
};
/** A signed difference in seconds. Minus is faster. */
export const diff = (ms) => (ms < 0 ? '\u2212' : '+') + (Math.abs(ms) / 1000).toFixed(3);

const el = (tag, cls, ...kids) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const k of kids) if (k != null) e.append(k);
  return e;
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso) => { const [y, m, d] = iso.split('-'); return `${+d} ${MONTHS[m - 1]} ${y}`; };

const target = (t) => (t.record ? t.record.ms : t.medals.gold);
const beats = (t) => !!t.claude && t.claude.ok && t.claude.ms < target(t);

function row(t, max, open) {
  const b = el('button', 'row');
  b.type = 'button';
  b.dataset.slug = t.slug;
  const rec = el('span', 'cRec');
  rec.append(el('span', 't r', fmt(target(t))));
  if (t.record) {
    rec.append(el('small', '', `${t.record.who}, saved ${day(t.record.captured)}`));
    if (t.record.note) rec.append(el('small', '', t.record.note));
  } else rec.append(el('small', '', 'Gold medal time'));
  b.append(el('span', 'cName', el('b', '', t.name)), rec);
  if (!t.claude) {
    b.append(el('span', 'cCl none', 'not driven yet'));
  } else {
    const d = t.claude.ms - target(t);
    const fill = el('i', d < 0 ? '' : 'slow');
    fill.style.width = (100 * Math.abs(d) / target(t) / max) + '%';
    b.append(el('span', 'cCl t c', fmt(t.claude.ms)),
      el('span', 'cGap gap', el('span', 't', diff(d) + ' s'), el('span', 'bar', fill)),
      t.claude.ok ? el('span', 'cAc ok', 'Passed')
                  : el('span', 'cAc bad', 'Failed', el('small', '', t.claude.reason)));
  }
  b.onclick = () => open(t.slug);
  return b;
}

export function records(tracks, open) {
  const old = tracks.filter(t => t.record), fresh = tracks.filter(t => !t.record);
  const won = old.filter(beats), top = old.filter(t => t.record.rank === 1);
  const low = old.filter(t => t.record.rank > 1);
  document.getElementById('lede').textContent =
    `Claude beats the saved record on ${won.length} of ${old.length} tracks so far.`;
  const stat = (n, text) => el('div', '', el('strong', '', n), el('span', '', text));
  document.getElementById('score').replaceChildren(
    stat(`${won.length} of ${old.length}`, 'saved records beaten by Claude'),
    stat(`${top.filter(beats).length} of ${top.length}`, 'where the saved lap was the fastest on the board'),
    stat(`${fresh.filter(beats).length} of ${fresh.length}`, 'newest tracks driven under the gold time'));
  const names = low.map(t => t.name).join(', ').replace(/, ([^,]*)$/, ' and $1');
  document.getElementById('fine').textContent = low.length
    ? `On ${names}, the board already had faster laps when this one was saved, and their times are not in the repository. ` +
      'Beating the saved lap there does not yet prove a win over the true record.' : '';

  const max = Math.max(0.001, ...tracks.filter(t => t.claude)
    .map(t => Math.abs(t.claude.ms - target(t)) / target(t)));
  const sheet = (title, list, col) => {
    const sorted = [...list.filter(t => t.claude), ...list.filter(t => !t.claude)];
    const head = el('div', 'row head', ...['Track', col, 'Claude', 'Difference (bar: share of the lap)', 'Anti-cheat']
      .map(x => el('span', '', x)));
    return [el('h3', '', title), el('div', 'rows', head, ...sorted.map(t => row(t, max, open)))];
  };
  document.getElementById('tables').replaceChildren(
    ...sheet(`${old.length} tracks with a saved record`, old, 'Record'),
    ...sheet(`${fresh.length} newest tracks, no saved record yet`, fresh, 'Gold'));
}

export function mark(slug) {
  for (const r of document.querySelectorAll('.row[data-slug]')) r.classList.toggle('now', r.dataset.slug === slug);
}

export function status(s) {
  const list = (tag, xs) => el(tag, '', ...xs);
  const left = el('div', ''), right = el('div', '');
  if ((s.needs || []).length) {
    left.append(el('h2', '', 'What I need from you'),
      list('ol', s.needs.map(n => el('li', '', el('strong', '', n.title), n.detail))));
  }
  const part = (title, xs) => {
    if ((xs || []).length) right.append(el('h3', '', title), list('ul', xs.map(x => el('li', '', x))));
  };
  right.append(el('h2', '', 'Where the work is'));
  part('Done', s.done);
  part('Still running', s.running);
  if (s.updated) right.append(el('p', 'updated', 'Updated ' + s.updated));
  document.getElementById('status').replaceChildren(...[left, right].filter(x => x.childNodes.length));
}

// Optional sections, from extras.json. An empty list draws nothing.
//   daily:     {date, name, claude_ms, ok}
//   medals:    {slug, gold_ms, silver_ms, bronze_ms, why}
//   shortcuts: {slug, title, detail, saves_ms}
//   reels:     {slug, title, src}                       src like "media/twist.mp4"
export function extras(x, tracks, open) {
  const name = (s) => (tracks.find(t => t.slug === s) || { name: s }).name;
  const link = (s) => {
    const b = el('button', 'reset', name(s));
    b.type = 'button';
    b.onclick = () => open(s);
    return b;
  };
  const line = (a, b, c) => el('div', 'x', a, el('span', '', b), el('span', 't', c));
  const out = [];
  const add = (title, xs, cls, draw) => {
    if ((xs || []).length) out.push(el('section', '', el('h2', '', title), el('div', cls, ...xs.map(draw))));
  };
  add('Reels', x.reels, 'reels', r => {
    const v = el('video', '');
    v.src = r.src; v.controls = true; v.muted = true; v.playsInline = true; v.preload = 'none';
    return el('div', '', v, el('b', '', r.title || name(r.slug)));
  });
  add('Shortcuts found', x.shortcuts, 'list', s => line(link(s.slug), `${s.title}. ${s.detail || ''}`,
    s.saves_ms ? `saves ${(s.saves_ms / 1000).toFixed(3)} s` : ''));
  add('Proposed medal times', x.medals, 'list', m => line(link(m.slug),
    `Gold ${fmt(m.gold_ms)}, silver ${fmt(m.silver_ms)}, bronze ${fmt(m.bronze_ms)}`, m.why || ''));
  add('Daily tracks, driven in advance', x.daily, 'list', d => line(el('b', '', day(d.date)), d.name,
    fmt(d.claude_ms) + (d.ok ? '' : ' (failed the anti-cheat)')));
  document.getElementById('extras').replaceChildren(...out);
}
