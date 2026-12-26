// A place in ah that a link names: the page's hash, the same one the app reads and writes
// (apps/ios AppLink.swift, Place). A session's view, side panel and message ride after a "?":
//
//     #<uid>, #<host>/<uid>                  a session (a peer's, relative to this host)
//     #<key>?view=terminal                   its terminal (or view=gui)
//     #<key>?panel=diff                      a panel open beside it
//     #<key>?m=<seq>                         a message: the transcript entry with that seq
//     #<key>?view=gui&panel=files&m=42       any of them together, in any order
//
// The rest (pages, Review's and Notes' own places) is the page's path, read by App.

/** The app's session surfaces (SceneSnapshot.Surface). */
export const LINK_VIEWS = ['gui', 'terminal'] as const;
/** The app's side panels (SceneSnapshot.Panel). */
export const LINK_PANELS = ['diff', 'files', 'chat', 'queue', 'snapshots', 'preview', 'stack'] as const;

export type LinkView = (typeof LINK_VIEWS)[number];
export type LinkPanel = (typeof LINK_PANELS)[number];

/** What a link asks of the session it opens; each only when the link names it. */
export type SessionPlace = { view?: LinkView; panel?: LinkPanel; message?: number };

/** A link's place, handed to the session it names (`key`, as the page's windows have it), `at` when. */
export type LinkPlace = SessionPlace & { key: string; at: number };

/**
 * How long a link's place waits for its session to open: a session that isn't there (ended, or
 * on a host not reached) must not take it whenever it's next opened, long after the link.
 */
export const LINK_PLACE_TTL = 10_000;

/** A hash's path (decoded, without "#") and the session options after its "?". */
export function readHash(hash: string): { path: string; place: SessionPlace } {
  let h = hash.startsWith('#') ? hash.slice(1) : hash;
  try {
    h = decodeURIComponent(h);
  } catch {}
  const at = h.indexOf('?');
  if (at < 0) return { path: h, place: {} };
  const options = new URLSearchParams(h.slice(at + 1));
  const place: SessionPlace = {};
  const view = options.get('view');
  if ((LINK_VIEWS as readonly string[]).includes(view ?? '')) place.view = view as LinkView;
  const panel = options.get('panel');
  if ((LINK_PANELS as readonly string[]).includes(panel ?? '')) place.panel = panel as LinkPanel;
  const m = options.get('m');
  if (m && /^\d+$/.test(m)) place.message = Number(m);
  return { path: h.slice(0, at), place };
}

/** A session key a link may name: "uid", or "host/uid" (and an old "@12" tmux window id). */
export const isSessionKey = (path: string) => /^(?:[\w.-]+\/)?(?:@\d+|[\w-]{4,40})$/.test(path);

/** Hands a session its place, before it opens or while it's open (Session.tsx takes it). */
export function handPlace(key: string, place: SessionPlace): void {
  const detail: LinkPlace = { key, ...place, at: Date.now() };
  try {
    sessionStorage.setItem('ah.linkPlace', JSON.stringify(detail));
  } catch {}
  window.dispatchEvent(new CustomEvent('ah:link-place', { detail }));
}
