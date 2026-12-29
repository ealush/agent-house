// The words of a project's setup in New session (docs/spec/18-checkouts.md, CHK-7), the same wherever they stand. Pure.
// A session's own are in setupSays.ts.
import type { SetupView } from './api.ts';

/** The first words of a line, as many as a chip has room for beside others: the page shows all of it. */
export function firstWords(line: string, room = 20): string {
  const flat = line.replace(/\s+/g, ' ').trim();
  if (flat.length <= room) return flat;
  const cut = flat.lastIndexOf(' ', room);
  return `${(cut > 0 ? flat.slice(0, cut) : flat.slice(0, room)).replace(/[\s;&|]+$/, '')}…`;
}

/** Beside "Setup" in New session: what a new session's checkout gets. `asks`: it waits for you to look. */
export function setupValue(v: SetupView): { says: string; asks: boolean } {
  if (v.state === 'changed') return { says: onlyVariables(v) && !v.wasEnv?.shown ? 'Look again' : 'Changed', asks: v.trusted };
  if (v.state === 'ask') return v.proposal ? { says: 'Proposed', asks: v.trusted } : { says: 'None yet', asks: false };
  const files = v.files.length;
  const parts = [v.command && firstWords(v.command.line), files ? `${files} file${files > 1 ? 's' : ''}` : null].filter((x): x is string => !!x);
  // One this page is too old to know says what's known of it, and not that there's none.
  return { says: parts.join(', ') || (v.state === 'none' || v.state === 'set' ? 'None' : 'Look at it'), asks: false };
}

/** It's asked again for the variables' sake: the line it proposes isn't another one, as far as that's known. `wasEnv.shown` false: agreed to before ah showed them, so nobody knows whether they changed. */
export const onlyVariables = (v: Pick<SetupView, 'state' | 'was' | 'wasEnv' | 'newLine'>) => v.state === 'changed' && v.wasEnv !== null && !(v.newLine ?? v.was !== null);

/** It couldn't be read just now, or the folder itself couldn't be looked at. `before`: what it was the last time is shown. */
export function setupUnread(folder: boolean, before: boolean): string {
  if (folder) return `This folder couldn’t be looked at just now, so its project’s setup isn’t known.${before ? ' This is what it was.' : ''}`;
  return `The setup of this project couldn’t be read${before ? ' just now: this is what it was' : ''}.`;
}

/** Said once under New session's settings, until you answer. Null when there's nothing to say, or nothing to be done about it yet. */
export function setupAsks(v: SetupView): string | null {
  if (!v.trusted || !v.project) return null;
  if (onlyVariables(v)) return `${v.wasEnv?.shown ? `The variables ${v.project.name} sets for its setup have changed.` : `${v.project.name} sets variables for its setup that you haven’t been shown.`} Until you’ve looked at them, new sessions start without it.`;
  if (v.state === 'changed') return `${v.was ? `The setup ${v.project.name} proposes has changed.` : `${v.project.name} proposes a setup for its new checkouts now.`} Until you’ve looked at it, new sessions start without one.`;
  if (v.state !== 'ask') return null;
  if (v.proposal) return `${v.project.name} proposes a setup for its new checkouts. Nothing runs until you save it.`;
  const lacks = [v.suggestion ? 'installed packages' : null, ...v.offered.filter((f) => f.secret && !f.large).slice(0, 2).map((f) => f.path)].filter((x): x is string => !!x);
  if (!lacks.length) return null;
  return `No setup yet. An agent here starts without ${lacks.length > 1 ? `${lacks.slice(0, -1).join(', ')} or ${lacks.at(-1)}` : lacks[0]}.`;
}

/** What stands there now, beside what this page had shown before it: also where nobody had answered yet, so that the host has nothing to compare with. */
export function sinceShown(shown: SetupView, now: SetupView): SetupView {
  if (now.state !== 'ask' && now.state !== 'changed') return now;
  const was = now.proposal?.id === shown.proposal?.id ? shown.was : shown.proposal;
  const wasEnv = now.env?.id === shown.env?.id ? shown.wasEnv : shown.env && { names: shown.env.names, lines: shown.env.lines, shown: true };
  return { ...now, was: now.was ?? was, wasEnv: now.wasEnv ?? wasEnv };
}

/** The line the page opens on: what you set, else what's proposed, else what a lockfile suggests. `from`: what suggests it. */
export function firstLine(v: SetupView): { line: string; from: string | null } {
  if (v.state !== 'ask') return { line: v.command?.line ?? '', from: null };
  // One with something in it that can't be seen is shown with its marks, not put where they'd be lost.
  if (v.proposal) return { line: seen(v.proposal) ? v.proposal.line : '', from: null };
  if (v.suggestion) return { line: v.suggestion.line, from: `Suggested by ${v.suggestion.from.join(' and ')}.` };
  return { line: '', from: null };
}

