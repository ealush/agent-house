// The WebAuthn helper loads only when a passkey is created or used, not with every page.
const webauthn = () => import('@simplewebauthn/browser');
import { deviceName } from './api.ts';
import { clearFeedCache } from './gui/feedCache.ts';
import { settleDrafts } from './useDraftSync.ts';
import { clearWords, keptCount } from './words.ts';

export type AuthStatus = { enabled: boolean; enrolled: boolean; authenticated: boolean; password: boolean };

export type Overview = {
  passkeys: Array<{ id: string; label: string; rpID: string; createdAt: number; lastUsedAt: number }>;
  sessions: Array<{ id: string; label: string; via: string; createdAt: number; lastSeenAt: number; expiresAt: number; current: boolean }>;
  tokens: Array<{ id: string; name: string; createdAt: number; lastUsedAt: number }>;
  /** The app's devices (iPhone, iPad, Mac): each a key enrolled with a setup code. Older hosts send none. */
  devices?: Array<{ id: string; label: string; createdAt: number; lastUsedAt: number; current: boolean }>;
  password: boolean;
  /** false when the host's config turns sign-in off. */
  enabled: boolean;
  idleHours: number;
  maxDays: number;
  audit: Array<{ at: string; event: string; [k: string]: unknown }>;
  /** Where another device opens ah: the https name Tailscale Serve publishes it at, null when it doesn't. */
  address?: string | null;
};

async function call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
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

/** "iPhone · Safari": how this device appears in the signed-in list. */
export function deviceLabel(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'browser';
  return `${deviceName()} · ${browser}`;
}

/** Passkeys need WebAuthn and a domain name (the https://….ts.net address, or localhost). `here`: why, on Security itself. */
export function passkeysAvailable(): { ok: boolean; why?: string; here?: string } {
  if (typeof window.PublicKeyCredential !== 'function') return { ok: false, why: "This browser can't use passkeys." };
  const signedIn = 'a signed-in device shows it under Security';
  if (!window.isSecureContext) {
    const open = 'Passkeys need https. Open ah through its https://….ts.net address';
    return { ok: false, why: `${open}: ${signedIn}, and on its machine \`ah setup tailscale\` prints it.`, here: `${open}: on its machine \`ah setup tailscale\` prints it.` };
  }
  if (/^[\d.]+$/.test(location.hostname)) {
    // The server listens on 127.0.0.1 and says so: on its own machine, the same page by name works.
    if (location.hostname.startsWith('127.')) return { ok: false, why: `Passkeys need a name, not an IP. Open http://localhost${location.port ? `:${location.port}` : ''} instead.` };
    const open = 'Passkeys need a name, not an IP. Open its https://….ts.net address instead';
    return { ok: false, why: `${open}: ${signedIn}.`, here: `${open}.` };
  }
  return { ok: true };
}

export const authApi = {
  /** Asked first on every launch: a host that doesn't answer in 8 s is taken as out of reach. */
  status: () => call<AuthStatus>('GET', '/api/auth/status', undefined, AbortSignal.timeout(8000)),

  /** Creates a passkey for this device: with a host-issued setup code, or while signed in. */
  async addPasskey(code?: string, label = deviceLabel()) {
    const { challengeId, options } = await call<{ challengeId: string; options: never }>('POST', '/api/auth/register/options', { code });
    const response = await (await webauthn()).startRegistration({ optionsJSON: options });
    await call('POST', '/api/auth/register/verify', { challengeId, response, label });
  },

  async signIn(label = deviceLabel()) {
    const { challengeId, options } = await call<{ challengeId: string; options: never }>('POST', '/api/auth/login/options');
    const response = await (await webauthn()).startAuthentication({ optionsJSON: options });
    await call('POST', '/api/auth/login/verify', { challengeId, response, label });
  },

  /**
   * The same sign-in, offered in a field's autofill (conditional mediation): the passkey shows
   * among the suggestions while you're in the master-password field, and picking it signs in.
   * Resolves false where the browser can't offer it; stays pending until a passkey is picked.
   * Asking for the passkey another way (Unlock with passkey) cancels it.
   */
  async autofill(label = deviceLabel()): Promise<boolean> {
    const lib = await webauthn();
    if (!(await lib.browserSupportsWebAuthnAutofill())) return false;
    const { challengeId, options } = await call<{ challengeId: string; options: never }>('POST', '/api/auth/login/options');
    const response = await lib.startAuthentication({ optionsJSON: options, useBrowserAutofill: true });
    await call('POST', '/api/auth/login/verify', { challengeId, response, label });
    return true;
  },

  /** The autofill offer withdrawn (its field went). */
  stopAutofill: () => void webauthn().then((lib) => lib.WebAuthnAbortService.cancelCeremony(), () => {}),

  /** The passkey helper fetched ahead, so a tap on Unlock doesn't wait for it. */
  prepare: () => void webauthn().catch(() => {}),

  passwordSignIn: (password: string, label = deviceLabel()) => call('POST', '/api/auth/password/login', { password, label }),
  /** `sure`: asked where words here would be deleted, not on the host. False when it was called off. */
  async signOut(sure: (words: number) => Promise<boolean>) {
    // What you've written goes to the host while it still can, then off this device.
    await settleDrafts(2000);
    const left = keptCount();
    if (left && !(await sure(left))) return false;
    clearWords();
    await clearFeedCache();
    await call('POST', '/api/auth/logout');
    return true;
  },
  overview: () => call<Overview>('GET', '/api/auth/overview'),
  newCode: () => call<{ code: string; ttlMinutes: number }>('POST', '/api/auth/code'),
  revoke: (id: string) => call('DELETE', `/api/auth/sessions/${encodeURIComponent(id)}`),
  signOutEverywhere: () => call('POST', '/api/auth/signout-all'),
  removePasskey: (id: string) => call('DELETE', `/api/auth/passkeys/${encodeURIComponent(id)}`),
  /** An app device's key deleted, and every sign-in it made ended. */
  removeDevice: (id: string) => call('DELETE', `/api/auth/devices/${encodeURIComponent(id)}`),
  removeToken: (id: string) => call('DELETE', `/api/auth/tokens/${encodeURIComponent(id)}`),
  /** An API token for a script or tool: its secret, shown once (the host keeps only its hash). */
  newToken: (name: string) => call<{ token: string }>('POST', '/api/auth/tokens', { name }),
};

/** WebAuthn errors are cryptic; say what actually happened. */
export function explain(err: unknown): string {
  const e = err as Error;
  if (e?.name === 'NotAllowedError') return 'Cancelled, or the passkey prompt timed out.';
  if (e?.name === 'InvalidStateError') return 'This device already has a passkey for ah. Sign in with it instead.';
  return e?.message ?? String(err);
}
