// A program in a terminal of its own that can be told anything at any time. node-pty can't: it
// says the end ('exit') only after it has given the terminal's descriptor back, and goes on using
// the number, which the next file, socket or terminal opened has by then. A size sent in between
// threw (EBADF, ENOTTY) with nobody to catch it, or went to another's terminal; words still
// queued, or on their way in a worker thread, went into another's file. So the end is known here
// before the descriptor goes, and words are written here, in one go with the look at that.
import { writeSync } from 'node:fs';
import * as pty from 'node-pty';

export type Pty = {
  /** What it prints, as bytes. */
  onData: (hear: (data: Buffer) => void) => void;
  /** The program is gone, and everything it printed was heard. */
  onExit: (hear: () => void) => void;
  /** Nothing reaches it any more: what's said to it from here on goes nowhere. */
  readonly ended: boolean;
  write: (words: string) => void;
  resize: (cols: number, rows: number) => void;
  pause: () => void;
  resume: () => void;
  kill: () => void;
};

/** node-pty's own parts that hold the descriptor (1.1.0; server/pty.test.ts fails when they change). */
type Inside = { fd: number; _socket: { destroy: (err?: Error) => unknown } };

/** At most this much is written before the host gets to do something else. */
const TURN = 256 * 1024;

/**
 * Words for a terminal, in order. Its descriptor never blocks: what it can't take yet waits here,
 * and is tried again soon, less often the longer the program doesn't read.
 */
function writer(fd: number) {
  let queue: Buffer[] = [];
  let again: NodeJS.Timeout | undefined;
  let wait = 1;
  const stop = () => {
    clearTimeout(again);
    again = undefined;
    queue = [];
  };
  const go = () => {
    again = undefined;
    let left = TURN;
    try {
      while (queue.length && left > 0) {
        const wrote = writeSync(fd, queue[0], 0, Math.min(queue[0].length, left));
        if (!wrote) break;
        left -= wrote;
        wait = 1;
        if (wrote < queue[0].length) queue[0] = queue[0].subarray(wrote);
        else queue.shift();
      }
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code !== 'EAGAIN') {
        // EIO: the program is gone, and we're about to hear of it.
        if (code !== 'EIO') console.error('a terminal took no words:', err);
        return stop();
      }
      wait = Math.min(wait * 2, 32);
    }
    if (queue.length) again = setTimeout(go, wait);
  };
  return {
    stop,
    write(words: string) {
      if (!words) return;
      queue.push(Buffer.from(words));
      if (!again) go();
    },
  };
}

export function startPty(file: string, args: string[], options: Omit<pty.IPtyForkOptions, 'encoding'>): Pty {
  const term = pty.spawn(file, args, { ...options, encoding: null });
  const { fd, _socket: socket } = term as unknown as Inside;
  const words = writer(fd);
  let ended = false;
  let exited = false;

  // Every way its descriptor is closed goes through here: the program's end, and node-pty's own clean-up.
  const destroy = socket.destroy;
  socket.destroy = (err) => {
    ended = true;
    words.stop();
    return destroy.call(socket, err);
  };
  term.onExit(() => (ended = exited = true));

  return {
    onData: (hear) => void term.onData((data) => hear(data as unknown as Buffer)),
    onExit: (hear) => void term.onExit(hear),
    get ended() {
      return ended;
    },
    write: (said) => void (ended || words.write(said)),
    resize(cols, rows) {
      if (ended) return;
      try {
        term.resize(cols, rows);
      } catch (err) {
        // The system can know of the end before we're told. Only its own refusal of a size is that.
        if (!/^ioctl\(2\) failed/.test((err as Error).message)) throw err;
        console.warn(`a terminal took no size, as one that is ending: ${(err as Error).message}`);
      }
    },
    pause: () => void (ended || term.pause()),
    resume: () => void (ended || term.resume()),
    // Its process id is another's to have once it's gone.
    kill: () => void (exited || term.kill()),
  };
}
