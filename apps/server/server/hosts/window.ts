// What another machine says of a window, field by field (docs/spec/20-one-house.md, HSE-3). It
// goes into the list every client reads, and installed apps read that strictly: one field of the
// wrong type, or one status they don't know, and they can't read any of it, this machine's
// sessions included. So what isn't what it should be is left out here, and so is what this ah
// doesn't know. A new field of a window has to be added below before it's passed on.
import type { WindowView } from '../sessions.ts';

/** The value as it may be passed on; undefined when it isn't one. */
type Check = (v: unknown) => unknown;

const TEXT_MAX = 64 * 1024;
const ITEMS_MAX = 500;
export const INT32 = 2 ** 31 - 1;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const text: Check = (v) => (typeof v === 'string' ? v.slice(0, TEXT_MAX) : undefined);
const num: Check = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
/** Whole, and no larger than the database takes. */
const count: Check = (v) => (typeof v === 'number' && v >= 0 && v <= INT32 ? Math.floor(v) : undefined);
const bool: Check = (v) => (typeof v === 'boolean' ? v : undefined);
/** A link is only ever a web address: clients open it when it's clicked. */
const web: Check = (v) => (typeof v === 'string' && /^https?:\/\//i.test(v) ? v.slice(0, TEXT_MAX) : undefined);
const oneOf = (...all: string[]): Check => (v) => (all.includes(v as string) ? v : undefined);
const orNull = (c: Check): Check => (v) => (v === null ? null : c(v));
const list = (c: Check): Check => (v) => (Array.isArray(v) ? v.slice(0, ITEMS_MAX).map(c).filter((x) => x !== undefined) : undefined);
/** `must`: without one of these it isn't one. `may`: left out when it isn't what it should be. */
const shape = (must: Record<string, Check>, may: Record<string, Check> = {}): Check => (v) => {
  if (!isObject(v)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, c] of Object.entries(must)) if ((out[k] = c(v[k])) === undefined) return undefined;
  for (const [k, c] of Object.entries(may)) {
    const x = c(v[k]);
    if (x !== undefined) out[k] = x;
  }
  return out;
};

const option = shape({ label: text }, { description: text, checked: bool, preview: text });
const ask = shape(
  { kind: oneOf('command', 'tool', 'question', 'screen', 'choice'), text },
  {
    questions: list(shape({ question: text, multiSelect: bool, options: list(option) }, { header: text })),
    options: list(shape({ key: text, label: text }, { description: text })),
    dialog: shape({ question: text, multiSelect: bool, options: list(option), cursor: count, total: count, answered: count }, { previews: bool }),
    cut: bool,
    whole: text,
    trust: shape({ accept: text }),
    gate: shape({ kind: text }, { links: list(web), code: text, input: text, local: bool, callback: text, back: bool }),
  },
);

export const continuedAs = shape({ linkId: text, fromHarness: text, kind: text }, { fromTitle: text, strategy: text, at: num, fromUid: orNull(text), fromHost: text });

/** What a window is without it, when that isn't null or absent. */
const PLAIN = { index: 0, panes: 1, viewers: 0, devices: [], queued: 0, unsent: 0, worktree: false, answerable: false, pinned: false, statusSource: 'activity' } as const;

/** Decided by the hub, whatever the host says (Elsewhere.views). */
const HUBS: Check = () => undefined;

const FIELDS: { [K in keyof Required<WindowView>]: Check } = {
  id: (v) => (typeof v === 'string' && /^@\d{1,9}$/.test(v) ? v : undefined),
  uid: (v) => (typeof v === 'string' && /^[\w-]{1,40}$/.test(v) ? v : undefined),
  title: text,
  name: text,
  cwd: text,
  project: text,
  session: text,
  command: text,
  createdAt: count,
  activity: count,
  // One this ah has never heard of is at work: nothing is told it finished, and it isn't moved or typed into.
  status: (v) => (typeof v !== 'string' ? undefined : (oneOf('busy', 'idle', 'waiting', 'attention')(v) ?? 'busy')),
  projectPath: text,
  statusSource: oneOf('hook', 'screen', 'activity'),
  index: count,
  panes: count,
  viewers: count,
  devices: list(text),
  queued: count,
  unsent: count,
  worktree: bool,
  answerable: bool,
  denies: (v) => (v === true ? true : undefined),
  agent: orNull(text),
  harnessId: orNull(text),
  model: orNull(text),
  branch: orNull(text),
  detail: orNull(text),
  limit: orNull(text),
  limitResetsAt: orNull(num),
  ask: orNull(ask),
  askId: orNull(text),
  delivering: orNull(shape({ id: text, text, at: num })),
  queueHeld: orNull(shape({ reason: text, since: num }, { by: text })),
  setup: orNull(shape({ state: text, at: orNull(num), command: orNull(text), exit: orNull(num), why: orNull(text), left: list(shape({ path: text, why: text })) }, { again: orNull(num) })),
  launch: orNull(text),
  launchModel: orNull(text),
  launchEffort: orNull(text),
  launchMode: orNull(text),
  feed: orNull(text),
  fork: orNull(shape({ parentUid: text, parentTitle: text, rootUid: text, forks: count })),
  continued: orNull(continuedAs),
  recovery: orNull(shape({ state: text, reason: text, evidence: text, attempts: count, maxAttempts: count, auto: bool, updatedAt: num }, { nextAttemptAt: orNull(num), resetsAt: orNull(num) })),
  reply: orNull(shape({ role: oneOf('assistant', 'user'), text, at: num }, { userAt: num })),
  terminal: orNull(shape({ id: text, cwd: text, command: text, busy: bool })),
  subagents: orNull(shape({ total: count, active: count, completed: count, failed: count, rev: text })),
  scm: orNull(shape({ dirty: count }, { pull: orNull(shape({ number: count, url: web, state: oneOf('open', 'draft', 'merged', 'closed') }, { checks: orNull(oneOf('pass', 'fail', 'pending')) })) })),
  busySince: orNull(num),
  turnSince: orNull(num),
  waitingSince: num,
  lastAskAt: num,
  contentAt: num,
  cwdGone: (v) => (v === true ? true : undefined),
  host: HUBS,
  space: HUBS,
  supervision: HUBS,
  yours: count,
  chief: text,
  order: HUBS,
  pinned: HUBS,
  draft: HUBS,
};
/** Without one of these it isn't a window. */
const MUST = ['id', 'uid', 'title', 'name', 'cwd', 'project', 'session', 'command', 'createdAt', 'activity', 'status'] as const;

/** One window as a host says it is, or null when it isn't one. */
export function parseWindow(raw: unknown): (Record<string, unknown> & { uid: string; id: string }) | null {
  if (!isObject(raw)) return null;
  const w = shape(Object.fromEntries(MUST.map((k) => [k, FIELDS[k]])), FIELDS)(raw) as Record<string, unknown> | undefined;
  if (!w) return null;
  // Which agent's conversation it is isn't guessed: without it, it would be taken for a shell.
  for (const k of ['agent', 'harnessId', 'model'] as const) if (raw[k] !== undefined && w[k] === undefined) return null;
  return { ...PLAIN, projectPath: w.cwd, ...w } as unknown as { uid: string; id: string };
}
