import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findPulls, pullLabel, pullOf, reviewable } from '../web/pullLinks.ts';
import { findBarePulls, homeRepo, remarkBarePulls } from '../web/barePulls.ts';

test('pullOf reads a pull request from any page of it on GitHub, and nothing else', () => {
  assert.deepEqual(pullOf('https://github.com/ealush/agent-house/pull/223'), { repo: 'ealush/agent-house', number: 223 });
  assert.deepEqual(pullOf('https://github.com/ealush/agent-house/pull/223/files#diff-1'), { repo: 'ealush/agent-house', number: 223 });
  assert.deepEqual(pullOf('https://www.github.com/a/b.c/pull/7?w=1'), { repo: 'a/b.c', number: 7 });
  assert.equal(pullOf('https://github.com/ealush/agent-house/issues/223'), null);
  assert.equal(pullOf('https://github.com/ealush/agent-house/pull/223x'), null);
  assert.equal(pullOf('https://gitlab.com/ealush/agent-house/pull/223'), null);
});

test('findPulls finds each link in prose, without the brackets or stop round it', () => {
  const text = 'The confirmation fix is up as PR #223 (https://github.com/ealush/agent-house/pull/223). Also https://github.com/o/r/pull/9/files, and #12.';
  const found = findPulls(text);
  assert.deepEqual(
    found.map((p) => [p.repo, p.number, text.slice(p.start, p.end)]),
    [
      ['ealush/agent-house', 223, 'https://github.com/ealush/agent-house/pull/223'],
      ['o/r', 9, 'https://github.com/o/r/pull/9/files'],
    ],
  );
});

test('a chip says the repository and number, and only a repository this host reviews gets one', () => {
  assert.equal(pullLabel({ repo: 'ealush/agent-house', number: 223 }), 'agent-house#223');
  const repos = new Set(['ealush/agent-house']);
  assert.equal(reviewable(repos, pullOf('https://github.com/Ealush/Agent-House/pull/1')), true);
  assert.equal(reviewable(repos, pullOf('https://github.com/other/repo/pull/1')), false);
  assert.equal(reviewable(null, pullOf('https://github.com/ealush/agent-house/pull/1')), false);
});

test('"#286" names a pull request of the session repository, as GitHub links it, and nothing else does', () => {
  const text = '#286 is merged; (#12), and #7. Not abc#3, #0, #12a, a/#5, "#x" or https://github.com/o/r/pull/9#4.';
  assert.deepEqual(
    findBarePulls(text, 'ealush/agent-house').map((p) => [text.slice(p.start, p.end), p.number, p.url]),
    [
      ['#286', 286, 'https://github.com/ealush/agent-house/pull/286'],
      ['#12', 12, 'https://github.com/ealush/agent-house/pull/12'],
      ['#7', 7, 'https://github.com/ealush/agent-house/pull/7'],
    ],
  );
});

test('both ends of a range of pull requests are chips, as on GitHub, and a word or address beside one still isn\u2019t', () => {
  const text = '#249–#255, #271-#274 and #281; **#7**/x, but not é#3, #4é, ##5 or a/#6.';
  assert.deepEqual(
    findBarePulls(text, 'o/r').map((p) => p.number),
    [249, 255, 271, 274, 281, 7],
  );
});

test("a session's repository is the one reviewed here from its checkout, else by its name, when just one is", () => {
  const repos = [
    { repo: 'ealush/agent-house', root: '/home/me/code/agent-house' },
    { repo: 'me/proj', root: '/tmp/world/local/' },
    { repo: 'ealush/vest', root: '/home/me/code/vest' },
    { repo: 'someone/vest', root: '/home/me/forks/vest' },
  ];
  assert.equal(homeRepo(repos, 'agent-house'), 'ealush/agent-house');
  assert.equal(homeRepo(repos, 'Agent-House'), 'ealush/agent-house');
  // The checkout's folder isn't the repository's name: its folder still says which.
  assert.equal(homeRepo(repos, 'local'), 'me/proj');
  assert.equal(homeRepo(repos, 'proj'), 'me/proj');
  // Two repositories there: "#3" could be either, so it's neither.
  assert.equal(homeRepo(repos, 'vest'), null);
  assert.equal(homeRepo(repos, 'other'), null);
  assert.equal(homeRepo(null, 'agent-house'), null);
  assert.equal(homeRepo(repos, ''), null);
});

test('with what the host knows are pull requests, any other "#<n>" stays words; without (an older host), all are chips', () => {
  type Node = { type: string; value?: string; url?: string; children?: Node[] };
  const tree = (): Node => ({ type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', value: 'Fixed in #308; vest#1324 is another repo, as is #1324.' }] }] });
  const links = (t: Node): string[] => (t.children ?? []).flatMap((c) => (c.type === 'link' ? [c.url!] : links(c)));
  const run = (only: Set<number> | null) => {
    const t = tree();
    remarkBarePulls('ealush/agent-house', only)()(t);
    return links(t);
  };
  assert.deepEqual(run(new Set([308])), ['https://github.com/ealush/agent-house/pull/308']);
  assert.deepEqual(run(new Set()), []);
  assert.deepEqual(run(null), ['https://github.com/ealush/agent-house/pull/308', 'https://github.com/ealush/agent-house/pull/1324']);
});
