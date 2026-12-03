// App shell: routing, navigation state, the sample-data banner, search and the
// light/dark switch. Each page lives in views/<name>.js and is loaded on demand.

import { h, clear, announce, icon } from './dom.js';
import { init, site, load } from './data.js';
import { parseHash, href } from './router.js';
import { installGlossary, hideTip, emptyState } from './ui.js';
import { embed, notifyRoute, onGo } from './embed.js';

const ROUTES = [
  { nav: 'dashboard', match: (p) => p.length === 0, view: () => import('./views/dashboard.js') },
  { nav: 'investors', match: (p) => p.length === 1 && p[0] === 'investors', view: () => import('./views/investors.js') },
  { nav: 'investors', match: (p) => p.length === 2 && p[0] === 'investor', view: () => import('./views/investor.js') },
  { nav: 'stocks', match: (p) => p.length === 1 && p[0] === 'stocks', view: () => import('./views/stocks.js') },
  { nav: 'stocks', match: (p) => p.length === 2 && p[0] === 'stock', view: () => import('./views/stock.js') },
  { nav: 'insiders', match: (p) => p.length === 1 && p[0] === 'insiders', view: () => import('./views/insiders.js') },
  { nav: 'congress', match: (p) => p.length === 1 && p[0] === 'congress', view: () => import('./views/congress.js') },
  { nav: 'about', match: (p) => p.length === 1 && p[0] === 'about', view: () => import('./views/about.js') },
];

const $ = (id) => document.getElementById(id);
const view = $('view');
const main = $('main');
let token = 0;
let firstLoad = true;

