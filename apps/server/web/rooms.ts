import { projectHue } from './projectColor.ts';
import { projectTones } from './projectTones.ts';
import { readingTones } from './readingTones.ts';
import { contrast, mix } from './statusColors.ts';
import { paintBar, subscribeTheme } from './theme.ts';

// A session's room: its page has a little of its project's color, the one its name has in the Inbox, so you see where you
// are before you read a word. The ground takes it and your own bubbles more of it; code, cards and the agents' marks keep
// theirs. What lies on it is worked out anew for that ground (readingTones.ts), so words read as they do without one.
// Loaded with the first session.

/** How much of the project's color the ground has, and your bubble, in percent: this much, or as much as the words there allow. */
const ROOM = { dark: { ground: 11, bubble: 30 }, light: { ground: 3, bubble: 12 } };
/** The least words differ from what they lie on; a sign that was fainter than that already gets hardly fainter. */
const WORDS = 4.5;
const HARDLY = 0.95;
/** What the tones are worked out from (tokens.css, or a palette's). */
const FROM = ['--bg', '--surface', '--raised', '--sunken', '--text', '--text-2', '--muted', '--faint', '--accent', '--accent-strong', '--accent-ink', '--done', '--danger', '--run', '--limited'];

/** A session's ground and all that lies on it, in a project's color; `vars` is the theme's own. */
export function roomTones(vars: Record<string, string>, hue: number): Record<string, string> {
  const dark = contrast(vars['--bg'], '#000000') < contrast(vars['--bg'], '#ffffff');
  let { ground, bubble } = ROOM[dark ? 'dark' : 'light'];
  const color = projectTones(vars)[`--project-${hue}`];
  const tint = (name: string) => mix(vars[name], color, ground / 100);
  const reads = (sign: string) => ['--bg', '--surface'].every((g) => contrast(vars[sign], tint(g)) >= Math.min(WORDS, HARDLY * contrast(vars[sign], vars[g])));
  while (ground > 0 && !['--run', '--limited'].every(reads)) ground--;
  const tinted = { ...vars, '--bg': tint('--bg'), '--surface': tint('--surface') };
  while (bubble > ground && contrast(vars['--text'], mix(tinted['--surface'], color, bubble / 100)) < WORDS) bubble--;
  return { ...readingTones(tinted, [color, bubble / 100]), '--room': tinted['--surface'] };
}

let of = '';
const known = new Map<number, Record<string, string>>();
/** The same for the page's theme as it is now; null when it isn't in whole colors (a palette still on its way). */
function here(hue: number): Record<string, string> | null {
  const now = getComputedStyle(document.documentElement);
  const vars = Object.fromEntries(FROM.map((name) => [name, now.getPropertyValue(name).trim().toLowerCase()]));
  if (Object.values(vars).some((v) => !/^#[0-9a-f]{6}$/.test(v))) return null;
  const key = JSON.stringify(vars);
  if (key !== of) known.clear();
  of = key;
  if (!known.has(hue)) known.set(hue, roomTones(vars, hue));
  return known.get(hue)!;
}

/** Puts a session's frame into its project's room, whatever theme is put on meanwhile; what it returns takes it out again. */
export function enter(frame: HTMLElement, project: string, phone: boolean): () => void {
  const root = document.documentElement;
  const hue = projectHue(project);
  let put: string[] = [];
  const leave = () => {
    frame.classList.remove('room');
    for (const name of put) frame.style.removeProperty(name);
    put = [];
    if (phone) root.style.removeProperty('--room');
  };
  const paint = () => {
    leave();
    const tones = here(hue);
    if (!tones) return;
    // A phone's own (`--phone-*`) stand in for the others there (styles.css).
    put = Object.keys(tones).filter((name) => !name.startsWith(phone ? '--read-' : '--phone-'));
    for (const name of put) frame.style.setProperty(name, tones[name]);
    frame.classList.add('room');
    // Behind its status bar and home indicator is the document.
    if (phone) root.style.setProperty('--room', tones['--reading']);
    paintBar();
  };
  paint();
  const off = subscribeTheme(paint);
  return () => {
    off();
    leave();
    paintBar();
  };
}
