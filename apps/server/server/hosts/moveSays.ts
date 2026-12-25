// What a move that brings a session's unfinished work says of it before it's agreed to: a warning for
// each thing there is to know, and two plain sentences, what goes and what stays, for a person to read
// in place of those that only repeat them. Said once here, so every client says the same. Pure.
import { basename } from 'node:path/posix';
import { hasWork, sayable, sized, stateOf, validStays, type Manifest, type Preflight, type Requirement } from '../migrate/manifest.ts';
import type { Bring } from '../migrate/pack.ts';

const and = (l: string[]) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0]);
const few = (l: string[], n = l.length) => and((n > 3 ? [...l.slice(0, 3), `${n - 3} more`] : l).map(sayable));
/** From here on its size is said by itself. */
const LARGE = 200_000_000;
const files = (n: number) => `${n} file${n === 1 ? '' : 's'}`;

/** What to know of bringing its unfinished work before agreeing to it: each a warning of its own, with a mark of what it names. */
export function bringing(m: Manifest, pre: Preflight, bring: Bring, to: string, sharing: string[] = []): Requirement[] {
  const w = m.project.work;
  const on = m.from.host;
  const out: Requirement[] = [];
  const warn = (code: string, message: string, ...facts: unknown[]) => void out.push({ code, blocking: false, message, state: stateOf(code, ...facts) });
  // Nothing to bring: it moves as one always did.
  if (w && !w.cant && !hasWork(m.project)) return out;
  const why = !w ? 'ah there is an older one, or has that turned off' : w.cant ? w.cant.message : !pre.takesWork ? `${to} puts it only in a new checkout of its repository, and can’t make one, as in a folder you name or with an older ah` : null;
  if (why) {
    warn('work_stays', `Its unfinished work stays on ${on}, in ${m.session.cwd}: ${why}`, w?.mark ?? null, why);
    return out;
  }
  const going = w!;
  const ticked = new Set(bring.secrets);
  const stay = going.secrets.filter((x) => !ticked.has(x.path)).map((x) => x.path);
  const n = going.n - stay.length;
  if (n > 0) warn('work_travels', `${files(n)} of unfinished work ${n === 1 ? 'goes' : 'go'} with it. The folder on ${on} stays as it is, and so does a copy for 30 days`, going.mark);
  if (going.bytes > LARGE) warn('work_large', `It’s ${sized(going.bytes)}: it takes a while over a slow connection, and the session is stopped until it’s there`);
  if (sharing.length) warn('work_shared', `${few(sharing)} ${sharing.length === 1 ? 'works' : 'work'} in the same folder: what ${sharing.length === 1 ? 'it' : 'they'} changed there goes too, and stays there as well`, sharing);
  const go = going.secrets.filter((x) => ticked.has(x.path)).map((x) => x.path);
  if (stay.length) warn('secrets_stay', `${few(stay)} ${stay.length === 1 ? 'looks like a secret, and stays' : 'look like secrets, and stay'} on ${on}`, stay);
  if (go.length) warn('secrets_travel', `${few(go)} ${go.length === 1 ? 'looks like a secret, and goes' : 'look like secrets, and go'} to ${to}: you ticked ${go.length === 1 ? 'it' : 'them'}`, go);
  if (going.committed.length) warn('secrets_committed', `Commits that aren’t pushed have what looks like a secret in ${few(going.committed)}. It goes with them, as it can’t be left out, and it’s in the copy ${on} keeps for 30 days`, going.committed);
  if (going.branches?.length) warn('branches_travel', `The local ${going.branches.length === 1 ? 'branch' : 'branches'} ${few(going.branches)}, on the same unpushed commits, ${going.branches.length === 1 ? 'goes' : 'go'} with it, where ${to} has none by that name`, going.branches);
  if (going.branchesStay) warn('branches_stay', `The local ${going.branchesStay.n === 1 ? 'branch' : 'branches'} ${few(going.branchesStay.some, going.branchesStay.n)} ${going.branchesStay.n === 1 ? 'stays' : 'stay'} on ${on}: ${going.branchesStay.n === 1 ? 'it has' : 'they have'} what looks like a secret, or can’t be sent`, going.branchesStay.mark);
  if (going.partly) warn('work_partly_read', `${files(going.partly.n)} ${going.partly.n === 1 ? 'was' : 'were'} too long to be looked through for secrets to the end: ${few(going.partly.some)}`, going.partly.mark);
  return out;
}

