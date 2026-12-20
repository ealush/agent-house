// What a hub and a host that joined it say to each other (docs/spec/20-one-house.md, HSE-2).
// Pure: frames, their validation and the version they agree on. The sockets are hub.ts and
// runner.ts. This is between two servers of ours; clients never see it, and API_VERSION has
// nothing to do with it.

/** The runner protocol versions this build speaks. */
export const RUNNER_PROTOCOL = { min: 1, max: 1 } as const;
export type Range = { min: number; max: number };

/** Why a host's socket was closed (4000–4999 are ours). */
export const CLOSE = {
  /** It didn't introduce itself, or no protocol version is common to both. */
  incompatible: 4400,
  /** Its credential was revoked. */
  revoked: 4401,
  /** A newer connection of the same host took over. */
  replaced: 4409,
} as const;

/** The largest frame on a host's sockets. A message for an agent fits many times over. */
export const FRAME_MAX = 4 * 1024 * 1024;

export type HostAgent = { id: string; name: string; available: boolean };

/** What a host says of itself as it connects. */
export type HostInfo = {
  name: string;
  os: string;
  /** The joined host's checkout (short commit), or null. */
  version: string | null;
  features: Record<string, number>;
  agents: HostAgent[];
  /** The folders sessions may start in there (`ah join --root`), as it shows paths. */
  roots: string[];
};

export type Hello = { t: 'hello'; protocol: Range; info: HostInfo };
export type Welcome = { t: 'welcome'; protocol: number; hostId: string; generation: number; pingMs: number };
/** One operation asked of a host. `args` is the operation's own shape, checked by whoever runs it. */
export type Call = { t: 'call'; id: string; op: string; args: unknown };
export type Result = { t: 'result'; id: string; status: number; body: unknown };

/**
 * Everything that runs there now, whole: a later one replaces it, so one that couldn't be sent
 * is simply skipped. `epoch` is its tmux server: window numbers mean something only with it.
 */
export type Inventory = { t: 'state'; epoch: string; windows: Array<Record<string, unknown> & { uid: string; id: string }>; starting: string[] };

export type ToRunner = Welcome | Call;
export type ToHub = Hello | Result | Inventory;

/** The highest version both speak, or null. */
export function negotiate(a: Range, b: Range): number | null {
  const v = Math.min(a.max, b.max);
  return v >= Math.max(a.min, b.min) ? v : null;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, '').slice(0, max) : '');

/** A frame, or null when it isn't one (dropped, never thrown on). */
export function parseFrame(raw: string): ({ t: string } & Record<string, unknown>) | null {
  try {
    const v: unknown = JSON.parse(raw);
    return isObject(v) && typeof v.t === 'string' ? (v as { t: string }) : null;
  } catch {
    return null;
  }
}

/** A status a host named, as one HTTP has for an answer; else that one. */
export const statusOf = (v: unknown, or: number): number => (Number.isInteger(v) && (v as number) >= 200 && (v as number) <= 599 ? (v as number) : or);

/** A host's answer to a call, or null when it isn't one. Its status becomes a client's: one HTTP hasn't would end this process. */
export function parseResult(f: Record<string, unknown>): Result | null {
  if (typeof f.id !== 'string') return null;
  const status = statusOf(f.status, 0);
  return { t: 'result', id: f.id, ...(status ? { status, body: f.body } : { status: 502, body: { error: 'that host gave an answer that can’t be read' } }) };
}

/** A host's name as others see and type it (`--on <name>`). */
export function hostLabel(v: unknown): string {
  return text(v, 64).replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '');
}

const SESSION = /^[\w-]{1,40}$/;
/** More than this runs on no one machine; a longer list is cut. */
const WINDOWS_MAX = 500;
const TEXT_MAX = 64 * 1024;
const INT32 = 2 ** 31 - 1;

/**
 * What another machine says of a window, bounded: it goes to every client as it is. A link is
 * only ever a web address, as clients open it when it's clicked.
 */
function bounded(v: unknown, key = '', depth = 0): unknown {
  if (typeof v === 'string') return /^(?:url|links)$|Url$/.test(key) && !/^https?:\/\//i.test(v) ? undefined : v.slice(0, TEXT_MAX);
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v !== 'object' || v === null) return v;
  if (depth > 8) return undefined;
  if (Array.isArray(v)) return v.slice(0, WINDOWS_MAX).map((x) => bounded(x, key, depth + 1)).filter((x) => x !== undefined);
  return Object.fromEntries(Object.entries(v).slice(0, 200).map(([k, x]) => [k, bounded(x, k, depth + 1)]).filter(([, x]) => x !== undefined));
}

const REQUIRED = ['title', 'name', 'status', 'cwd', 'project', 'session', 'command'] as const;

/** One window, or null when it isn't one. What the session's row is made of has the types the database takes. */
function parseWindow(raw: unknown): Inventory['windows'][number] | null {
  if (!isObject(raw)) return null;
  const w = bounded(raw) as Record<string, unknown>;
  if (typeof w.uid !== 'string' || !SESSION.test(w.uid) || typeof w.id !== 'string' || !/^@\d{1,9}$/.test(w.id)) return null;
  if (!REQUIRED.every((k) => typeof w[k] === 'string')) return null;
  for (const k of ['createdAt', 'activity']) {
    if (typeof w[k] !== 'number' || w[k] < 0 || w[k] > INT32) return null;
    w[k] = Math.floor(w[k]);
  }
  for (const k of ['agent', 'harnessId', 'model']) if (w[k] !== undefined && w[k] !== null && typeof w[k] !== 'string') return null;
  return w as Inventory['windows'][number];
}

/** A host's account of what it runs, checked as far as the hub relies on it; null when it isn't one. */
export function parseInventory(f: Record<string, unknown> | null): Inventory | null {
  if (!f || f.t !== 'state' || !Array.isArray(f.windows) || !Array.isArray(f.starting) || typeof f.epoch !== 'string') return null;
  const windows = f.windows.slice(0, WINDOWS_MAX).map(parseWindow).filter((w) => w !== null);
  return { t: 'state', epoch: f.epoch.slice(0, 80), windows, starting: f.starting.slice(0, WINDOWS_MAX).filter((u): u is string => typeof u === 'string' && SESSION.test(u)) };
}

/** The hello of a connecting host, every field checked and bounded; null when it isn't one. */
export function parseHello(frame: Record<string, unknown> | null): Hello | null {
  if (!frame || frame.t !== 'hello' || !isObject(frame.protocol) || !isObject(frame.info)) return null;
  const { min, max } = frame.protocol;
  if (!Number.isInteger(min) || !Number.isInteger(max)) return null;
  const info = frame.info;
  const features: Record<string, number> = {};
  if (isObject(info.features)) for (const [k, v] of Object.entries(info.features).slice(0, 200)) if (typeof v === 'number') features[k.slice(0, 64)] = v;
  const agents = (Array.isArray(info.agents) ? info.agents : []).slice(0, 100).filter(isObject).map((a) => ({ id: text(a.id, 48), name: text(a.name, 80), available: a.available === true }));
  return {
    t: 'hello',
    protocol: { min: min as number, max: max as number },
    info: {
      name: hostLabel(info.name),
      os: text(info.os, 40),
      version: text(info.version, 40) || null,
      features,
      agents: agents.filter((a) => a.id),
      roots: (Array.isArray(info.roots) ? info.roots : []).slice(0, 50).map((r) => text(r, 1024)).filter(Boolean),
    },
  };
}
