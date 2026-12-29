// A request's answers (web/styles.css "--answer-*", web/codeSpans.ts): each looks like a button on the
// card in every palette, its words read, and what an agent sets in `backticks` is code without them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contrast } from '../web/statusColors.ts';
import { omarchyVars, type OmarchyPalette } from '../web/theme.ts';
import { readingTones } from '../web/readingTones.ts';
import { codeSpans, cutText, uncoded } from '../web/codeSpans.ts';
import { linkSpans, shortLink } from '../web/links.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const styles = read('../web/styles.css');
const tokens = read('../web/tokens.css');
const palettes = (JSON.parse(read('../../../packages/design/palettes.json')) as { palettes: Array<OmarchyPalette & { id: string }> }).palettes;

/** A rule's own properties, by the selector it's written with. */
const rule = (selector: string) => {
  const at = styles.indexOf(`${selector} {`);
  assert.ok(at >= 0, selector);
  return Object.fromEntries([...styles.slice(at, styles.indexOf('}', at)).matchAll(/(--[\w-]+): ([^;]+);/g)].map((m) => [m[1], m[2]]));
};
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (a: string, percent: number, b: string) => `#${channels(a).map((v, i) => Math.round((v * percent + channels(b)[i] * (100 - percent)) / 100).toString(16).padStart(2, '0')).join('')}`;
/** The colour a custom property comes out as: a hex, another property, or a mix of two. */
function colour(name: string, vars: Record<string, string>): string {
  const value = vars[name];
  if (/^#[\da-f]{6}$/i.test(value)) return value;
  const mixed = /^color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, var\((--[\w-]+)\)\)$/.exec(value);
  if (mixed) return mix(colour(mixed[1], vars), Number(mixed[2]), colour(mixed[3], vars));
  const other = /^var\((--[\w-]+)[),]/.exec(value);
  assert.ok(other, `${name}: ${value}`);
  return colour(other[1], vars);
}

