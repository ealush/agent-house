// What can be asked of a session on another host (docs/spec/20-one-house.md, HSE-3): the whole
// list, by name. The hub turns a client's request into one of these, decides who may, and sends
// the name with the session's uid; the runner turns the name back into its own route for its own
// session. Nothing else crosses: a request that isn't here is refused, on both ends.
import { programName } from '../program.ts';
import type { ControlAction } from '../supervision.ts';

/** A feature of the host's ah (features.ts), from a version on, and what it's for, in words. */
export type Needs = { feature: string; version: number; what: string };
const there = (version: number, what: string): Needs => ({ feature: 'multiHostExecution', version, what });

/** Whether a host that announces `features` has it. One that announced nothing isn't second-guessed. */
export const has = (features: Record<string, number> | undefined, needs: Needs | undefined): boolean => !needs || !features || !Object.keys(features).length || (features[needs.feature] ?? 0) >= needs.version;

export type Operation = {
  name: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** After `/api/sessions/:uid/`; its groups are the operation's `parts`. */
  path: RegExp;
  /** What the hub's supervision rules call it; null for reading. */
  action: ControlAction | null;
  /** The hub's audit event; null for reading. */
  audit: string | null;
  /** Answered over a socket of its own: long-lived, or as large as a diff. */
  stream?: boolean;
  /** About one of its subagents, the only part: its transcript is beside its parent's, there. */
  child?: boolean;
  /** Makes another session, which the hub names before it's asked: a copy, this one again, or one that carries on from it. */
  makes?: 'fork' | 'relaunch' | 'continue';
  /** Its path after `/api/sessions/:uid/`, from its parts. Without it, its name is. */
  at?: (parts: string[]) => string;
  /** What a host's ah has to announce for it; without it, every joined host has it. */
  needs?: Needs;
  /** Its whole path there, when it isn't one of a session's. */
  route?: (uid: string, parts: string[]) => string;
};

const conversation = (uid: string) => `/api/portable/conversations/${uid}`;
/** A continuation, by the id its machine gave it (`lk-…`). */
const LINK = '(lk-[0-9a-f]{8})';

