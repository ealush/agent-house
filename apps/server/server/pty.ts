// A program in a terminal of its own that can be told anything at any time. node-pty can't: it
// says the end ('exit') only after it has given the terminal's descriptor back, and goes on using
// the number, which the next file, socket or terminal opened has by then. A size sent in between
// threw (EBADF, ENOTTY) with nobody to catch it, or went to another's terminal; words still
// queued went into another's file. So the end is known here before the descriptor goes.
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
type Inside = {
  _socket: { destroy: (err?: Error) => unknown };
  _writeStream: { _writeQueue: unknown[]; dispose: () => void };
};

export function startPty(file: string, args: string[], options: Omit<pty.IPtyForkOptions, 'encoding'>): Pty {
  const term = pty.spawn(file, args, { ...options, encoding: null });
  const { _socket: socket, _writeStream: words } = term as unknown as Inside;
  let ended = false;
  let exited = false;

  // Every way its descriptor is closed goes through here: the program's end, and node-pty's own clean-up.
  const destroy = socket.destroy;
  socket.destroy = (err) => {
    ended = true;
    words.dispose();
    words._writeQueue.length = 0;
    return destroy.call(socket, err);
  };
  term.onExit(() => (ended = exited = true));

  return {
    onData: (hear) => void term.onData((data) => hear(data as unknown as Buffer)),
    onExit: (hear) => void term.onExit(hear),
    get ended() {
      return ended;
    },
    write: (said) => void (ended || term.write(said)),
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
