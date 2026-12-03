// Running inside the owner's tracker app.
//
// In private mode the site can be shown in a frame by one other app. Which app
// that is, only the server knows: this page tells the server the address that
// is framing it and is told yes or no (/api/access). On a yes, that app decides
// who may look: it hands this page a short-lived pass, which goes with every
// data request, and it drives navigation; this page tells it which view is
// open. Messages are only accepted from, and only sent to, that app's own
// address. The person's sign-in to that app never comes here.

export const embed = {
  framed: window.parent !== window,
  parent: null, // address of the app framing this page, once the server has confirmed it is the tracker app
  token: '', // the pass
};

/** The address of the page that is showing this one in a frame, as the browser reports it. '' when it cannot be told. */
export function framingOrigin() {
  try {
    if (location.ancestorOrigins && location.ancestorOrigins.length) return location.ancestorOrigins[0];
    if (document.referrer) return new URL(document.referrer).origin;
  } catch { /* fall through */ }
  return '';
}

const handlers = { go: null };
const PASS = /^[A-Za-z0-9_-]{32,256}$/; // same shape as src/lib/access.mjs; anything else is ignored

/**
 * Call once the server has confirmed that `origin`, the address framing this page, is the tracker app.
 * From then on messages are taken from, and sent to, that address only.
 */
export function connectParent(origin) {
  if (!embed.framed || !origin || origin !== framingOrigin()) return false;
  embed.parent = origin;
  document.documentElement.classList.add('embed');
  window.addEventListener('message', (e) => {
    if (e.origin !== embed.parent || !e.data || typeof e.data !== 'object') return;
    const { type } = e.data;
    if (type === 'pt-token' && typeof e.data.token === 'string') embed.token = PASS.test(e.data.token) ? e.data.token : '';
    else if (type === 'pt-theme' && (e.data.theme === 'dark' || e.data.theme === 'light')) document.documentElement.dataset.theme = e.data.theme;
    else if (type === 'pt-go' && typeof e.data.route === 'string' && /^[A-Za-z0-9/._-]{0,60}$/.test(e.data.route)) handlers.go?.(e.data.route);
  });
  return true;
}

/**
 * Ask the tracker app for a pass. Resolves to '' when it does not answer or gives none.
 * The app has to ask its own server for one, so it gets a few seconds.
 * `again` says the pass in hand was just refused, so the app should make a new one.
 */
export function requestToken({ waitMs = 8000, again = false } = {}) {
  if (!embed.parent) return Promise.resolve('');
  return new Promise((resolve) => {
    const done = (token) => {
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      resolve(token);
    };
    const onMessage = (e) => {
      if (e.origin !== embed.parent || e.data?.type !== 'pt-token' || typeof e.data.token !== 'string') return;
      embed.token = PASS.test(e.data.token) ? e.data.token : '';
      done(embed.token);
    };
    const timer = setTimeout(() => done(''), waitMs);
    window.addEventListener('message', onMessage);
    window.parent.postMessage({ type: 'pt-token-request', again }, embed.parent);
  });
}

/** Tell the tracker app which view is open, so its own menu can follow. */
export function notifyRoute(nav) {
  if (embed.parent) window.parent.postMessage({ type: 'pt-route', route: nav ?? '' }, embed.parent);
}

export function onGo(fn) {
  handlers.go = fn;
}
