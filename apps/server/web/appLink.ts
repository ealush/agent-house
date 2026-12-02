// The app's own link to a place in ah (apps/ios AppLink.swift); the web's is its hash (place.ts).

/**
 * The app's link to the same place (AppLink.appURL): the host by its full name, the hash's path as
 * the link's path and its options as the query ("agenthub://desk.tail1234.ts.net/a1b2c3?m=42").
 */
export function appLink(host: string, hash: string): string {
  const h = hash.startsWith('#') ? hash.slice(1) : hash;
  const at = h.indexOf('?');
  return `agenthub://${host}/${at < 0 ? h : `${h.slice(0, at)}?${h.slice(at + 1)}`}`;
}