function setNav(name) {
  for (const a of document.querySelectorAll('.nav a')) {
    if (a.dataset.nav === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}

function notFound() {
  return {
    title: 'Page not found',
    node: h('div', null,
      h('div', { class: 'page-head' }, h('h1', null, 'That page does not exist')),
      h('p', null, 'The address may be mistyped. ', h('a', { href: '#/' }, 'Go to the dashboard'), '.')),
  };
}

/** Private mode without a valid sign-in: no data, no sample data, just where to go. */
function locked() {
  const info = site.locked ?? {};
  const why = {
    unavailable: 'The tracker app could not be asked about this visit just now. Try again in a moment.',
    misconfigured: 'Private mode is not set up correctly on this site, so no data is shown.',
  }[info.error] ?? 'It opens from inside its owner\'s tracker app, for the people that app lets in.';
  // Inside the tracker app's own frame the useful thing is to ask again. Anywhere else there is nothing to offer:
  // the page does not know, and is not told, where the tracker app lives.
  let action = null;
  if (embed.parent) {
    const retry = h('button', { type: 'button', class: 'btn' }, 'Try again');
    retry.addEventListener('click', () => location.reload());
    action = h('p', null, retry);
  }
  return {
    title: 'Private',
    node: h('div', null,
      h('div', { class: 'page-head' }, h('h1', null, 'This site is private'), h('p', { class: 'lede' }, why)),
      action),
  };
}

function failed(err) {
  const retry = h('button', { type: 'button', class: 'btn' }, 'Try again');
  retry.addEventListener('click', navigate);
  return h('div', null,
    h('div', { class: 'page-head' }, h('h1', null, 'This page could not be loaded')),
    h('div', { class: 'panel' }, emptyState(
      err?.name === 'LoadError' ? 'The data request did not complete.' : 'Something went wrong while building this page.',
      'Check your connection, then try again.')),
    h('p', { class: 'section' }, retry));
}

async function navigate() {
  const mine = ++token;
  const route = parseHash();
  const match = ROUTES.find((r) => r.match(route.parts));
  hideTip();
  setNav(match?.nav);
  const slow = setTimeout(() => {
    if (mine === token) clear(view).append(h('p', { class: 'loading' }, 'Loading the latest filings on file.'));
  }, 300);
  try {
    await init();
    document.documentElement.classList.toggle('locked', site.mode === 'locked');
    const result = site.mode === 'locked' ? locked() : match ? await (await match.view()).render(route) : notFound();
    if (mine !== token) return;
    clearTimeout(slow);
    clear(view).append(result.node);
    document.title = result.title ? `${result.title} – Paper Trail` : 'Paper Trail';
    notifyRoute(match?.nav);
    if (!firstLoad) {
      window.scrollTo(0, 0);
      main.focus({ preventScroll: true });
      announce(`${result.title ?? 'Page'} loaded.`);
    }
  } catch (err) {
    if (mine !== token) return;
    clearTimeout(slow);
    console.error(err);
    clear(view).append(failed(err));
    document.title = 'Could not load – Paper Trail';
  } finally {
    if (mine === token) firstLoad = false;
  }
}

function renderBanner() {
  const el = clear($('banner'));
  el.hidden = site.mode !== 'sample';
  if (el.hidden) return;
  const why = {
    empty: 'The live feeds are set up but have not finished a first refresh, so sample data is shown for now.',
    forced: 'You opened the sample view; remove "?sample=1" from the address to return to live data.',
    static: 'Live feeds are not connected on this copy of the site.',
  }[site.reason] ?? '';
  el.append(h('div', { class: 'banner' }, h('div', { class: 'wrap' }, icon('warn', 16), h('p', null,
    h('strong', null, 'Sample data. '),
    'Every company, person, holding, trade and price shown is invented so the layout can be reviewed. The investor names are the real default list, but the portfolios shown for them here are made up. ',
    why, ' ', h('a', { href: href('/about') }, 'About the data')))));
}

/* ---------- search (combobox with a listbox popup) ---------- */

function setupSearch() {
  const input = $('search-input');
  const list = $('search-list');
  let index = null;
  let items = [];
  let active = -1;

  const close = () => {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  };

  const go = (item) => {
    close();
    input.value = '';
    location.hash = item.href;
  };

  const mark = () => {
    [...list.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
    if (active >= 0) {
      input.setAttribute('aria-activedescendant', `search-opt-${active}`);
      list.children[active]?.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  };

  async function update() {
    const q = input.value.trim();
    if (!q) { close(); return; }
    index ??= load('13f/search.json').catch(() => null);
    const doc = await index;
    if (input.value.trim() !== q) return;
    const upper = q.toUpperCase();
    const lower = q.toLowerCase();
    const found = [];
    for (const [t, name] of doc?.stocks ?? []) {
      const nm = String(name ?? '').toLowerCase();
      const score = t === upper ? 0 : String(t).startsWith(upper) ? 1 : nm.startsWith(lower) ? 2 : nm.includes(lower) ? 3 : -1;
      if (score >= 0) found.push({ score, kind: 'Stock', main: t, sub: name ?? '', href: href(`/stock/${t}`) });
    }
    for (const [cik, label] of doc?.investors ?? []) {
      const l = String(label).toLowerCase();
      const score = l.startsWith(lower) ? 1 : l.includes(lower) ? 3 : -1;
      if (score >= 0) found.push({ score, kind: 'Investor', main: label, sub: '', href: href(`/investor/${cik}`) });
    }
    found.sort((a, b) => a.score - b.score || String(a.main).localeCompare(String(b.main)));
    items = found.slice(0, 8);
    // A ticker that no tracked investor holds can still have insider or congressional trades.
    if (/^[A-Za-z][A-Za-z0-9.-]{0,7}$/.test(q) && !items.some((i) => i.kind === 'Stock' && i.main === upper)) {
      items.push({ kind: 'Ticker', main: upper, sub: 'Open this ticker', href: href(`/stock/${upper}`) });
    }
    clear(list);
    if (!items.length) {
      list.append(h('li', { class: 'empty', role: 'presentation' }, 'No stock or investor matches. Try a ticker or part of a name.'));
    } else {
      items.forEach((item, i) => {
        const li = h('li', { role: 'option', id: `search-opt-${i}`, 'aria-selected': 'false' },
          h('strong', null, item.main), item.sub ? h('span', { class: 'muted small' }, item.sub) : null, h('span', { class: 'kind' }, item.kind));
        li.addEventListener('mousedown', (e) => { e.preventDefault(); go(item); });
        list.append(li);
      });
    }
    active = -1;
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    mark();
  }

  input.addEventListener('input', update);
  input.addEventListener('focus', () => { if (input.value.trim()) update(); });
  input.addEventListener('blur', () => setTimeout(close, 120));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!list.hidden) { e.preventDefault(); close(); }
      return;
    }
    if (list.hidden || !items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); active = (active + 1) % items.length; mark(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = (active - 1 + items.length) % items.length; mark(); }
    else if (e.key === 'Enter') { e.preventDefault(); go(items[Math.max(0, active)]); }
  });
}

/* ---------- light / dark ---------- */

function setupTheme() {
  const button = $('theme-toggle');
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  const current = () => document.documentElement.dataset.theme || (system.matches ? 'dark' : 'light');
  const label = () => button.setAttribute('aria-label', current() === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
  button.addEventListener('click', () => {
    const next = current() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('pt-theme', next); } catch { /* storage unavailable: the choice lasts for this visit */ }
    label();
    announce(`${next === 'dark' ? 'Dark' : 'Light'} mode on.`);
  });
  system.addEventListener('change', label);
  label();
}

/* ---------- start ---------- */

document.querySelector('.skip')?.addEventListener('click', (e) => {
  e.preventDefault(); // "#main" must not be read as a route
  main.focus();
  main.scrollIntoView();
});

// Inside the tracker app, its menu drives navigation. The app has already made the history step for its own
// menu choice, so this page moves without adding a second one (Back then undoes the choice in one press).
onGo((route) => { location.replace(`#/${route.replace(/^\/+/, '')}`); });

installGlossary();
setupTheme();
setupSearch();
window.addEventListener('hashchange', navigate);
init().then(renderBanner, renderBanner);
navigate();
