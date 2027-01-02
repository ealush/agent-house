import { contrast, mix } from './statusColors.ts';

/** What goes by a palette's accent: data in charts where it's a grey (the app's `greyChart`), and the logo's arrow where white doesn't read on it. */
export function accentTones(vars: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  const accent = vars['--accent']!;
  if (/^#(..)\1\1$/i.test(accent)) {
    const dark = contrast(vars['--bg']!, '#ffffff') > contrast(vars['--bg']!, '#000000');
    let bar = dark ? '#9a9a9a' : '#6e6e6e';
    for (let step = 1; contrast(bar, vars['--surface']!) < 3 && step <= 20; step++) bar = mix(dark ? '#9a9a9a' : '#6e6e6e', vars['--text']!, step / 20);
    out['--gui-bar-grey'] = out['--chart-1'] = bar;
  }
  if (contrast('#ffffff', accent) < 3) out['--logo-ink'] = vars['--accent-ink']!;
  return out;
}
