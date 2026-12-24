// A yes to an agent's folder-trust question, typed in its terminal rather than given through ah.

/** One look at a window, for its agent's trust question. */
export type TrustLook = {
  windowId: string;
  uid: string;
  /** The agent's process; null when none runs there. */
  pid: number | null;
  cwd: string;
  /** The question is on the screen. */
  asking: boolean;
  /** When its hook last spoke, in seconds; 0 for an agent whose hooks don't say every step. */
  hookAt: number;
};

/**
 * Told only when it's sure: the very process that asked speaks through its hooks afterwards, which
 * Claude Code runs only in a folder it trusts. A no ends that process. An agent without such hooks
 * may go on after a no (Codex goes back to its list), so for those nothing here is proof.
 */
export class TypedYes {
  private asked = new Map<string, { pid: number; cwd: string; at: number; answered?: true }>();
  /** Told the session, and the folder it asked about. */
  onYes: ((uid: string, cwd: string) => void) | null = null;

  see(w: TrustLook, at: number): void {
    const was = this.asked.get(w.windowId);
    if (was && w.pid !== was.pid) this.asked.delete(w.windowId);
    if (w.asking && w.pid !== null) {
      this.asked.set(w.windowId, { pid: w.pid, cwd: w.cwd, at, ...(was?.pid === w.pid && was.answered ? { answered: true } : {}) });
    } else if (was && w.pid === was.pid && !was.answered && w.hookAt > was.at) {
      this.asked.delete(w.windowId);
      this.onYes?.(w.uid, was.cwd);
    }
  }

  /** Answered through ah, which knows whose answer it was: what that process does next says nothing more. */
  answered(windowId: string): void {
    const was = this.asked.get(windowId);
    if (was) was.answered = true;
  }

  /** Forgets the windows that are gone. */
  keep(windows: ReadonlySet<string>): void {
    for (const id of this.asked.keys()) if (!windows.has(id)) this.asked.delete(id);
  }
}

export const typedYes = new TypedYes();
