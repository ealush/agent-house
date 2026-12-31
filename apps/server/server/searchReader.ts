// Searches the index in a process of its own (searchChild.ts), one search's question at a time, and drops
// those nobody waits for any more: the ones not begun at once, the one under way within moments. A process,
// not a thread: one that's stuck in a statement can be ended, and what it held of the database goes with it.
import { fork, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { gateOf } from './readGate.ts';

export type Table = 'transcript_fts' | 'chat_fts';
/** The entries that match: `where` with its `values`, bound. */
export type Matching = { table: Table; where: string; values: unknown[] };
/** The words around the matches with these rowids, `marks` on both sides of each word found. */
export type Passages = { table: Table; match: string; rows: number[]; marks: [string, string] };
export type Match = { id: number; rank: number; matches: number; latest_at: number } & Record<string, unknown>;
export type Passage = { id: number; whose: string; at: number; text: string };
export type StorageUsage = { searchBytes: number; freeBytes: number; partial?: boolean; sources: Array<{ uid: string; ref: string; cwd: string; title: string; bytes: number; at: number }> };
export type Reading = Matching | Passages | { storage: true };

/** How long it reads on with a write waiting, at least; without letting go, at most. */
type Turns = { leastMs?: number; mostMs?: number };
export type Asked = { what: Reading; path: string } & Turns;
/** `go`: its turn to read has come; `let go`: a write waits; `stop`: nobody waits for it. */
export type ToChild = Asked | { is: 'go' | 'let go' | 'stop' };
export type ToReader = { turn: 'wanted'; again: boolean } | { turn: 'over' } | { found: unknown } | { error: string };

type Job = { what: Reading; dropped: boolean; done: (found: never) => void; failed: (err: Error) => void };

/** Kept so long after the last search, for the next letter typed. */
const IDLE_MS = 60_000;
/** It lets go within half a second, or so. One that hasn't after this, with a write waiting, is ended. */
const WAITED_MS = 1500;
/** And after this in any case: programs other than ah wait for it too, and give up after five seconds. */
const HELD_MS = 3000;
/** So often such a search is begun anew: by then the other is done, or the disk has what it reads at hand. */
const TRIES = 3;

/** It didn't come to read, or to the end of it: another program had the database, or it was ended for others' sake. */
class Held extends Error {
  constructor() {
    super('The search could not read the index in time beside other work. Try again.');
  }
}

export class SearchReader {
  private path: string;
  private o: Turns & { waitedMs?: number; heldMs?: number };
  private child: ChildProcess | null = null;
  private now: Job | null = null;
  private waiting: Job[] = [];
  private serving = false;
  private closed = false;
  private taken = false;
  private line: Array<{ begin: () => void; failed: (err: Error) => void }> = [];
  private idle: ReturnType<typeof setTimeout> | null = null;
  /** How many questions its process was given. */
  begun = 0;

  /** `o`: other times than its own, for tests. */
  constructor(path: string, o: Turns & { waitedMs?: number; heldMs?: number } = {}) {
    this.path = path;
    this.o = o;
  }

  /**
   * A whole search's turn, first come first served, until the function it gets is called: it asks two or three questions, and
   * with each of them in line behind every other search's, all were answered only when the last one was.
   */
  turn(signal?: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      if (this.closed) return reject(new Error('ah is stopping'));
      const gone = () => {
        this.line = this.line.filter((w) => w !== mine);
        reject(signal!.reason);
      };
      const out = () => signal?.removeEventListener('abort', gone);
      const mine = {
        begin: () => {
          out();
          let over = false;
          resolve(() => {
            if (over) return;
            over = true;
            const next = this.line.shift();
            if (next) next.begin();
            else this.taken = false;
          });
        },
        failed: (err: Error) => (out(), reject(err)),
      };
      if (this.taken) {
        signal?.addEventListener('abort', gone, { once: true });
        this.line.push(mine);
      } else {
        this.taken = true;
        mine.begin();
      }
    });
  }

  storage(): Promise<StorageUsage> {
    return this.ask({ storage: true });
  }

  matching(what: Matching, signal?: AbortSignal): Promise<Match[]> {
    return this.ask(what, signal);
  }

  passages(what: Passages, signal?: AbortSignal): Promise<Passage[]> {
    return this.ask(what, signal);
  }

  private ask<T>(what: Reading, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      if (this.closed) return reject(new Error('ah is stopping'));
      const gone = () => {
        job.dropped = true;
        this.waiting = this.waiting.filter((j) => j !== job);
        if (this.now === job) this.say({ is: 'stop' });
        reject(signal!.reason);
      };
      const over = () => signal?.removeEventListener('abort', gone);
      const job: Job = { what, dropped: false, done: (found: T) => (over(), resolve(found)), failed: (err) => (over(), reject(err)) };
      signal?.addEventListener('abort', gone, { once: true });
      this.waiting.push(job);
      void this.serve();
    });
  }

  private async serve(): Promise<void> {
    if (this.serving) return;
    this.serving = true;
    if (this.idle) clearTimeout(this.idle);
    for (let job; (job = this.waiting.shift()); ) {
      this.now = job;
      this.begun++;
      for (let tries = 1; ; tries++) {
        try {
          job.done((await this.once(job.what)) as never);
        } catch (err) {
          if (err instanceof Held && tries < TRIES && !job.dropped) continue;
          job.failed(err as Error);
        }
        break;
      }
    }
    this.now = null;
    this.serving = false;
    this.idle = setTimeout(() => this.end(), IDLE_MS);
    this.idle.unref();
  }

  /** Its process works through one question; it reads only when the gate says so, and what it holds never outlasts it. */
  private once(what: Reading): Promise<unknown> {
    const { leastMs, mostMs, waitedMs = WAITED_MS, heldMs = HELD_MS } = this.o;
    const child = (this.child ??= this.start());
    child.ref(); // someone waits for it
    child.channel?.ref();
    return new Promise((resolve, reject) => {
      let settled = false;
      let held = false;
      let letGo: (() => void) | null = null;
      let timers: Array<ReturnType<typeof setTimeout>> = [];
      const over = () => {
        for (const t of timers.splice(0)) clearTimeout(t);
        letGo?.();
        letGo = null;
      };
      const endIn = (ms: number) => timers.push(setTimeout(() => ((held = true), child.kill('SIGKILL')), ms));
      const settle = (then: () => void) => {
        if (settled) return;
        settled = true;
        child.off('message', heard).off('exit', died).off('error', died);
        over();
        child.unref();
        child.channel?.unref();
        then();
      };
      // Only now is what it held let go of.
      const died = () => {
        if (this.child === child) this.child = null;
        settle(() => reject(held ? new Held() : new Error('The search ended early. Try again.')));
      };
      const turn = async (again: boolean) => {
        let asked = false;
        const free = await gateOf(this.path).toRead(again, () => {
          if (asked) return;
          asked = true;
          this.say({ is: 'let go' }, child);
          endIn(waitedMs);
        });
        if (settled) return free();
        letGo = free;
        endIn(heldMs);
        this.say({ is: 'go' }, child);
      };
      const heard = (m: ToReader) => {
        if ('turn' in m) return m.turn === 'over' ? over() : void turn(m.again);
        settle(() => (!('error' in m) ? resolve(m.found) : reject(/database is (locked|busy)/.test(m.error) ? new Held() : new Error(m.error))));
      };
      child.on('message', heard).on('exit', died).on('error', died);
      this.say({ what, path: this.path, leastMs, mostMs }, child);
    });
  }

  private start(): ChildProcess {
    // None of ah's surroundings: it needs none, and there are keys among them.
    const child = fork(join(import.meta.dirname, 'searchChild.ts'), [], { execArgv: [], env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    child.on('error', () => {});
    child.once('exit', () => {
      if (this.child === child) this.child = null;
    });
    return child;
  }

  /** One that's gone hears nothing; its `exit` says so. */
  private say(m: ToChild, child = this.child): void {
    if (child?.connected) child.send(m, () => {});
  }

  private end(): void {
    this.child?.kill('SIGKILL');
    this.child = null;
  }

  /** ah stops: ends its process, and what's asked with an error. */
  close(): void {
    this.closed = true;
    for (const { failed } of this.line.splice(0)) failed(new Error('ah is stopping'));
    for (const job of [...(this.now ? [this.now] : []), ...this.waiting.splice(0)]) {
      job.dropped = true;
      job.failed(new Error('ah is stopping'));
    }
    this.end();
  }
}
