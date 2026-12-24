import tones from '../../../packages/design/status.json' with { type: 'json' };

export type StatusLabel = keyof typeof tones;
export const statusTones = tones;

function rgb(hex: string) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

function luminance(hex: string) {
  const [r, g, b] = rgb(hex).map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Match ThemePalette.mix, including rounding at the sRGB byte boundary. */
export function mix(from: string, to: string, t: number) {
  const other = rgb(to);
  return '#' + rgb(from).map((c, i) => Math.round(c + (other[i] - c) * t).toString(16).padStart(2, '0')).join('');
}

/**
 * A badge has its own opaque base so a highlighted row can't change its contrast.
 * Use the palette's own high-contrast ink if the semantic color is too close to
 * its tint. Computed once per custom theme, never per session or clock tick.
 */
export function statusVars(vars: Record<string, string>) {
  const result: Record<string, string> = {};
  const surface = vars['--surface'], text = vars['--text'];
  for (const tone of new Set(Object.values(tones))) {
    const request = tone === 'request';
    const quiet = tone === 'quiet' || tone === 'neutral';
    const color = request ? vars['--accent-ink'] : quiet ? vars[tone === 'quiet' ? '--muted' : '--text-2'] : vars['--' + tone];
    let background = request ? vars['--accent-strong'] : quiet ? vars['--raised'] : mix(surface, color, 0.12);
    let ink = color;
    if (contrast(ink, background) < 4.5) {
      if (request) {
        // Keep the accent as the only strong fill, moving it toward text as needed.
        for (let i = 1; i <= 20 && contrast(ink, background) < 4.5; i++)
          background = mix(vars['--accent-strong'], text, i / 20);
      } else {
        ink = text;
        if (contrast(ink, background) < 4.5) background = surface;
      }
    }
    result['--status-' + tone + '-ink'] = ink;
    result['--status-' + tone + '-base'] = background;
  }
  return result;
}
