// Who is reading a session's conversation as it grows. A stream follows the machine it was opened on,
// so when the session moves it ends: the client opens it again, as it does after any dropped
// connection, and is answered by the machine the session is on now.
type Conn = { close: () => void };

export class Readers {
  private of = new Map<string, Set<Conn>>();

  /** Until the returned function is called, `conn` is closed when the session moves. */
  add(uid: string, conn: Conn): () => void {
    const set = this.of.get(uid) ?? new Set();
    set.add(conn);
    this.of.set(uid, set);
    return () => {
      set.delete(conn);
      if (!set.size && this.of.get(uid) === set) this.of.delete(uid);
    };
  }

  moved(uid: string) {
    for (const conn of [...(this.of.get(uid) ?? [])]) conn.close();
  }
}
