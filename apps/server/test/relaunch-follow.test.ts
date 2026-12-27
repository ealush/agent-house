// After a relaunch the conversation runs under a new uid. Something still holding the
// old one — a notification's reply, a request in flight, a device that hadn't caught up
// — must reach the conversation where it runs now, not start a second agent on it.
import { test } from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { cleanup, http, startAh, until } from './helpers.ts';
import { bedDir, fakePresets, launch, say, windows } from './fake-agents.ts';

test('a message to a relaunched session’s old uid goes to the conversation’s new window', async () => {
  // The resumed agent takes a few seconds to start (sleep 3), as a real CLI can: until
  // then the relaunched window is a shell, with no agent seen in it.
  const { dir, bin, project } = bedDir();
  writeFileSync(join(bin, 'slow-claude'), `#!/bin/sh\nsleep 3\nexec "${bin}/claude" "$@"\n`, { mode: 0o755 });
  const presets = fakePresets(bin).map((p) => (p.id === 'claude' ? { ...p, resumeId: `${bin}/slow-claude --resume {id}` } : p));
  const ah = Object.assign(await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets }, dir), { project });
  try {
    const w = await launch(ah, 'claude', ah.project, 'follow');
    await say(ah, w.uid, 'hello');
    const re = await http(ah, 'POST', `/api/sessions/${w.uid}/relaunch`, { body: {} });
    assert.equal(re.status, 200, re.body);
    const fresh = re.json();
    assert.notEqual(fresh.uid, w.uid);
    // At once, before the relaunched agent is even up: the moment a request in flight lands.
    const late = await http(ah, 'POST', `/api/sessions/${w.uid}/send`, { body: { text: 'still there?' } });
    assert.equal(late.status, 200, late.body);
    assert.equal(late.json().windowId, fresh.id, 'it goes to the conversation’s new window');
    assert.equal(late.json().resumed, false);
    await until(async () => (await windows(ah)).find((x) => x.uid === fresh.uid && x.agent === 'claude' && x.harnessId === w.harnessId), 15000, 'the relaunched agent up, on the same conversation');
    await new Promise((r) => setTimeout(r, 2000));
    const agents = (await windows(ah)).filter((x) => x.agent === 'claude');
    assert.equal(agents.length, 1, `one agent on the conversation, not ${agents.length}`);
  } finally {
    await cleanup(ah);
  }
});

test('a draft goes along with a relaunched session, and one saved under the old uid afterwards reaches it', async () => {
  const { dir, bin, project } = bedDir();
  const ah = Object.assign(await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: fakePresets(bin) }, dir), { project });
  try {
    const w = await launch(ah, 'claude', ah.project, 'draft');
    await say(ah, w.uid, 'hello');
    const put = (uid: string, text: string) => http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text, device: 'Mac', client: 'c1' } });
    const get = async (uid: string) => (await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft?.text ?? null;
    assert.equal((await put(w.uid, 'half written')).status, 200);
    const re = await http(ah, 'POST', `/api/sessions/${w.uid}/relaunch`, { body: {} });
    assert.equal(re.status, 200, re.body);
    const fresh = re.json().uid;
    assert.equal(await get(fresh), 'half written');
    assert.equal((await put(w.uid, 'half written, and on')).status, 200, 'a save that was on its way');
    assert.equal(await get(fresh), 'half written, and on');
    assert.equal(await get(w.uid), 'half written, and on', 'the old id reads the same one');
  } finally {
    await cleanup(ah);
  }
});

test('while a relaunch is on, both its ids are one draft: written under the new one, it can’t go over what’s there unseen', async () => {
  const { dir, bin, project } = bedDir();
  const ah = Object.assign(await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: fakePresets(bin) }, dir), { project });
  try {
    const w = await launch(ah, 'claude', ah.project, 'Orbit');
    await say(ah, w.uid, 'hello');
    const put = (uid: string, text: string, client: string, over?: number | null) => http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text, device: 'Mac', client, ...(over === undefined ? {} : { over }) } });
    const first = (await put(w.uid, 'half', 'mine')).json().draft;
    assert.equal((await put(w.uid, 'half written', 'mine', first.at)).status, 200);
    let on = true;
    const said = new Map<string, number>();
    // Every id the conversation's windows have, from before the old one goes until after the new one is up.
    const others = Promise.all(['old', 'new'].map(async (which) => {
      while (on) {
        const uid = which === 'old' ? w.uid : ah.tmux('list-windows', '-a', '-F', '#{@ah-uid} #{window_name}').split('\n').filter((l) => l.includes('Orbit')).map((l) => l.split(' ')[0]).find((x) => x && x !== w.uid);
        if (uid) {
          const r = await put(uid, 'from the phone', 'phone', which === 'old' ? first.at : null);
          said.set(`${which} ${r.status}`, (said.get(`${which} ${r.status}`) ?? 0) + 1);
        }
        await new Promise((r) => setTimeout(r, 2));
      }
    }));
    const re = await http(ah, 'POST', `/api/sessions/${w.uid}/relaunch`, { body: {} });
    assert.equal(re.status, 200, re.body);
    await new Promise((r) => setTimeout(r, 300));
    on = false;
    await others;
    assert.deepEqual([...said.keys()].sort(), ['new 409', 'old 409'], 'refused under either id, all along');
    for (const uid of [w.uid, re.json().uid]) assert.equal((await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft?.text, 'half written');
  } finally {
    await cleanup(ah);
  }
});