export const OPERATIONS: readonly Operation[] = [
  { name: 'answer', method: 'POST', path: /^answer$/, action: 'answer', audit: 'session.answer' },
  { name: 'choose', method: 'POST', path: /^choose$/, action: 'choose', audit: 'session.choose' },
  { name: 'gate', method: 'POST', path: /^gate$/, action: 'gate', audit: 'session.gate' },
  { name: 'questions', method: 'POST', path: /^questions$/, action: 'questions', audit: 'session.questions' },
  { name: 'interrupt', method: 'POST', path: /^interrupt$/, action: 'interrupt', audit: 'session.interrupt' },
  { name: 'switch', method: 'POST', path: /^switch$/, action: 'switch', audit: 'session.switch' },
  { name: 'mode', method: 'POST', path: /^mode$/, action: 'mode', audit: 'session.mode' },
  { name: 'settings', method: 'POST', path: /^settings$/, action: 'settings', audit: 'session.settings' },
  { name: 'resume', method: 'POST', path: /^resume$/, action: 'resume', audit: 'session.resume' },
  { name: 'rename', method: 'PUT', path: /^name$/, action: 'rename', audit: 'session.rename', at: () => 'name' },
  { name: 'terminate', method: 'POST', path: /^terminate$/, action: 'terminate', audit: 'session.kill' },
  { name: 'queue', method: 'GET', path: /^queue$/, action: null, audit: null },
  { name: 'sent', method: 'GET', path: /^sent\/([\w-]{1,40})$/, action: null, audit: null, at: ([id]) => `sent/${id}`, needs: { feature: 'sendId', version: 2, what: 'asking after a message' } },
  { name: 'queue.clear', method: 'DELETE', path: /^queue(?:\/([\w-]{1,40}))?$/, action: 'queue', audit: 'queue.remove', at: ([id]) => (id ? `queue/${id}` : 'queue') },
  { name: 'queue.move', method: 'POST', path: /^queue\/([\w-]{1,40})\/move$/, action: 'queue', audit: 'queue.move', at: ([id]) => `queue/${id}/move` },
  { name: 'queue.restore', method: 'POST', path: /^queue\/([\w-]{1,40})\/restore$/, action: 'queue', audit: 'queue.restore', at: ([id]) => `queue/${id}/restore`, needs: { feature: 'undoDelete', version: 2, what: 'putting a queued message back' } },
  { name: 'queue.send-now', method: 'POST', path: /^queue\/([\w-]{1,40})\/send-now$/, action: 'queue', audit: 'session.send-now', at: ([id]) => `queue/${id}/send-now` },
  { name: 'commands', method: 'GET', path: /^commands$/, action: null, audit: null },
  { name: 'files', method: 'GET', path: /^files$/, action: null, audit: null },
  { name: 'capture', method: 'GET', path: /^capture$/, action: null, audit: null, stream: true },
  { name: 'changes', method: 'GET', path: /^changes$/, action: null, audit: null, stream: true },
  { name: 'branches', method: 'GET', path: /^branches$/, action: null, audit: null },
  { name: 'branches.switch', method: 'POST', path: /^branches$/, action: null, audit: 'session.branch', at: () => 'branches', needs: there(5, 'switching branches') },
  { name: 'pull', method: 'GET', path: /^pull$/, action: null, audit: null },
  { name: 'subagents', method: 'GET', path: /^subagents$/, action: null, audit: null },
  // The folder as it was before each turn: kept in that machine's repository, put back there.
  { name: 'snapshots', method: 'GET', path: /^snapshots$/, action: null, audit: null, needs: there(5, 'snapshots') },
  { name: 'snapshots.restore', method: 'POST', path: /^snapshots\/(\d{1,9})\/restore$/, action: 'snapshot', audit: 'snapshot.restore', at: ([turn]) => `snapshots/${turn}/restore`, needs: there(5, 'snapshots') },
  { name: 'snapshots.toggle', method: 'POST', path: /^snapshots\/toggle$/, action: 'snapshot', audit: 'snapshot.toggle', needs: there(5, 'snapshots') },
  // Its attached shell, beside it on its own machine.
  { name: 'terminal', method: 'GET', path: /^terminal$/, action: null, audit: null, needs: there(5, 'a session’s terminal') },
  { name: 'terminal.text', method: 'GET', path: /^terminal\/text$/, action: null, audit: null, needs: there(5, 'a session’s terminal') },
  { name: 'terminal.open', method: 'POST', path: /^terminal$/, action: 'terminal', audit: 'terminal.open', at: () => 'terminal', needs: there(5, 'a session’s terminal') },
  { name: 'terminal.close', method: 'DELETE', path: /^terminal$/, action: 'terminal', audit: 'terminal.close', at: () => 'terminal', needs: there(5, 'a session’s terminal') },
  { name: 'recovery', method: 'GET', path: /^recovery$/, action: null, audit: null, needs: there(5, 'recovery') },
  { name: 'recovery.control', method: 'POST', path: /^recovery$/, action: 'recovery', audit: 'recovery.control', at: () => 'recovery', needs: there(5, 'recovery') },
  { name: 'restore', method: 'POST', path: /^restore$/, action: 'recovery', audit: 'session.restore', needs: there(5, 'restoring a session') },
  { name: 'usage', method: 'GET', path: /^usage$/, action: null, audit: null, needs: there(5, 'a session’s usage') },
  { name: 'fork-info', method: 'GET', path: /^fork-info$/, action: null, audit: null, needs: there(5, 'forking a session') },
  { name: 'fork', method: 'POST', path: /^fork$/, action: 'fork', audit: 'session.fork', makes: 'fork', needs: there(5, 'forking a session') },
  { name: 'relaunch', method: 'POST', path: /^relaunch$/, action: 'relaunch', audit: 'session.relaunch', makes: 'relaunch', needs: there(5, 'restarting a session') },
  // `ah conversation` and the Chief's session_read: the whole of it, as text.
  { name: 'conversation', method: 'GET', path: /^conversation$/, action: null, audit: null, stream: true, route: conversation },
  // Going on in another agent, on the machine its conversation is on.
  { name: 'portable.preview', method: 'POST', path: /^portable\/preview$/, action: null, audit: null, route: (uid) => `${conversation(uid)}/preview`, needs: there(5, 'going on in another agent') },
  { name: 'portable.continue', method: 'POST', path: /^portable\/continue$/, action: 'fork', audit: 'portable.continue', makes: 'continue', route: (uid) => `${conversation(uid)}/continue`, needs: there(5, 'going on in another agent') },
  { name: 'portable.lineage', method: 'GET', path: /^portable\/lineage$/, action: null, audit: null, route: (uid) => `${conversation(uid)}/lineage`, needs: there(5, 'going on in another agent') },
  { name: 'operation', method: 'GET', path: new RegExp(`^operation/${LINK}$`), action: null, audit: null, at: ([id]) => `operation/${id}`, route: (_uid, [id]) => `/api/portable/operations/${id}`, needs: there(5, 'going on in another agent') },
  { name: 'operation.retry', method: 'POST', path: new RegExp(`^operation/${LINK}/retry$`), action: 'fork', audit: 'portable.retry', at: ([id]) => `operation/${id}/retry`, route: (_uid, [id]) => `/api/portable/operations/${id}/retry`, needs: there(5, 'going on in another agent') },
  { name: 'operation.cancel', method: 'POST', path: new RegExp(`^operation/${LINK}/cancel$`), action: 'fork', audit: 'portable.cancel', at: ([id]) => `operation/${id}/cancel`, route: (_uid, [id]) => `/api/portable/operations/${id}/cancel`, needs: there(5, 'going on in another agent') },
  { name: 'feed', method: 'GET', path: /^feed$/, action: null, audit: null, stream: true },
  { name: 'feed.prompts', method: 'GET', path: /^feed\/prompts$/, action: null, audit: null, stream: true },
  { name: 'feed.stream', method: 'GET', path: /^feed\/stream$/, action: null, audit: null, stream: true },
  { name: 'child.feed', method: 'GET', path: /^child\/feed$/, action: null, audit: null, stream: true, child: true, needs: there(5, 'subagents’ conversations') },
  { name: 'child.feed.prompts', method: 'GET', path: /^child\/feed\/prompts$/, action: null, audit: null, stream: true, child: true, needs: there(5, 'subagents’ conversations') },
  { name: 'child.feed.stream', method: 'GET', path: /^child\/feed\/stream$/, action: null, audit: null, stream: true, child: true, needs: there(5, 'subagents’ conversations') },
];

