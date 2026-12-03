// Tiny DOM helpers. Everything that comes from a filing (names, titles,
// tickers) is inserted as text, never as HTML.

const SVG_NS = 'http://www.w3.org/2000/svg';

/** h('a', { href: '#/', class: 'x', onclick: fn }, 'text', node, [more]) */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      // Styles go through the CSSOM so the page works under a strict style-src policy.
      else if (k === 'style') for (const [prop, val] of Object.entries(v)) el.style.setProperty(prop, val);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function svg(tag, attrs, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) el.setAttribute(k, String(v));
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

// Icons are decorative: the word next to each icon carries the meaning.
const ICONS = {
  up: ['M6 2.5l4.5 7h-9z', 'fill'],
  down: ['M6 9.5l4.5-7h-9z', 'fill'],
  plus: ['M6 2v8M2 6h8', 'stroke'],
  cross: ['M2.8 2.8l6.4 6.4M9.2 2.8L2.8 9.2', 'stroke'],
  equal: ['M2 4.2h8M2 7.8h8', 'stroke'],
  swap: ['M2 4h7M7 2l2 2-2 2M10 8H3M5 6L3 8l2 2', 'stroke'],
  sort: ['M3 4.5l3 3 3-3', 'stroke'],
  info: ['M6 5.4v3.4M6 3.3v.4', 'stroke', 'M6 .9a5.1 5.1 0 100 10.2A5.1 5.1 0 006 .9z'],
  warn: ['M6 4.6v2.6M6 8.9v.3', 'stroke', 'M6 1.2l5.2 9.2H.8z'],
  external: ['M5 2.5H2.5v7h7V7M7 2h3v3M10 2L5.8 6.2', 'stroke'],
};

export function icon(name, size = 12) {
  const [d, mode, outline] = ICONS[name] ?? ICONS.info;
  const el = svg('svg', { width: size, height: size, viewBox: '0 0 12 12', 'aria-hidden': 'true', focusable: 'false' });
  if (outline) el.append(svg('path', { d: outline, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2, 'stroke-linejoin': 'round' }));
  el.append(mode === 'fill'
    ? svg('path', { d, fill: 'currentColor' })
    : svg('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  return el;
}

/** Links leaving the site: only https, opened in a new tab, and announced as such. */
export function external(href, label) {
  if (!/^https:\/\//.test(String(href ?? ''))) return document.createTextNode(label);
  return h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label, ' ', icon('external', 11), h('span', { class: 'sr-only' }, ' (opens in a new tab)'));
}

let liveTimer;
export function announce(message) {
  const live = document.getElementById('live');
  if (!live) return;
  clearTimeout(liveTimer);
  live.textContent = '';
  liveTimer = setTimeout(() => { live.textContent = message; }, 60);
}
