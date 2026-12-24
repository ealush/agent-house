// A yes to an agent's folder-trust question, typed in its terminal rather than given through ah.
import type { WebSocket } from 'ws';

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

/** Keys this long before a look first finds the question may have answered it: a look comes every second or two. */
const UNSEEN = 10;

/**
 * Told only when it's sure: the very process that asked speaks through its hooks afterwards, which
 * Claude Code runs only in a folder it trusts. A no ends that process. An agent without such hooks
 * may go on after a no (Codex goes back to its list), so for those nothing here is proof.
 */
export class TypedYes {
  private asked = new Map<string, { pid: number; cwd: string; at: number; answered?: true }>();
  /** When something other than your hand last typed in a window. */
  private others = new Map<string, number>();
  /** Told the session, and the folder it asked about. */
  onYes: ((uid: string, cwd: string) => void) | null = null;

  see(w: TrustLook, at: number): void {
    const was = this.asked.get(w.windowId);
    if (was && w.pid !== was.pid) this.asked.delete(w.windowId);
    if (w.asking && w.pid !== null) {
      this.asked.set(w.windowId, { pid: w.pid, cwd: w.cwd, at, ...((was?.pid === w.pid ? was.answered : at - (this.others.get(w.windowId) ?? -Infinity) < UNSEEN) ? { answered: true } : {}) });
    } else if (was && w.pid === was.pid && !was.answered && w.hookAt > was.at) {
      this.asked.delete(w.windowId);
      this.onYes?.(w.uid, was.cwd);
    }
  }

  /**
   * Answered through ah, which knows whose answer it was, or typed at by another session: what that
   * process does next says nothing of you. Said whether or not a look has found the question yet.
   */
  answered(windowId: string, at = Date.now() / 1000): void {
    this.others.set(windowId, at);
    const was = this.asked.get(windowId);
    if (was) was.answered = true;
  }

  /** Forgets the windows that are gone. */
  keep(windows: ReadonlySet<string>): void {
    for (const seen of [this.asked, this.others]) for (const id of seen.keys()) if (!windows.has(id)) seen.delete(id);
  }
}

export const typedYes = new TypedYes();

/** A terminal another session types in: its keys are never a yes of yours. */
export function notYourKeys(ws: WebSocket, windowId: string): void {
  ws.on('message', (raw, binary) => {
    if (binary) return;
    try {
      if (JSON.parse(raw.toString()).t === 'i') typedYes.answered(windowId);
    } catch {}
  });
}
