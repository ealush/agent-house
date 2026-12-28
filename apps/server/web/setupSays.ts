// The words of a session's own setup (docs/spec/18-checkouts.md, CHK-7). Pure.
import type { RowSetup } from './api.ts';
import { stamp } from './dates.ts';

const WITHOUT: Record<string, string> = {
  ask: 'Nobody has answered yet how this project’s new checkouts are set up.',
  changed: 'The setup this project proposes has changed, and nobody has looked at it yet.',
  untrusted: 'The project wasn’t trusted yet.',
  error: 'Its setup couldn’t be read.',
};

/** Names an error, and isn't a warning or a count of none. */
const ERROR = /error(?=[:\s![(]|$)|\bERR[_!]|\bfailed\b|\bfatal\b|not found|cannot|can[’']t|denied|no such/i;
const NONE = /\bwarn(ing)?\b|\b(0|no) errors?\b/i;
/** What stands around an error's words and tells nobody anything. */
const CODE = /^(npm|[Ee]rror:?|ERR!?|code|E[A-Z0-9_]+)$/;

/** The line of what a command printed that says why it failed: the first that names an error with more than its code, else the last one with anything in it. */
export function reason(said: string): string {
  const lines = said.split('\n').map((l) => l.replace(/^[\s│├╰└─▶×✖✕]+/, '').trim()).filter(Boolean);
  const named = lines.filter((l) => ERROR.test(l) && !NONE.test(l));
  return named.find((l) => l.split(/\s+/).filter((word) => !CODE.test(word)).length > 2) ?? named[0] ?? lines.at(-1) ?? '';
}

/**
 * `says`: in a word or two. `note`: the rest of it, under the header; `title`: with its command. `bad`: something may be missing
 * in its checkout.
 */
export type SetupSays = { says: string; title: string; note: string; bad: boolean; failed?: boolean; since?: number };

/** In a session: how its own setup went. Null while there's nothing to say. `who` started after it: its agent, or a shell. */
export function setupOf(s: RowSetup | null | undefined, who = 'agent'): SetupSays | null {
  if (!s) return null;
  const left = s.left.map((f) => `${f.path} ${f.why}`).join('; ');
  const and = left ? ` Not copied: ${left}.` : '';
  const line = s.command ? `: ${s.command}` : '';
  const missing = `The ${who} started without it, so what it installs or makes may be missing here.${and}`;
  switch (s.state) {
    case 'running':
      // One that waits for you is a request, and says so itself.
      return s.why ? null : { says: 'Setting up', title: `Its ${who} starts once this is over${line}`, note: '', bad: false, since: s.at ?? undefined };
    case 'failed':
      return s.exit === 130
        ? { says: 'Setup stopped', title: `Stopped${line}. ${missing}`, note: missing, bad: true }
        : { says: 'Setup failed', title: `Ended with exit code ${s.exit}${line}. ${missing}`, note: missing, bad: true, failed: true };
    case 'without': {
      const why = `It started without one. ${WITHOUT[s.why ?? ''] ?? ''}`.trim();
      return { says: 'No setup', title: why, note: why, bad: true };
    }
    case 'done': return left ? { says: s.left.length === 1 ? '1 file not copied' : `${s.left.length} files not copied`, title: and.trim(), note: `${left}.`, bad: true } : null;
    default: return { says: 'Setup may be unfinished', title: `How it ended wasn’t seen${line}.${and}`, note: `${s.at ? `It ran ${stamp(s.at * 1000)}. ` : ''}How it ended wasn’t seen, so what it installs or makes may be missing here.${and}`, bad: true };
  }
}