/** Warnings that say no more than the two sentences do, or than the list of secrets to tick. */
const TOLD = ['will_prepare', 'commits_travel', 'work_travels', 'branches_travel', 'settings_stay', 'secrets_stay', 'secrets_travel', 'uncommitted_changes'];

/** The folder it goes to, by name: one the move makes, or one that's there. */
function into(m: Manifest, pre: Preflight): string {
  // Which repository, without where it's hosted: it's the one the session works in already.
  const made = pre.resolvedBy === 'prepared';
  const repo = made && pre.prepare?.kind === 'clone' && m.project.remote ? m.project.remote.replace(/\/+$|\.git$/g, '').split(/[/:]/).slice(-2).join('/') : null;
  const what = repo ? `a new clone of ${sayable(repo)}` : made ? 'a new folder' : 'the folder that’s there';
  return `${what}${pre.destCwd ? `: ${sayable(basename(pre.destCwd))}` : ''}`;
}

/** What goes and what stays, each in a sentence or two; null when its work isn't going. */
export function inShort(m: Manifest, pre: Preflight, bring: Bring, to: string): { goes: string; stays: string } | null {
  const w = m.project.work;
  if (!w || w.cant || !pre.takesWork || !hasWork(m.project)) return null;
  const on = m.from.host;
  const n = w.n - w.secrets.filter((x) => !bring.secrets?.includes(x.path)).length;
  const parts = [n ? `${files(n)} of unfinished work` : '', m.project.pushed === false ? 'the commits that aren’t pushed' : '', w.branches?.length ? `the ${w.branches.length === 1 ? 'branch' : 'branches'} ${few(w.branches)}` : ''].filter(Boolean);
  const what = and(parts);
  const folder = into(m, pre);
  const goes = what ? `${what[0].toUpperCase()}${what.slice(1)} ${parts.length === 1 && n === 1 ? 'goes' : 'go'} to ${to}, into ${folder}.` : `None of its unfinished work goes. On ${to} it gets ${folder}.`;
  const { settings, ignored } = validStays(m.project.stays) ? m.project.stays! : {};
  const all = (settings?.n ?? 0) + (ignored?.n ?? 0);
  const it = all === 1 ? 'it' : 'them';
  const kept = all ? `, with ${few([...(settings?.some ?? []), ...(ignored?.some ?? [])], all)} in it: git ignores ${it}${settings ? `, and the agent may need ${ignored ? few(settings.some, settings.n) : it}` : ''}` : '';
  return { goes, stays: `The folder on ${on} stays as it is${kept}. A copy of this work is kept there for 30 days.` };
}

/** The same when its work isn't going, asked to or not; null for a folder without git, or when it can't go there. */
export function leaving(m: Manifest, pre: Preflight, to: string): { goes: string; stays: string } | null {
  if (!pre.ok || !pre.destCwd || !m.project?.root || pre.prepare?.kind === 'folder') return null;
  const commits = pre.requirements.some((r) => r.code === 'commits_travel');
  const n = m.project.dirty;
  const { settings, ignored } = validStays(m.project.stays) ? m.project.stays! : {};
  const all = (settings?.n ?? 0) + (ignored?.n ?? 0);
  const it = all === 1 ? 'it' : 'them';
  return {
    goes: `${commits ? 'The conversation and the commits that aren’t pushed go' : 'Only the conversation goes'} to ${to}, into ${into(m, pre)}.`,
    stays: `The folder on ${m.from.host} stays as it is${n ? `, with ${n} uncommitted change${n === 1 ? '' : 's'} in it` : ''}.${all ? ` So ${all === 1 ? 'does' : 'do'} ${few([...(settings?.some ?? []), ...(ignored?.some ?? [])], all)}: git ignores ${it}${settings ? `, and the agent may need ${ignored ? few(settings.some, settings.n) : it}` : ''}.` : ''}`,
  };
}

/** The warnings, those that `inShort` or `leaving` says already marked as `told`. */
export function told(list: Requirement[]): Requirement[] {
  const clash = list.some((r) => r.code === 'branches_there');
  return list.map((r) => (!r.blocking && TOLD.includes(r.code) && !(clash && r.code === 'branches_travel') ? { ...r, told: true as const } : r));
}
