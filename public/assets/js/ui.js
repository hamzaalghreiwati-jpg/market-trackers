// Shared interface pieces: jargon tooltips, status badges, "as of" lines,
// data-age bars, filter controls and the sortable, paginated table.

import { h, icon, clear, announce } from './dom.js';
import * as f from './format.js';
import { GLOSSARY } from './glossary.js';
import { href } from './router.js';
import { health, updatedAt, site } from './data.js';

let uid = 0;
export const nextId = (prefix = 'id') => `${prefix}-${++uid}`;

/* ---------- jargon tooltips ---------- */

let tipEl = null;
let tipFor = null;
let hideTimer = 0;

export function hideTip() {
  clearTimeout(hideTimer);
  if (tipEl) tipEl.hidden = true;
  tipFor = null;
}

function showTip(trigger) {
  const g = GLOSSARY[trigger.dataset.term];
  if (!g || !tipEl) return;
  clearTimeout(hideTimer);
  clear(tipEl).append(h('strong', null, `${g.term}. `), g.text);
  tipEl.style.left = '0px';
  tipEl.style.top = '0px';
  tipEl.hidden = false;
  const r = trigger.getBoundingClientRect();
  const tw = tipEl.offsetWidth;
  const th = tipEl.offsetHeight;
  const vw = document.documentElement.clientWidth;
  const left = Math.max(12, Math.min(r.left + r.width / 2 - tw / 2, vw - tw - 12));
  const below = r.bottom + 8;
  const top = below + th > window.innerHeight - 8 && r.top - th - 8 > 0 ? r.top - th - 8 : below;
  tipEl.style.left = `${left + window.scrollX}px`;
  tipEl.style.top = `${top + window.scrollY}px`;
  tipFor = trigger;
}

/** Call once at start-up. Definitions live in a hidden block so screen readers get them through aria-describedby. */
export function installGlossary() {
  if (tipEl) return;
  const defs = h('div', { id: 'defs', hidden: true });
  for (const [key, g] of Object.entries(GLOSSARY)) defs.append(h('span', { id: `def-${key}` }, `${g.term}: ${g.text}`));
  tipEl = h('div', { class: 'tip', hidden: true, 'aria-hidden': 'true' });
  document.body.append(defs, tipEl);

  const termOf = (e) => (e.target instanceof Element ? e.target.closest('.term') : null);
  document.addEventListener('mouseover', (e) => { const t = termOf(e); if (t) showTip(t); });
  document.addEventListener('mouseout', (e) => {
    const t = termOf(e);
    if (!t || t.contains(e.relatedTarget)) return;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hideTip, 160); // time to move the pointer onto the tooltip itself
  });
  document.addEventListener('focusin', (e) => { const t = termOf(e); if (t) showTip(t); });
  document.addEventListener('focusout', (e) => { if (termOf(e)) hideTip(); });
  document.addEventListener('click', (e) => {
    const t = termOf(e);
    if (!t) { if (tipFor && !tipEl.contains(e.target)) hideTip(); return; }
    if (tipFor === t && e.detail === 0) hideTip(); else showTip(t); // Enter/Space toggles; a tap shows
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && tipFor) hideTip(); });
  tipEl.addEventListener('mouseenter', () => clearTimeout(hideTimer));
  tipEl.addEventListener('mouseleave', hideTip);
}

/** A word with a plain-language definition on hover, focus or tap. */
export function term(key, label) {
  const g = GLOSSARY[key];
  if (!g) return document.createTextNode(label ?? key);
  return h('button', { type: 'button', class: 'term', dataset: { term: key }, 'aria-describedby': `def-${key}` }, label ?? g.term);
}

/** The same, as a small "i" button for places where the word itself is already a control. */
export function termInfo(key) {
  const g = GLOSSARY[key];
  if (!g) return null;
  return h('button', { type: 'button', class: 'term term-info', dataset: { term: key }, 'aria-label': `What does "${g.term}" mean?`, 'aria-describedby': `def-${key}` }, icon('info', 13));
}

/* ---------- direction and status ---------- */

const BADGES = {
  new: ['NEW', 'plus'],
  added: ['ADDED', 'up'],
  reduced: ['REDUCED', 'down'],
  sold_out: ['SOLD OUT', 'cross'],
  unchanged: ['UNCHANGED', 'equal'],
  buy: ['BUY', 'up'],
  sell: ['SELL', 'down'],
  exchange: ['EXCHANGE', 'swap'],
  other: ['OTHER', 'equal'],
};

export const STATUS_LABEL = Object.fromEntries(Object.entries(BADGES).map(([k, v]) => [k, v[0]]));

