// Whether this device is signed in: asked before anything of the page mounts (main.tsx). Signing in and
// Security's own calls are auth.ts, which loads with them.
export type AuthStatus = { enabled: boolean; enrolled: boolean; authenticated: boolean; password: boolean };

export async function authCall<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, {
    method,
    signal,
    headers: method === 'GET' ? {} : { 'content-type': 'application/json', 'x-ah': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? res.statusText);
  return json as T;
}

/** Asked first on every launch: a host that doesn't answer in 8 s is taken as out of reach. */
export const authStatus = () => authCall<AuthStatus>('GET', '/api/auth/status', undefined, AbortSignal.timeout(8000));
