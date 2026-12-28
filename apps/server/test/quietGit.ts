// A git first on the PATH that can be told to give no answer: what it's asked is ended by a signal, as by a time limit.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();

/** Puts it in `dir`, for every ah started from here on. */
export function quietGit(dir: string) {
  const quiet = join(dir, 'quiet');
  mkdirSync(join(dir, 'bin'), { recursive: true });
  writeFileSync(join(dir, 'bin', 'git'), `#!/bin/sh\nif [ -e '${quiet}' ]; then case " $* " in *"$(cat '${quiet}')"*) kill -TERM $$;; esac; fi\nexec '${real}' "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${join(dir, 'bin')}:${process.env.PATH}`;
  return {
    /** To every command, or to those with these words in them. */
    falls: (words = ' ') => writeFileSync(quiet, words),
    answers: () => rmSync(quiet, { force: true }),
    /** A repository with one commit. */
    repo(at: string) {
      mkdirSync(at, { recursive: true });
      const git = (...a: string[]) => execFileSync(real, ['-C', at, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a]);
      git('init', '-q', '-b', 'main');
      writeFileSync(join(at, 'a'), 'a');
      git('add', '.');
      git('commit', '-qm', 'one');
      return at;
    },
  };
}