/** What stands ticked as the page opens: what you ticked before, less what holds a secret only since. The host leaves that out too, until you tick it as one. */
export const ticksOf = (v: Pick<SetupView, 'files' | 'offered'>): string[] => v.files.filter((f) => f.secret || !v.offered.some((o) => o.path === f.path && o.secret)).map((f) => f.path);

/** Nothing in it is out of sight. */
export const seen = (l: { drawn: ReadonlyArray<object> }) => l.drawn.every((p) => 'text' in p);

const some = (names: readonly string[], most = 3) => (names.length <= most + 1 ? andOf(names) : `${names.slice(0, most).join(', ')} and ${names.length - most} more`);
const andOf = (names: readonly string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? ''));
const countOf = (n: number) => `${n} variable${n === 1 ? '' : 's'}`;

/** Which of the variables changed since they were agreed to, by name. Empty where that isn't known. */
export function changedVariables(v: Pick<SetupView, 'env' | 'wasEnv'>): string {
  if (!v.wasEnv?.shown) return '';
  const by = (s: SetupView['env'] | SetupView['wasEnv']) => new Map(s ? s.names.map((name, i) => [name, s.lines?.[i]?.line] as const) : []);
  const [was, now] = [by(v.wasEnv), by(v.env)];
  const says = (names: string[], one: string, more: string) => (names.length ? `${some(names)} ${names.length > 1 ? more : one}.` : '');
  return [
    says([...now.keys()].filter((n) => !was.has(n)), 'is new', 'are new'),
    says([...now].filter(([n, line]) => was.has(n) && was.get(n) !== line).map(([n]) => n), 'has another value', 'have other values'),
    says([...was.keys()].filter((n) => !now.has(n)), 'is gone', 'are gone'),
  ].filter(Boolean).join(' ');
}

/**
 * The first words of the page: what's there to be seen, before anything can be agreed to. `line`: what stands in its box.
 * `newer`: another was saved while this stood open. `at`: the machine, a joined one. In bold first.
 */
export function setupOpens(v: SetupView, { line, newer = false, on }: { line: string; newer?: boolean; on?: string }): { first: string; rest: string } {
  const name = v.project?.name ?? '';
  const n = v.env?.names.length ?? 0;
  const where = `in every new checkout of ${name}${on ? ` on ${on}` : ''}`;
  const then = ', before its agent starts';
  const and = n && (line.trim() || v.proposal) ? `, with the ${countOf(n)} below` : '';
  if (newer) return { first: 'Yours isn’t saved.', rest: `Until you save it, the one saved meanwhile runs ${where}${then}.` };
  if (onlyVariables(v)) {
    const which = changedVariables(v);
    return which
      ? { first: `The variables ${name} sets have changed.`, rest: `${which} Nothing runs until you save.` }
      : { first: `You haven’t been shown the ${countOf(n)} ${name} sets.`, rest: 'Nothing runs until you save.' };
  }
  if (v.state === 'set' && v.command) return { first: '', rest: `Runs ${where}${and}${then}.` };
  // The project's stands right under these words, and the box with yours can be out of sight.
  const own = !!v.proposal && !!line.trim() && line !== v.proposal.line;
  return { first: 'Nothing runs until you save.', rest: `From then on ${own ? 'your own line' : 'this'} runs ${where}${and}${then}.` };
}

/** What's different by now from what stood here: its command, its files, or that it was removed. Null: nothing of the answer itself. */
export function savedMeanwhile(was: Pick<SetupView, 'command' | 'files' | 'at'>, now: Pick<SetupView, 'command' | 'files' | 'at'>): string | null {
  if (was.at === now.at) return null;
  const [had, has] = [was.files.map((f) => f.path), now.files.map((f) => f.path)];
  if (!now.command && !has.length) return was.command || had.length ? 'The setup was removed.' : 'It was saved without a setup.';
  const [more, less] = [has.filter((p) => !had.includes(p)), had.filter((p) => !has.includes(p))];
  const says = [
    was.command?.line === now.command?.line ? '' : !now.command ? 'The command was removed.' : was.command ? 'Another command.' : 'A command.',
    more.length ? `${some(more)} ${more.length > 1 ? 'are' : 'is'} copied now.` : '',
    less.length ? `${some(less)} ${less.length > 1 ? 'aren’t' : 'isn’t'} copied any more.` : '',
  ].filter(Boolean).join(' ');
  return says || 'The same as before.';
}

/** This very answer is what holds there: the one that got none did arrive, or somebody gave the same. */
export const holds = (now: SetupView, command: string | null, files: readonly string[]): boolean =>
  (now.state === 'set' || (now.state === 'none' && command === null && !files.length)) && (now.command?.line ?? null) === command && now.files.length === files.length && now.files.every((f) => files.includes(f.path));

/** Variables as they're shown: all of each. A host that doesn't take you for a person says their names alone. */
export const variablesIn = (s: Pick<NonNullable<SetupView['env']>, 'names' | 'lines'>) => s.lines ?? s.names.map((name) => ({ line: name, drawn: [{ text: name }], secret: false }));
