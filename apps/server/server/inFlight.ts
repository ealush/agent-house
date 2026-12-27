/** What is being sent for each sign-in, so that ending one stops its alerts on their way out too. */
export class InFlight {
  private by = new Map<string, Set<AbortController>>();

  async run<T>(id: string, send: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const stop = new AbortController();
    const set = this.by.get(id) ?? new Set();
    this.by.set(id, set.add(stop));
    try {
      return await send(stop.signal);
    } finally {
      set.delete(stop);
      if (!set.size && this.by.get(id) === set) this.by.delete(id);
    }
  }

  stop(id: string) {
    for (const c of this.by.get(id) ?? []) c.abort();
  }
}