/** Status pill: icon + word + colour, so the meaning never rests on colour alone. */
export function badge(kind) {
  const known = BADGES[kind] ? kind : 'other';
  const [text, ic] = BADGES[known];
  return h('span', { class: `badge ${known === 'exchange' ? 'other' : known}` }, icon(ic, 10), text);
}

/** Signed change with an arrow: green for bought or added, red for sold or reduced. */
export function delta(n, text) {
  if (n == null || !Number.isFinite(n)) return h('span', { class: 'dir flat' }, f.DASH);
  if (n === 0) return h('span', { class: 'dir flat' }, text ?? '0');
  return h('span', { class: `dir ${n > 0 ? 'up' : 'down'}` }, icon(n > 0 ? 'up' : 'down', 10), text);
}

/** Free text with a direction arrow, e.g. dirText('up', '9 investors'). */
export function dirText(side, text) {
  return h('span', { class: `dir ${side}` }, side === 'flat' ? null : icon(side, 10), text);
}

/** A count of investors or trades on one side. */
export function sideCount(n, side) {
  if (!n) return h('span', { class: 'dir flat' }, '0');
  return h('span', { class: `dir ${side}` }, icon(side, 10), f.whole(n));
}

export function tag(text, kind) {
  return h('span', { class: `tag${kind ? ` tag-${kind}` : ''}` }, text);
}

/* ---------- small building blocks ---------- */

/** "Data as of / Filed / Last updated" line. pairs: [[label, value, hoverTitle?], ...] */
export function asOf(pairs) {
  return h('dl', { class: 'asof' },
    // On the sample site every dated line says so, in case a section is read or shared without the page banner.
    site.mode === 'sample' ? h('div', null, h('dt', { class: 'sr-only' }, 'Data'), h('dd', null, tag('Sample data', 'sample'))) : null,
    pairs.filter(Boolean).map(([k, v, title]) => h('div', null, h('dt', null, k), h('dd', title ? { title } : null, v))));
}

/** The "Last updated" entry for an as-of line: when the section was last checked against its source. */
export function updatedPair(job, doc) {
  const at = updatedAt(job, doc);
  return at ? ['Last updated', f.dateTime(at), 'When this section was last checked against its source and rebuilt.'] : null;
}

export function stockLink(t, text) {
  return h('a', { class: 't', href: href(`/stock/${t}`) }, text ?? t);
}

export function investorLink(cik, label) {
  return h('a', { href: href(`/investor/${cik}`) }, label);
}

/** Ticker (linked) over the company name. Falls back to the name alone when a filing line has no ticker. */
export function stockCell(t, name, extra) {
  return h('div', { class: 'cell-main' },
    t ? stockLink(t) : h('span', { class: 't' }, name ?? f.DASH),
    t && name ? h('span', { class: 's' }, name) : null,
    extra ?? null);
}

/** Compact number with the exact figure on hover. */
export function exact(n, text) {
  if (n == null || !Number.isFinite(n)) return f.DASH;
  return h('span', { title: f.whole(n) }, text ?? f.compact(n));
}

export function weight(w, max = 1) {
  if (w == null || !Number.isFinite(w)) return f.DASH;
  return h('span', { class: 'nowrap' },
    h('span', { class: 'wbar', 'aria-hidden': 'true' }, h('i', { style: { width: `${Math.max(0, Math.min(100, (w / max) * 100)).toFixed(1)}%` } })),
    f.pct(w));
}

/**
 * Data-age bar. `lag` = days from the event to its filing, `since` = days since
 * the newest filing; both drawn on the same day scale across a page.
 */
export function ageBar({ lag, since, scale, label, mini = false }) {
  const width = (d) => `${Math.max(0, Math.min(100, (d / scale) * 100)).toFixed(2)}%`;
  const el = h('div', { class: `agebar${mini ? ' agebar-mini' : ''}`, role: 'img', 'aria-label': label });
  if (lag > 0) el.append(h('span', { class: 'lag', style: { width: width(lag) } }));
  if (since > 0) el.append(h('span', { class: 'since', style: { width: width(since) } }));
  return el;
}

export function tiles(items) {
  return h('dl', { class: 'panel tiles' }, items.filter(Boolean).map((t) => h('div', { class: 'tile' },
    h('dt', { class: 'label' }, t.label),
    h('dd', { class: 'value num' }, t.value),
    t.sub ? h('dd', { class: 'sub' }, t.sub) : null,
    t.extra ? h('dd', null, t.extra) : null)));
}

