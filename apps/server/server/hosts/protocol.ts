// What a hub and a host that joined it say to each other (docs/spec/20-one-house.md, HSE-2).
// Pure: frames, their validation and the version they agree on. The sockets are hub.ts and
// runner.ts. This is between two servers of ours; clients never see it, and API_VERSION has
// nothing to do with it.
import { continuedAs, INT32, parseWindow, text as plain } from './window.ts';
import type { Interrupted } from '../interruptions.ts';
import { continuedOf } from '../continued.ts';
import { TURNS, type Own, type Went } from '../jobs/turn.ts';
import type { HistoryItem } from '../sessions.ts';
import { parseOffers, type HostPreset } from './offers.ts';
import type { BriefingPush } from './briefingProtocol.ts';

/** The runner protocol versions this build speaks. 2: a host passes on what its sessions ask of the hub, and its hub says who a message is from. */
export const RUNNER_PROTOCOL = { min: 1, max: 2 } as const;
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
  /** Its whole commit: what its hub compares with the one a House update moves to. Absent from a host before #763. */
  commit?: string | null;
  /** Whether its own config lets its hub update it (`updatesFromHub`). */
  updates?: boolean;
  /** How its last update went, as its Version says (server/update.ts LastUpdate), without the log. */
  lastUpdate?: HostLastUpdate | null;
  /** What it can start, by its own CLIs and config: models, efforts, modes, defaults, versions. Absent from a host too old to say. */
  presets?: HostPreset[];
};

export type HostLastUpdate = { phase: string; from: string; to: string; at: number; reason: string | null };

export type Hello = { t: 'hello'; protocol: Range; info: HostInfo };
/** What it says of itself has changed since its hello (a CLI installed or updated): all of it again. A hub too old for this ignores it. */
export type InfoFrame = { t: 'info'; info: HostInfo };
/** `run`: this run of the hub, new each time it starts. Absent from a hub too old for one. */
export type Welcome = { t: 'welcome'; protocol: number; hostId: string; generation: number; pingMs: number; run?: string };
/** One operation asked of a host. `args` is the operation's own shape, checked by whoever runs it. */
export type Call = { t: 'call'; id: string; op: string; args: unknown };
export type Result = { t: 'result'; id: string; status: number; body: unknown };

/**
 * Everything that runs there now, whole: a later one replaces it, so one that couldn't be sent
 * is simply skipped. `epoch` is its tmux server: window numbers mean something only with it.
 * `now`: its own clock as it said this (epoch seconds), which every time in it is by; absent from
 * a host too old to say.
 */
export type Inventory = { t: 'state'; epoch: string; windows: Array<Record<string, unknown> & { uid: string; id: string }>; starting: string[]; past?: Past[]; now?: number };

/**
 * What was said in a conversation after some point: how far it is now, the messages to the agent, its replies.
 * `own`: where the one message asked about stands and what came after it; null: it isn't there. Absent from a
 * host too old to say. `gone`: its agent isn't in its window any more. `went`: how far that message got; absent
 * from a host too old to say.
 */
export type Said = { size: number; user: string[]; replies: Array<{ text: string; at: number }>; own?: Own | null; gone?: true; went?: Went };

/** A host's word on that one message; undefined when it says nothing ah can read, as from one too old to say. */
export function parseOwn(v: unknown): Own | null | undefined {
  if (v === null) return null;
  if (!isObject(v) || !(v.at === null || (Number.isInteger(v.at) && (v.at as number) >= 0))) return undefined;
  const r = isObject(v.reply) && typeof v.reply.text === 'string' ? { text: v.reply.text, at: typeof v.reply.at === 'number' ? v.reply.at : 0 } : null;
  const turn = TURNS.find((t) => t === v.turn);
  if (!turn) return undefined;
  return { at: v.at as number | null, turn, ...(r ? { reply: r } : {}), ...(v.shared === true ? { shared: true } : {}), ...(v.over === true ? { over: true } : {}), ...(v.moved === true ? { moved: true } : {}) };
}

/** What a host says of one that ended there, beyond what the hub keeps of it: only those with something to say. */
export type Past = Pick<HistoryItem, 'worktree' | 'fork' | 'continued'> & { uid: string; interrupted: (Interrupted & { queued: number; reviving: boolean }) | null };

/** What a session there asks of the hub (asks.ts), and its answer. `stream`: the socket to open for it instead. */
/**
 * `again`: asked before under this id, this many milliseconds ago, and the answer didn't come. `under`:
 * the hub's `run` it was first asked under, empty when that hub had none; absent from a host too old to say.
 */
export type AskFrame = { t: 'ask'; id: string; uid: string; method: string; path: string; body: string | null; again?: number; under?: string };
export type Answer = { t: 'answer'; id: string; status: number; body: unknown; stream?: string };

export type ToRunner = Welcome | Call | Answer;
export type ToHub = Hello | InfoFrame | Result | Inventory | AskFrame | BriefingPush;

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

/** What a host says in a socket's last word, once it has what it was sent; null when it isn't an answer. */
export function parseAnswer(raw: string): { status: number; body: unknown } | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {}
  return v && typeof v === 'object' ? { status: statusOf((v as { status?: unknown }).status, 502), body: (v as { body?: unknown }).body } : null;
}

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

