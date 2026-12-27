// Which lists in a reply are points (web/points.ts), held to the list of cases the app keeps too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { remarkBarePulls } from '../web/barePulls.ts';
import { pointsOf, remarkPoints, words } from '../web/points.ts';

type Want = { lead: string; rest: string; apart: boolean; pull?: number };
type Case = { name: string; text: string; lists: { ordered: boolean; points: Want[] }[] };
const { cases } = JSON.parse(readFileSync(new URL('../../../packages/protocol/points-cases.json', import.meta.url), 'utf8')) as { cases: Case[] };

type Tree = Parameters<typeof pointsOf>[0];
const draw = (text: string, ...more: (() => (tree: Tree) => void)[]) =>
  renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, remarkBarePulls('orbit/web'), ...more] as never, children: text }));
const line = (s: string) => s.replace(/\s+/g, ' ').trim();
/** What a reader hears: the page's words, tags aside. */
const heard = (html: string) => line(html.replace(/<[^>]+>/g, ' ')).replace(/ (?=[.,:)])/g, '').replace(/\( /g, '(');

for (const c of cases)
  test(`points: ${c.name}`, () => {
    let lists: Case['lists'] = [];
    draw(c.text, () => (tree) => {
      lists = (tree.children ?? []).flatMap((n) => {
        const points = pointsOf(n);
        if (!points) return [];
        const say = (l: Tree[]) => line(l.map(words).join(''));
        return [{ ordered: !!n.ordered, points: points.map((p) => ({ lead: say(p.lead), rest: say(p.rest), apart: p.apart, ...(p.pull ? { pull: p.pull.number } : {}) })) }];
      });
    });
    assert.deepEqual(lists, c.lists);

    const page = draw(c.text, remarkPoints);
    assert.equal(heard(page), heard(draw(c.text)), 'no word is lost, added or moved');
    assert.equal((page.match(/class="points"/g) ?? []).length, c.lists.length);
    const points = c.lists.flatMap((l) => l.points);
    assert.deepEqual([...page.matchAll(/<li class="point"(?: data-pull="orbit\/web#(\d+)")?>/g)].map((m) => (m[1] ? Number(m[1]) : undefined)), points.map((p) => p.pull));
    assert.equal((page.match(/class="point-rest"/g) ?? []).length, points.filter((p) => p.apart).length);
  });

test('points: another repository’s pull request, by its link, is that one’s', () => {
  const page = draw('- **[#7](https://github.com/orbit/docs/pull/7):** the guide.\n- **#7:** the page.', remarkPoints);
  assert.deepEqual([...page.matchAll(/data-pull="([^"]+)"/g)].map((m) => m[1]), ['orbit/docs#7', 'orbit/web#7']);
});
