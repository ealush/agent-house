import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitUploads, uploadSummary } from '../web/uploads.ts';

const dir = '/home/me/.cache/ah/uploads';

test('splitUploads takes upload paths out of the text, quoted or not', () => {
  const { uploads, rest } = splitUploads(`${dir}/2026-10-12T18-08-27-998Z-image.png '/home/me/my cache/ah/uploads/2026-10-12T18-09-00-000Z-log.txt' what is in these?`);
  assert.deepEqual(uploads, [
    { path: `${dir}/2026-10-12T18-08-27-998Z-image.png`, name: 'image.png', image: true },
    { path: '/home/me/my cache/ah/uploads/2026-10-12T18-09-00-000Z-log.txt', name: 'log.txt', image: false },
  ]);
  assert.equal(rest, 'what is in these?');
});

test('splitUploads leaves other paths and plain text alone', () => {
  const text = 'look at /home/me/code/ah/web/a.png and src/ah/uploads.ts';
  assert.deepEqual(splitUploads(text), { uploads: [], rest: text });
});

test('uploadSummary counts what a queued message carries', () => {
  assert.equal(uploadSummary(`${dir}/a.png ${dir}/b.jpg why?`), '2 images · why?');
  assert.equal(uploadSummary(`${dir}/a.png ${dir}/notes.txt`), '1 image, 1 file');
  assert.equal(uploadSummary('plain'), 'plain');
});

test('an attachment goes by its name in the text, numbered when it is taken, nothing that would end it', async () => {
  const { uploadToken } = await import('../web/uploads.ts');
  const taken = new Set<string>();
  assert.equal(uploadToken('paste.png', taken), 'paste.png');
  assert.equal(uploadToken('paste.png', taken), 'paste-2.png');
  assert.equal(uploadToken('my "draft" notes.txt', taken), 'my-draft-notes.txt');
  assert.equal(uploadToken('README', taken), 'README');
  assert.equal(uploadToken('README', taken), 'README-2');
});

test('placeUploads leaves each upload where it is in the text, as its token', async () => {
  const { placeUploads } = await import('../web/uploads.ts');
  const placed = placeUploads(`compare ${dir}/2026-10-12T18-08-27-998Z-paste.png with '/home/me/my cache/ah/uploads/2026-10-12T18-09-00-000Z-paste.png' please`);
  assert.equal(placed.text, 'compare @paste.png with @paste-2.png please');
  assert.deepEqual(placed.uploads.map((u) => [u.token, u.path]), [
    ['paste.png', `${dir}/2026-10-12T18-08-27-998Z-paste.png`],
    ['paste-2.png', '/home/me/my cache/ah/uploads/2026-10-12T18-09-00-000Z-paste.png'],
  ]);
  assert.deepEqual(placeUploads('no files here'), { uploads: [], text: 'no files here' });
  assert.equal(placeUploads(`${dir}/2026-10-12T18-08-27-998Z-a.png`, new Set(['a.png'])).text, '@a-2.png', 'a token already in the box is taken');
});

test('withAttachments puts each path where its chip is, and the rest in front', async () => {
  const { withAttachments, attachmentChips } = await import('../web/attachmentText.ts');
  const files = [
    { id: 1, name: 'a.png', image: true, path: `${dir}/x-a.png`, token: 'a.png' },
    { id: 2, name: 'my log.txt', image: false, path: '/home/me/my cache/ah/uploads/x-log.txt', token: 'my-log.txt' },
    { id: 3, name: 'b.png', image: true, path: `${dir}/x-b.png` },
  ];
  const text = 'see @a.png, then @my-log.txt and @a.png again';
  assert.deepEqual(attachmentChips(files, text).map((c) => [c.file.id, c.start]), [[1, 4], [2, 17]]);
  assert.equal(withAttachments(files, text), `${dir}/x-b.png see ${dir}/x-a.png, then '/home/me/my cache/ah/uploads/x-log.txt' and @a.png again`);
  // A chip deleted as text: its file still goes, in front.
  assert.equal(withAttachments(files.slice(0, 1), 'just words'), `${dir}/x-a.png just words`);
});

