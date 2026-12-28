import { contrast, mix } from './statusColors.ts';

/** The least a tone differs from what it lies on, whatever the palette: your bubble (light, dark), and code or a card. */
const BUBBLE = { light: 1.13, dark: 1.22 };
const PLAIN = 1.06;
/** On a phone inline code is held to more (DS-4). */
const PHONE = { code: 1.1, hint: (vars: Record<string, string>, box: string) => mix(box, vars['--text'], 0.64) };
const DESKTOP = { code: PLAIN, hint: (vars: Record<string, string>) => vars['--faint'] };
/** A request's card off whatever it stands on (in light no further than white), its command's band off the card, and an answer's edge off what the answer stands on. */
const ASK = { light: 1.13, dark: 1.21, band: 1.15, edge: 3 };

/** How much of the text's color fills an answer, and is in what says more under one: at rest, and with the mouse over it (styles.css, `--answer-*`). */
const ANSWER = [[0.1, 0.3], [0.14, 0.5]] as const;

/**
 * The filled answer and every other filled button, as in the app (AnswerTones.swift): the accent, away from its ink as far as its words need to
 * read, and a step further under the pointer, and pressed.
 */
function filled(vars: Record<string, string>): Record<string, string> {
  const { '--accent-strong': own, '--accent-ink': ink } = vars;
  const away = contrast(ink, '#000000') > contrast(own, '#000000') ? '#000000' : '#ffffff';
  const fill = reach(own, ink, away, LINK, own);
  return { '--accent-strong': fill, '--accent-hover': mix(fill, away, 0.1), '--accent-press': mix(fill, away, 0.16) };
}

/** What waits, on the box you type in: so much of the text's colour over it, as in styles.css (`.queue-fold`, `.queue-row`), pointed at too. */
const QUEUE = [0.08, 0.13];

/** The least a link's words, and grey ones, differ from what they lie on. */
const LINK = 4.5;
/** On the raised tone a link goes at most this far toward the text's colour, in percent: further, it no longer looks like a link (the app's cap too). */
const LINK_MOST = 52;
/** A chip's fill, in percent of the accent over what's under it: this much, or down to the least where its words need it. */
const CHIP = 12;
const CHIP_LEAST = 2;
/** The most of a green or a red that is laid under words of the same colour. */
const TINT = 0.15;

/** `own` where it stands out enough from the ground under it; else `from`, by default that ground, moved toward `to` until it does. `end`: what's made of it before it's put there. */
function reach(own: string, ground: string, to: string, want: number, from = ground, most = 100, end = (tone: string) => tone): string {
  let tone = end(own);
  for (let i = 1; contrast(tone, ground) < want && i <= most; i++) tone = end(mix(from, to, i / 100));
  return tone;
}

/** The boxes in a conversation with a ground of their own: so much of a colour over what's under them. */
const boxes = (vars: Record<string, string>) => ({
  /** Your words. */
  bubble: [vars['--text'], 0.08],
  /** Another session's. */
  card: [vars['--raised'], 0.45],
  /** An opened step (gui.css .tool-body). */
  step: [vars['--text'], 0.06],
}) as const satisfies Record<string, readonly [string, number]>;

/** A link's words on `ground`: the theme's accent, moved toward the text's colour only as far as they need to read there. */
export const linkTone = (vars: Record<string, string>, ground: string, most?: number) => reach(vars['--accent'], ground, vars['--text'], LINK, vars['--accent'], most);

/** A grey for words, on the lists' background and on the surface alike: the theme's own, moved toward the text's colour only as far as the harder of the two needs. */
export function greyTone(vars: Record<string, string>, name: '--text-2' | '--muted' | '--faint' | '--run' | '--limited' | '--accent', on = [vars['--bg'], vars['--surface']]): string {
  const ink = vars['--text'];
  const harder = on.reduce((a, b) => (contrast(ink, b) < contrast(ink, a) ? b : a));
  return reach(vars[name], harder, ink, LINK, vars[name]);
}

