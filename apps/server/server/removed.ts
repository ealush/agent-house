/** How long something deleted can be put back: past any Undo on a screen, a minute's hesitation included. */
const KEEP_MS = 10 * 60_000;
/** The most kept; the oldest goes first. */
const MOST = 200;

/**
 * What was just deleted, so an Undo can put it back as it was. Deleting is done at once and stands
 * by itself: a page closed, a connection lost or a restart of ah only ends the chance to undo it.
 * In memory for that reason.
 */
export class Removed<T> {
  private rows = new Map<string, { row: T; at: number }>();
  private clock: () => number;

  constructor(clock: () => number = Date.now) {
    this.clock = clock;
  }

  keep(id: string, row: T): void {
    this.age();
    this.rows.delete(id);
    this.rows.set(id, { row, at: this.clock() });
    while (this.rows.size > MOST) this.rows.delete(this.rows.keys().next().value!);
  }

  /** What was deleted as `id`, still kept for whoever restores it. */
  peek(id: string): T | null {
    this.age();
    return this.rows.get(id)?.row ?? null;
  }

  /** Still restorable: a reference owner must keep its inputs until Undo expires too. */
  values(): T[] {
    this.age();
    return [...this.rows.values()].map((kept) => kept.row);
  }

  /** Puts it back with `put`, once however many ask; one that fails can be asked for again. */
  async back<R>(id: string, put: (row: T) => Promise<R>): Promise<R | null> {
    this.age();
    const kept = this.rows.get(id);
    if (!kept) return null;
    this.rows.delete(id);
    try {
      return await put(kept.row);
    } catch (err) {
      this.rows.set(id, kept);
      throw err;
    }
  }

  /** Kept no more: it was put back, or can't be. */
  drop(id: string): void {
    this.rows.delete(id);
  }

  private age(): void {
    for (const [id, r] of this.rows) if (this.clock() - r.at > KEEP_MS) this.rows.delete(id);
  }
}
