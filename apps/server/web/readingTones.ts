import { contrast, mix } from './statusColors.ts';

/** The least a tone differs from what it lies on, whatever the palette: your bubble (light, dark), and code or a card. */
const BUBBLE = { light: 1.13, dark: 1.22 };
const PLAIN = 1.06;
/** On a phone, a request's card and inline code are held to more (DS-4). A desktop's request keeps its tint as it is. */
const PHONE = { ask: 1.19, code: 1.1 };
const DESKTOP = { ask: null, code: PLAIN };

/** The least a link's words, and grey ones, differ from what they lie on. */
const LINK = 4.5;
/** On the raised tone a link goes at most this far toward the text's colour, in percent: further, it no longer looks like a link (the app's cap too). */
const LINK_MOST = 52;
/** A chip's fill, in percent of the accent over what's under it: this much, or down to the least where its words need it. */
const CHIP = 12;
const CHIP_LEAST = 2;

/** `own` where it stands out enough from the ground under it; else `from`, by default that ground, moved toward `to` until it does. */
function reach(own: string, ground: string, to: string, want: number, from = ground, most = 100): string {
  let tone = own;
  for (let i = 1; contrast(tone, ground) < want && i <= most; i++) tone = mix(from, to, i / 100);
  return tone;
}

/** The boxes in a conversation with a ground of their own: so much of a colour over what's under them. */
const boxes = (vars: Record<string, string>, dark: boolean) => ({
  /** Your words. */
  bubble: [vars['--text'], 0.08],
  /** Another session's. */
  card: [vars['--raised'], 0.45],
  /** A request's (styles.css --ask-ground). */
  ask: [vars['--brand'], dark ? 0.12 : 0.07],
  /** An opened step (gui.css .tool-body). */
  step: [vars['--text'], 0.06],
}) as const satisfies Record<string, readonly [string, number]>;

/** A link's words on `ground`: the theme's accent, moved toward the text's colour only as far as they need to read there. */
export const linkTone = (vars: Record<string, string>, ground: string, most?: number) => reach(vars['--accent'], ground, vars['--text'], LINK, vars['--accent'], most);

/** A grey for words, on the lists' background and on the surface alike: the theme's own, moved toward the text's colour only as far as the harder of the two needs. */
export function greyTone(vars: Record<string, string>, name: '--text-2' | '--muted' | '--faint'): string {
  const { '--bg': bg, '--surface': surface, '--text': ink } = vars;
  const harder = contrast(vars[name], bg) < contrast(vars[name], surface) ? bg : surface;
  return reach(vars[name], harder, ink, LINK, vars[name]);
}

/**
 * How far words differ from a tint as it's painted. So faint a tint is laid on in whole steps of
 * colour, each channel up to one off what it works out to: this takes the step that brings it nearer
 * the words, so they read however it falls.
 */
export function paintedContrast(words: string, tint: string): number {
  const step = contrast(words, '#000000') > contrast(tint, '#000000') ? 1 : -1;
  const nearer = [1, 3, 5].map((i) => Math.max(0, Math.min(255, parseInt(tint.slice(i, i + 2), 16) + step)).toString(16).padStart(2, '0'));
  return contrast(words, `#${nearer.join('')}`);
}

/**
 * A chip (an @file, a session, a pull request) on `ground`: how much of the accent fills it, and its words.
 * The most fill, in whole percent, the accent still reads on as it's painted; only where the least is too much do the words
 * move toward the text's colour, as a link's do. Its outline is the accent's either way. The app's rule too.
 */
export function chipTone(vars: Record<string, string>, ground: string): { fill: number; ink: string } {
  const accent = vars['--accent'];
  const on = (fill: number) => mix(ground, accent, fill / 100);
  for (let fill = CHIP; fill >= CHIP_LEAST; fill--) if (paintedContrast(accent, on(fill)) >= LINK) return { fill, ink: accent };
  const least = on(CHIP_LEAST);
  for (let i = 1; i < 100; i++) {
    const ink = mix(accent, vars['--text'], i / 100);
    if (paintedContrast(ink, least) >= LINK) return { fill: CHIP_LEAST, ink };
  }
  return { fill: CHIP_LEAST, ink: vars['--text'] };
}

/** `chipTone` as tokens: `<ground>-chip` and `<ground>-chip-ink`. */
function chip(vars: Record<string, string>, ground: string, prefix = ''): Record<string, string> {
  const { fill, ink } = chipTone(vars, ground);
  return { [`${prefix}chip`]: `${fill}%`, [`${prefix}chip-ink`]: ink };
}

