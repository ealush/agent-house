import { projectHue } from './projectColor.ts';
import { inHue, projectTones } from './projectTones.ts';
import { bubbles, groupTones, readingTones } from './readingTones.ts';
import { contrast, mix } from './statusColors.ts';
import { paintBarSoon, subscribeTheme } from './theme.ts';

/** With it, what's worked out from a palette alone (theme.ts), the Inbox's rows and the projects' names among it: one part, so neither can be here without the other. */
export const fittedTones = (vars: Record<string, string>): Record<string, string> => ({ ...readingTones(vars), ...groupTones(vars), ...projectTones(vars) });

// A session's room: its page has a little of its project's color, one of seven by its name, so you see where you
// are before you read a word. The ground takes it and your own bubbles more of it; code, cards and the agents' marks keep
// theirs. What lies on it is worked out anew for that ground (readingTones.ts), so words read as they do without one.
// Loaded once a palette is worn, else after the page.

/** How much of the project's color the ground has, and your bubble, in percent: this much, or as much as the words there allow.
 *  Your bubble then takes that color's own hue, as much of it for all seven (`hue`): only mixed, a warm one and a blue ground make gray. */
const ROOM = { dark: { ground: 11, bubble: 30, hue: 0.046 }, light: { ground: 3, bubble: 12, hue: 0.026 } };
/** The least words differ from what they lie on; a sign that was fainter than that already gets hardly fainter. */
const WORDS = 4.5;
const HARDLY = 0.95;
/** The least your own words differ from your bubble, where they do without a room; else what they have there. */
const YOURS = 7;
/** What the tones are worked out from (tokens.css, or a palette's). */
const FROM = ['--bg', '--surface', '--raised', '--sunken', '--text', '--text-2', '--muted', '--faint', '--accent', '--accent-strong', '--accent-ink', '--done', '--danger', '--run', '--limited'];

/** A session's ground and all that lies on it, in a project's color; `vars` is the theme's own. */
export function roomTones(vars: Record<string, string>, hue: number): Record<string, string> {
  const dark = contrast(vars['--bg'], '#000000') < contrast(vars['--bg'], '#ffffff');
  let { ground, bubble, hue: much } = ROOM[dark ? 'dark' : 'light'];
  const color = projectTones(vars)[`--project-${hue}`];
  const tint = (name: string) => mix(vars[name], color, ground / 100);
  const yours = () => [color, bubble / 100, (tone: string) => inHue(tone, hue, much)] as const;
  const reads = (sign: string) => ['--bg', '--surface'].every((g) => contrast(vars[sign], tint(g)) >= Math.min(WORDS, HARDLY * contrast(vars[sign], vars[g])));
  while (ground > 0 && !['--run', '--limited'].every(reads)) ground--;
  const tinted = { ...vars, '--bg': tint('--bg'), '--surface': tint('--surface') };
  const words = (tones: string[]) => tones.map((tone) => contrast(vars['--text'], tone));
  const least = words(bubbles(vars)).map((was) => Math.max(WORDS, Math.min(YOURS, was)));
  while (bubble > ground && words(bubbles(tinted, yours())).some((here, i) => here < least[i])) bubble--;
  return { ...readingTones(tinted, yours(), readingTones(vars)), '--room': tinted['--surface'] };
}

/** A color as the build may have shortened it (#fff), whole. */
export const whole = (color: string) => color.trim().toLowerCase().replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3');

/** The theme that's on, and the rooms in it. Reading it has the whole page's styles worked out first, so it's read once, not as each session comes. */
let on = { as: '', vars: {} as Record<string, string>, rooms: new Map<number, Record<string, string>>() };
/** A room in the theme that's on; null while that isn't in whole colors (a palette still on its way). */
function here(hue: number): Record<string, string> | null {
  const root = document.documentElement;
  // What the page itself was told, which is there to read: ah's own two are its styles' (tokens.css), a palette's colors are put on it, and some a moment later (theme.ts).
  const as = [root.dataset.theme, ...FROM.map((name) => root.style.getPropertyValue(name))].join();
  if (on.as !== as) {
    const now = getComputedStyle(root);
    const vars = Object.fromEntries(FROM.map((name) => [name, whole(now.getPropertyValue(name))]));
    if (Object.values(vars).some((v) => !/^#[0-9a-f]{6}$/.test(v))) return null;
    on = { as, vars, rooms: new Map() };
  }
  if (!on.rooms.has(hue)) on.rooms.set(hue, roomTones(on.vars, hue));
  return on.rooms.get(hue)!;
}

/** What each frame has on, and whose it is. */
const worn = new WeakMap<HTMLElement, { by: object; tones: Record<string, string> }>();
/** `tones` on `frame`: only what isn't the same there already, as each value that changes has all that stands in it styled anew. */
function put(frame: HTMLElement, by: object, tones: Record<string, string>): void {
  const had = worn.get(frame)?.tones ?? {};
  for (const name of Object.keys(had)) if (!(name in tones)) frame.style.removeProperty(name);
  for (const [name, tone] of Object.entries(tones)) if (had[name] !== tone) frame.style.setProperty(name, tone);
  // No class: a pane's are written anew as the focus moves.
  frame.toggleAttribute('data-colored', !!tones['--room']);
  worn.set(frame, { by, tones });
}
/** Each session on a phone's screen says its color ('' for none) while it's there. Goes one as another comes, or two at once (a split that turns narrow), the last to come is what's seen. */
const says = new Map<object, string>();
let edged = '';
/** What shows behind a phone's status bar and home indicator is the document (styles.css): its color, and the browser's own bar. */
function edge(): void {
  const color = [...says.values()].at(-1) ?? '';
  if (color === edged) return;
  edged = color;
  for (const el of [document.documentElement, document.body, document.getElementById('root')]) el?.style.setProperty('--room-edge', color);
  paintBarSoon();
}

/**
 * Puts a session's frame into its project's room, whatever theme is put on meanwhile; what it returns takes it out again.
 * Goes one session as another comes, the frame changes once and only in what differs. Goes the last, it's taken off when that page
 * is gone: with a long conversation still in it, all of that would be styled once more for nothing.
 */
export function enter(frame: HTMLElement, project: string | null, phone: boolean): () => void {
  const me = {};
  const hue = projectHue(project);
  const paint = () => {
    const tones = hue === null ? null : here(hue);
    // A phone's own (`--phone-*`) stand in for the others there (styles.css), and it reads on the background where a palette's surface is darker (`--reading`).
    const own = Object.fromEntries(Object.entries(tones ?? {}).filter(([name]) => !name.startsWith(phone ? '--read-' : '--phone-')));
    put(frame, me, tones && phone ? { ...own, '--room': tones['--reading']! } : own);
    if (phone) says.set(me, tones?.['--reading'] ?? '');
    edge();
  };
  paint();
  const off = subscribeTheme(paint);
  return () => {
    off();
    says.delete(me);
    queueMicrotask(() => {
      if (worn.get(frame)?.by === me) put(frame, me, {});
      edge();
    });
  };
}
