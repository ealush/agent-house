import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Set these before importing modules that resolve paths at module load time.
const dir = mkdtempSync(join(tmpdir(), 'ah-unattended-'));
process.env.XDG_STATE_HOME = join(dir, 'state');
process.env.XDG_CONFIG_HOME = join(dir, 'config');
process.env.TMUX_TMPDIR = dir;
const { Core } = await import('./core.ts');
const { loadConfig } = await import('./config.ts');
const { Registry } = await import('./registry.ts');
const { operations } = await import('./hosts/execute.ts');

/** A session that asks, seen in part or whole. Past every check, it's written down which row would be typed. */
function asking(unseen: boolean) {
  const c: any = new Core(loadConfig(), new Map(), new Registry(join(dir, `sessions-${unseen}.json`)));
  const ask = { kind: 'command', text: 'ls', options: [{ key: '1', label: 'Yes' }, { key: '2', label: 'No' }], ...(unseen ? { unseen: true, cut: true } : {}) };
  const state = { windows: [{ uid: 'u1', id: '@1', agent: 'claude', status: 'waiting', askId: 'ask-1', ask, cwd: '/tmp', title: 'orbit' }] };
  c.current = c.tick = async () => state;
  c.resume = async () => ({ uid: 'u1', windowId: '@1', resumed: false });
  const typed: string[] = [];
  c.withInput = async (uid: string) => (typed.push(uid), { key: '', label: '' });
  c.audited = () => {};
  return { c, typed };
}
const why = (p: Promise<unknown>) => p.then(() => 'typed', (e: any) => `${e.code}: ${e.message}`);

test("a program's number that names the request it means: no yes to one seen in part, and none to another", async () => {
  // As it's said here, and as a joined machine hears it from its House.
  const here = (c: any) => (text: string, prompt: string, unattended: boolean) => c.send('u1', text, true, undefined, { prompt, unattended, remember: false, by: 'owner' });
  const there = (c: any) => {
    const ops = operations({
      registry: { get: () => ({ id: 'u1', meta: {} }), isLocal: () => true },
      say: (uid: string, text: string, o: any) => c.send(uid, text, o.enter, undefined, { id: o.id, prompt: o.prompt, remember: false, actorUid: o.actor, said: o.said, owner: o.person || o.open, person: o.person, device: o.device, unattended: o.unattended }),
    } as unknown as Parameters<typeof operations>[0]);
    return (text: string, prompt: string, unattended: boolean) => ops.say({ uid: 'u1', text, from: null, house: null, enter: true, id: null, prompt, actor: null, mode: 'control', open: true, ...(unattended ? { unattended } : {}) });
  };
  for (const [where, by] of [['here', here], ['on a joined machine', there]] as const) {
    const part = asking(true);
    const say = by(part.c);
    assert.match(await why(say('1', 'ask-1', true)), /^guardrail_blocked: .*nobody looks when a job runs/, where);
    assert.match(await why(say('1', 'ask-0', true)), /^prompt_changed/, `${where}: the wrong request is refused as that`);
    assert.match(await why(say('1', 'ask-0', false)), /^prompt_changed/, `${where}: for you too`);
    assert.deepEqual(part.typed, [], where);
    assert.equal(await why(say('2', 'ask-1', true)), 'typed', `${where}: its no goes in`);
    assert.equal(await why(say('1', 'ask-1', false)), 'typed', `${where}: your own yes to the one you saw`);
    const whole = asking(false);
    assert.equal(await why(by(whole.c)('1', 'ask-1', true)), 'typed', `${where}: one seen whole`);
  }
});
