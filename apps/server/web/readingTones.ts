import { contrast, mix } from './statusColors.ts';

/** The least a tone differs from what it lies on, whatever the palette: your bubble (light, dark), and code or a card. */
const BUBBLE = { light: 1.13, dark: 1.22 };
const PLAIN = 1.06;

/** `own` where it stands out enough from the ground under it; else the ground moved toward the ink until it does. */
function reach(own: string, ground: string, ink: string, want: number): string {
  let tone = own;
  for (let i = 1; contrast(tone, ground) < want && i <= 100; i++) tone = mix(ground, ink, i / 100);
  return tone;
}

/**
 * What lies on a conversation, in tones that stand out on the surface (DS-4). A palette's raised and
 * sunken tones are made to differ from its background; on its surface some are the very same colour.
 * So each is held to what it gave on either ground, and no palette reads fainter for standing on the
 * surface: `raised` (inline code, chips), `sunken` (code blocks, diffs), `bubble` (your words), `card`
 * (another session's), code inside those two, and the box you type in. Worked out once a theme, as the
 * status colours are; tokens.css carries ah's own two (test/reading-tones.test.ts holds them to this).
 */
export function readingTones(vars: Record<string, string>): Record<string, string> {
  const { '--bg': bg, '--surface': surface, '--raised': raised, '--sunken': sunken, '--text': ink } = vars;
  const dark = contrast(bg, '#000000') < contrast(bg, '#ffffff');
  /** `own` on `ground`, no fainter than any of these pairs were, nor than `least`. */
  const hold = (own: string, ground: string, were: Array<[string, string]>, least = PLAIN) => reach(own, ground, ink, Math.max(least, ...were.map(([tone, under]) => contrast(tone, under))));
  /** A step of ink over the surface: at least as much of one as over the background. */
  const inked = (part: number, least?: number) => hold(mix(surface, ink, part), surface, [[mix(bg, ink, part), bg]], least);
  const bubble = inked(0.08, BUBBLE[dark ? 'dark' : 'light']);
  const card = hold(mix(surface, raised, 0.45), surface, [[mix(bg, raised, 0.45), bg]]);
  /** Code inside your bubble or a card: as it was in a phone's (on the background) and a desktop's (on the surface). */
  const within = (tone: string, ground: string, over: string, part: number) => hold(tone, ground, [[tone, mix(bg, over, part)], [tone, mix(surface, over, part)]]);
  return {
    '--read-raised': hold(raised, surface, [[raised, bg]]),
    '--read-sunken': hold(sunken, surface, [[sunken, bg]]),
    '--read-bubble': bubble,
    '--read-bubble-raised': within(raised, bubble, ink, 0.08),
    '--read-bubble-sunken': within(sunken, bubble, ink, 0.08),
    '--read-card': card,
    '--read-card-raised': within(raised, card, raised, 0.45),
    '--read-card-sunken': within(sunken, card, raised, 0.45),
    '--read-box': inked(0.07),
    '--read-box-focus': inked(0.09),
  };
}
