// End-to-end tests for old-uploads age cleanup: person-only PUT, audit, sent-again touch, missing upload copy, and joined host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { identityOf, startHouse } from './hosts-bed.ts';
import { cleanup, http, signIn, startAh, until } from './helpers.ts';

test('storage attachments setting is off by default, person-only, audited, refreshes on send, and reports Removed after a month', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-uploads-age-it-'));
  const uploads = join(dir, 'cache', 'ah', 'uploads');
  mkdirSync(uploads, { recursive: true });
  const resent = join(uploads, '2025-01-01T00-00-00-000Z-resent.png');
  writeFileSync(resent, Buffer.alloc(2048, 5));
  const ancient = new Date(Date.now() - 40 * 86_400_000);
  utimesSync(resent, ancient, ancient);

  const ah = await startAh({}, dir);
  try {
    const cookie = await signIn(ah);

    // Off by default; preview returns valid shape.
    const initialStorage = (await http(ah, 'GET', '/api/storage', { cookie })).json();
    assert.equal(initialStorage.automaticCleanup, false);
    const initial = await http(ah, 'GET', '/api/storage/attachments?days=30', { cookie });
    assert.equal(initial.status, 200, initial.body);
    assert.equal(initial.json().days, null);
    assert.equal(initial.json().preview.days, 30);

    // Create a shell session and an API token to test person-only enforcement.
    const created = await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'shell', cwd: `${ah.dir}/files`, label: 'age-test' } });
    assert.equal(created.status, 201, created.body);
    const { uid } = created.json();
    await until(async () => (await http(ah, 'GET', '/api/state', { cookie })).json().windows.some((w: { uid: string }) => w.uid === uid), 15_000, 'shell window ready');
    const sessionHeaders = await identityOf(ah, uid, cookie);

    // Session cannot turn it on (403 person_only), whether via host local token or with a cookie.
    const bySession = await http(ah, 'PUT', '/api/storage/attachments', { headers: { authorization: `Bearer ${ah.localToken()}`, ...sessionHeaders }, body: { days: 30 } });
    assert.equal(bySession.status, 403, bySession.body);
    assert.equal(bySession.json().code, 'person_only');
    const bySessionCookie = await http(ah, 'PUT', '/api/storage/attachments', { cookie, headers: sessionHeaders, body: { days: 30 } });
    assert.equal(bySessionCookie.status, 403, bySessionCookie.body);
    assert.equal(bySessionCookie.json().code, 'person_only');

    // Host local CLI token cannot turn it on (403 person_only).
    const byLocal = await http(ah, 'PUT', '/api/storage/attachments', { headers: { authorization: `Bearer ${ah.localToken()}` }, body: { days: 30 } });
    assert.equal(byLocal.status, 403, byLocal.body);
    assert.equal(byLocal.json().code, 'person_only');

    // Issued API token cannot turn it on (403 person_only).
    const tokRes = await http(ah, 'POST', '/api/auth/tokens', { cookie, body: { name: 'ci-token' } });
    assert.equal(tokRes.status, 200, tokRes.body);
    const byApiToken = await http(ah, 'PUT', '/api/storage/attachments', { headers: { authorization: `Bearer ${tokRes.json().token}` }, body: { days: 30 } });
    assert.equal(byApiToken.status, 403, byApiToken.body);
    assert.equal(byApiToken.json().code, 'person_only');

    // Still off after refused attempts.
    assert.equal((await http(ah, 'GET', '/api/storage/attachments', { cookie })).json().days, null);

    // Invalid days value is rejected with 400.
    assert.equal((await http(ah, 'PUT', '/api/storage/attachments', { cookie, body: { days: 45 } })).status, 400);

    // Sending a message naming an upload refreshes its mtime to now.
    const beforeMtime = statSync(resent).mtimeMs;
    assert.ok(Date.now() - beforeMtime > 35 * 86_400_000);
    const sent = await http(ah, 'POST', `/api/sessions/${uid}/send`, { cookie, body: { text: `echo ${resent}` } });
    assert.equal(sent.status, 200, sent.body);
    await until(async () => statSync(resent).mtimeMs > beforeMtime + 30 * 86_400_000, 5_000, 'upload mtime refreshed on send');

    // Missing dated upload while OFF returns ordinary 404 (not upload_removed).
    const missingOld = join(uploads, '2025-01-01T00-00-00-000Z-gone.png');
    const missingRecent = join(uploads, `${new Date().toISOString().replace(/[:.]/g, '-')}-recent.png`);
    const missingUndated = join(uploads, 'plain-missing.png');
    const offFile = await http(ah, 'GET', `/api/fs/file?path=${encodeURIComponent(missingOld)}`, { cookie });
    assert.equal(offFile.status, 404);
    assert.notEqual(offFile.json().code, 'upload_removed');

    // Turning on without confirm: true is refused (400), leaving it off.
    assert.equal((await http(ah, 'PUT', '/api/storage/attachments', { cookie, body: { days: 30 } })).status, 400);
    assert.equal((await http(ah, 'GET', '/api/storage/attachments', { cookie })).json().days, null);

    // Signed-in person turns it on with confirm: true -> 200, automaticCleanup flips true, audited.
    const turnedOn = await http(ah, 'PUT', '/api/storage/attachments', { cookie, body: { days: 30, confirm: true } });
    assert.equal(turnedOn.status, 200, turnedOn.body);
    assert.equal(turnedOn.json().days, 30);
    assert.equal((await http(ah, 'GET', '/api/storage', { cookie })).json().automaticCleanup, true);
    assert.equal(existsSync(resent), true, 'file still exists');

    // Shortening (30 -> 7) without confirm: true is refused (400); with confirm: true succeeds.
    assert.equal((await http(ah, 'PUT', '/api/storage/attachments', { cookie, body: { days: 7 } })).status, 400);
    assert.equal((await http(ah, 'GET', '/api/storage/attachments', { cookie })).json().days, 30);
    const shortened = await http(ah, 'PUT', '/api/storage/attachments', { cookie, body: { days: 7, confirm: true } });
    assert.equal(shortened.status, 200, shortened.body);
    assert.equal(shortened.json().days, 7);

    // Lengthening (7 -> 30) succeeds without confirm.
    const lengthened = await http(ah, 'PUT', '/api/storage/attachments', { cookie, body: { days: 30 } });
    assert.equal(lengthened.status, 200, lengthened.body);
    assert.equal(lengthened.json().days, 30);

    // Missing dated upload older than a month returns 404 upload_removed on both /api/fs/file and /api/fs/media.
    for (const ep of ['/api/fs/file', '/api/fs/media']) {
      const r = await http(ah, 'GET', `${ep}?path=${encodeURIComponent(missingOld)}`, { cookie });
      assert.equal(r.status, 404, `${ep}: ${r.body}`);
      assert.equal(r.json().code, 'upload_removed');
      assert.equal(r.json().error, 'Removed after a month');
    }
    // Missing recent dated upload and undated upload stay ordinary 404.
    for (const p of [missingRecent, missingUndated]) {
      const r = await http(ah, 'GET', `/api/fs/file?path=${encodeURIComponent(p)}`, { cookie });
      assert.equal(r.status, 404);
      assert.notEqual(r.json().code, 'upload_removed');
    }

    // Turning back off restores ordinary 404.
    const turnedOff = await http(ah, 'PUT', '/api/storage/attachments', { cookie, body: { days: null } });
    assert.equal(turnedOff.status, 200, turnedOff.body);
    assert.equal(turnedOff.json().days, null);
    assert.equal((await http(ah, 'GET', '/api/storage', { cookie })).json().automaticCleanup, false);
    const afterOff = await http(ah, 'GET', `/api/fs/file?path=${encodeURIComponent(missingOld)}`, { cookie });
    assert.equal(afterOff.status, 404);
    assert.notEqual(afterOff.json().code, 'upload_removed');

    // Audit log recorded the setting changes.
    const overview = (await http(ah, 'GET', '/api/auth/overview', { cookie })).json();
    const events = overview.audit.filter((a: { event: string }) => a.event === 'storage.uploads.age');
    assert.equal(events.length, 4);
    assert.deepEqual(events.map((e: { days: unknown }) => e.days).sort(), [30, 30, 7, 'never']);
  } finally {
    await cleanup(ah);
  }
});

