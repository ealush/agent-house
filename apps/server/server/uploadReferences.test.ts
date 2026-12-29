// What a text says about ah's upload folder, and whose text it is: the rules Clear reads by.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { folderForms, Owned, UploadReferences, wholeFolder, written, Written, type UploadOwner } from './uploadReferences.ts';
import { tableOf } from './readGate.ts';

const HOME = '/home/example';
const FOLDER = `${HOME}/.cache/ah/uploads`;
const files = ['2026-12-20-a.png', 'b.png', 'sub/c.txt'].map((relative) => ({ path: `${FOLDER}/${relative}`, relative }));
const job: UploadOwner = { kind: 'job', title: 'Sort pictures' };
const read = (text: unknown, owner: UploadOwner | null = null) => {
  const refs = new UploadReferences(folderForms([FOLDER], HOME), files);
  refs.add([text], owner);
  return { held: refs.held, kept: [...refs.kept].map((path) => path.slice(FOLDER.length + 1)).sort() };
};

const ABOUT_IT = [
  'Pasted files land in `~/.cache/ah/uploads`.',
  `Pasted files land in ${FOLDER}, one a paste.`,
  `Sort everything in ${FOLDER}.`,
  `Sort ${FOLDER}: newest first.`,
  `Pack ${FOLDER}/*.png please`,
  `Pack ${FOLDER}/2026-12-2*`,
  'Sort $HOME/.cache/ah/uploads by date',
  'Sort ${HOME}/.cache/ah/uploads/ by date',
  `cd ${FOLDER}\nls`,
  `ls ${FOLDER}/`,
  `(see ${FOLDER})`,
  `Is it all in ${FOLDER}?`,
  JSON.stringify({ kind: 'send', text: `Sort ${FOLDER}/{a,b}.png` }),
  `open file://${encodeURI(FOLDER)}/`,
  `open?dir=${encodeURIComponent(FOLDER + '/')}`,
  FOLDER,
];

test('words still to run or be sent that are about the folder keep all of it, however they put it', () => {
  for (const text of ABOUT_IT) assert.deepEqual(read(text, job).held, job, text);
});

test('the same words in a note, a mail or a Space file keep nothing: the folder is only spoken of there', () => {
  for (const text of ABOUT_IT) assert.deepEqual(read(text), { held: null, kept: [] }, text);
});

test('a folder that only begins with the same name, or one file under it, is not the folder', () => {
  for (const text of [`${FOLDER}-old/`, `${FOLDER}2`, `${FOLDER}_backup.`, `${FOLDER}.bak`, `${FOLDER}/gone.png`, `Look at ${FOLDER}/gone.png.`, `Did you see ${FOLDER}/b.png?`, `${FOLDER}/sub/c.txt, then stop`]) {
    assert.equal(read(text, job).held, null, text);
  }
});

test('a file named by its path stays, whoever names it, in the home forms too', () => {
  for (const owner of [null, job]) {
    assert.deepEqual(read(`Look at ${FOLDER}/b.png first.`, owner).kept, ['b.png']);
    assert.deepEqual(read('As in ~/.cache/ah/uploads/2026-12-20-a.png.', owner).kept, ['2026-12-20-a.png']);
    assert.deepEqual(read('cat $HOME/.cache/ah/uploads/sub/c.txt', owner).kept, ['sub/c.txt']);
    assert.deepEqual(read({ files: [`\${HOME}/.cache/ah/uploads/b.png`] }, owner).kept, ['b.png']);
  }
});

test('an owner is found inside whatever carries it, and the first one is the one named', () => {
  const refs = new UploadReferences(folderForms([FOLDER], HOME), files);
  refs.add([{ note: `All of ${FOLDER}.` }, [new Owned({ kind: 'draft', title: 'Orbit' }, [{ text: `Pack ${FOLDER}: all of it` }])], new Owned(job, [`Sort ${FOLDER}.`])]);
  assert.deepEqual(refs.held, { kind: 'draft', title: 'Orbit' });
});

test('a text read once as a note is read again when an owner has the same words', () => {
  const refs = new UploadReferences(folderForms([FOLDER], HOME), files);
  refs.add([`Sort ${FOLDER}.`]);
  assert.equal(refs.held, null);
  refs.add([new Owned(job, [`Sort ${FOLDER}.`])]);
  assert.deepEqual(refs.held, job);
});

test('the folder’s home forms are offered only for a folder under home', () => {
  assert.deepEqual(folderForms([FOLDER], HOME), [FOLDER, '~/.cache/ah/uploads', '$HOME/.cache/ah/uploads', '${HOME}/.cache/ah/uploads']);
  assert.deepEqual(folderForms(['/mnt/disk/ah/uploads'], HOME), ['/mnt/disk/ah/uploads']);
  assert.deepEqual(folderForms([`${HOME}-other/ah/uploads`], HOME), [`${HOME}-other/ah/uploads`]);
});

test('wholeFolder looks only at what follows the name', () => {
  const after = (rest: string) => wholeFolder(`x${rest}`, 1);
  for (const rest of ['', '.', '. Then', ':', ',', ' ', '\n', '"', '`', ')', '/', '/.', '/ ', '/*', '/*.png', '/a?.png', '/[ab].png', '%2F', '\\/']) assert.equal(after(rest), true, JSON.stringify(rest));
  for (const rest of ['2', '-old', '_x', '.bak', 'é', '/a.png', '/a.png.', '/sub/a.png', '%2Fa.png', '\\/a.png']) assert.equal(after(rest), false, JSON.stringify(rest));
});

test('a write seen as it is made is its table’s: a job’s and a move’s words are owned, a note’s are not', () => {
  assert.equal(tableOf('INSERT INTO `main`.`Job` (`id`, `name`) VALUES (?,?) RETURNING `id` AS `id`'), 'Job');
  assert.equal(tableOf('UPDATE `main`.`Note` SET `markdown` = ? WHERE `main`.`Note`.`id` = ?'), 'Note');
  assert.equal(tableOf('DELETE FROM `main`.`JobRun` WHERE 1=1'), 'JobRun');
  assert.equal(tableOf('insert or replace into transcript_fts(rowid, text) values (?, ?)'), 'transcript_fts');
  assert.equal(tableOf('INSERT INTO "main"."Migration" ("id") VALUES (?)'), 'Migration');
  assert.equal(tableOf('PRAGMA wal_checkpoint'), null);
  const seen = (table: string | null) => {
    const refs = new UploadReferences(folderForms([FOLDER], HOME), files);
    refs.add(written([new Written(table, ['id', JSON.stringify({ kind: 'send', text: `Sort ${FOLDER}. And ${FOLDER}/b.png` })]), 'beside it']));
    return { held: refs.held, kept: [...refs.kept].length };
  };
  assert.deepEqual(seen('Job'), { held: { kind: 'job', title: '' }, kept: 1 });
  assert.deepEqual(seen('JobRun'), { held: { kind: 'job', title: '' }, kept: 1 });
  assert.deepEqual(seen('Migration'), { held: { kind: 'move', title: '' }, kept: 1 });
  for (const table of ['Note', 'MailboxMessage', 'FleetTask', 'Session', 'transcript_fts', null]) assert.deepEqual(seen(table), { held: null, kept: 1 }, String(table));
});