const CAUSES = ['tmux_server', 'host_restart', 'window'] as const;
const count = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= INT32;

function parsePast(raw: unknown): Past | null {
  if (!isObject(raw)) return null;
  const p = raw;
  if (typeof p.uid !== 'string' || !SESSION.test(p.uid)) return null;
  const fork = isObject(p.fork) && typeof p.fork.parentTitle === 'string' ? { parentTitle: plain(p.fork.parentTitle) as string } : null;
  const i = isObject(p.interrupted) ? p.interrupted : null;
  const cause = CAUSES.find((c) => c === i?.cause);
  const failed = isObject(i?.failed) && count(i.failed.at) && typeof i.failed.error === 'string' ? { at: Math.floor(i.failed.at), error: i.failed.error.slice(0, 300) } : null;
  return {
    uid: p.uid,
    worktree: (plain(p.worktree) as string | undefined) ?? null,
    fork,
    continued: continuedOf({ meta: { 'ah.continued': continuedAs(p.continued) } }),
    interrupted:
      i && cause && count(i.at) && count(i.lastSeenAt) && typeof i.incident === 'string' && /^[\w-]{1,40}$/.test(i.incident) && typeof i.lastStatus === 'string'
        ? { cause, at: Math.floor(i.at), lastSeenAt: Math.floor(i.lastSeenAt), incident: i.incident, lastStatus: i.lastStatus.slice(0, 40), midTurn: i.midTurn === true, queued: count(i.queued) ? Math.floor(i.queued) : 0, reviving: i.reviving === true, ...(failed ? { failed } : {}) }
        : null,
  };
}

/** A host's account of what it runs, checked as far as the hub relies on it; null when it isn't one. */
export function parseInventory(f: Record<string, unknown> | null): Inventory | null {
  if (!f || f.t !== 'state' || !Array.isArray(f.windows) || !Array.isArray(f.starting) || typeof f.epoch !== 'string') return null;
  // One of each: clients know a session by its uid, and can't read a list that has it twice.
  const seen = new Set<string>();
  const windows = f.windows.slice(0, WINDOWS_MAX).map(parseWindow).filter((w) => w !== null).filter((w) => !seen.has(w.uid) && seen.add(w.uid));
  const past = (Array.isArray(f.past) ? f.past : []).slice(0, WINDOWS_MAX).map(parsePast).filter((p) => p !== null);
  return { t: 'state', epoch: f.epoch.slice(0, 80), windows, ...(past.length ? { past } : {}), ...(count(f.now) ? { now: Math.floor(f.now) } : {}), starting: f.starting.slice(0, WINDOWS_MAX).filter((u): u is string => typeof u === 'string' && SESSION.test(u)) };
}

/** The hello of a connecting host, every field checked and bounded; null when it isn't one. */
export function parseHello(frame: Record<string, unknown> | null): Hello | null {
  if (!frame || frame.t !== 'hello' || !isObject(frame.protocol) || !isObject(frame.info)) return null;
  const { min, max } = frame.protocol;
  if (!Number.isInteger(min) || !Number.isInteger(max)) return null;
  return { t: 'hello', protocol: { min: min as number, max: max as number }, info: parseInfo(frame.info) };
}

/** What a host says of itself, every field checked and bounded. */
export function parseInfo(info: Record<string, unknown>): HostInfo {
  const features: Record<string, number> = {};
  if (isObject(info.features)) for (const [k, v] of Object.entries(info.features).slice(0, 200)) if (typeof v === 'number') features[k.slice(0, 64)] = v;
  const agents = (Array.isArray(info.agents) ? info.agents : []).slice(0, 100).filter(isObject).map((a) => ({ id: text(a.id, 48), name: text(a.name, 80), available: a.available === true }));
  const presets = parseOffers(info.presets);
  return {
    name: hostLabel(info.name),
    os: text(info.os, 40),
    version: text(info.version, 40) || null,
    features,
    agents: agents.filter((a) => a.id),
    roots: (Array.isArray(info.roots) ? info.roots : []).slice(0, 50).map((r) => text(r, 1024)).filter(Boolean),
    ...(typeof info.commit === 'string' && /^[0-9a-f]{40}$/.test(info.commit) ? { commit: info.commit } : {}),
    ...(typeof info.updates === 'boolean' ? { updates: info.updates } : {}),
    ...(isObject(info.lastUpdate) ? { lastUpdate: lastUpdateOf(info.lastUpdate) } : {}),
    ...(presets ? { presets } : {}),
  };
}

const sha = (v: unknown) => (typeof v === 'string' && /^[0-9a-f]{40}$/.test(v) ? v : '');

/** A host's last update as it said it: what a Version row shows, bounded. */
function lastUpdateOf(v: Record<string, unknown>): HostLastUpdate | null {
  const at = typeof v.at === 'number' && Number.isFinite(v.at) ? v.at : 0;
  const out = { phase: text(v.phase, 40), from: sha(v.from), to: sha(v.to), at, reason: typeof v.reason === 'string' ? v.reason.replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '').slice(0, 4000) : null };
  return out.phase && out.from && out.to ? out : null;
}
