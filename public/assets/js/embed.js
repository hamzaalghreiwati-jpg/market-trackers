// Running inside the owner's tracker app.
//
// In private mode the site can be shown in a frame by one other app (named by
// the server in /api/access). That app hands over the visitor's sign-in and
// drives navigation; this page tells it which view is open. Messages are only
// accepted from, and only sent to, that app's own address.

export const embed = {
  framed: window.parent !== window,
  parent: null, // origin of the app allowed to frame this page, once confirmed
  token: '',
};

/** The tracker app itself, or one of its Netlify deploy previews. Same rule as src/lib/access.mjs. */
export function parentAllowed(origin, trackerOrigin) {
  if (!origin || !trackerOrigin) return false;
  if (origin === trackerOrigin) return true;
  const host = trackerOrigin.replace(/^https:\/\//, '');
  if (!host.endsWith('.netlify.app')) return false;
  const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^https://deploy-preview-\\d+--${escaped}$`).test(origin);
}

function framingOrigin() {
  try {
    if (location.ancestorOrigins && location.ancestorOrigins.length) return location.ancestorOrigins[0];
    if (document.referrer) return new URL(document.referrer).origin;
  } catch { /* fall through */ }
  return '';
}

const handlers = { go: null };

/** Call once the server has said which app may frame this page. Returns true when that app is the one framing it. */
export function connectParent(trackerOrigin) {
  if (!embed.framed) return false;
  const origin = framingOrigin();
  if (!parentAllowed(origin, trackerOrigin)) return false;
  embed.parent = origin;
  document.documentElement.classList.add('embed');
  window.addEventListener('message', (e) => {
    if (e.origin !== embed.parent || !e.data || typeof e.data !== 'object') return;
    const { type } = e.data;
    if (type === 'pt-token' && typeof e.data.token === 'string') embed.token = e.data.token;
    else if (type === 'pt-theme' && (e.data.theme === 'dark' || e.data.theme === 'light')) document.documentElement.dataset.theme = e.data.theme;
    else if (type === 'pt-go' && typeof e.data.route === 'string' && /^[A-Za-z0-9/._-]{0,60}$/.test(e.data.route)) handlers.go?.(e.data.route);
  });
  return true;
}

/** Ask the tracker app for the visitor's current sign-in. Resolves to '' when it does not answer. */
export function requestToken(waitMs = 5000) {
  if (!embed.parent) return Promise.resolve('');
  return new Promise((resolve) => {
    const done = (token) => {
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      resolve(token);
    };
    const onMessage = (e) => {
      if (e.origin !== embed.parent || e.data?.type !== 'pt-token' || typeof e.data.token !== 'string') return;
      embed.token = e.data.token;
      done(embed.token);
    };
    const timer = setTimeout(() => done(''), waitMs);
    window.addEventListener('message', onMessage);
    window.parent.postMessage({ type: 'pt-token-request' }, embed.parent);
  });
}

/** Tell the tracker app which view is open, so its own menu can follow. */
export function notifyRoute(nav) {
  if (embed.parent) window.parent.postMessage({ type: 'pt-route', route: nav ?? '' }, embed.parent);
}

export function onGo(fn) {
  handlers.go = fn;
}