/** What the hub keeps about every session itself, wherever it runs: its own routes answer. */
const HUB_KEEPS: ReadonlyArray<[string, RegExp]> = [
  ['POST', /^pin$/],
  ['POST', /^order$/],
  ['PUT', /^space$/],
  ['PUT', /^supervision$/],
  // To your devices, from here.
  ['POST', /^forward$/],
  // Between hosts: the hub drives it (move.ts).
  ['POST', /^move$/],
  ['GET', /^draft$/],
  ['PUT', /^draft$/],
  ['DELETE', /^$/],
  // Core.send knows where the session is: who it's from and what you typed are kept here.
  ['POST', /^send$/],
  // Its dev server, shown by the hub's own preview (preview.ts) through a connection to that port there.
  ['GET', /^preview$/],
  ['PUT', /^preview$/],
  ['DELETE', /^preview$/],
  // Side chat: its subscriptions and its history are the hub's; the repository is asked about there (about.ts).
  ['GET', /^chat$/],
  ['POST', /^chat$/],
  ['DELETE', /^chat$/],
  ['PUT', /^chat\/subscription$/],
];

/**
 * What can be asked of a joined host itself, by you: this ah's own routes, with `?host=<id>`.
 * Its own ah answers, by its own rules (files.roots and the rest of its config).
 */
export type HostRoute = { method: Operation['method']; path: RegExp; audit: string | null; /** `out`: an answer as large as a file. `in`: a file to write there. */ stream?: 'in' | 'out'; /** Longer than a minute. */ ms?: number; /** Its answer as it leaves that machine. */ leaves?: (body: unknown) => unknown; /** Its answer depends on who asks, so what the hub found crosses with it, as with a session's operations. Elsewhere nobody crosses as a person. */ who?: true; needs: Needs };

const LONG_MS = 10 * 60_000;
// 2: before, it doesn't say which variables its project sets for the line, nor take its hub's word that a person asks.
const SETUP: Needs = { feature: 'checkoutSetup', version: 2, what: 'setting up new checkouts' };

/** A machine's agents as its hub is told them: by their program, not the command line, which can hold a key. */
function agentsAway(body: unknown): unknown {
  const agents = (body as { agents?: unknown } | null)?.agents;
  if (!Array.isArray(agents)) return body;
  return { ...(body as object), agents: agents.map((a: { id: string; command: string }) => ({ ...a, command: programName(a.command, a.id) })) };
}

