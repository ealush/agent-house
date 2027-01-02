import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileScore, frontMatter, slashCommands } from './complete.ts';

test('front matter reads plain and folded descriptions', () => {
  assert.deepEqual(frontMatter('---\nname: x\ndescription: >\n  Two\n  lines.\n---\nbody'), { name: 'x', description: 'Two lines.' });
  assert.deepEqual(frontMatter('---\ndescription: "quoted"\n---'), { description: 'quoted' });
  assert.deepEqual(frontMatter('no front matter'), {});
  assert.deepEqual(frontMatter('---\nname: quiet\nuser-invocable: false\n---'), { name: 'quiet', invocable: false });
  assert.deepEqual(frontMatter('---\nname: quiet\nuser-invocable: false # not from a phone\n---'), { name: 'quiet', invocable: false });
  assert.equal(frontMatter('---\nuser-invocable: true\n---').invocable, true);
});

test('file names that start with the query rank first', () => {
  const files = ['web/gui/GuiSurface.tsx', 'server/sessions.ts', 'web/Session.tsx', 'docs/gui.md'];
  const ranked = files.filter((f) => fileScore('sess', f) > 0).sort((a, b) => fileScore('sess', b) - fileScore('sess', a));
  assert.deepEqual(ranked, ['web/Session.tsx', 'server/sessions.ts']);
  assert.equal(fileScore('zzz', 'web/App.tsx'), 0);
});

test('Claude offers project commands, then yours, then skills, then built-ins', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ah-complete-'));
  const home = join(root, 'home');
  const cwd = join(root, 'proj');
  mkdirSync(join(cwd, '.claude', 'commands', 'git'), { recursive: true });
  mkdirSync(join(home, '.claude', 'commands'), { recursive: true });
  mkdirSync(join(home, '.claude', 'skills', 'crash'), { recursive: true });
  mkdirSync(join(home, '.claude', 'skills', 'quiet'), { recursive: true });
  writeFileSync(join(cwd, '.claude', 'commands', 'git', 'ship.md'), '---\ndescription: Commit and push\n---\n');
  writeFileSync(join(home, '.claude', 'commands', 'standup.md'), 'Summarize yesterday\n');
  writeFileSync(join(home, '.claude', 'skills', 'crash', 'SKILL.md'), '---\nname: diagnose-crash\ndescription: Why it crashed\n---\n');
  writeFileSync(join(home, '.claude', 'skills', 'quiet', 'SKILL.md'), '---\nname: quiet\nuser-invocable: false # not from a phone\n---\n');
  const cmds = await slashCommands({ id: 'claude', name: 'Claude', command: 'claude' }, cwd, home);
  assert.deepEqual(cmds.slice(0, 3), [
    { name: 'git:ship', description: 'Commit and push', source: 'project' },
    { name: 'standup', description: 'Summarize yesterday', source: 'user' },
    { name: 'diagnose-crash', description: 'Why it crashed', source: 'skill' },
  ]);
  assert.ok(cmds.some((c) => c.name === 'compact' && c.source === 'built-in'));
  assert.equal(cmds.some((c) => c.name === 'quiet'), false, 'a skill you cannot type is not listed');
});

