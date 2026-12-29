// How a domain says no. Every bounded context (sessions, notes, jobs, review, …) refuses
// with its own error class, and every one of them extends DomainError: a status the
// caller is told, a message for people, and a stable `code` for clients to branch on.
// Domains never import the HTTP layer to say so; the edge turns any DomainError into a
// response with errorReply() below, and anything else into a 500 that's only logged.

export class DomainError extends Error {
  readonly status: number;
  /** A stable machine-readable reason, sent beside the message (clients branch on it, not on wording). */
  readonly code?: string;
  /** What the refusal is about, for a client to show: sent beside the message, never in place of it. */
  readonly more?: Record<string, unknown>;
  constructor(status: number, message: string, code?: string, more?: Record<string, unknown>) {
    super(message);
    this.status = status;
    if (code) this.code = code;
    if (more) this.more = more;
  }
}

export type ErrorReply = {
  status: number;
  body: { error: string; code?: string; [more: string]: unknown };
  /** The client may still be sending a body ah refused (too large, no room): close, don't drain it. */
  close: boolean;
  /** Unexpected: worth a line in the log. Never sent beyond "internal error". */
  internal: boolean;
};

/** Another program has ah's database for longer than ah waits for it (sqliteAdapter.ts): Prisma's word for it, or the adapter's own from a COMMIT. */
const databaseHeld = (err: unknown) => {
  const e = err as { name?: string; code?: string; cause?: { kind?: string } } | null;
  return (e?.name === 'PrismaClientKnownRequestError' && e.code === 'P1008') || (e?.name === 'DriverAdapterError' && e.cause?.kind === 'SocketTimeout');
};

/** The disk ah's database or a file is on has no more room: SQLite's word for it, through Prisma or as the adapter has it from a COMMIT, or the system's. */
const diskFull = (err: unknown) => {
  type Sqlite = { cause?: { originalCode?: string } };
  const e = err as (Sqlite & { code?: string; syscall?: string; meta?: { driverAdapterError?: Sqlite } }) | null;
  if ((e?.meta?.driverAdapterError ?? e)?.cause?.originalCode === 'SQLITE_FULL') return true;
  // Of a watch, ENOSPC means too many watched files.
  return (e?.code === 'ENOSPC' && e.syscall !== 'watch') || e?.code === 'EDQUOT';
};

/** What a failed request answers. Pure: the caller writes it. */
export function errorReply(err: unknown): ErrorReply {
  if (databaseHeld(err)) {
    return { status: 503, body: { error: 'It couldn’t be saved: another program is using ah’s database, a backup perhaps. Try again in a moment.' }, close: false, internal: true };
  }
  if (diskFull(err)) {
    return { status: 503, body: { error: 'It couldn’t be saved: the disk is full on the computer ah runs on. Make some room there and try again.' }, close: false, internal: true };
  }
  const status = err instanceof DomainError ? err.status : 500;
  const internal = status === 500;
  // A command's own complaint (git, tmux) says more than "Command failed: …".
  const stderr = (err as { stderr?: unknown } | null)?.stderr;
  const message = internal ? 'internal error' : (typeof stderr === 'string' && stderr.trim()) || (err as Error).message;
  const code = err instanceof DomainError && typeof err.code === 'string' ? err.code : undefined;
  return { status, body: { ...(err instanceof DomainError && !internal ? err.more : {}), error: message, ...(code ? { code } : {}) }, close: status === 413 || status === 507, internal };
}

/** What a refusal or failure says, for the audit log: never the message itself. */
export function failure(err: unknown): { status: number; code?: string; error: string } {
  const e = err as { status?: number; code?: string; message?: string };
  return { status: typeof e?.status === 'number' ? e.status : 500, ...(typeof e?.code === 'string' ? { code: e.code } : {}), error: String(e?.message ?? err).slice(0, 300) };
}