/** What lies on a conversation that stands on `ground`, none of it fainter than it was on any of `before`. */
function tones(vars: Record<string, string>, ground: string, before: string[], least: { code: number; ask: number | null }, dark: boolean) {
  const { '--surface': surface, '--raised': raised, '--sunken': sunken, '--text': ink } = vars;
  /** `own(under)` is a tone and what it lies on, as they were over `under`. */
  const hold = (own: string, on: string, was: (under: string) => [string, string], floor: number, to = ink, from = on) =>
    reach(own, on, to, Math.max(floor, ...before.map((under) => contrast(...was(under)))), from);
  const inked = (part: number) => hold(mix(ground, ink, part), ground, (under) => [mix(under, ink, part), under], PLAIN);
  const out: Record<string, string> = {
    raised: hold(raised, ground, (under) => [raised, under], least.code),
    sunken: hold(sunken, ground, (under) => [sunken, under], PLAIN),
    box: inked(0.07),
    'box-focus': inked(0.09),
    link: linkTone(vars, ground),
    ...chip(vars, ground),
  };
  for (const box of ['box', 'box-focus']) Object.assign(out, chip(vars, out[box], `${box}-`));
  const floors: Record<string, number | null> = { bubble: BUBBLE[dark ? 'dark' : 'light'], card: PLAIN, ask: least.ask, step: PLAIN };
  for (const [name, [colour, part]] of Object.entries(boxes(vars, dark))) {
    const floor = floors[name];
    // A request's was a tint of the surface wherever it stood; the others are of what's under them.
    const was = (under: string) => mix(name === 'ask' ? surface : under, colour, part);
    const own = mix(ground, colour, part);
    // A request's keeps its hue: in light more of the brand, in dark, where that turns loud, the same plum lighter.
    const box = floor === null ? own : hold(own, ground, (under) => [was(under), under], floor, name === 'ask' && !dark ? colour : ink, name === 'ask' ? own : ground);
    out[name] = box;
    out[`${name}-raised`] = hold(raised, box, (under) => [raised, was(under)], least.code);
    out[`${name}-sunken`] = hold(sunken, box, (under) => [sunken, was(under)], PLAIN);
    out[`${name}-link`] = linkTone(vars, box);
    Object.assign(out, chip(vars, box, `${name}-`));
  }
  return out;
}

const named = (prefix: string, set: Record<string, string>) => Object.fromEntries(Object.entries(set).map(([name, tone]) => [`--${prefix}-${name}`, tone]));

/**
 * What a phone's conversation, note and New session stand on (`--reading`, DS-4), and what lies on a
 * conversation there (`--phone-*`) and on a desktop's surface (`--read-*`).
 *
 * The ground is the surface; in a light palette whose surface is darker than its background it is the
 * background, so that reading never gets darker. A palette's raised and sunken tones are made to differ
 * from its background, and on its surface some are the very same colour. So each tone is held to what it
 * gave before: `raised` (inline code, chips), `sunken` (code blocks, diffs), the boxes with a ground of
 * their own and those two inside each, and the box you type in. A link's words are toned for each of
 * those grounds (`-link`), for the background, where a phone's lists stand (`--bg-link`), and for the raised
 * tone, a fold in a pull request's words (`--raised-link`). A chip's fill and words are too, and for the box
 * you type in, at rest and with the caret in it (`-chip`, `-chip-ink`). Grey words (`--muted`, `--faint`) are
 * held to a link's contrast on the background and the surface: most palettes' own grey is a comment's, too
 * faint for a time or a label. Worked out once a theme, as the status
 * colours are; tokens.css carries ah's own two (test/reading-tones.test.ts).
 */
export function readingTones(vars: Record<string, string>): Record<string, string> {
  const { '--bg': bg, '--surface': surface } = vars;
  const bright = (c: string) => contrast(c, '#000000');
  const dark = bright(bg) < contrast(bg, '#ffffff');
  const ground = !dark && bright(bg) > bright(surface) ? bg : surface;
  return {
    '--reading': ground,
    '--text-2': greyTone(vars, '--text-2'),
    '--muted': greyTone(vars, '--muted'),
    '--faint': greyTone(vars, '--faint'),
    '--bg-link': linkTone(vars, bg),
    '--raised-link': linkTone(vars, vars['--raised'], LINK_MOST),
    ...named('bg', chip(vars, bg)),
    ...named('read', tones(vars, surface, [bg, surface], DESKTOP, dark)),
    ...named('phone', tones(vars, ground, [bg, ground], PHONE, dark)),
  };
}
