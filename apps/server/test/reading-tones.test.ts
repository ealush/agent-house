// What lies on a conversation stands out on the surface at least as well as it did on the background,
// in ah's own two themes and every built-in palette (web/readingTones.ts, DS-4): some palettes' raised
// or sunken tone is their surface's very colour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chipTone, groupTones, linkTone, readingTones } from '../web/readingTones.ts';
import { contrast, mix } from '../web/statusColors.ts';
import { omarchyVars, type OmarchyPalette } from '../web/theme.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const palettes = JSON.parse(read('../../../packages/design/palettes.json')).palettes as Array<OmarchyPalette & { id: string }>;
const css = read('../web/tokens.css');
/** A theme's own block of tokens.css: its first after `from`. */
const block = (from: number) => Object.fromEntries([...css.slice(from, css.indexOf('\n}', from)).matchAll(/^\s*(--[\w-]+): (#[0-9a-f]{6}|\d+%);/gm)].map((m) => [m[1], m[2]]));
const dark = block(css.indexOf('/* ground and surfaces */'));
const own = { dark, light: { ...dark, ...block(css.indexOf("\n:root[data-theme='light'] {\n  --bg")) } };
const themes = [
  { id: 'ah dark', mode: 'dark', vars: own.dark },
  { id: 'ah light', mode: 'light', vars: own.light },
  ...palettes.map((p) => ({ id: p.id, mode: p.mode, vars: omarchyVars(p) })),
];

const floors = { desktop: { code: 1.06 }, phone: { code: 1.1 } };
const light = (c: string) => contrast(c, '#000000');

test('reading is on the surface, and in a light theme on the lighter of surface and background', () => {
  const onBackground = themes.filter(({ vars }) => readingTones(vars)['--reading'] !== vars['--surface']);
  assert.deepEqual(onBackground.map((t) => t.id), ['catppuccin-latte', 'gruvbox-light', 'solarized-light', 'graphite']);
  for (const { id, mode, vars } of themes) {
    const ground = readingTones(vars)['--reading'];
    if (mode === 'light') assert.ok(light(ground) >= light(vars['--bg']) && light(ground) >= light(vars['--surface']), `${id}: ${ground}`);
  }
});

test("nothing on a conversation is fainter than it was, on a phone or a desktop, in any theme", () => {
  assert.equal(themes.length, 18);
  for (const { id, mode, vars } of themes) {
    const t = readingTones(vars);
    const [bg, surface, raised, sunken, ink] = ['--bg', '--surface', '--raised', '--sunken', '--text'].map((k) => vars[k]);
    for (const [place, prefix, ground, before] of [['desktop', '--read-', surface, [surface]], ['phone', '--phone-', t['--reading'], [bg]]] as const) {
      const now = (name: string) => t[prefix + name];
      const { code } = floors[place];
      // What it is, what it is on, and the least it may be; then what it was, over what a conversation stood on there.
      const rows: Array<[string, string, string, number, (under: string) => [string, string]]> = [
        ['inline code', now('raised'), ground, code, (u) => [raised, u]],
        ['a code block', now('sunken'), ground, 1.06, (u) => [sunken, u]],
        ['the box you type in', now('box'), ground, 1.06, (u) => [mix(u, ink, 0.07), u]],
        ['the box, typed in', now('box-focus'), ground, 1.06, (u) => [mix(u, ink, 0.09), u]],
      ];
      // Every box with a ground of its own, and code in it.
      const boxes: Array<[string, string, number, (under: string) => string]> = [
        ['your bubble', 'bubble', mode === 'light' ? 1.13 : 1.22, (u) => mix(u, ink, 0.08)],
        ["another session's card", 'card', 1.06, (u) => mix(u, raised, 0.45)],
        ['an opened step', 'step', 1.06, (u) => mix(u, ink, 0.06)],
      ];
      for (const [what, name, least, was] of boxes)
        rows.push(
          [what, now(name), ground, least, (u) => [was(u), u]],
          [`inline code in ${what}`, now(`${name}-raised`), now(name), code, (u) => [raised, was(u)]],
          [`a code block in ${what}`, now(`${name}-sunken`), now(name), 1.06, (u) => [sunken, was(u)]],
        );
      for (const [what, tone, on, least, was] of rows) {
        const past = Math.max(...before.map((u) => contrast(...was(u)))), after = contrast(tone, on);
        assert.ok(after >= past && after >= least, `${id}, ${place}: ${what} is ${after.toFixed(3)}:1 on ${on}, was ${past.toFixed(3)}:1, at least ${least}`);
        assert.ok(contrast(ink, tone) >= 4.5, `${id}, ${place}: words on ${what} read (${contrast(ink, tone).toFixed(2)}:1)`);
      }
    }
  }
});

test("a request's card is neutral and seen on whatever it stands on, its band and its edges are seen on it, and its words read, in any theme", () => {
  for (const { id, mode, vars } of themes) {
    const t = readingTones(vars), card = t['--ask'], band = t['--ask-sunken'], ink = vars['--text'];
    // Between a ground of the theme and the text's colour or white: no accent in it.
    const under = [vars['--bg'], vars['--surface']].toSorted((a, b) => light(b) - light(a))[0];
    assert.ok(Array.from({ length: 101 }, (_, i) => mix(under, mode === 'light' ? '#ffffff' : ink, i / 100)).includes(card), `${id}: ${card} is a step off ${under}`);
    for (const ground of [vars['--bg'], vars['--surface'], t['--reading']]) {
      const off = contrast(card, ground);
      // In light no card is lighter than white: a line round it does the rest (styles.css, test/ui/request-card.test.ts).
      assert.ok(mode === 'light' ? off >= 1.13 || card === '#ffffff' : off >= 1.21, `${id}: the card is ${off.toFixed(2)}:1 on ${ground}`);
    }
    assert.ok(contrast(band, card) >= 1.15, `${id}: its command's band is ${contrast(band, card).toFixed(2)}:1`);
    assert.ok(contrast(t['--ask-edge'], card) >= 3, `${id}: an answer's edge is ${contrast(t['--ask-edge'], card).toFixed(2)}:1`);
    for (const words of [ink, t['--ask-text-2'], t['--ask-muted'], t['--ask-faint']])
      for (const on of [card, band]) assert.ok(contrast(words, on) >= 4.5, `${id}: ${words} on ${on} is ${contrast(words, on).toFixed(2)}:1`);
  }
});

test("Open on a finished session's card is plainly a button in any theme: its edge is seen and its word reads, at rest, pointed at and pressed", () => {
  const styles = read('../web/styles.css');
  const part = (from: string, what: RegExp) => Number(what.exec(styles.slice(styles.indexOf(`\n${from} {`)))![1]) / 100;
  const edge = part('.nudge-cards', /--open-edge: color-mix\(in srgb, var\(--muted\) (\d+)%, var\(--surface\)\);/);
  const under = [0, part(':where(:root:not([data-touch])) .nudge.finished .nudge-open:hover', /var\(--text\) (\d+)%/), part('.nudge.finished .nudge-open:active', /var\(--text\) (\d+)%/)];
  for (const { id, vars } of themes) {
    const [card, ink, grey] = [vars['--surface'], vars['--text'], readingTones(vars)['--muted'] ?? vars['--muted']];
    const line = mix(card, grey, edge);
    const grounds = under.map((t) => mix(card, ink, t));
    for (const [i, on] of grounds.entries()) {
      assert.ok(contrast(line, on) >= 3, `${id}: its edge is ${contrast(line, on).toFixed(2)}:1, ground ${i}`);
      assert.ok(contrast(ink, on) >= 4.5, `${id}: its word is ${contrast(ink, on).toFixed(2)}:1, ground ${i}`);
    }
    assert.ok(contrast(grounds[2], card) > contrast(grounds[1], card) && contrast(grounds[1], card) > 1.1, `${id}: pointed at ${contrast(grounds[1], card).toFixed(2)}, pressed ${contrast(grounds[2], card).toFixed(2)}`);
  }
});

test("a link's words read at 4.5:1 on whatever they stand on, in any theme, and are the accent where that does", () => {
  const moved: string[] = [], ids = themes.map((t) => t.id);
  for (const { id, vars } of themes) {
    const t = readingTones(vars), accent = vars['--accent'];
    const grounds: Array<[string, string, string]> = [["a phone's list", '--bg-link', vars['--bg']], ["a fold in a pull request's words", '--raised-link', vars['--raised']], ['a page', '--read-link', vars['--surface']], ["a phone's conversation", '--phone-link', t['--reading']]];
    for (const prefix of ['--read-', '--phone-']) for (const box of ['bubble', 'card', 'step']) grounds.push([prefix + box, `${prefix}${box}-link`, t[prefix + box]]);
    grounds.push(["a request's card", '--ask-link', t['--ask']]);
    for (const [where, name, ground] of grounds) {
      const link = t[name], reads = contrast(link, ground);
      assert.ok(reads >= 4.5, `${id}: a link on ${where} is ${link} on ${ground}, ${reads.toFixed(2)}:1`);
      if (contrast(accent, ground) >= 4.5) assert.equal(link, accent, `${id}: a link on ${where} reads as the accent, and stays it`);
      else {
        // On the way from the accent to the text's colour, and no further than it needs.
        const step = Array.from({ length: 101 }, (_, i) => mix(accent, vars['--text'], i / 100)).indexOf(link);
        if (name === '--raised-link') assert.ok(step <= 52, `${id}: a link on ${where} still looks like one (${step}%)`);
        assert.ok(step > 0 && contrast(mix(accent, vars['--text'], (step - 1) / 100), ground) < 4.5, `${id}: a link on ${where} is moved only as far as it needs (${step}%)`);
        if (!moved.includes(id)) moved.push(id);
      }
    }
  }
  assert.deepEqual(moved, ['catppuccin-latte', 'dracula', 'gruvbox-light', 'one-dark', 'solarized-dark', 'solarized-light'].toSorted((a, b) => ids.indexOf(a) - ids.indexOf(b)));
  // Where not even the text's colour reads, that's as far as it goes.
  assert.equal(linkTone({ '--accent': '#808080', '--text': '#8a8a8a' }, '#777777'), '#8a8a8a');
});

test("a chip's words read at 4.5:1 on whatever it stands on, with as much of its fill as they leave, in any theme", (ctx) => {
  assert.equal(themes.length, 18);
  const moved = new Set<string>();
  for (const { id, vars } of themes) {
    const t = readingTones(vars), accent = vars['--accent'], ink = vars['--text'], says: string[] = [];
    const grounds: Array<[string, string, string]> = [["a phone's list", '--bg-chip', vars['--bg']], ['a page', '--read-chip', vars['--surface']], ["a phone's conversation", '--phone-chip', t['--reading']]];
    for (const [place, prefix] of [['desktop', '--read-'], ['phone', '--phone-']] as const)
      for (const [what, name] of [['the box', 'box'], ['the box, typed in', 'box-focus'], ['your bubble', 'bubble'], ["another session's card", 'card'], ['a step', 'step']]) grounds.push([`${what} (${place})`, `${prefix}${name}-chip`, t[prefix + name]]);
    grounds.push(['a request', '--ask-chip', t['--ask']]);
    for (const [where, name, ground] of grounds) {
      const fill = Number(t[name].replace('%', '')), words = t[`${name}-ink`];
      // As it's painted: any whole step of colour a tint can be off by, not only what it works out to.
      const reads = (color: string, percent: number) => {
        const tint = mix(ground, accent, percent / 100), at = [1, 3, 5].map((i) => parseInt(tint.slice(i, i + 2), 16));
        return Math.min(...[-1, 0, 1].map((d) => contrast(color, '#' + at.map((c) => Math.max(0, Math.min(255, c + d)).toString(16).padStart(2, '0')).join(''))));
      };
      const at = `${id}: a chip on ${where} (${ground}) is ${words} on ${fill}%, ${reads(words, fill).toFixed(2)}:1`;
      assert.ok(Number.isInteger(fill) && fill >= 2 && fill <= 12, at);
      assert.ok(reads(words, fill) >= 4.5, at);
      // The fill goes first, one percent at a time: one more and the accent wouldn't read.
      if (fill < 12) assert.ok(reads(accent, fill + 1) < 4.5, `${at}: no fainter than it needs`);
      if (words !== accent) {
        const step = Array.from({ length: 101 }, (_, i) => mix(accent, ink, i / 100)).indexOf(words);
        assert.ok(fill === 2 && reads(accent, 2) < 4.5 && step > 0 && reads(mix(accent, ink, (step - 1) / 100), 2) < 4.5, `${at}: the words move only where the least fill is too much, and no further than they need (${step}%)`);
        moved.add(id);
        says.push(`${where} 2% + words ${step}%`);
      } else says.push(`${where} ${fill}%`);
    }
    ctx.diagnostic(`${id}: ${says.join(' · ')}`);
  }
  assert.deepEqual([...moved], ['ah dark', 'catppuccin-latte', 'gruvbox-light', 'solarized-dark', 'solarized-light']);
  assert.deepEqual(chipTone(own.dark, own.dark['--surface']), { fill: 12, ink: own.dark['--accent'] });
});

test("tokens.css carries ah's own two as worked out", () => {
  for (const [name, vars] of Object.entries(own)) {
    const tones = { ...readingTones(vars), ...groupTones(vars) };
    assert.deepEqual(Object.fromEntries(Object.keys(tones).map((k) => [k, vars[k]])), tones, name);
  }
});

test('grey words read on the background and the surface in every theme, no greyer than they need to be, and ah\'s own stay as they are', () => {
  const moved: string[] = [];
  for (const { id, vars } of themes) {
    const t = readingTones(vars);
    for (const name of ['--text-2', '--muted', '--faint']) {
      const on = (tone: string) => Math.min(contrast(tone, vars['--bg']), contrast(tone, vars['--surface']));
      assert.ok(on(t[name]) >= 4.5, `${id}: ${name} ${t[name]} is ${on(t[name]).toFixed(2)}`);
      if (on(vars[name]) >= 4.5) assert.equal(t[name], vars[name], `${id}: ${name} read already`);
      else {
        assert.ok(on(t[name]) < 4.7, `${id}: ${name} went no further than it needs, ${on(t[name]).toFixed(2)}`);
        if (name === '--muted') moved.push(id);
      }
    }
    // Still grey beside the words: what says less is never the stronger of the two.
    assert.ok(contrast(t['--muted'], vars['--surface']) < contrast(vars['--text'], vars['--surface']), id);
  }
  assert.deepEqual(themes.map((t) => t.id).filter((id) => !moved.includes(id)), ['ah dark', 'ah light', 'github-dark', 'graphite']);
});

test("grey words read at 4.5:1 in your bubble, in another session's card and in an opened step, in every theme, and move no further than that takes", () => {
  const moved = new Set<string>();
  for (const { id, vars } of themes) {
    const t = readingTones(vars);
    for (const box of ['bubble', 'card', 'step'].flatMap((b) => [`--read-${b}`, `--phone-${b}`])) for (const name of ['--muted', '--faint'] as const) {
      const grey = t[box + name.slice(1)], is = contrast(grey, t[box]);
      assert.ok(is >= 4.5, `${id}: ${name} on ${box}, ${grey} on ${t[box]}, is ${is.toFixed(2)}`);
      if (contrast(vars[name], t[box]) >= 4.5) assert.equal(grey, vars[name], `${id}: ${name} read on ${box} already`);
      else {
        assert.ok(is < 4.75, `${id}: ${name} on ${box} went no further than it needs, ${is.toFixed(2)}`);
        moved.add(id);
      }
    }
  }
  // Only ah's own light and GitHub's greys were never too faint on one.
  assert.deepEqual(themes.map((th) => th.id).filter((id) => !moved.has(id)), ['ah light', 'github-dark']);
});

test("the words an empty box shows read at 4.5:1 on it, with the caret in it and without, in every theme, on a phone and a desktop", () => {
  for (const { id, vars } of themes) {
    const t = readingTones(vars);
    for (const where of ['--read', '--phone']) for (const box of [`${where}-box`, `${where}-box-focus`]) {
      const is = contrast(t[`${where}-box-hint`], t[box]);
      assert.ok(is >= 4.5, `${id}: ${where}-box-hint ${t[`${where}-box-hint`]} on ${box} ${t[box]} is ${is.toFixed(2)}`);
      assert.ok(contrast(vars['--text'], t[box]) > is, `${id}: quieter than what you type`);
    }
  }
});

test('a green and a red read at 4.5:1 on the page, on a request and on a tint of their own, and keep their hue, in every theme', () => {
  const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  // A grey has no hue: hue() divides by the span of its channels, which is zero.
  const grey = (hex: string) => { const [r, g, b] = channels(hex); return r === g && g === b; };
  const hue = (hex: string) => {
    const [r, g, b] = channels(hex);
    const most = Math.max(r, g, b), span = most - Math.min(r, g, b);
    return (60 * (most === r ? (g - b) / span : most === g ? 2 + (b - r) / span : 4 + (r - g) / span) + 360) % 360;
  };
  for (const { id, vars } of themes) {
    const t = readingTones(vars);
    for (const name of ['--done', '--danger'] as const) {
      const reads = (tone: string, ground: string, least: number) => assert.ok(contrast(tone, ground) >= least, `${id}: ${name} ${tone} on ${ground} is ${contrast(tone, ground).toFixed(2)}`);
      for (const ground of [vars['--bg'], vars['--surface'], t['--ask']]) {
        reads(t[name], ground, 4.5);
        for (const part of [0.08, 0.09, 0.12, 0.13, 0.15]) reads(t[`${name}-tinted`], mix(ground, t[name], part), 4.5);
        // A changed line's + or −, a mark beside the code.
        reads(t[name], mix(ground, t[name], 0.12), 3);
      }
      for (const tone of [t[name], t[`${name}-tinted`]]) {
        // Authored grey stays grey. Every other theme keeps its hue within 4 degrees.
        if (grey(vars[name])) assert.ok(grey(tone), `${id}: ${name} was grey ${vars[name]} and came out ${tone}`);
        else {
          const turned = Math.abs(((hue(tone) - hue(vars[name]) + 540) % 360) - 180);
          assert.ok(turned <= 4, `${id}: ${name} turned ${turned.toFixed(1)} degrees, from ${vars[name]} to ${tone}`);
        }
      }
      if (id === 'ah dark' || id === 'ah light') assert.equal(t[name], vars[name], `${id}: ${name} is as it was`);
    }
  }
});

test("words on a tint of a green or a red are in that colour's tone for it", () => {
  const plain: string[] = [];
  let tinted = 0;
  for (const file of ['styles.css', 'site-theme.css', 'gui/gui.css', 'review/review.css']) {
    for (const [, selector, body] of read(`../web/${file}`).replace(/\/\*[^]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const colour = body.match(/background(?:-color)?:[^;]*var\(--(done|danger)\) \d+%/)?.[1];
      if (!colour) continue;
      if (new RegExp(`(^|[\\s;])color: var\\(--${colour}\\)`).test(body)) plain.push(`${file}: ${selector.trim()}`);
      if (body.includes(`color: var(--${colour}-tinted)`)) tinted++;
    }
  }
  assert.deepEqual(plain, []);
  assert.ok(tinted >= 10, `${tinted} found`);
});

test("what waits reads in the box you type in, in every theme: its words, its greys and its reds, pointed at too, with the caret in the box and without", () => {
  for (const { id, vars } of themes) {
    const t = readingTones(vars);
    for (const box of ['--read-box', '--read-box-focus', '--phone-box', '--phone-box-focus']) for (const part of [0.08, 0.13]) for (const words of [vars['--text'], t['--queue-muted'], t['--queue-danger']]) {
      const row = mix(t[box], vars['--text'], part);
      assert.ok(contrast(words, row) >= 4.5, `${id}: ${words} on ${row} (${box}), ${contrast(words, row)}`);
    }
  }
});

// What Omarchy's own themes give the page (theme.ts), beside ours: a palette of any kind can be worn.
test("in every theme, a desktop's own too, code and your message are seen on what they lie on, and an answer has an edge of 3:1 and a fill", () => {
  const desktop = JSON.parse(read('./fixtures/desktop-themes.json')) as Record<string, Record<string, string>>;
  const every = [...themes, ...Object.entries(desktop).map(([id, colors]) => ({ id: `the desktop's ${id}`, vars: omarchyVars({ colors } as unknown as OmarchyPalette) }))];
  assert.equal(every.length, 42);
  const part = Number(/--answer-ground: color-mix\(in srgb, var\(--text\) (\d+)%/.exec(read('../web/styles.css'))![1]) / 100;
  for (const { id, vars } of every) {
    const t = { ...vars, ...readingTones(vars) } as Record<string, string>;
    const off = (tone: string, on: string, least: number) => assert.ok(contrast(t[tone]!, t[on]!) >= least, `${id}: ${tone} on ${on} is ${contrast(t[tone]!, t[on]!).toFixed(3)}`);
    for (const [on, ground] of [['--read', '--surface'], ['--phone', '--reading']] as const) {
      off(`${on}-bubble`, ground, 1.13);
      for (const box of ['', '-bubble', '-card']) for (const tone of ['raised', 'sunken']) off(`${on}${box}-${tone}`, box ? on + box : ground, 1.055);
      for (const words of ['muted', 'link']) off(`${on}-bubble-${words}`, `${on}-bubble`, 4.5);
    }
    for (const [edge, on, least] of [['--ask-edge', '--ask', 1.15], ['--read-edge', '--surface', 1.14], ['--phone-edge', '--reading', 1.14]] as const) {
      off(edge, on, 3);
      const fill = contrast(mix(t[on]!, t['--text']!, part), t[on]!);
      assert.ok(fill >= least, `${id}: an answer's fill on ${on} is ${fill.toFixed(3)}`);
    }
    off('--ask-lead-edge', '--ask', 3);
  }
});