/**
 * A green or a red for words (`--done`, `--danger`), on the page's two grounds and on a request's card: the theme's own, made
 * lighter in a dark theme and darker in a light one only as far as they need. Toward the text's grey they'd lose what they say.
 * `-tinted` is for words on a tint of that same colour (an error's box, a pill, a changed line's number), up to TINT of it.
 */
function signTones(vars: Record<string, string>, name: '--done' | '--danger', card: string, dark: boolean): Record<string, string> {
  const on = [vars['--bg'], vars['--surface'], card];
  const reads = (from: string, on: string[]) => {
    let tone = from;
    for (let i = 1; on.some((ground) => contrast(tone, ground) < LINK) && i <= 100; i++) tone = mix(from, dark ? '#ffffff' : '#000000', i / 100);
    return tone;
  };
  const tone = reads(vars[name], on);
  return { [name]: tone, [`${name}-tinted`]: reads(tone, on.map((ground) => mix(ground, tone, TINT))) };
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

/** `own(under)` is a tone and what it lies on, as they were over `under`: that tone on `on`, no fainter there than over any of `before`. */
const held = (vars: Record<string, string>, before: string[], own: string, on: string, was: (under: string) => [string, string], floor: number, end?: Over[2]) =>
  reach(own, on, vars['--text'], Math.max(floor, ...before.map((under) => contrast(...was(under)))), on, 100, end);
/** So much of a colour over a ground, and what's made of that at the end. */
type Over = readonly [string, number, ((tone: string) => string)?];
/** A box in a conversation on `ground`: so much of a colour over it. */
const boxed = (vars: Record<string, string>, ground: string, before: string[], [colour, part, end]: Over, floor: number) =>
  held(vars, before, mix(ground, colour, part), ground, (under) => [mix(under, colour, part), under], floor, end);

/**
 * `tone` where the words on it read (4.5), or as they do on `was`, the same tone without a room, where that's less. In a room it may
 * go on toward the words' own color to stay as far off what it lies `on`. Then it's `was`, where that stands off by `least`; else
 * itself, taken back toward `on` as far as the words need, and where the room is too near them itself, on toward `was`.
 */
function legible(tone: string, on: string, was: string | undefined, words: (tone: string) => number[], least = Infinity): string {
  if (!was) return tone;
  const need = words(was).map((had) => Math.min(LINK, had));
  const read = (tone: string) => words(tone).every((here, i) => here >= need[i]!);
  if (read(tone)) return tone;
  if (contrast(was, on) >= least) return was;
  let out = tone;
  for (const [from, to] of [[tone, on], [on, was]] as const) for (let i = 1; !read(out) && i <= 100; i++) out = mix(from, to, i / 100);
  return out;
}

/** What a conversation stands on, and what it stood on before. */
type Stands = [ground: string, before: string[]];
/** The grounds a conversation stands on, a wide page's and a phone's. */
function grounds(vars: Record<string, string>) {
  const { '--bg': bg, '--surface': surface } = vars;
  const bright = (c: string) => contrast(c, '#000000');
  const dark = bright(bg) < contrast(bg, '#ffffff');
  const reading = !dark && bright(bg) > bright(surface) ? bg : surface;
  const on = (ground: string): Stands => [ground, [bg, ground]];
  return { dark, reading, desk: on(surface), phone: on(reading) };
}

/** Your bubble alone, on a wide page and on a phone (`mine`: as in `readingTones`). */
export function bubbles(vars: Record<string, string>, mine?: Over): [string, string] {
  const { dark, desk, phone } = grounds(vars);
  const on = ([ground, before]: Stands) => boxed(vars, ground, before, mine ?? boxes(vars).bubble, BUBBLE[dark ? 'dark' : 'light']);
  return [on(desk), on(phone)];
}

/** What lies on a conversation that stands on `ground`, none of it fainter than it was on any of `before`. */
function tones(vars: Record<string, string>, ground: string, before: string[], least: typeof PHONE | typeof DESKTOP, dark: boolean, mine?: Over, plain?: (name: string) => string) {
  const { '--raised': raised, '--sunken': sunken, '--text': ink } = vars;
  const reads = (name: string, tone: string, on: string, off = PLAIN) => legible(tone, on, plain?.(name), (tone) => [contrast(ink, tone)], off);
  const hold = (own: string, on: string, was: (under: string) => [string, string], floor: number) => held(vars, before, own, on, was, floor);
  const inked = (part: number) => hold(mix(ground, ink, part), ground, (under) => [mix(under, ink, part), under], PLAIN);
  const out: Record<string, string> = {
    raised: reads('raised', hold(raised, ground, (under) => [raised, under], least.code), ground, least.code),
    sunken: reads('sunken', hold(sunken, ground, (under) => [sunken, under], PLAIN), ground),
    box: inked(0.07),
    'box-focus': inked(0.09),
    edge: reach(ground, ground, ink, ASK.edge),
    link: linkTone(vars, ground),
    ...chip(vars, ground),
  };
  for (const box of ['box', 'box-focus']) Object.assign(out, chip(vars, out[box], `${box}-`));
  // Read with the caret in the box too, where its ground is nearest the words.
  const hint = least.hint(vars, out.box);
  out['box-hint'] = reach(hint, out['box-focus'], ink, LINK, hint);
  const floors: Record<string, number> = { bubble: BUBBLE[dark ? 'dark' : 'light'], card: PLAIN, step: PLAIN };
  for (const [name, so] of Object.entries<Over>({ ...boxes(vars), ...(mine && { bubble: mine }) })) {
    const was = (under: string) => mix(under, so[0], so[1]);
    const box = boxed(vars, ground, before, so, floors[name]);
    out[name] = box;
    out[`${name}-raised`] = reads(`${name}-raised`, hold(raised, box, (under) => [raised, was(under)], least.code), box, least.code);
    out[`${name}-sunken`] = reads(`${name}-sunken`, hold(sunken, box, (under) => [sunken, was(under)], PLAIN), box);
    out[`${name}-link`] = linkTone(vars, box);
    out[`${name}-muted`] = greyTone(vars, '--muted', [box]);
    out[`${name}-faint`] = greyTone(vars, '--faint', [box]);
    Object.assign(out, chip(vars, box, `${name}-`));
  }
  return out;
}

/**
 * A request's card (`--ask`), the same one wherever it stands: on a phone's lists, on a conversation, on a
 * wide page. A neutral step off the lighter of the grounds, toward the text's colour in dark and toward
 * white in light. Its command's band (`-sunken`) is seen on it, an answer's edge (`-edge`) is 3:1, and its grey
 * words, links and chips read on it, the greys on the band too.
 */
function request(vars: Record<string, string>, dark: boolean, plain?: Record<string, string>): Record<string, string> {
  const { '--bg': bg, '--surface': surface, '--raised': raised, '--sunken': sunken, '--text': ink } = vars;
  const under = contrast(bg, '#000000') > contrast(surface, '#000000') ? bg : surface;
  const bandOn = (card: string) => reach(sunken, card, ink, ASK.band);
  // Its answers are filled with some of the text's color: their words, and what says more under them, read with the mouse over them too.
  const answers = (card: string) => ANSWER.flatMap(([part, more]) => [ink, mix(greyTone(vars, '--text-2', [card, bandOn(card)]), ink, more)].map((words) => contrast(words, mix(card, ink, part))));
  const card = legible(reach(under, under, dark ? ink : '#ffffff', ASK[dark ? 'dark' : 'light']), under, plain?.['--ask'], answers);
  const band = bandOn(card);
  return {
    '--ask': card,
    '--ask-raised': reach(raised, card, ink, PLAIN),
    '--ask-sunken': band,
    '--ask-edge': reach(card, card, ink, ASK.edge),
    // Round the filled one: its own color, or a step further off the card where that stands too near.
    '--ask-lead-edge': reach(filled(vars)['--accent-strong']!, card, dark ? '#ffffff' : '#000000', ASK.edge, filled(vars)['--accent-strong']!),
    '--ask-text-2': greyTone(vars, '--text-2', [card, band]),
    '--ask-muted': greyTone(vars, '--muted', [card, band]),
    '--ask-faint': greyTone(vars, '--faint', [card, band]),
    '--ask-link': linkTone(vars, card),
    ...named('ask', chip(vars, card)),
  };
}

/** The Inbox's rows stand on a card, on a phone's light page on the surface: their greys, what one is doing, a plan's limit and the word before a draft read on either. */
export const groupTones = (vars: Record<string, string>): Record<string, string> =>
  Object.fromEntries((['--muted', '--faint', '--run', '--limited', '--accent'] as const).map((name) => [name.replace('--', '--group-'), greyTone(vars, name, [vars['--raised'], vars['--surface']])]));

/** What waits, in the box you type in: its grey words and its red ones read there, on a phone and a desktop, with the caret in the box and without. */
function queue(vars: Record<string, string>, boxes: string[], dark: boolean): Record<string, string> {
  const on = boxes.flatMap((box) => QUEUE.map((part) => mix(box, vars['--text'], part)));
  const harder = on.reduce((a, b) => (contrast(vars['--danger'], b) < contrast(vars['--danger'], a) ? b : a));
  return {
    '--queue-muted': greyTone(vars, '--text-2', on),
    '--queue-danger': reach(vars['--danger'], harder, dark ? '#ffffff' : '#000000', LINK, vars['--danger']),
  };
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
 * their own and those two inside each, and the box you type in. An answer there has an edge of 3:1 (`-edge`), as a request's have on their card. A link's words are toned for each of
 * those grounds (`-link`), for the background, where a phone's lists stand (`--bg-link`), and for the raised
 * tone, a fold in a pull request's words (`--raised-link`). A chip's fill and words are too, and for the box
 * you type in, at rest and with the caret in it (`-chip`, `-chip-ink`). Grey words (`--muted`, `--faint`) are
 * held to a link's contrast on the background and the surface, and on each of the boxes (`-muted`, `-faint`), the
 * words an empty box shows on that box (`-box-hint`), and a green and a red (`--done`, `--danger`) on the page and on a tint of their own (`-tinted`):
 * most palettes' own grey is a comment's, too faint for a time or a label. Worked out once a theme, as the status
 * colours are; tokens.css carries ah's own two (test/reading-tones.test.ts). `mine`: what your bubble has over its ground,
 * where that isn't the text's colour (rooms.ts); `plain`: this theme's tones without a room, whose words these keep readable.
 */
export function readingTones(vars: Record<string, string>, mine?: Over, plain?: Record<string, string>): Record<string, string> {
  const { '--bg': bg } = vars;
  const { dark, reading, desk: wide, phone: narrow } = grounds(vars);
  const asks = request(vars, dark, plain);
  const of = (prefix: string) => plain && ((name: string) => plain[`--${prefix}-${name}`]!);
  const [desk, phone] = [tones(vars, ...wide, DESKTOP, dark, mine, of('read')), tones(vars, ...narrow, PHONE, dark, mine, of('phone'))];
  return {
    '--reading': reading,
    '--text-2': greyTone(vars, '--text-2'),
    '--muted': greyTone(vars, '--muted'),
    '--faint': greyTone(vars, '--faint'),
    '--bg-link': linkTone(vars, bg),
    '--raised-link': linkTone(vars, vars['--raised'], LINK_MOST),
    ...named('bg', chip(vars, bg)),
    ...named('read', desk),
    ...named('phone', phone),
    ...filled(vars),
    ...asks,
    ...queue(vars, [desk, phone].flatMap((t) => [t.box, t['box-focus']]), dark),
    ...signTones(vars, '--done', asks['--ask'], dark),
    ...signTones(vars, '--danger', asks['--ask'], dark),
  };
}
