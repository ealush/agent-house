// What keeps a joined host out of step with this ah (docs/spec/20-one-house.md, HSE-3), in words
// for Settings → Hosts: an older ah, an agent it lacks or has an older CLI of, and what this ah asks
// of its hosts that it doesn't have yet. From what each said of itself; said once here, so every
// client says the same. Pure: which commit comes first is git's to say (hosts/commits.ts).
import type { HostPreset } from './offers.ts';
import { has, HOST_ROUTES, OPERATIONS, type Needs } from './operations.ts';

export type Attention = { kind: 'ah' | 'agent' | 'feature'; text: string };

/** Where a host's commit is from this ah's. `apart`: neither leads to the other, or this checkout doesn't have it. */
export type Order = { is: 'same' | 'apart' } | { is: 'behind' | 'ahead'; by: number };

export type Said = {
  name: string;
  /** The ah it runs, short; null when it didn't say. */
  version: string | null;
  features: Record<string, number>;
  agents: Array<{ id: string; available: boolean }>;
  presets?: HostPreset[];
  /** Whether it takes this ah's updates; absent from one that can't. */
  updates?: boolean;
};
export type Ours = { version: string | null; features: Record<string, number>; presets: HostPreset[] };

/** What this ah asks of a host beyond one request, by the version that brought it. */
const PRESETS: Needs = { feature: 'hostPresets', version: 1, what: 'saying its own models and modes' };

/** The features a session there has or lacks by its own ah, in words. This ah's own (its pages, Spaces, review, devices) are left out: a host is never asked for them. */
const THERE: Record<string, string> = {
  attachedTerminal: 'a session’s terminal',
  portable: 'going on in another agent',
  recovery: 'recovery',
  usage: 'its usage',
  interruptions: 'cut-off sessions',
  resumeInPlace: 'starting an agent that exited again',
  relaunchInterrupt: 'restarting a working session',
  answerOnce: 'answering a prompt once',
  queueHeld: 'why a queued message waits',
  sendId: 'sending a message once',
  subagents: 'subagents',
  checkouts: 'worktrees and checkouts',
  unsent: 'messages that didn’t arrive',
  turnClock: 'how long a turn has run',
  sourceControl: 'a session’s changes and pull request',
  houseUpdate: 'updating with this House',
  messageFrom: 'who a message is from',
  briefing: 'sending turns for the House Briefing',
};

/** What a host doesn't have of what it's asked for here, each once. */
export function lacksOf(theirs: Record<string, number>, ours: Record<string, number>): string[] {
  const asked = [PRESETS, ...OPERATIONS.flatMap((o) => o.needs ?? []), ...HOST_ROUTES.flatMap((r) => r.needs ?? [])];
  const features = Object.entries(THERE).map(([feature, what]): Needs => ({ feature, version: ours[feature] ?? 0, what }));
  return [...new Set([...asked, ...features].filter((n) => !has(theirs, n)).map((n) => n.what))];
}

/** The number in what a CLI says its version is ("codex-cli 0.77.0"), as its parts. */
const numbers = (v: string | null | undefined): number[] | null => /\d+(?:\.\d+)+/.exec(v ?? '')?.[0].split('.').map(Number) ?? null;

/** Whether `a` is an older version than `b`. Not known, it isn't said. */
export function older(a: string | null | undefined, b: string | null | undefined): boolean {
  const [x, y] = [numbers(a), numbers(b)];
  if (!x || !y) return false;
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}

const SHOWN = 4;
const listed = (all: string[]) => (all.length > SHOWN ? `${all.slice(0, SHOWN).join(', ')} and ${all.length - SHOWN} more` : all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : all[0]);

/** What needs attention on one host. None: it's in step with this ah, as far as it said. */
export function driftOf(host: Said, ours: Ours, order: Order | null): Attention[] {
  const out: Attention[] = [];
  const commits = (n: number) => `${n} commit${n === 1 ? '' : 's'}`;
  if (order?.is === 'behind') out.push({ kind: 'ah', text: `Its ah is ${commits(order.by)} behind this one. ${host.updates ? 'Update it in Settings → System.' : 'Run “ah update” there.'}` });
  if (order?.is === 'ahead') out.push({ kind: 'ah', text: `Its ah is ${commits(order.by)} ahead of this one. Update this one in Settings → System.` });
  if (order?.is === 'apart') out.push({ kind: 'ah', text: `Its ah (${host.version}) isn’t the version this one runs${ours.version ? ` (${ours.version})` : ''}. Update both in Settings → System.` });
  // Not one kept out of New session here, nor there: nobody's looking for it.
  for (const p of ours.presets.filter((x) => x.available && !x.hidden && x.command)) {
    const there = host.presets?.find((x) => x.id === p.id);
    if (there?.hidden) continue;
    if (!host.agents.some((a) => a.id === p.id && a.available)) out.push({ kind: 'agent', text: `${p.name} isn’t installed there.` });
    else if (older(there?.version, p.version)) out.push({ kind: 'agent', text: `${p.name} is older there: ${numbers(there!.version)!.join('.')}, and ${numbers(p.version)!.join('.')} here.` });
  }
  const lacks = lacksOf(host.features, ours.features);
  if (lacks.length) out.push({ kind: 'feature', text: `Its ah doesn’t have these yet: ${listed(lacks)}.` });
  return out;
}

export type Standing = { name: string; online: boolean; problem: string | null; /** It has never said what it runs. */ unknown: boolean; attention: Attention[] };

/** The House in one line, over its joined hosts; null when there are none. Only what's known is called in step. */
export function summaryOf(hosts: Standing[]): { attention: number; text: string } | null {
  if (!hosts.length) return null;
  const names = (all: Standing[]) => listed(all.map((h) => h.name));
  const need = hosts.filter((h) => h.attention.length || h.problem);
  const rest = hosts.filter((h) => !need.includes(h));
  const never = rest.filter((h) => h.unknown);
  const away = rest.filter((h) => !h.unknown && !h.online);
  const parts = [
    need.length ? `${names(need)} ${need.length === 1 ? 'needs' : 'need'} attention.` : never.length || away.length ? '' : 'All in step.',
    away.length ? `${names(away)} ${away.length === 1 ? 'is' : 'are'} away: in step when last here.` : '',
    never.length ? `${names(never)} ${never.length === 1 ? 'hasn’t' : 'haven’t'} connected yet.` : '',
  ];
  return { attention: need.length, text: parts.filter(Boolean).join(' ') };
}