export const HOST_ROUTES: readonly HostRoute[] = [
  { method: 'GET', path: /^\/api\/fs\/archive\/plan$/, audit: null, needs: { feature: 'fileArchives', version: 1, what: 'downloading folders' } },
  { method: 'GET', path: /^\/api\/fs\/archive$/, audit: null, stream: 'out', needs: { feature: 'fileArchives', version: 1, what: 'downloading folders' } },
  { method: 'GET', path: /^\/api\/storage(?:\/projects(?:\/[\w-]{1,40})?|\/files\/(?:archive|copies|attachments|other))?$/, audit: null, needs: { feature: 'storage', version: 1, what: 'its storage' } },
  { method: 'GET', path: /^\/api\/storage\/attachments$/, audit: null, needs: { feature: 'storage', version: 2, what: 'removing its old attachments' } },
  { method: 'PUT', path: /^\/api\/storage\/attachments$/, audit: 'storage.uploads.age', who: true, needs: { feature: 'storage', version: 2, what: 'removing its old attachments' } },
  { method: 'GET', path: /^\/api\/fs\/(?:list|complete)$/, audit: null, needs: there(6, 'its files') },
  { method: 'GET', path: /^\/api\/fs\/(?:file|media)$/, audit: null, stream: 'out', needs: there(6, 'its files') },
  { method: 'POST', path: /^\/api\/fs\/mkdir$/, audit: 'file.mkdir', needs: there(6, 'its files') },
  { method: 'POST', path: /^\/api\/(?:fs\/)?upload$/, audit: 'file.upload', stream: 'in', needs: there(6, 'its files') },
  // What its agents used, which it has, and the folders it made for its sessions.
  { method: 'GET', path: /^\/api\/usage(?:\/limits)?$/, audit: null, needs: there(7, 'its usage') },
  { method: 'POST', path: /^\/api\/usage\/refresh$/, audit: null, ms: LONG_MS, needs: there(7, 'its usage') },
  { method: 'GET', path: /^\/api\/harnesses$/, audit: null, leaves: agentsAway, needs: there(7, 'its agents') },
  // Its agents' CLIs asked their versions again: each can take a quarter of a minute.
  { method: 'POST', path: /^\/api\/harnesses\/check$/, audit: 'harnesses.check', ms: LONG_MS, leaves: agentsAway, needs: { feature: 'hostPresets', version: 2, what: 'checking its agents again' } },
  { method: 'GET', path: /^\/api\/(?:worktrees|checkouts|checkouts\/ck-[\w-]{1,32})$/, audit: null, needs: there(7, 'worktrees and checkouts') },
  { method: 'GET', path: /^\/api\/checkouts\/setup$/, audit: null, who: true, needs: SETUP },
  { method: 'PUT', path: /^\/api\/checkouts\/setup$/, audit: 'checkout.setup', who: true, needs: SETUP },
  { method: 'DELETE', path: /^\/api\/worktrees$/, audit: 'worktree.remove', ms: LONG_MS, needs: there(7, 'worktrees and checkouts') },
  { method: 'POST', path: /^\/api\/worktrees\/remove-bulk$/, audit: 'worktree.remove-bulk', ms: LONG_MS, needs: there(7, 'worktrees and checkouts') },
  { method: 'POST', path: /^\/api\/checkouts\/gc$/, audit: 'checkouts.gc', ms: LONG_MS, needs: there(7, 'worktrees and checkouts') },
  { method: 'POST', path: /^\/api\/checkouts\/ck-[\w-]{1,32}\/(?:pin|check|recreate)$/, audit: 'checkout.change', ms: LONG_MS, needs: there(7, 'worktrees and checkouts') },
  { method: 'DELETE', path: /^\/api\/checkouts\/ck-[\w-]{1,32}$/, audit: 'checkout.remove', ms: LONG_MS, needs: there(7, 'worktrees and checkouts') },
  { method: 'POST', path: /^\/api\/interruptions\/dismiss$/, audit: 'interruptions.dismiss', needs: there(7, 'cut-off sessions') },
];

/** The route of a host's that a request names; null when hosts aren't asked that. */
export const hostRoute = (method: string, path: string): HostRoute | null => HOST_ROUTES.find((r) => r.method === method && r.path.test(path)) ?? null;

export type Asked = { kind: 'hub' } | { kind: 'op'; op: Operation; parts: string[] } | { kind: 'unsupported' };

