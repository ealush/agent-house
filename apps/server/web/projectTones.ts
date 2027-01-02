import { contrast, mix } from './statusColors.ts';

// A project has a color of its own, by its name (projectColor.ts), the same on every device: it says at a glance which sessions
// belong together. No pink (what needs you), no cyan (at work), no green (finished) and no red. Worked out from the theme that's on:
// ah's own two have the names' in tokens.css, as worked out here; a palette's are worked out as it's put on (fittedTones.ts).
// Graphite's accent, limited mark and working mark are greys, so a project's name is a grey there too. Every other theme keeps these hues.
const HUES = [48, 72, 100, 242, 264, 288, 312];
/** Channel steps from the ink before a grey reads as a shade of its own. */
const OWN_SHADE = 32;

/** An oklch color as the screen shows it; null when no screen can. */
function hex(l: number, c: number, hue: number): string | null {
  const [a, b] = [c * Math.cos((hue * Math.PI) / 180), c * Math.sin((hue * Math.PI) / 180)];
  const [x, y, z] = [l + 0.3963377774 * a + 0.2158037573 * b, l - 0.1055613458 * a - 0.0638541728 * b, l - 0.0894841775 * a - 1.291485548 * b].map((v) => v ** 3);
  const rgb = [4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z, -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z, -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z];
  if (rgb.some((v) => v < -0.001 || v > 1.001)) return null;
  return '#' + rgb.map((v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * Math.max(v, 0) : 1.055 * Math.min(v, 1) ** (1 / 2.4) - 0.055)).toString(16).padStart(2, '0')).join('');
}

/** What a project's name can stand on: a card, on a phone's light page the surface, and either with the mouse over it. */
export const rowGrounds = (vars: Record<string, string>): string[] =>
  [vars['--raised'], vars['--surface']].flatMap((g) => [g, mix(g, vars['--text'], 0.05)]);

/** A channel when `#rrggbb` is a true grey, else nothing. */
function equalChannel(hex: string | undefined): number | null {
  if (!hex || hex.length < 7) return null;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  if ([r, g, b].some((n) => Number.isNaN(n))) return null;
  return r === g && g === b ? r : null;
}

function greyHex(n: number): string {
  const h = n.toString(16).padStart(2, '0');
  return `#${h}${h}${h}`;
}

/** Seven greys for a theme whose accent, limited mark and working mark are greys. Each reads at 4.5 on a row, none of them is the ink, and none sits within OWN_SHADE steps of it. Nothing for every other theme. */
function greyProjectTones(vars: Record<string, string>): Record<string, string> | null {
  if (['--accent', '--limited', '--run'].some((name) => equalChannel(vars[name]) === null)) return null;
  const text = equalChannel(vars['--text']);
  if (text === null) return null;
  const grounds = rowGrounds(vars);
  const ok: number[] = [];
  for (let n = 0; n <= 255; n++) {
    if (n === text) continue;
    if (grounds.every((g) => contrast(greyHex(n), g) >= 4.5)) ok.push(n);
  }
  const apart = ok.filter((n) => Math.abs(n - text) >= OWN_SHADE);
  const pool = apart.length >= 7 ? apart : ok;
  if (pool.length < 7) return null;
  return Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`--project-${i}`, greyHex(pool[Math.round(i * (pool.length - 1) / 6)])]));
}

/** Every project color for a theme: as strong as it can be read in small type (4.5 to 1) on each of those. */
export function projectTones(vars: Record<string, string>): Record<string, string> {
  const grey = greyProjectTones(vars);
  if (grey) return grey;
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