test("Grok's / lists its menu and the skills of this session's folder and your home", async () => {
  const root = mkdtempSync(join(tmpdir(), 'ah-complete-grok-'));
  const home = join(root, 'home');
  const repo = join(root, 'repo');
  const cwd = join(repo, 'apps');
  mkdirSync(join(cwd, '.grok', 'skills', 'ship'), { recursive: true });
  mkdirSync(join(cwd, '.grok', 'skills', 'compact'), { recursive: true });
  mkdirSync(join(cwd, '.grok', 'skills', 'clear'), { recursive: true });
  mkdirSync(join(cwd, '.grok', 'skills', 'renamed'), { recursive: true });
  mkdirSync(join(cwd, '.grok', 'commands'), { recursive: true });
  mkdirSync(join(cwd, '.grok', 'workflows'), { recursive: true });
  mkdirSync(join(repo, '.grok', 'skills', 'from-root'), { recursive: true });
  mkdirSync(join(repo, '.git'), { recursive: true });
  mkdirSync(join(root, '.grok', 'skills', 'outside'), { recursive: true });
  mkdirSync(join(home, '.grok', 'skills', 'standup'), { recursive: true });
  mkdirSync(join(home, '.grok', 'skills', 'quiet'), { recursive: true });
  mkdirSync(join(home, '.grok', 'bundled', 'skills', 'imagine'), { recursive: true });
  mkdirSync(join(home, '.grok', 'workflows'), { recursive: true });
  mkdirSync(join(home, '.grok', 'bundled', 'workflows'), { recursive: true });
  mkdirSync(join(home, '.claude', 'skills', 'synced', 'pack', 'widget'), { recursive: true });
  writeFileSync(join(cwd, '.grok', 'skills', 'ship', 'SKILL.md'), '---\nname: ship\ndescription: Ship the branch\n---\n');
  writeFileSync(join(cwd, '.grok', 'skills', 'compact', 'SKILL.md'), '---\nname: compact\ndescription: A skill named compact\n---\n');
  writeFileSync(join(cwd, '.grok', 'skills', 'clear', 'SKILL.md'), '---\nname: clear\ndescription: Not the alias of new\n---\n');
  writeFileSync(join(cwd, '.grok', 'skills', 'renamed', 'SKILL.md'), '---\nname: 日本\ndescription: From the folder\n---\n');
  writeFileSync(join(cwd, '.grok', 'commands', 'note.md'), '---\ndescription: A note\n---\n');
  writeFileSync(join(cwd, '.grok', 'commands', 'fallback.md'), '---\nname: 日本\ndescription: From the file\n---\n');
  writeFileSync(join(cwd, '.grok', 'commands', 'ship.md'), '---\ndescription: The command loses to the skill\n---\n');
  writeFileSync(join(cwd, '.grok', 'workflows', 'survey.js'), '/**\n * ---\n * name: survey\n * description: Survey the repo\n * ---\n */\nexport default async function survey() {}\n');
  writeFileSync(join(repo, '.grok', 'skills', 'from-root', 'SKILL.md'), '---\nname: from-root\ndescription: At the repo root\n---\n');
  writeFileSync(join(root, '.grok', 'skills', 'outside', 'SKILL.md'), '---\nname: outside\ndescription: Above the repo\n---\n');
  writeFileSync(join(home, '.grok', 'skills', 'standup', 'SKILL.md'), '---\ndescription: Yesterday\n---\n');
  writeFileSync(join(home, '.grok', 'skills', 'quiet', 'SKILL.md'), '---\nname: quiet\ndescription: Hidden\nuser-invocable: false\n---\n');
  writeFileSync(join(home, '.grok', 'bundled', 'skills', 'imagine', 'SKILL.md'), '---\nname: imagine\ndescription: The bundled imagine skill\n---\n');
  writeFileSync(join(home, '.grok', 'bundled', 'workflows', 'learn-traces.rhai'), 'let meta = #{\n    name: "learn-traces",\n    description: "Learn from traces",\n};\n');
  writeFileSync(join(home, '.grok', 'bundled', 'workflows', 'deep-research.rhai'), 'let meta = #{\n    name: "deep-research",\n    description: "The workflow behind the command",\n};\n');
  writeFileSync(join(home, '.grok', 'workflows', 'apostrophe.rhai'), 'let meta = #{\n    name: "apostrophe",\n    description: "Fix what doesn\'t build",\n};\n');
  writeFileSync(join(home, '.claude', 'skills', 'synced', 'pack', 'widget', 'SKILL.md'), '---\nname: widget\ndescription: A nested skill\n---\n');

  const cmds = await slashCommands({ id: 'grok', name: 'Grok', command: 'grok' }, cwd, home);
  const byName = new Map(cmds.map((c) => [c.name, c]));
  assert.equal(cmds[0].source, 'built-in', 'the menu opens on the harness commands');
  assert.equal(byName.get('compact')?.source, 'built-in');
  assert.equal(byName.get('model')?.description, 'Switch the model (/m)');
  assert.equal(byName.get('ship')?.source, 'project');
  assert.equal(byName.get('ship')?.description, 'Ship the branch');
  assert.equal(byName.has('local:ship'), false, 'a skill keeps its name when nothing else has it');
  assert.equal(byName.get('local:compact')?.description, 'A skill named compact');
  assert.equal(byName.has('clear'), false, 'clear is the alias of /new');
  assert.equal(byName.get('local:clear')?.description, 'Not the alias of new');
  assert.equal(byName.get('renamed')?.description, 'From the folder');
  assert.equal(byName.get('fallback')?.description, 'From the file');
  assert.equal(byName.get('note')?.source, 'project');
  assert.equal(byName.get('survey')?.description, 'Survey the repo');
  assert.equal(byName.get('from-root')?.source, 'project');
  assert.equal(byName.has('outside'), false, 'a folder above the git root is not this session');
  assert.equal(byName.get('standup')?.source, 'user');
  assert.equal(byName.has('quiet'), false);
  assert.equal(byName.has('user:quiet'), false);
  assert.equal(byName.get('bundled:imagine')?.source, 'skill');
  assert.equal(byName.get('imagine')?.source, 'built-in');
  assert.equal(byName.get('learn-traces')?.description, 'Learn from traces');
  assert.equal(byName.has('bundled:deep-research'), false, 'the bundled workflow is the built-in command');
  assert.equal(byName.get('deep-research')?.source, 'built-in');
  assert.equal(byName.get('apostrophe')?.description, "Fix what doesn't build");
  assert.equal(byName.get('widget')?.source, 'user');
  assert.equal(byName.get('release-notes')?.description, 'Release notes (/changelog)');
  assert.equal(byName.get('settings')?.description, 'Settings (/config, /preferences, /prefs)');
  assert.ok(['find', 'jump', 'timeline', 'expand'].every((name) => byName.get(name)?.source === 'built-in'));
  assert.ok(byName.has('effort') && byName.has('deep-research') && byName.has('settings'));

  const asCatalog = await slashCommands({ id: 'custom', name: 'Custom', command: 'grok', catalog: 'grok' }, cwd, home);
  assert.equal(asCatalog.find((c) => c.name === 'ship')?.source, 'project');
  assert.equal(asCatalog.find((c) => c.name === 'effort')?.source, 'built-in');

  const gemini = await slashCommands({ id: 'gemini', name: 'Gemini', command: 'agy' }, cwd, home);
  assert.ok(gemini.every((c) => c.source === 'built-in'));
  assert.equal(gemini.some((c) => c.name === 'ship'), false);
});

test('a session opened in your home lists each command once, as yours', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ah-complete-home-'));
  mkdirSync(join(home, '.claude', 'commands'), { recursive: true });
  mkdirSync(join(home, '.grok', 'workflows'), { recursive: true });
  writeFileSync(join(home, '.claude', 'commands', 'note.md'), '---\ndescription: A note\n---\n');
  writeFileSync(join(home, '.grok', 'workflows', 'standup.rhai'), 'let meta = #{\n    name: "standup",\n    description: "Yesterday",\n};\n');
  const cmds = await slashCommands({ id: 'grok', name: 'Grok', command: 'grok' }, home, home);
  assert.deepEqual(
    cmds.filter((c) => c.name === 'note' || c.name.endsWith(':note')),
    [{ name: 'note', description: 'A note', source: 'user' }],
  );
  assert.deepEqual(
    cmds.filter((c) => c.name === 'standup' || c.name.endsWith(':standup')),
    [{ name: 'standup', description: 'Yesterday', source: 'user' }],
  );
});
