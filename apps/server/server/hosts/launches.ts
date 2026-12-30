// Sessions asked for by name (`requestId`; docs/spec/20-one-house.md, HSE-3): each is written
// down before it's started, so asking again (an answer lost on the way, a restart in between)
// answers with the first result and never starts a second one. The hub keeps these for what it
// asks of any host; a joined host keeps its own, which is how a lost answer is settled.
import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.ts';
import { DomainError } from '../errors.ts';
import type { TaskStore } from '../fleet/tasks.ts';
import { stoppingNow } from '../stopping.ts';

export type LaunchState = 'pending' | 'started' | 'failed' | 'unknown';
export type LaunchRow = { requestId: string; uid: string; hostId: string; state: LaunchState; fingerprint: string; taskId: string | null; status: number | null; result: Record<string, unknown> };

/** It wasn't asked of anyone: nothing to remember, and asking again is a first time. */
export class NotAsked extends DomainError {}

/**
 * Refused for the moment, with nothing started: git gave no answer. It's kept for whoever asks what became of it, since the answer
 * may have been lost, and asked for again it's a first time.
 */
const passed = (row: LaunchRow) => row.state === 'failed' && row.result.code === 'git_unanswered';

/** Long after anyone would ask again: forgotten, a name would start a second session, and a host would say it never heard of one it runs. */
const KEEP_S = 365 * 24 * 3600;
const now = () => Math.floor(Date.now() / 1000);

/** What was asked for, whatever order its fields came in. */
export function fingerprint(body: Record<string, unknown>): string {
  const { requestId: _, ...rest } = body;
  const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v);
  return createHash('sha256').update(JSON.stringify(sorted(rest))).digest('hex');
}

/** A remembered launch as its answer: what it gave, or the refusal it got. */
export function answerOf(row: LaunchRow): Record<string, unknown> {
  if (row.state === 'started') return row.result;
  throw new DomainError(row.status ?? 500, String(row.result.error ?? "it didn't start"), typeof row.result.code === 'string' ? row.result.code : undefined);
}

export class Launches {
  private db: PrismaClient;
  private tasks?: Pick<TaskStore, 'recordStarted'>;
  private running = new Map<string, Promise<Record<string, unknown>>>();

  constructor(db: PrismaClient, tasks?: Pick<TaskStore, 'recordStarted'>) {
    this.db = db;
    this.tasks = tasks;
  }

  private stopping = false;
  /** ah is stopping: nothing new is started. One known already still answers what became of it. */
  stop(): void {
    this.stopping = true;
  }

  /** Launches under way, from the first step to the answer written down. */
  underway(): Iterable<Promise<unknown>> {
    return this.running.values();
  }

  async prune(): Promise<void> {
    await this.db.launch.deleteMany({ where: { state: { in: ['started', 'failed'] }, updatedAt: { lt: now() - KEEP_S } } });
  }

  inFlight(requestId: string): boolean {
    return this.running.has(requestId);
  }

  async get(requestId: string): Promise<LaunchRow | null> {
    const r = await this.db.launch.findUnique({ where: { requestId } });
    return r && { requestId: r.requestId, uid: r.uid, hostId: r.hostId, state: r.state as LaunchState, fingerprint: r.fingerprint, taskId: r.taskId, status: r.status, result: r.resultJson ? (JSON.parse(r.resultJson) as Record<string, unknown>) : {} };
  }

  /** Launches on a host whose end isn't known. */
  async open(hostId: string): Promise<LaunchRow[]> {
    const rows = await this.db.launch.findMany({ where: { hostId, state: { in: ['pending', 'unknown'] } }, select: { requestId: true } });
    return (await Promise.all(rows.map((r) => this.get(r.requestId)))).filter((r): r is LaunchRow => !!r);
  }

  async mark(requestId: string, state: LaunchState, status: number | null = null, result: Record<string, unknown> = {}): Promise<void> {
    const save = (tx: Prisma.TransactionClient) => tx.launch.updateMany({
      where: { requestId },
      data: { state, status, resultJson: JSON.stringify(result), updatedAt: now() },
    });
    if (state === 'started' && this.tasks) await this.tasks.recordStarted(requestId, save);
    else await save(this.db);
  }

  /**
   * Starts it, once. `run` is called for a name never seen; `settle` for one that was begun and
   * whose end isn't known. Both answer what the launch gave, or throw its refusal.
   */
  once(o: { requestId: string; uid: string; hostId: string; fingerprint: string }, run: () => Promise<Record<string, unknown>>, settle: (row: LaunchRow) => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
    const before = this.running.get(o.requestId);
    const task = (before ?? Promise.resolve()).catch(() => {}).then(() => this.attempt(o, run, settle));
    this.running.set(o.requestId, task);
    const done = () => {
      if (this.running.get(o.requestId) === task) this.running.delete(o.requestId);
    };
    task.then(done, done);
    return task;
  }

  private async attempt(o: { requestId: string; uid: string; hostId: string; fingerprint: string }, run: () => Promise<Record<string, unknown>>, settle: (row: LaunchRow) => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
    const known = await this.get(o.requestId);
    if (known && !passed(known)) {
      if (known.fingerprint !== o.fingerprint) throw new DomainError(409, 'that requestId was used for a different session', 'request_reused');
      return known.state === 'started' || known.state === 'failed' ? answerOf(known) : await settle(known);
    }
    if (this.stopping) throw stoppingNow();
    if (known) await this.db.launch.deleteMany({ where: { requestId: o.requestId } });
    await this.db.launch.create({ data: { requestId: o.requestId, uid: o.uid, hostId: o.hostId, state: 'pending', fingerprint: o.fingerprint, createdAt: now(), updatedAt: now() } });
    let result: Record<string, unknown>;
    try {
      result = await run();
    } catch (err) {
      const code = err instanceof DomainError ? err.code : undefined;
      if (err instanceof NotAsked) await this.db.launch.deleteMany({ where: { requestId: o.requestId } });
      else if (code === 'launch_uncertain') await this.mark(o.requestId, 'unknown');
      else await this.mark(o.requestId, 'failed', err instanceof DomainError ? err.status : 500, { error: err instanceof DomainError ? err.message : 'internal error', ...(code ? { code } : {}) });
      throw err;
    }
    // It runs. Not written down, it's one whose end isn't known: asked again, it's settled, not started.
    await this.mark(o.requestId, 'started', 201, result).catch((err) => {
      console.error(`launch ${o.requestId} started, and couldn't be written down:`, (err as Error).message);
      throw new DomainError(504, "it started, and this ah couldn't write that down: ask again, it won't be started twice", 'launch_uncertain');
    });
    return result;
  }
}