test('a joined machine has its own uploads-age setting on its own Storage page', { timeout: 90_000 }, async () => {
  const house = await startHouse();
  try {
    const { hub, farId } = house;
    assert.equal((await http(hub, 'GET', '/api/storage/attachments')).json().days, null);
    assert.equal((await http(hub, 'GET', `/api/storage/attachments?host=${farId}`)).json().days, null);

    // Turn on for the joined machine only (requires confirm: true).
    assert.equal((await http(hub, 'PUT', `/api/storage/attachments?host=${farId}`, { body: { days: 14 } })).status, 400);
    const putFar = await http(hub, 'PUT', `/api/storage/attachments?host=${farId}`, { body: { days: 14, confirm: true } });
    assert.equal(putFar.status, 200, putFar.body);
    assert.equal(putFar.json().days, 14);

    // Joined machine is on (14 days); hub stays off.
    assert.equal((await http(hub, 'GET', `/api/storage/attachments?host=${farId}`)).json().days, 14);
    assert.equal((await http(hub, 'GET', '/api/storage/attachments')).json().days, null);
    assert.equal((await http(hub, 'GET', `/api/storage?host=${farId}`)).json().automaticCleanup, true);
    assert.equal((await http(hub, 'GET', '/api/storage')).json().automaticCleanup, false);
  } finally {
    await house.close();
  }
});
