import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Elsewhere, type ElsewhereDeps } from './elsewhere.ts';
import { unknownSender, type MessageFrom } from '../envelope.ts';

test('a host at messageFrom 3 still gets an answer as an answer, and a claimed name falls away there', async () => {
  const uid = 'ef4a94b9';
  let messageFrom = 3;
  const sent: Array<Record<string, any>> = [];
  const elsewhere = new Elsewhere({
    registry: { get: (id: string) => (id === uid ? { id, hostId: 'host1', meta: null } : undefined) },
    hosts: { get: () => ({ id: 'host1', name: 'Desk', info: { features: { messageFrom } } }) },
    links: {
      online: () => true,
      protocol: () => 2,
      call: async (_host: string, _op: string, args: Record<string, unknown>) => {
        sent.push(args);
        return { status: 200, body: { outcome: 'typed' } };
      },
    },
    spaceOf: () => null,
  } as unknown as ElsewhereDeps);
  const say = (from: MessageFrom, text: string) =>
    elsewhere.say(uid, { text, from, enter: true, actor: null, mode: 'control' });

  const answer: MessageFrom = { kind: 'answer', session: uid, title: 'Agent House', by: 'ah', question: 'Ship it?', run: 'jr-1' };
  await say(answer, 'Yes');
  assert.deepEqual(sent.at(-1)!.from, answer, 'kind answer, not an event: messageFrom 2 already knows answers');

  const claimed = unknownSender(uid, { claims: 'Cosmo', icon: '🪐' });
  await say(claimed, 'ready');
  // That host's execute.ts picks only the fields it knows (its FROM at messageFrom 3)
  // and signs with its own key: claims and icon fall away, plain "Sender unknown" stands.
  const host3From = ['session', 'title', 'agent', 'role', 'space', 'event', 'subject', 'mail', 'question', 'run'];
  const picked = Object.fromEntries(
    Object.entries(sent.at(-1)!.from as Record<string, unknown>).filter(([k]) => k === 'kind' || host3From.includes(k)),
  );
  assert.deepEqual(picked, unknownSender(uid));

  messageFrom = 1;
  await say(answer, 'Yes');
  assert.equal((sent.at(-1)!.from as MessageFrom).kind, 'event', 'before 2, an answer is told in words');
  assert.equal((sent.at(-1)!.from as MessageFrom).event, 'answered');
});
