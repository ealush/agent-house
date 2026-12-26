// One pull request in review, with the host's Review on a stand-in GitHub (reviewWorld.ts): push to
// it, move main on, and see what Review makes of it.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { ensureMigrated, getDb } from '../server/db.ts';
import { SideChatStore } from '../server/sidechat.ts';
import { ReviewService, readTextFile, type SessionLite, type Transcript } from '../server/review/service.ts';
import { pr, putState, world } from './reviewWorld.ts';

/** One layer (#1, `close` on main) in review; `file` is what main has before it, `text` what the layer makes of it. */
export async function layer(file: string | null, text: string) {
  const w = await world();
  if (file !== null) {
    await w.commit('close.py', file, 'what was there');
    w.g('push', '-q', 'origin', 'main');
  }
  w.g('checkout', '-q', '-b', 'close');
  await w.commit('close.py', text, 'Close empty accounts');
  const h1 = w.publish('close', 1);
  putState(w.stateFile, { prs: [pr(1, 'close', 'main', h1)], threads: [], remote: w.remote });
  const dbPath = join(w.parent, 'ah.db');
  await ensureMigrated(dbPath);
  const db = getDb(dbPath);
  const sessions: SessionLite[] = [{ uid: 'u-agent', key: 'k', title: 'Accounts', agent: 'claude', status: 'idle', cwd: w.local, branch: 'close', live: true }];
  // The one agent as its host knows it: the messages it was sent (each by its id) and where each is, and what it said.
  const agent = { is: sessions[0], messages: new Map<string, 'queued' | 'delivered'>(), said: null as Transcript | null };
  const svc = new ReviewService(db, new SideChatStore(dbPath), {
    sessions: async () => sessions, maySend: () => {}, alert: () => {}, changed: () => {}, readPlan: readTextFile, transcript: async () => agent.said,
    send: async (_uid, _text, id) => {
      const free = agent.is.status === 'idle' || agent.is.status === 'attention';
      agent.messages.set(id, free ? 'delivered' : 'queued');
      return free ? { outcome: 'delivered' } : { outcome: 'queued', queueId: id };
    },
    messageAt: async (_uid, id) => agent.messages.get(id) ?? null,
    launch: async () => sessions[0],
  });
  let id = '';
  const at = async () => (await svc.view(id, { autoSync: false })).layers[0];
  /** What the branch is now, pushed and read by the host. */
  const push = async () => {
    putState(w.stateFile, { prs: [pr(1, 'close', 'main', w.publish('close', 1))], threads: [], remote: w.remote });
    await svc.sync(id, true);
    return at();
  };
  /** main moves on: `text` is its close.py now. */
  const main = async (path: string, body: string) => {
    w.g('checkout', '-q', 'main');
    await w.commit(path, body, 'main moves on');
    w.g('push', '-q', 'origin', 'main');
    w.g('checkout', '-q', 'close');
  };
  return { w, svc, db, at, push, main, agent, open: async () => {
    id = (await svc.create(w.local, { pr: 1 })).id;
    await svc.sync(id, true);
    await svc.approve(id, 1, true, h1);
    assert.equal((await at()).status, 'approved');
    return id;
  } };
}
