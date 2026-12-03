// Hash routing: #/insiders?side=buy. The part after "?" holds a view's filter
// and sort state so a filtered table can be bookmarked or shared.

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

export function parseHash(hash = location.hash) {
  const raw = hash.startsWith('#/') ? hash.slice(1) : '/';
  const cut = raw.indexOf('?');
  const pathPart = cut === -1 ? raw : raw.slice(0, cut);
  const parts = pathPart.split('/').filter(Boolean).map(safeDecode);
  return { path: `/${parts.join('/')}`, parts, query: new URLSearchParams(cut === -1 ? '' : raw.slice(cut + 1)) };
}

function queryString(params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v == null || v === '' || v === false) continue;
    q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** href('/stock/BRK.B') -> "#/stock/BRK.B"; href('/insiders', { side: 'buy' }) -> "#/insiders?side=buy" */
export function href(path, params) {
  const clean = path.split('/').filter(Boolean).map(encodeURIComponent).join('/');
  return `#/${clean}${queryString(params)}`;
}

/** Record the current view's state in the address bar without re-rendering the page. */
export function replaceQuery(params) {
  const { parts } = parseHash();
  history.replaceState(null, '', href(`/${parts.join('/')}`, params));
}
