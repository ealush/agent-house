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
 * So each is held to what it gave on the background, and no palette reads fainter for standing on the
 * surface: `raised` (inline code, chips), `sunken` (code blocks, diffs), `bubble` (your words), `card`
 * (another session's), code inside those two, and the box you type in. Worked out once a theme, as the
 * status colours are; tokens.css carries ah's own two (test/reading-tones.test.ts holds them to this).
 */
export function readingTones(vars: Record<string, string>): Record<string, string> {
  const { '--bg': bg, '--surface': surface, '--raised': raised, '--sunken': sunken, '--text': ink } = vars;
  const dark = contrast(bg, '#000000') < contrast(bg, '#ffffff');
  /** `own` on `ground`, no fainter than `was` on `under`, nor than `least`. */
  const hold = (own: string, ground: string, was: string, under: string, least = PLAIN) => reach(own, ground, ink, Math.max(least, contrast(was, under)));
  /** A step of ink over the ground: at least that much of it as there was over the background. */
  const inked = (part: number, least?: number) => hold(mix(surface, ink, part), surface, mix(bg, ink, part), bg, least);
  const bubbleWas = mix(bg, ink, 0.08), cardWas = mix(bg, raised, 0.45);
  const bubble = inked(0.08, BUBBLE[dark ? 'dark' : 'light']);
  const card = hold(mix(surface, raised, 0.45), surface, cardWas, bg);
  return {
    '--read-raised': hold(raised, surface, raised, bg),
    '--read-sunken': hold(sunken, surface, sunken, bg),
    '--read-bubble': bubble,
    '--read-bubble-raised': hold(raised, bubble, raised, bubbleWas),
    '--read-bubble-sunken': hold(sunken, bubble, sunken, bubbleWas),
    '--read-card': card,
    '--read-card-raised': hold(raised, card, raised, cardWas),
    '--read-card-sunken': hold(sunken, card, sunken, cardWas),
    '--read-box': inked(0.07),
    '--read-box-focus': inked(0.09),
  };
}
