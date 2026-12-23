// The PATH a session has. tmux starts each one's shell as a login shell, which then reads the
// user's own profile: an agent installed there (nvm, volta, a line in .zshrc) runs in a session
// and is nowhere on tmux's PATH, nor on this server's.
import { spawn } from 'node:child_process';

const MARK = '__AH_PATH__';

/**
 * Asks `shell` as tmux starts it, or null when it doesn't say in time (a profile that waits for
 * something). It has no terminal, and TMUX is set as in a session: a profile that starts tmux
 * itself when it isn't in one doesn't.
 */
export function shellPath(shell: string, env: NodeJS.ProcessEnv = process.env, timeoutMs = 5000): Promise<string | null> {
  return new Promise((resolve) => {
    let out = '';
    // A process group of its own, so what a stuck profile started ends with it.
    const p = spawn(shell, ['-l', '-i', '-c', `printf '\\n${MARK}%s\\n' "$PATH"`], { env: { ...env, TMUX: 'ah-path,0,0' }, stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    const done = (path: string | null) => {
      clearTimeout(timer);
      p.stdout.destroy();
      resolve(path);
    };
    const timer = setTimeout(() => {
      try {
        process.kill(-p.pid!, 'SIGKILL');
      } catch {}
      done(null);
    }, timeoutMs);
    p.stdout.on('data', (d) => {
      out += d;
      const said = out.match(new RegExp(`${MARK}(.*)\\n`))?.[1];
      if (said !== undefined) done(said || null);
    });
    p.on('error', () => done(null));
    p.on('close', () => done(null));
  });
}

/** Paths one after another, each folder once, the first ones first. */
export const joinPaths = (...paths: (string | null | undefined)[]) => [...new Set(paths.flatMap((p) => (p ?? '').split(':')).filter(Boolean))].join(':');