/** Horizontal bars. `max` fixes the scale (1 = bars are shares of a whole); by default the longest bar fills the track. */
export function bars(items, max) {
  const top = max ?? Math.max(...items.map((i) => i.w), 0.0001);
  return h('ul', { class: 'bars' }, items.map((i) => h('li', null,
    h('span', null, i.label),
    h('span', { class: 'track', 'aria-hidden': 'true' }, h('i', { style: { width: `${((i.w / top) * 100).toFixed(1)}%` } })),
    h('span', { class: 'v' }, i.text))));
}

export function emptyState(title, text) {
  return h('div', { class: 'empty' }, h('strong', null, title), text ?? null);
}

export function callout(...children) {
  return h('div', { class: 'callout', role: 'note' }, icon('warn', 16), h('div', null, ...children));
}

/** Warning shown above a section when its refresh job is failing or overdue. */
export function staleNote(job, what) {
  const state = health(job);
  if (state.state === 'failing') {
    return callout(h('strong', null, `The ${what} refresh is failing. `),
      state.at ? `Last complete update: ${f.dateTime(state.at)}. ` : 'It has not completed a run yet. ',
      'Figures here may be missing newer filings.');
  }
  if (state.state === 'late') {
    return callout(h('strong', null, `The ${what} refresh is behind schedule. `), `Last complete update: ${f.dateTime(state.at)}. Figures here may be missing newer filings.`);
  }
  return null;
}

export function section(title, { sub, asof, level = 2 } = {}, ...children) {
  const id = nextId('sec');
  return h('section', { class: 'section', 'aria-labelledby': id },
    h('header', null, h(`h${level}`, { id }, title), sub ? h('p', { class: 'sub' }, sub) : null, asof ?? null),
    ...children);
}

/* ---------- filter controls ---------- */

export function segmented({ label, value, options, onChange }) {
  const buttons = options.map(([val, text]) => {
    const b = h('button', { type: 'button', 'aria-pressed': String(val === value) }, text);
    b.addEventListener('click', () => {
      buttons.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      onChange(val);
    });
    return b;
  });
  return h('div', { class: 'field' }, h('span', { class: 'label', 'aria-hidden': 'true' }, label), h('div', { class: 'seg', role: 'group', 'aria-label': label }, buttons));
}

export function selectField({ label, value, options, onChange }) {
  const id = nextId('field');
  const select = h('select', { id }, options.map(([val, text]) => {
    const o = h('option', { value: val }, text);
    if (String(val) === String(value ?? '')) o.selected = true;
    return o;
  }));
  select.addEventListener('change', () => onChange(select.value));
  return h('div', { class: 'field' }, h('label', { for: id }, label), select);
}

export function inputField({ label, value, type = 'search', placeholder, min, max, onChange }) {
  const id = nextId('field');
  const input = h('input', { id, type, placeholder, min, max, autocomplete: 'off', spellcheck: 'false' });
  if (value) input.value = value;
  let timer = 0;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => onChange(input.value.trim()), type === 'search' ? 160 : 0);
  });
  return h('div', { class: 'field' }, h('label', { for: id }, label), input);
}

export function checkField({ label, checked, onChange }) {
  const id = nextId('field');
  const input = h('input', { id, type: 'checkbox' });
  input.checked = Boolean(checked);
  input.addEventListener('change', () => onChange(input.checked));
  return h('div', { class: 'field field-check' }, input, h('label', { for: id }, label));
}

/* ---------- sortable, paginated table ---------- */

const blank = (v) => v == null || v === '' || (typeof v === 'number' && Number.isNaN(v));

/**
 * columns: [{ key, label, num, cls, help, rowHeader, first, sort(row) -> value, render(row) -> Node | string }]
 *   num  right-aligned numeric column     cls  'p2' / 'p3' hide the column on narrow screens
 *   help glossary key for an "i" button    first  first sort direction ('asc' | 'desc')
 * onState({ sort, page }) is called when the reader changes sort order or page.
 */
