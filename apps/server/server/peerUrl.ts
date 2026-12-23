// Apart from peers.ts, which needs a package: `ah doctor` runs in a checkout with none installed yet.
/** Peers are reached over https (their own `tailscale serve`), or loopback http for local setups/tests. */
export function peerUrlAllowed(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname));
  } catch {
    return false;
  }
}