/** What a request about a session on another host is. `rest`: the path after `/api/sessions/:uid/`. */
export function asked(method: string, rest: string): Asked {
  if (HUB_KEEPS.some(([m, re]) => m === method && re.test(rest))) return { kind: 'hub' };
  for (const op of OPERATIONS) {
    const m = op.method === method ? rest.match(op.path) : null;
    if (m) return { kind: 'op', op, parts: m.slice(1).map((p) => p ?? '') };
  }
  return { kind: 'unsupported' };
}

/** The old window routes (`/api/windows/@N…`), as the session's own. Null: it has no such route. */
export function windowRoute(method: string, rest: string): { method: string; rest: string } | null {
  if (method === 'PATCH' && !rest) return { method: 'PUT', rest: 'name' };
  if (method === 'DELETE' && !rest) return { method: 'POST', rest: 'terminate' };
  return rest ? { method, rest } : null;
}

const UID = /^[\w-]{1,40}$/;

export type OpArgs = { uid: string; parts: string[]; query: string; body: string | null } & Decided;

/** What the hub decided about who asks (supervision.ts): the runner doesn't know its sessions. */
export type Decided = { actor: string | null; mode: 'control' | 'upward_communicate'; /** A person signed in to the hub asks (`byPerson`, http.ts). An older hub doesn't say: then it isn't known. */ person?: true; /** Nobody signs in to the hub: it can't say who asks, and whoever does decides (`Asker`, http.ts). */ open?: true; /** On which device of theirs, by its name (`personDevice`). */ device?: string };

/** Words in a header, which takes no letters outside its own few; and back, null when it isn't that. */
export const headerText = (s: string): string => encodeURIComponent(s.replace(/[\ud800-\udfff]/g, ''));
export function fromHeader(v: unknown): string | null {
  try {
    return typeof v === 'string' && v ? decodeURIComponent(v) : null;
  } catch {
    return null;
  }
}

/** The decision in a call's arguments, checked; null when it isn't one. */
export function decidedBy(v: Record<string, unknown>): Decided | null {
  if (!(v.actor === null || (typeof v.actor === 'string' && UID.test(v.actor)))) return null;
  if (v.mode !== 'control' && v.mode !== 'upward_communicate') return null;
  return { actor: v.actor as string | null, mode: v.mode, ...(v.person === true && v.actor === null ? { person: true, ...(typeof v.device === 'string' && v.device ? { device: v.device.slice(0, 60) } : {}) } : v.open === true && v.actor === null ? { open: true } : {}) };
}

/** An operation's arguments as they arrive, checked; null when they aren't that. */
export function opArgs(v: Record<string, unknown>): OpArgs | null {
  if (typeof v.uid !== 'string' || !UID.test(v.uid)) return null;
  if (!Array.isArray(v.parts) || v.parts.some((p) => typeof p !== 'string' || (p && !UID.test(p)))) return null;
  if (typeof v.query !== 'string' || !(v.body === null || typeof v.body === 'string')) return null;
  const decided = decidedBy(v);
  return decided && { uid: v.uid, parts: v.parts as string[], query: v.query, body: v.body as string | null, ...decided };
}

/** The runner's own route for an operation on its session. `child`: the subagent of it that's asked about. */
export function routeOf(name: string, a: Pick<OpArgs, 'uid' | 'parts' | 'query'>, child: string | null = null): { method: string; path: string } | null {
  const op = OPERATIONS.find((o) => o.name === name);
  if (!op) return null;
  const rest = op.at ? op.at(a.parts) : name.replaceAll('.', '/');
  // The same table decides: parts that don't make this operation's path make no request.
  const m = rest.match(op.path);
  if (!m || m.slice(1).some((p, i) => (p ?? '') !== (a.parts[i] ?? ''))) return null;
  if (op.child) return child ? { method: op.method, path: `/api/sessions/${child}/${rest.slice('child/'.length)}${a.query ? `?${a.query}` : ''}` } : null;
  const path = op.route ? op.route(a.uid, a.parts) : `/api/sessions/${a.uid}/${rest}`;
  return { method: op.method, path: a.query ? `${path}?${a.query}` : path };
}

/**
 * Window numbers the hub hands out for windows elsewhere. tmux counts its own from 0, one per
 * window made; none ever gets here. So a number from here is never a window of this machine,
 * and one that isn't known is nobody's.
 */
export const ALIAS_BASE = 1_000_000_000;
export const aliasOf = (n: number) => `@${ALIAS_BASE + n}`;
export const isAlias = (id: string) => /^@\d{10}$/.test(id) && Number(id.slice(1)) >= ALIAS_BASE;