const CARDS = ':is(.ask-banner, .approval, .card-needs)';
const ANSWERS = ':is(.ask-banner, .approval, .card-needs, .widget-choices, .closing-ask)';
/** Those of an agent's reply, which stand on the conversation. */
const SAID = ':is(.widget-choices, .closing-ask)';
/** Their fills in a theme: a light page has its own. */
const answers = (mode: string) => ({ ...rule(ANSWERS), ...(mode === 'light' ? rule(`:root[data-theme='light'] ${ANSWERS}`) : {}) });
const own = (mode: 'dark' | 'light') => {
  const block = (sel: string) => Object.fromEntries([...tokens.slice(tokens.indexOf(`${sel} {`), tokens.indexOf('\n}', tokens.indexOf(`${sel} {`))).matchAll(/(--[\w-]+): (#[\da-f]{6});/gi)].map((m) => [m[1], m[2]]));
  return { ...block(':root'), ...(mode === 'light' ? block(":root[data-theme='light']") : {}) };
};
const looks = [
  { id: 'dark', mode: 'dark', vars: own('dark') },
  { id: 'light', mode: 'light', vars: own('light') },
  ...palettes.map((p) => ({ id: p.id, mode: p.mode, vars: { ...own(p.mode as 'dark' | 'light'), ...omarchyVars(p) } as Record<string, string> })),
].map((l) => ({ id: l.id, mode: l.mode, own: l.vars, vars: { ...l.vars, ...rule(CARDS), ...answers(l.mode) } as Record<string, string> }));
/** Where answers stand, with a theme's own tones there: on a request's card, and in a reply on a wide page and on a phone, whose conversation has another ground (styles.css .main). */
const stand = looks.flatMap(({ id, mode, own }): Array<{ id: string; mode: string; fill: number; vars: Record<string, string> }> => {
  const vars = { ...own, ...readingTones(own) };
  return [
    { id: `${id}, on a card`, mode, fill: 1.15, vars: { ...vars, ...rule(CARDS), ...answers(mode) } },
    { id: `${id}, in a reply`, mode, fill: 1.14, vars: { ...vars, '--canvas': vars['--surface'], ...answers(mode), ...rule(SAID) } },
    { id: `${id}, in a phone's reply`, mode, fill: 1.14, vars: { ...vars, '--canvas': vars['--reading'], '--read-edge': vars['--phone-edge'], ...answers(mode), ...rule(SAID) } },
  ];
});

test('an answer has an edge of 3:1 or more on what it stands on in every palette, and more with more contrast; in the dark it is filled a step off it, on a light page it has its color, not the grey of what is switched off', () => {
  assert.equal(looks.length, 17);
  const more = /--answer-edge: ([^;]+);/.exec(styles.slice(styles.indexOf(`  :root ${ANSWERS} {`)))![1];
  for (const { id, mode, fill, vars } of stand) {
    const under = colour('--answer-on', vars);
    const edge = contrast(colour('--answer-edge', vars), under);
    assert.ok(edge >= 3, `${id}: its edge is ${edge.toFixed(2)}:1`);
    const strong = contrast(colour('--answer-edge', { ...vars, '--answer-edge': more }), under);
    assert.ok(strong >= 4.5 && strong > edge + 1, `${id}: with Increase Contrast its edge is ${strong.toFixed(2)}:1, without ${edge.toFixed(2)}`);
    // Pointed at and pressed, each is a step further from where it rests.
    const [rest, hover, press] = ['--answer-ground', '--answer-hover', '--answer-press'].map((n) => colour(n, vars));
    const filled = contrast(rest, under);
    if (mode === 'light') assert.equal(rest, under, id);
    else assert.ok(filled >= fill, `${id}: its fill is ${filled.toFixed(2)}:1`);
    assert.ok(contrast(press, rest) > contrast(hover, rest) && contrast(hover, rest) > 1.05, `${id}: hover ${contrast(hover, rest).toFixed(2)}, press ${contrast(press, rest).toFixed(2)}`);
  }
});

test("an answer's words, and what says more under them, read at 4.5:1 on its ground in every palette, at rest and pointed at; for the moment of a press at 4", () => {
  for (const { id, vars } of stand)
    for (const [ground, quiet, least] of [['--answer-ground', '--answer-quiet', 4.5], ['--answer-hover', '--answer-quiet-over', 4.5], ['--answer-press', '--answer-quiet-over', 4]] as const)
      for (const name of ['--text', quiet]) {
        const here = contrast(colour(name, vars), colour(ground, vars));
        assert.ok(here >= least, `${id}: ${name} on ${ground} is ${here.toFixed(2)}:1`);
      }
});

test("a press's light is the color an answer has while it's held down: over that or any fill of its own it goes no further, so its words read on it as they do then", () => {
  const light = /\.closing-answer\)::after \{[^}]*background: ([^;]+);/.exec(styles)![1];
  assert.equal(light, 'radial-gradient(closest-side, var(--press-light, var(--answer-press)), transparent) no-repeat');
  assert.equal(rule(':is(.btn.primary, .ask-option.lead)::after')['--press-light'], 'var(--accent-press)');
  // The chosen one under a reply is filled with its words' color.
  const chosen = rule(".closing-answer[aria-pressed='true']::after");
  for (const { id, vars } of stand.filter(({ id }) => id.endsWith('reply'))) {
    const here = contrast(colour('--canvas', vars), colour('--press-light', { ...vars, ...chosen }));
    assert.ok(here >= 4, `${id}: ${here.toFixed(2)}:1`);
  }
});

test('the filled answer has an edge of 3:1 on its card in every palette, its own color where the fill has that, and its words read on it, at rest, pointed at and pressed', () => {
  const other: string[] = [];
  for (const { id, vars } of stand.filter(({ id }) => id.endsWith('on a card'))) {
    const [fill, over, press, ink, edge, card] = ['--accent-strong', '--accent-hover', '--accent-press', '--accent-ink', '--ask-lead-edge', '--ask-ground'].map((n) => colour(n, vars)) as [string, string, string, string, string, string];
    assert.ok(contrast(edge, card) >= 3, `${id}: its edge is ${contrast(edge, card).toFixed(2)}:1`);
    if (edge !== fill) other.push(id);
    assert.ok(contrast(ink, fill) >= 4.5 && contrast(ink, over) > contrast(ink, fill) && contrast(ink, press) > contrast(ink, over), `${id}: its words are ${contrast(ink, fill).toFixed(2)}:1, pointed at ${contrast(ink, over).toFixed(2)}, pressed ${contrast(ink, press).toFixed(2)}`);
  }
  assert.deepEqual(other, ['dark, on a card']);
});

test("a red button's words read on it in every palette, better with the mouse over it", () => {
  assert.match(styles, /\.btn\.danger-solid:hover \{\s*background: color-mix\(in srgb, var\(--text\) 10%, var\(--danger\)\);/);
  for (const { id, vars } of stand) {
    const [red, ink] = ['--danger', '--danger-ink'].map((n) => colour(n, vars)) as [string, string], over = mix(colour('--text', vars), 10, red);
    assert.ok(contrast(ink, red) >= 4.5 && contrast(ink, over) > contrast(ink, red), `${id}: ${contrast(ink, red).toFixed(2)}:1, pointed at ${contrast(ink, over).toFixed(2)}`);
  }
});

test("until a palette's own tones are worked out, its filled answer has its accent all over: none of ah's pink, at its edge or pressed", () => {
  for (const p of palettes) {
    const vars = omarchyVars(p);
    for (const name of ['--accent-strong', '--accent-hover', '--accent-press', '--ask-lead-edge']) assert.equal(vars[name], p.colors.accent, `${p.id}: ${name}`);
  }
});

test('what an agent sets in backticks is code without its ticks, in a line or as a block', () => {
  const code = (c: string, block = false) => ({ code: c, block });
  assert.deepEqual(codeSpans('Drop `node:sqlite` for `a`?'), ['Drop ', code('node:sqlite'), ' for ', code('a'), '?']);
  assert.deepEqual(codeSpans('``a `b` c``'), [code('a `b` c')]);
  assert.deepEqual(codeSpans('Run this:\n```sh\npnpm test\npnpm build\n```\nThen go on.'), ['Run this:', code('pnpm test\npnpm build', true), 'Then go on.']);
  // A fence of more ticks holds one of three; two blocks can follow each other.
  assert.deepEqual(codeSpans('````js\n```\nhi\n````'), [code('```\nhi', true)]);
  assert.deepEqual(codeSpans('```\na\n```\n```\nb\n```'), [code('a', true), code('b', true)]);
  assert.deepEqual(codeSpans("`printf 'a  b'`"), [code("printf 'a  b'")]);
  // A tick that sets nothing off is a character like any other, and so is one whose pair is on another line.
  for (const plain of ['No code here', "a ` alone", 'one ` here\nand ` there', '``', '``name`', '```js\nno end']) assert.deepEqual(codeSpans(plain), [plain]);
  assert.deepEqual(codeSpans(''), []);
  assert.equal(uncoded('Drop `node:sqlite`?'), 'Drop node:sqlite?');
});

test('a long text is cut before a span of code, not inside it', () => {
  assert.equal(cutText('short', 10), 'short');
  assert.equal(cutText('0123456789ab', 10), '0123456789…');
  assert.equal(cutText('Run `pnpm test` now', 10), 'Run …');
  // Nothing stands before it: its ticks are put back round what's left.
  assert.equal(cutText('`pnpm test` now', 5), '`pnpm…`');
  assert.equal(cutText('```sh\npnpm test\npnpm build\n```\nnow', 10), '```sh\npnpm…\n```\n');
  assert.equal(cutText('`pnpm test` now', 10), '`pnpm test`…');
});

test('a link in an agent’s words: only http and https, without the end of its sentence', () => {
  const found = (text: string) => linkSpans(text).map(({ from, to }) => text.slice(from, to));
  const page = 'https://orbit.example/notes/12';
  for (const end of ['.', ',', ';', ':', '!', '?', ')', ']', '"', "'", '”', '’', '…', ').', '.)', '?”', '**', ' now']) assert.deepEqual(found(`Read ${page}${end}`), [page], end);
  assert.deepEqual(found(`(${page}) and [this](${page}) or “${page}”, תראה את ${page}`), [page, page, page, page]);
  // A bracket opened inside is the address's own.
  assert.deepEqual(found('(see https://orbit.example/wiki/Ledger_(book))'), ['https://orbit.example/wiki/Ledger_(book)']);
  assert.deepEqual(found('http://[::1]:3000/a[1].'), ['http://[::1]:3000/a[1]']);
  assert.deepEqual(found(`[${page}](${page})`), [page, page]);
  assert.deepEqual(found('HTTPS://Orbit.example/A'), ['HTTPS://Orbit.example/A']);
  for (const none of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/hosts', 'ftp://orbit.example', 'mailto:a@orbit.example', 'orbit.example/a', 'https://', 'https://.', 'https://)', 'xhttps://orbit.example']) assert.deepEqual(found(`Open ${none} now`), [], none);
});

test('a link says where it goes: its real host, whole and first, then the start of its path', () => {
  assert.equal(shortLink('https://orbit.example/'), 'orbit.example');
  assert.equal(shortLink('https://orbit.example:8443/notes/12'), 'orbit.example:8443/notes/12');
  assert.equal(shortLink('https://orbit.example/artifact/HnSJQWAXegQAzbAYmA0123456789'), 'orbit.example/artifact/HnSJQWAXegQAzbAYm…');
  assert.equal(shortLink('https://orbit.example/sign-in?token=abc'), 'orbit.example/sign-in…');
  assert.equal(shortLink('https://orbit.example/a#b'), 'orbit.example/a…');
  // Whatever stands before the @ isn't where it goes, nor is a host cut to look like another.
  assert.equal(shortLink('https://orbit.example@elsewhere.example/a'), 'elsewhere.example/a');
  assert.equal(shortLink('https://orbit.example\\@elsewhere.example'), 'orbit.example/@elsewhere.example');
  const long = `orbit.example.${'a'.repeat(30)}.elsewhere.example`;
  assert.equal(shortLink(`https://${long}/a`), `${long}…`);
  assert.match(shortLink('https://оrbit.example/a'), /^xn--/, 'a letter that only looks like another');
});

test('a long text is cut before a link, not inside it', () => {
  assert.equal(cutText('See https://orbit.example/a now', 10), 'See …');
  assert.equal(cutText('Run `a`, https://orbit.example/a now', 14), 'Run `a`, …');
  // Nothing stands before it: whole, and what's cut after it isn't part of it.
  const cut = cutText('https://orbit.example/a now and then', 10);
  assert.equal(cut, 'https://orbit.example/a…');
  assert.deepEqual(linkSpans(cut), [{ from: 0, to: 23 }]);
  assert.equal(cutText('https://orbit.example/a', 10), 'https://orbit.example/a');
  assert.equal(cutText('See https://orbit.example/a now', 27), 'See https://orbit.example/a…');
  assert.equal(cutText('See `https://orbit.example/a` now', 10), 'See …');
});

test('a long text full of links, or of what only starts as one, is read in no time', () => {
  for (const text of ['https://'.repeat(30_000), 'https://)'.repeat(30_000), 'https://a.b '.repeat(20_000), `https://${'('.repeat(250_000)}`, `https://a${'.'.repeat(250_000)}`]) {
    const began = performance.now();
    linkSpans(text);
    cutText(text, 600);
    assert.ok(performance.now() - began < 1000, `${text.slice(0, 20)}…: ${Math.round(performance.now() - began)} ms`);
  }
});

test('a long text full of ticks is read in no time', () => {
  for (const text of ['`'.repeat(250_000), '```js\n'.repeat(40_000), `\`\`\`\n${' '.repeat(250_000)}`, '` `` '.repeat(50_000), '`a` '.repeat(60_000), '```js\nx\n```\n'.repeat(20_000)]) {
    const from = performance.now();
    codeSpans(text);
    // It takes a few hundredths of a second; starting over at every tick took minutes.
    assert.ok(performance.now() - from < 2000, `${text.slice(0, 8)}…: ${Math.round(performance.now() - from)} ms`);
  }
});
