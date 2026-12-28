import { contrast, mix } from './statusColors.ts';

// A project has a color of its own, by its name (projectColor.ts), the same on every device: it says at a glance which sessions
// belong together. No pink (what needs you), no cyan (at work), no green (finished) and no red. Worked out from the theme that's on:
// ah's own two have the names' in tokens.css, as worked out here; a palette's are worked out as it's put on (rooms.ts).
const HUES = [48, 72, 100, 242, 264, 288, 312];

/** An oklch color as the screen shows it; null when no screen can. */
function hex(l: number, c: number, hue: number): string | null {
  const [a, b] = [c * Math.cos((hue * Math.PI) / 180), c * Math.sin((hue * Math.PI) / 180)];
  const [x, y, z] = [l + 0.3963377774 * a + 0.2158037573 * b, l - 0.1055613458 * a - 0.0638541728 * b, l - 0.0894841775 * a - 1.291485548 * b].map((v) => v ** 3);
  const rgb = [4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z, -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z, -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z];
  if (rgb.some((v) => v < -0.001 || v > 1.001)) return null;
  return '#' + rgb.map((v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * Math.max(v, 0) : 1.055 * Math.min(v, 1) ** (1 / 2.4) - 0.055)).toString(16).padStart(2, '0')).join('');
}

/** `tone` in a project's color: as light as it is, and only as colorful as `c` (or as a screen can so light). */
export function inHue(tone: string, project: number, c: number): string {
  const light = (t: string) => contrast(t, '#000000') - 1;
  let l = Math.cbrt(light(tone) / 20);
  let out = tone;
  for (let i = 0; i < 3; i++) {
    let part = c;
    while (!(out = hex(l, part, HUES[project])!)) part -= 0.001;
    l *= Math.cbrt(light(tone) / light(out));
  }
  return out;
}

/** What a project's name can stand on: a card, on a phone's light page the surface, and either with the mouse over it. */
export const rowGrounds = (vars: Record<string, string>): string[] =>
  [vars['--raised'], vars['--surface']].flatMap((g) => [g, mix(g, vars['--text'], 0.05)]);

/** Every project color for a theme: as strong as it can be read in small type (4.5 to 1) on each of those. */
export function projectTones(vars: Record<string, string>): Record<string, string> {
  const grounds = rowGrounds(vars);
  const dark = contrast(vars['--text'], '#000000') > contrast(grounds[0], '#000000');
  const reads = (c: string | null) => !!c && grounds.every((g) => contrast(c, g) >= 4.5);
  return Object.fromEntries(HUES.map((hue, i) => {
    for (let step = 0; step < 50; step++)
      for (const c of [dark ? 0.1 : 0.13, 0.08, 0.05]) {
        const color = hex(dark ? 0.78 + step / 100 : 0.5 - step / 100, c, hue);
        if (reads(color)) return [`--project-${i}`, color!];
      }
    return [`--project-${i}`, vars['--text']];
  }));
}
