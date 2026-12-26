// Right-to-left text (web/bidi.ts): each block of a message in the direction of its first strong
// letter, code left to right, inline code and links isolated runs that don't decide a sentence's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstStrong, hasRtl } from '../web/bidi.ts';
import { fenceDirection, rehypeDirection } from '../web/bidiRuns.ts';

test('the first strong letter decides: Hebrew, Arabic, Persian right to left; Latin, Cyrillic, CJK left to right', () => {
  assert.equal(firstStrong('שלום עולם'), 'rtl');
  assert.equal(firstStrong('مرحبا بالعالم'), 'rtl');
  assert.equal(firstStrong('سلام دنیا'), 'rtl');
  assert.equal(firstStrong('ܫܠܡܐ'), 'rtl');
  // Every right-to-left script, the historic ones too, and Arabic's tatweel (bidi class AL).
  assert.equal(firstStrong('\u{10C80}'), 'rtl');
  assert.equal(firstStrong('\u{10C00}'), 'rtl');
  assert.equal(firstStrong('\u0640مرحبا'), 'rtl');
  assert.equal(firstStrong('\u{11005}'), 'ltr'); // Brahmi, past the RTL blocks
  assert.equal(firstStrong('Hello שלום'), 'ltr');
  assert.equal(firstStrong('Привет'), 'ltr');
  assert.equal(firstStrong('日本語'), 'ltr');
  // Digits, punctuation, emoji and markup are neutral: the first letter after them decides.
  assert.equal(firstStrong('1. 🙂 "(שלום)"'), 'rtl');
  assert.equal(firstStrong('> **@'), null);
  assert.equal(firstStrong(''), null);
  // The marks people type to say it.
  assert.equal(firstStrong('‏abc'), 'rtl');
  assert.equal(firstStrong('‎שלום'), 'ltr');
  assert.ok(hasRtl('fix the עברית bug'));
  assert.ok(!hasRtl('plain English'));
});

test('a fence is code, left to right, unless it is plain text written in an RTL script', () => {
  assert.equal(fenceDirection('ts', 'const s = "שלום";'), 'ltr');
  assert.equal(fenceDirection('python', '# הערה בעברית\nprint(1)'), 'ltr');
  assert.equal(fenceDirection('', 'שלום עולם\nשורה שנייה'), 'rtl');
  assert.equal(fenceDirection('text', 'مرحبا'), 'rtl');
  assert.equal(fenceDirection('', 'npm test'), 'ltr');
  assert.equal(fenceDirection('', '123'), 'ltr');
});

async function render(text: string) {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  // As web/MarkdownView.tsx renders it.
  const { default: ReactMarkdown } = await import('react-markdown');
  const { default: remarkGfm } = await import('remark-gfm');
  return renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeDirection] }, text));
}

test('a long run of neutral words before the first letter is read once, not again for every piece', () => {
  // 20,000 pieces of digits, then Hebrew: read again for every piece, that was 400 million letters.
  const children = [...Array.from({ length: 20_000 }, () => ({ type: 'element', tagName: 'strong', properties: {}, children: [{ type: 'text', value: '1 ' }] })), { type: 'text', value: 'שלום' }];
  const p = { type: 'element', tagName: 'p', properties: {} as Record<string, unknown>, children };
  const start = performance.now();
  rehypeDirection()({ type: 'root', children: [p] });
  assert.equal(p.properties.dir, 'rtl');
  assert.ok(performance.now() - start < 500, `${Math.round(performance.now() - start)} ms`);
});

test('every block of a message takes its own direction', async () => {
  const html = await render(['# כותרת', '', 'פסקה בעברית.', '', 'An English paragraph.', '', 'فقرة بالعربية.'].join('\n'));
  assert.match(html, /<h1 dir="rtl">כותרת<\/h1>/);
  assert.match(html, /<p dir="rtl">פסקה בעברית\.<\/p>/);
  assert.match(html, /<p dir="ltr">An English paragraph\.<\/p>/);
  assert.match(html, /<p dir="rtl">فقرة بالعربية\.<\/p>/);
});

test('a list takes its first words’ direction and each item its own; a quote and a table theirs', async () => {
  const html = await render(['- פריט ראשון', '- second item', '', '> ציטוט', '', '| שם | ערך |', '| --- | --- |', '| a | b |'].join('\n'));
  assert.match(html, /<ul dir="rtl">/);
  assert.match(html, /<li dir="rtl">פריט ראשון<\/li>/);
  assert.match(html, /<li dir="ltr">second item<\/li>/);
  assert.match(html, /<blockquote dir="rtl">/);
  assert.match(html, /<table dir="rtl">/);
  assert.match(html, /<th dir="rtl">שם<\/th>/);
  assert.match(html, /<td dir="ltr">a<\/td>/);
});

test('inline code and links are isolated and never decide their sentence', async () => {
  const html = await render('`npm test` מריץ את [README](https://x.test) הבדיקות');
  assert.match(html, /<p dir="rtl"><code dir="auto">npm test<\/code> מריץ את <a href="https:\/\/x.test" dir="auto">README<\/a>/);
  // All of it code: the code's direction, not none.
  assert.match(await render('`npm test`'), /<p dir="ltr"><code dir="auto">npm test<\/code><\/p>/);
  // Nothing to decide by: no direction, so it's the page's.
  assert.match(await render('123 — 456'), /<p>123 — 456<\/p>/);
});

test('code blocks stay left to right; a Hebrew plain-text block reads right to left', async () => {
  const html = await render(['```ts', 'const s = "שלום";', '```', '', '```', 'שלום עולם', '```'].join('\n'));
  assert.match(html, /<pre dir="ltr"><code class="language-ts">/);
  assert.match(html, /<pre dir="rtl"><code>שלום עולם/);
  // The fence's code is the block's, not a run of its own.
  assert.doesNotMatch(html, /<pre[^>]*><code[^>]*dir=/);
});
