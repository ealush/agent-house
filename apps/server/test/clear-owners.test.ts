// The other things that may name an upload, each on a disposable host through the real route: what is still
// open keeps its file, what is over lets it go.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ensureMigrated, getDb, disconnectAll } from '../server/db.ts';
import { cleanup, http, signIn, startAh } from './helpers.ts';

after(disconnectAll);

test('a notice, a session variable, a checkout’s setup, a setting, an open review and a preset keep the file they name; a dismissed notice, a deleted note and a closed review don’t', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-clear-owners-'));
  const uploads = join(dir, 'cache', 'ah', 'uploads');
  mkdirSync(uploads, { recursive: true });
  const put = (name: string) => {
    writeFileSync(join(uploads, name), 'original bytes');
    utimesSync(join(uploads, name), new Date(0), new Date(0));
    return join(uploads, name);
  };
  const stay = ['notice.png', 'variable.png', 'setup.png', 'setup-file.png', 'setting.png', 'finding.png', 'review-message.png', 'review-decision.png', 'preset.png'];
  const go = ['dismissed-notice.png', 'deleted-note.png', 'closed-review.png', 'settled-finding.png', 'nobody.png'];
  const at = Object.fromEntries([...stay, ...go].map((name) => [name, put(name)]));
  const file = join(dir, 'state', 'ah', 'ah.db');
  await ensureMigrated(file);
  const db = getDb(file);
  const now = Math.floor(Date.now() / 1000);
  await db.notice.create({ data: { id: 'open', level: 'info', text: `The build is red: ${at['notice.png']}`, createdAt: now } });
  await db.notice.create({ data: { id: 'over', level: 'info', text: `It was red: ${at['dismissed-notice.png']}`, createdAt: now, dismissedAt: now } });
  await db.envVar.create({ data: { name: 'LOOK', value: at['variable.png'], secret: false } });
  await db.checkoutSetup.create({ data: { project: 'orbit', command: `cp ${at['setup.png']} .`, filesJson: JSON.stringify([at['setup-file.png']]) } });
  await db.setting.create({ data: { key: 'example.look', value: JSON.stringify({ picture: at['setting.png'] }) } });
  await db.note.create({ data: { id: 'gone', title: 'A plan', markdown: at['deleted-note.png'], seq: 1, deletedAt: now } });
  const stack = (id: string, state: string) => db.reviewStack.create({ data: { id, repoRoot: join(dir, 'files'), repo: 'example/orbit', trunk: 'main', title: 'Orbit', state } });
  const finding = (stackId: string, state: string, name: string) => db.reviewFinding.create({ data: { stackId, ownerPr: 1, foundOnPr: 1, title: 'Match the look', body: `As in ${at[name]}`, state } });
  await stack('open-stack', 'open');
  await stack('closed-stack', 'closed');
  await finding('open-stack', 'open', 'finding.png');
  await finding('open-stack', 'resolved', 'settled-finding.png');
  await finding('closed-stack', 'open', 'closed-review.png');
  await db.reviewDispatch.create({ data: { stackId: 'open-stack', pr: 1, targetUid: 'atlas', targetKey: 'atlas', text: `Fix it as in ${at['review-message.png']}`, state: 'sent' } });
  await db.reviewDecision.create({ data: { stackId: 'open-stack', text: `Agreed: ${at['review-decision.png']}` } });
  const ah = await startAh({ presets: [{ id: 'looker', name: 'Looker', command: `looker ${at['preset.png']}` }] }, dir);
  try {
    const r = await http(ah, 'POST', '/api/system/uploads/clear', { cookie: await signIn(ah), body: {} });
    assert.equal(r.status, 200, r.body);
    assert.deepEqual(stay.filter((name) => !existsSync(at[name])), [], 'each of these is still needed');
    assert.deepEqual(go.filter((name) => existsSync(at[name])), [], 'each of these is over');
    assert.deepEqual(r.json(), { ok: true, removed: go.length, kept: stay.length });
  } finally { await cleanup(ah); }
});