export function dataTable({ label, columns, rows, sort = null, page = 1, pageSize = 50, rowClass, empty, onState }) {
  const state = { rows, sort, page };
  const wrap = h('div', { class: 'table-wrap', role: 'region', 'aria-label': label, tabindex: '0' });
  const pager = h('div', { class: 'pager' });
  const node = h('div', null, wrap, pager);
  const classOf = (c) => [c.num ? 'num' : '', c.cls ?? ''].filter(Boolean).join(' ') || null;

  function sorted() {
    const col = columns.find((c) => c.key === state.sort?.key && c.sort);
    if (!col) return state.rows;
    const mul = state.sort.dir === 'asc' ? 1 : -1;
    return state.rows
      .map((row, i) => ({ row, i, v: col.sort(row) }))
      .sort((a, b) => {
        const ab = blank(a.v);
        const bb = blank(b.v);
        if (ab || bb) return ab === bb ? a.i - b.i : ab ? 1 : -1; // blanks last, whichever way the column is sorted
        const cmp = typeof a.v === 'string' || typeof b.v === 'string'
          ? String(a.v).localeCompare(String(b.v), 'en', { numeric: true, sensitivity: 'base' })
          : a.v - b.v;
        return mul * cmp || a.i - b.i;
      })
      .map((x) => x.row);
  }

  function setSort(col) {
    const active = state.sort?.key === col.key;
    const dir = active ? (state.sort.dir === 'asc' ? 'desc' : 'asc') : col.first ?? (col.num ? 'desc' : 'asc');
    state.sort = { key: col.key, dir };
    state.page = 1;
    draw();
    onState?.({ sort: state.sort, page: 1 });
    announce(`Sorted by ${col.label}, ${dir === 'asc' ? 'lowest first' : 'highest first'}.`);
    wrap.querySelector(`th[data-key="${col.key}"] .sort`)?.focus();
  }

  function setPage(p, from) {
    state.page = p;
    draw();
    onState?.({ sort: state.sort, page: state.page });
    if (node.getBoundingClientRect().top < 0) node.scrollIntoView({ block: 'start' });
    const again = pager.querySelector(`[data-go="${from}"]`);
    (again && !again.disabled ? again : pager.querySelector('button:not([disabled])'))?.focus();
  }

  function headCell(c) {
    const active = state.sort?.key === c.key;
    const th = h('th', { scope: 'col', class: classOf(c), dataset: { key: c.key }, 'aria-sort': active ? (state.sort.dir === 'asc' ? 'ascending' : 'descending') : null });
    if (c.sort) {
      const b = h('button', { type: 'button', class: 'sort' }, c.label, icon('sort', 10));
      b.addEventListener('click', () => setSort(c));
      th.append(b);
    } else {
      th.append(c.label);
    }
    const info = c.help ? termInfo(c.help) : null;
    if (info) th.append(' ', info);
    return th;
  }

  function draw() {
    const all = sorted();
    const pages = Math.max(1, Math.ceil(all.length / pageSize));
    state.page = Math.min(Math.max(1, state.page), pages);
    const start = (state.page - 1) * pageSize;
    const slice = all.slice(start, start + pageSize);
    clear(wrap);
    clear(pager);
    if (!all.length) {
      wrap.append(empty ?? emptyState('Nothing matches these filters.', 'Clear a filter or widen the date range.'));
      pager.hidden = true;
      return;
    }
    wrap.append(h('table', null,
      h('caption', { class: 'sr-only' }, label),
      h('thead', null, h('tr', null, columns.map(headCell))),
      h('tbody', null, slice.map((row) => h('tr', { class: rowClass?.(row) || null }, columns.map((c) => {
        const content = c.render(row);
        return h(c.rowHeader ? 'th' : 'td', { class: classOf(c), scope: c.rowHeader ? 'row' : null }, blank(content) ? f.DASH : content);
      }))))));
    pager.hidden = all.length <= pageSize;
    if (!pager.hidden) {
      const prev = h('button', { type: 'button', class: 'btn', dataset: { go: 'prev' } }, 'Previous');
      const next = h('button', { type: 'button', class: 'btn', dataset: { go: 'next' } }, 'Next');
      prev.disabled = state.page <= 1;
      next.disabled = state.page >= pages;
      prev.addEventListener('click', () => setPage(state.page - 1, 'prev'));
      next.addEventListener('click', () => setPage(state.page + 1, 'next'));
      pager.append(h('span', { role: 'status' }, `Rows ${f.whole(start + 1)} to ${f.whole(start + slice.length)} of ${f.whole(all.length)}`), h('div', null, prev, next));
    }
  }

  draw();
  return {
    node,
    /** Replace rows (after a filter change) and go back to the first page. */
    setRows(next) { state.rows = next; state.page = 1; draw(); },
    get state() { return { sort: state.sort, page: state.page }; },
  };
}

/** Read sort and page from the address bar, falling back to a default. */
export function sortFromQuery(query, columns, fallback) {
  const key = query.get('sort');
  const col = columns.find((c) => c.key === key && c.sort);
  const page = Math.max(1, Number.parseInt(query.get('page') ?? '1', 10) || 1);
  return { sort: col ? { key, dir: query.get('dir') === 'asc' ? 'asc' : 'desc' } : fallback, page };
}
