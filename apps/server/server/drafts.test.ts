import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Drafts, draftParts } from './drafts.ts';
import { Owned, uploadTexts } from './uploadReferences.ts';

test('drafts are kept per session, cleared by blank text, and survive a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-drafts-'));
  try {
    const file = join(dir, 'drafts.json');
    const d = new Drafts(file);
    assert.equal(d.get('a1'), null);
    const saved = d.set('a1', 'finish the migration', 'iPhone', 'c1');
    assert.equal(saved?.text, 'finish the migration');
    assert.equal(saved?.device, 'iPhone');
    d.set('b2', 'other', 'Mac<script>', 'c2');
    assert.equal(d.get('b2')?.device, 'Macscript', 'device labels are sanitized');
    assert.equal(d.set('b2', '   ', 'Mac', 'c2'), null, 'blank text clears');
    await d.save();
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8'))), ['a1']);
    assert.equal(new Drafts(file).get('a1')?.text, 'finish the migration');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a draft goes along to the id its session goes on under, never over one already there', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-drafts-'));
  try {
    const file = join(dir, 'drafts.json');
    const d = new Drafts(file);
    d.set('old', 'half written', 'Mac', 'c1');
    await d.rekey('old', 'new');
    assert.equal(d.get('old'), null);
    assert.equal(new Drafts(file).get('new')?.text, 'half written', 'on disk');
    d.set('older', 'from before', 'Mac', 'c1');
    await d.rekey('older', 'new');
    assert.equal(d.get('new')?.text, 'half written');
    await d.rekey('nothing', 'new');
    assert.equal(d.get('new')?.text, 'half written');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a draft keeps its box's chips (draftParts), and loses them when saved without", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-drafts-'));
  try {
    const file = join(dir, 'drafts.json');
    const d = new Drafts(file);
    const parts = draftParts([
      { kind: 'quote', body: 'the reply', source: 'Claude' },
      { kind: 'paste', body: 'a long log' },
      { kind: 'nope', body: 'dropped' },
      { kind: 'reuse', body: '   ' },
      'not a part',
    ]);
    assert.deepEqual(parts, [{ kind: 'quote', body: 'the reply', source: 'Claude' }, { kind: 'paste', body: 'a long log' }]);
    assert.equal(draftParts([]), undefined, 'none is no parts');
    assert.equal(draftParts('x'), undefined);
    d.set('a1', '> the reply\n\na long log\n\nwhat now?', 'iPhone', 'c1', parts);
    assert.deepEqual(d.get('a1')?.parts, parts);
    await d.save();
    assert.deepEqual(new Drafts(file).get('a1')?.parts, parts, 'kept across a restart');
    // The web box has no chips: what it saves is the text alone.
    d.set('a1', '> the reply\n\na long log\n\nwhat now? edited', 'browser', 'web');
    assert.equal(d.get('a1')?.parts, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('lists see a draft as plain, clipped words (draftPreview), and nothing once it is cleared', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-drafts-'));
  try {
    const d = new Drafts(join(dir, 'drafts.json'));
    assert.equal(d.preview('a1'), null);
    d.set('a1', '> the reply\n\nfix **the** `p95`\nthen push', 'iPhone', 'c1');
    assert.deepEqual(d.preview('a1'), { text: 'the reply fix the p95 then push', at: d.get('a1')!.at });
    d.set('a1', 'x'.repeat(1000), 'iPhone', 'c1');
    assert.ok(d.preview('a1')!.text.length <= 300 && d.preview('a1')!.text.endsWith('…'), 'clipped as a last message is');
    d.set('a1', '```\n\n```', 'iPhone', 'c1');
    assert.equal(d.preview('a1'), null, 'no words in it, nothing to show');
    d.set('a1', '', 'iPhone', 'c1');
    assert.equal(d.preview('a1'), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('saved means on disk: every change made before it was asked, and no half-written file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-drafts-'));
  try {
    const file = join(dir, 'drafts.json');
    const d = new Drafts(file);
    const said = [];
    for (let i = 0; i < 20; i++) {
      d.set('a1', `words ${i}`, 'browser', 'c1');
      said.push(d.save().then((ok) => ({ ok, has: Number(JSON.parse(readFileSync(file, 'utf8')).a1.text.slice(6)) >= i })));
    }
    assert.ok((await Promise.all(said)).every((s) => s.ok && s.has));
    assert.deepEqual(readdirSync(dir), ['drafts.json']);
    // A disk that takes nothing: said so, and still in memory.
    writeFileSync(join(dir, 'a-file'), '');
    const nowhere = new Drafts(join(dir, 'a-file', 'drafts.json'));
    nowhere.set('a1', 'kept here', 'browser', 'c1');
    assert.equal(await nowhere.save(), false);
    assert.equal(nowhere.get('a1')?.text, 'kept here');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a save says which draft it was written over: one its writer hasn’t seen isn’t lost to it', () => {
  const d = new Drafts(join(tmpdir(), 'ah-no-such-folder', 'drafts.json'));
  assert.equal(d.unseen('a1', null, 'mine', 'c1'), null, 'nothing there');
  const first = d.set('a1', 'from the phone', 'iPhone', 'phone')!;
  assert.equal(d.unseen('a1', null, 'mine', 'c1')?.text, 'from the phone', 'written over nothing, as far as it knew');
  assert.equal(d.unseen('a1', first.at, 'mine', 'c1'), null, 'seen');
  const second = d.set('a1', 'from the phone, more', 'iPhone', 'phone')!;
  assert.ok(second.at > first.at, 'each has a time of its own, in the same millisecond too');
  assert.equal(d.unseen('a1', first.at, 'mine', 'c1')?.at, second.at, 'changed since');
  assert.equal(d.unseen('a1', first.at, '', 'c1')?.at, second.at, 'nor is it cleared unseen');
  assert.equal(d.unseen('a1', first.at, 'from the phone, more', 'c1'), null, 'the same words');
  assert.equal(d.unseen('a1', first.at, 'mine', 'phone'), null, 'its own earlier words');
});

test('words from before ah kept who wrote them count as yours; only those it knew no name for don’t', () => {
  const d = new Drafts(join(tmpdir(), 'ah-no-such-folder', 'drafts.json'));
  assert.equal(d.yours('a1'), false, 'nothing there');
  d.set('a1', 'from before', 'iPhone', 'phone');
  assert.equal(d.yours('a1'), true);
  d.set('a1', 'Push it', 'iPhone', 'phone', undefined, { by: { kind: 'unknown' }, name: 'Sender unknown' });
  assert.equal(d.yours('a1'), false);
  d.set('a1', 'Look at it', 'iPhone', 'phone', undefined, { by: { kind: 'you' }, name: 'iPhone', signin: 's1' });
  assert.equal(d.yours('a1'), true);
});

test('a relaunch: your draft goes along over one nobody’s, written under the new id meanwhile; never over another of yours', async () => {
  const you = { by: { kind: 'you' }, name: 'iPhone', signin: 's1' } as const;
  const nobody = { by: { kind: 'unknown' }, name: 'Sender unknown' } as const;
  const after = async (old: typeof you | typeof nobody, fresh: typeof you | typeof nobody) => {
    const d = new Drafts(join(tmpdir(), 'ah-no-such-folder', 'drafts.json'));
    d.set('old', 'before it', 'iPhone', 'phone', undefined, old);
    d.set('new', 'meanwhile', 'iPhone', 'other', undefined, fresh);
    const was = d.get('new')!.at;
    await d.rekey('old', 'new');
    const now = d.get('new')!;
    assert.ok(now.text === 'meanwhile' || now.at > was, 'read by a page that had the other');
    return now.text;
  };
  assert.deepEqual([await after(you, nobody), await after(you, you), await after(nobody, you), await after(nobody, nobody)], ['before it', 'meanwhile', 'meanwhile', 'meanwhile']);
});

test('a row that makes no sense is left out, not the file: the other drafts stay and saving goes on', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-drafts-'));
  try {
    const file = join(dir, 'drafts.json');
    const good = { text: 'half written', at: Date.now(), device: 'Mac', client: 'c1' };
    writeFileSync(file, JSON.stringify({ good, timeless: { text: 'from before drafts had a time', device: 'Mac', client: 'c1' }, wordless: { at: Date.now() }, wrong: 'a string', nothing: null, old: { ...good, at: 1 } }));
    const d = new Drafts(file);
    assert.equal(d.get('good')?.text, 'half written');
    for (const uid of ['timeless', 'wordless', 'wrong', 'nothing', 'old']) assert.equal(d.get(uid), null, uid);
    assert.deepEqual(d.uploadContent((uid) => uid.toUpperCase()), [new Owned({ kind: 'draft', title: 'GOOD' }, [good])]);
    d.set('next', 'one more', 'Mac', 'c1');
    assert.equal(await d.save(), true);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8'))), ['good', 'next']);
    assert.deepEqual(readdirSync(dir), ['drafts.json'], 'nothing was moved aside');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const [what, raw] of [['cut short', JSON.stringify({ s: { text: 'Look at /example/ah/uploads/draft.png', at: Date.now(), device: 'Mac', client: 'c1' } }).slice(0, -1)], ['a list', '["Look at \\/example\\/ah\\/uploads\\/draft.png"]']] as const) {
  test(`a drafts file that is no drafts (${what}) is moved aside, not written over: saving goes on, and its raw text still names its files`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ah-drafts-'));
    try {
      const file = join(dir, 'drafts.json');
      writeFileSync(file, raw, { mode: 0o600 });
      const d = new Drafts(file);
      const aside = readdirSync(dir).filter((name) => name !== 'drafts.json');
      assert.equal(aside.length, 1);
      assert.match(aside[0], /^drafts\.json\.damaged-\d+$/);
      assert.equal(readFileSync(join(dir, aside[0]), 'utf8'), raw, 'as it was');
      assert.equal(statSync(join(dir, aside[0])).mode & 0o777, 0o600, 'still only its owner’s');
      const names = (drafts: Drafts) => uploadTexts(drafts.uploadContent()).some((text) => text.includes('/example/ah/uploads/draft.png'));
      assert.equal(names(d), true);
      d.set('a1', 'a new draft', 'Mac', 'c1');
      assert.equal(await d.save(), true, 'drafts are saved again');
      assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8'))), ['a1']);
      // After a restart the file set aside is still read, for as long as a draft in it would have been kept.
      const again = new Drafts(file);
      assert.equal(again.get('a1')?.text, 'a new draft');
      assert.equal(names(again), true);
      assert.equal(readdirSync(dir).length, 2, 'a good file is not moved aside');
      const long = new Date(Date.now() - 15 * 86400_000);
      utimesSync(join(dir, aside[0]), long, long);
      assert.equal(names(new Drafts(file)), false);
      assert.equal(readFileSync(join(dir, aside[0]), 'utf8'), raw, 'and it stays where it is, for whoever wants it back');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('an empty drafts file is no drafts and nothing to set aside', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-drafts-'));
  try {
    const file = join(dir, 'drafts.json');
    writeFileSync(file, '\n');
    const d = new Drafts(file);
    assert.deepEqual(d.uploadContent(), []);
    d.set('a1', 'a draft', 'Mac', 'c1');
    assert.equal(await d.save(), true);
    assert.deepEqual(readdirSync(dir), ['drafts.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a drafts file that can’t be read at all is moved aside too: saving goes on, and Clear is told which file it couldn’t read', { skip: process.getuid?.() === 0 && 'root reads every file' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-drafts-'));
  try {
    const file = join(dir, 'drafts.json');
    writeFileSync(file, '{}', { mode: 0o000 });
    const d = new Drafts(file);
    const aside = readdirSync(dir).filter((name) => name.startsWith('drafts.json.damaged-'));
    assert.equal(aside.length, 1);
    d.set('a1', 'a draft', 'Mac', 'c1');
    assert.equal(await d.save(), true);
    assert.throws(() => d.uploadContent(), (err: Error) => err.message.includes(join(dir, aside[0])) && /could not be read \(EACCES\)\. Nothing was deleted\.$/.test(err.message));
    chmodSync(join(dir, aside[0]), 0o600);
    assert.equal(new Drafts(file).uploadContent().length, 2, 'the draft, and the text set aside');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
