// What a project's setup asks of the host (docs/spec/18-checkouts.md, CHK-7). With the pages that show it, not with the first load.
import { request, type HostApi, type SetupView } from './api.ts';

const enc = encodeURIComponent;

/**
 * `said`: the end of what it printed, null when that's not kept; `now`: the line agreed to at this moment, or why there's none.
 * `root`: the session's own checkout, where it runs, wherever its window is; null when that's gone. `project`: whose setup it is.
 */
export type SetupSaid = { command: string; said: string | null; cut: boolean; now: { command: string | null; /** What it runs with. */ env: SetupView['env']; why: string | null; root: string | null; project: string | null } };

export function setupCalls({ base, machine }: Pick<HostApi, 'base' | 'machine'>) {
  const project = `${base}/api/checkouts/setup`;
  const session = (uid: string) => `${base}/api/sessions/${enc(uid)}/setup`;
  return {
    /** What's run and copied in a new session's checkout of the project `cwd` is in (server/checkouts/setup.ts). */
    view: (cwd: string, signal?: AbortSignal) => request<SetupView>('GET', `${project}?cwd=${enc(cwd)}${machine && `&host=${enc(machine)}`}`, undefined, { signal }),
    /** Your answer. `proposal`, `env`: the ids of the ones you were shown; `at`: when the answer you were shown was given. */
    answer: (body: { cwd: string; command: string | null; files: string[]; secrets: string[]; proposal: string | null; env: string | null; at: number | null }) => request<SetupView>('PUT', `${project}${machine && `?host=${enc(machine)}`}`, body),
    /** What a session's own setup said when it failed, and what running it again would run. */
    said: (uid: string) => request<SetupSaid>('GET', session(uid)),
    /** Once more, in its terminal: the line you were shown and the id of its variables, refused when they're not the ones agreed to by then. */
    again: (uid: string, command: string, env: string | null) => request<{ ok: true }>('POST', session(uid), { command, env }),
  };
}
