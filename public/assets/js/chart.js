// One-year price line chart, drawn as SVG at the container's real pixel width
// so labels stay legible on a phone. Pointer and keyboard users can read any
// day's close; the same numbers are available as a table.

import { h, svg, clear, announce } from './dom.js';
import * as f from './format.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function niceTicks(min, max, count) {
  const span = max - min || Math.abs(max) * 0.1 || 1;
  const raw = span / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toFixed(8)));
  return { ticks, lo, hi: Math.max(hi, lo + step), step };
}

/**
 * @param {{ points: [string, number][], symbol: string, currency?: string }} opts
 *   points: [['2025-12-02', 73.69], ...] oldest first
 */
export function priceChart({ points, symbol, currency = 'USD' }) {
  const data = (points ?? []).filter((p) => Array.isArray(p) && p[0] && Number.isFinite(p[1]));
  if (data.length < 2) return h('p', { class: 'muted' }, 'There is not enough price history to draw a chart.');

  const n = data.length;
  const first = data[0];
  const last = data[n - 1];
  let lowI = 0;
  let highI = 0;
  data.forEach((p, i) => {
    if (p[1] < data[lowI][1]) lowI = i;
    if (p[1] > data[highI][1]) highI = i;
  });
  const change = last[1] / first[1] - 1;
  const money = (v) => f.price(v, currency);
  const summary = `Daily closing price of ${symbol} from ${f.date(first[0])} to ${f.date(last[0])}. `
    + `It started at ${money(first[1])} and ended at ${money(last[1])}, a change of ${f.pct(change, { sign: true })}. `
    + `Lowest close ${money(data[lowI][1])} on ${f.date(data[lowI][0])}; highest ${money(data[highI][1])} on ${f.date(data[highI][0])}.`;

  const plot = h('div', {
    class: 'chart-plot', tabindex: '0', role: 'group', 'aria-roledescription': 'price chart',
    'aria-label': `${summary} Use the left and right arrow keys to read individual days.`,
  });
  const tip = h('div', { class: 'chart-tip', hidden: true, 'aria-hidden': 'true' });
  const box = h('div', { class: 'chart' }, plot, tip);

  let geom = null;
  let cross = null;
  let dot = null;
  let active = -1;
  let drawnWidth = 0;

  function draw() {
    const W = Math.max(260, Math.round(box.clientWidth));
    if (W === drawnWidth) return;
    drawnWidth = W;
    const H = Math.round(Math.max(190, Math.min(320, W * 0.4)));
    const m = { l: 4, r: 58, t: 10, b: 26 }; // price labels sit on the right, next to the latest close
    const iw = W - m.l - m.r;
    const ih = H - m.t - m.b;
    const { ticks, lo, hi, step } = niceTicks(data[lowI][1], data[highI][1], H < 230 ? 3 : 4);
    const x = (i) => m.l + (i / (n - 1)) * iw;
    const y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * ih;
    // Enough decimals to print every gridline's value exactly (a 2.5 step must not read $28 for 27.5).
    const digits = Number.isInteger(step) ? 0 : Number.isInteger(Math.round(step * 1e6) / 1e5) ? 1 : 2;
    const axisLabel = (v) => `${currency === 'USD' ? '$' : ''}${v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

    const el = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, 'aria-hidden': 'true', focusable: 'false' });
    const grid = svg('g', { class: 'grid' });
    const axis = svg('g', { class: 'axis' });
    for (const v of ticks) {
      grid.append(svg('line', { x1: m.l, x2: m.l + iw, y1: y(v).toFixed(1), y2: y(v).toFixed(1) }));
      axis.append(svg('text', { x: m.l + iw + 8, y: (y(v) + 4).toFixed(1) }, axisLabel(v)));
    }

    // One tick per month start; thinned on narrow screens, always keeping January (it carries the year).
    const starts = [];
    for (let i = 1; i < n; i += 1) if (data[i][0].slice(0, 7) !== data[i - 1][0].slice(0, 7)) starts.push(i);
    const room = iw / Math.max(1, starts.length);
    const every = room >= 46 ? 1 : room >= 23 ? 2 : 3;
    const jan = Math.max(0, starts.findIndex((i) => data[i][0].slice(5, 7) === '01'));
    starts.forEach((i, k) => {
      if ((k - jan) % every !== 0) return;
      const [yy, mm] = data[i][0].split('-');
      const text = mm === '01' ? `${MONTHS[0]} ${yy}` : MONTHS[Number(mm) - 1];
      grid.append(svg('line', { x1: x(i).toFixed(1), x2: x(i).toFixed(1), y1: m.t + ih, y2: m.t + ih + 4 }));
      axis.append(svg('text', { x: x(i).toFixed(1), y: H - 7, 'text-anchor': 'middle' }, text));
    });

    const path = data.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p[1]).toFixed(1)}`).join('');
    cross = svg('line', { class: 'cross', y1: m.t, y2: m.t + ih, visibility: 'hidden' });
    dot = svg('circle', { class: 'dot', r: 4.5, visibility: 'hidden' });
    el.append(grid, axis, svg('path', { class: 'line', d: path }),
      svg('circle', { class: 'dot', r: 4, cx: x(n - 1).toFixed(1), cy: y(last[1]).toFixed(1) }), cross, dot);
    clear(plot).append(el);
    geom = { W, m, iw, x, y };
    if (active >= 0) show(active, false);
  }

  function show(i, speak) {
    if (!geom) return;
    active = Math.max(0, Math.min(n - 1, i));
    const [day, value] = data[active];
    const cx = geom.x(active);
    cross.setAttribute('x1', cx.toFixed(1));
    cross.setAttribute('x2', cx.toFixed(1));
    cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', cx.toFixed(1));
    dot.setAttribute('cy', geom.y(value).toFixed(1));
    dot.setAttribute('visibility', 'visible');
    clear(tip).append(h('strong', null, money(value)), f.date(day));
    tip.hidden = false;
    const tw = tip.offsetWidth;
    const left = cx + 12 + tw > geom.W - geom.m.r ? cx - 12 - tw : cx + 12;
    tip.style.left = `${Math.max(0, left)}px`;
    if (speak) announce(`${f.date(day)}: ${money(value)}`);
  }

  function hide() {
    active = -1;
    tip.hidden = true;
    cross?.setAttribute('visibility', 'hidden');
    dot?.setAttribute('visibility', 'hidden');
  }

  plot.addEventListener('pointermove', (e) => {
    if (!geom) return;
    const px = e.clientX - plot.getBoundingClientRect().left;
    show(Math.round(((px - geom.m.l) / geom.iw) * (n - 1)), false);
  });
  plot.addEventListener('pointerleave', () => { if (document.activeElement !== plot) hide(); });
  plot.addEventListener('focus', () => { if (active < 0) show(n - 1, false); });
  plot.addEventListener('blur', hide);
  plot.addEventListener('keydown', (e) => {
    const from = active < 0 ? n - 1 : active;
    const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -21, PageDown: 21 }[e.key];
    if (step) show(from + step * (e.shiftKey ? 5 : 1), true);
    else if (e.key === 'Home') show(0, true);
    else if (e.key === 'End') show(n - 1, true);
    else if (e.key === 'Escape') hide();
    else return;
    e.preventDefault();
  });

  let frame = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(draw);
  }).observe(box);

  // The same data as a table, built only when asked for.
  const tableBox = h('div', { class: 'chart-table', hidden: true, tabindex: '0', role: 'region', 'aria-label': `Daily closing prices of ${symbol}, newest first` });
  const toggle = h('button', { type: 'button', class: 'btn btn-quiet', 'aria-expanded': 'false' }, 'Show the data as a table');
  toggle.addEventListener('click', () => {
    const open = tableBox.hidden;
    if (open && !tableBox.firstChild) {
      tableBox.append(h('table', null,
        h('caption', { class: 'sr-only' }, `Daily closing prices of ${symbol}`),
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Date'), h('th', { scope: 'col', class: 'num' }, 'Close'))),
        h('tbody', null, data.slice().reverse().map(([day, v]) => h('tr', null, h('th', { scope: 'row' }, f.date(day)), h('td', { class: 'num' }, money(v)))))));
    }
    tableBox.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? 'Hide the table' : 'Show the data as a table';
  });

  const facts = h('dl', { class: 'asof' },
    h('div', null, h('dt', null, 'Change over the period'), h('dd', null, f.pct(change, { sign: true }))),
    h('div', null, h('dt', null, 'Lowest close'), h('dd', null, `${money(data[lowI][1])} on ${f.date(data[lowI][0])}`)),
    h('div', null, h('dt', null, 'Highest close'), h('dd', null, `${money(data[highI][1])} on ${f.date(data[highI][0])}`)));

  return h('figure', null, box, h('div', { class: 'chart-tools' }, facts, toggle), tableBox);
}
