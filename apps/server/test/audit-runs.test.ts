import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVENT_TEXT, eventText, inARow, whose } from '../web/auditRuns.ts';

const e = (event: string, from: string, at: string) => ({ event, from, at });

test('the security log folds the same thing in a row, and never what differs', () => {
  const runs = inARow([
    e('auth.failed', '10.0.0.1', '5'),
    e('auth.failed', '10.0.0.1', '4'),
    e('auth.failed', '10.0.0.2', '3'),
    e('session.supervise', 'local', '2'),
    e('auth.failed', '10.0.0.1', '1'),
  ]);
  assert.deepEqual(runs.map((r) => [r.a.event, r.a.from, r.a.at, r.n]), [
    ['auth.failed', '10.0.0.1', '5', 2],
    ['auth.failed', '10.0.0.2', '3', 1],
    ['session.supervise', 'local', '2', 1],
    ['auth.failed', '10.0.0.1', '1', 1],
  ], 'the newest time of each, another address on its own, the same one later again');
  assert.deepEqual(inARow([]), []);
});

const SERVER = fileURLToPath(new URL('../server', import.meta.url));
/** The events whose last word is only known as it runs: `audit(req, `job.${verb}`)`. */
const SPELLED: Record<string, string[]> = {
  job: ['pause', 'resume', 'cancel', 'run'],
  recovery: ['retry', 'pause', 'resume', 'cancel'],
  session: ['approve', 'deny'],
  external: ['approve', 'deny', 'pause', 'resume', 'revoke'],
  'system.desktop': ['install', 'uninstall'],
  'system.hooks': ['install', 'uninstall'],
};

test('every event the server writes to the security log has words of its own in Settings', () => {
  const events = new Set<string>();
  const open = new Set<string>();
  for (const file of readdirSync(SERVER, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
    for (const line of readFileSync(join(SERVER, file), 'utf8').split('\n')) {
      for (const [, event] of line.matchAll(/\blog\('([a-z]+\.[\w.-]+)',/g)) events.add(event);
      for (const at of line.matchAll(/\b(?:audit|newCode)\(|\baudit: /g)) {
        const said = line.slice(at.index, at.index + 160).split('{')[0];
        for (const [, event] of said.matchAll(/'([a-z]+\.[\w.-]+)'/g)) events.add(event);
        const spelled = line.slice(at.index).match(/^audit\((?:c\.)?req, `([a-z.]+)\.\$\{/);
        if (spelled) open.add(spelled[1]);
      }
    }
  }
  assert.ok(events.size > 100, `found ${events.size}`);
  assert.deepEqual([...open].sort(), Object.keys(SPELLED).sort());
  for (const [of, verbs] of Object.entries(SPELLED)) for (const verb of verbs) events.add(`${of}.${verb}`);
  assert.deepEqual([...events].filter((e) => !EVENT_TEXT[e]).sort(), [], 'these have no words in web/auditRuns.ts');
  assert.equal(eventText('job.decide'), 'Decided what a job asked');
  assert.equal(eventText('job.ask'), 'Asked you to decide');
  assert.equal(eventText('gadget.create'), 'Gadget created', 'one from a newer host still reads as words');
});

test('where it came from is said in words, and a person or an address as it is', () => {
  const of = (rest: object) => whose({ at: '1', event: 'x.y', ...rest });
  assert.equal(of({ from: 'local' }), 'this host');
  assert.equal(of({ device: 'iPhone', via: 'native', from: '127.0.0.1' }), 'iPhone · the app · this host');
  assert.equal(of({ via: 'passkey:Laptop', from: '10.0.0.1' }), 'passkey Laptop · 10.0.0.1');
  assert.equal(of({ from: 'someone@example.com' }), 'someone@example.com');
});

test('an entry says who asked: a browser on this host isn’t a shell on it', () => {
  const said = (asker: object, more: object = {}) => whose({ at: '', event: 'job.decide', asker, from: 'local', ...more });
  assert.equal(said({ kind: 'person', device: 'iPhone' }), 'iPhone · this host');
  assert.equal(said({ kind: 'terminal' }), 'the command line · this host');
  assert.equal(said({ kind: 'token', name: 'script' }), 'API token “script” · this host');
  assert.equal(said({ kind: 'preview', device: 'iPhone preview' }), 'iPhone preview · this host');
  assert.equal(said({ kind: 'open' }), 'sign-in off · this host');
  assert.equal(whose({ at: '', event: 'job.decide', from: 'local' }), 'this host', 'one from before ah kept it');
});