test('namePictures: a picture the agent took out of the words ("[Image #3]") is a token where it was', async () => {
  const { placeUploads } = await import('../web/uploads.ts');
  const { namePictures } = await import('../web/uploadNames.ts');
  // As Claude Code keeps it: three paths taken out, a fourth left glued to the third.
  const named = namePictures(`[Image #4] [Image #5] [Image #6]${dir}/2026-11-21T23-52-41-065Z-photo-1.png\nJust testing`, 3);
  assert.deepEqual(named.tokens, ['Picture-1', 'Picture-2', 'Picture-3']);
  assert.equal(placeUploads(named.text, new Set(named.tokens)).text, '@Picture-1 @Picture-2 @Picture-3 @photo-1.png\nJust testing');
  // One picture is just "Picture"; one named past the message's pictures stays as it is.
  assert.equal(namePictures('[Image #8]push this', 1).text, '@Picture push this');
  assert.equal(namePictures('[Image #1] [Image #2]', 1).text, '@Picture [Image #2]');
  assert.deepEqual(namePictures('[Image #1] what is this', 0), { text: '[Image #1] what is this', tokens: [] });
});

test("a file's chip is the one ah put in, whatever is written around it, never the same name written by hand", async () => {
  const { attachmentChips, follow, namesIn, withoutFile } = await import('../web/attachmentText.ts');
  const { uploadToken } = await import('../web/uploads.ts');
  assert.equal(uploadToken('v.mp4', namesIn([], 'Compare @v.mp4 in the repo with this one: ')), 'v-2.mp4', 'a name that is in the text is taken');
  const file = { id: 1, name: 'v.mp4', image: false, token: 'v.mp4' };
  const at = (text: string) => (follow([file], text), attachmentChips([file], text).map((c) => c.start));
  assert.deepEqual(at('see @v.mp4 '), [4]);
  assert.deepEqual(at('see @v.mp4 and @v.mp4'), [4], 'written after it');
  assert.deepEqual(at('unlike @v.mp4 there, see @v.mp4 and @v.mp4'), [25], 'and before it, at once');
  assert.equal(withoutFile(file, 'unlike @v.mp4 there, see @v.mp4 and @v.mp4')?.text, 'unlike @v.mp4 there, see and @v.mp4');
  assert.deepEqual(at('unlike @v.mp4 there, see and @v.mp4'), [], 'taken out by hand: the two left are yours');
  assert.equal(withoutFile(file, 'unlike @v.mp4 there, see and @v.mp4'), null);
  assert.deepEqual(at('unlike @v.mp4 there, see and @v.mp4 more'), [], 'and stay so while you write');
  assert.deepEqual(at('unlike @v.mp4 there, see @v.mp4 and @v.mp4'), [25], 'undone, it is back');
  assert.deepEqual(at('> a quote\n\nunlike @v.mp4 there, see @v.mp4 and @v.mp4\n'), [36], 'two changes at once: the same one in the row');
  assert.deepEqual(at('nothing'), []);
  assert.deepEqual(at('back @v.mp4'), [5]);
  // A letter at a time, right in front of it.
  for (const n of Array.from('not @v.mp4 but ', (_, i) => i + 1)) at(`${'not @v.mp4 but '.slice(0, n)}back @v.mp4`);
  assert.deepEqual(at('not @v.mp4 but back @v.mp4'), [20]);
  at('@v.mp4');
  for (const n of Array.from('Unlike @v.mp4 ', (_, i) => i + 1)) at(`${'Unlike @v.mp4 '.slice(0, n)}@v.mp4`);
  assert.deepEqual(at('Unlike @v.mp4 @v.mp4'), [14]);
  assert.deepEqual(at('Unlike @v.mp4 @v.mp4x'), [], 'part of a longer word it is no chip, and yours is none either');
  assert.deepEqual(at('Unlike @v.mp4 @v.mp4'), [14]);
});
