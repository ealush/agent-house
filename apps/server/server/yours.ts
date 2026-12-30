// Which of a Chief's workers are also yours (docs/spec/03-attention.md, ATT-2): a person
// started it, wrote to it, or answered it. The first such moment is kept in the session's
// own record (`ah.yours`, epoch seconds), so it survives a restart, a cleared conversation,
// a resume, a relaunch under a new uid, and a move. Looking at it does not make it yours,
// and neither does a Chief, another session, a job, a program with this host's token, or a
// sender without a session, whatever name it claims: only `byPerson` (http.ts) says a person
// did it. A session from before the record counts from `reply.userAt` (when the person last
// wrote in its conversation) until that is written down as its record.
export const YOURS_KEY = 'ah.yours';

const seconds = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;

/** The record's own word, when ah wrote it. */
export const yoursFromMeta = (meta: Record<string, unknown> | undefined): number | undefined => seconds(meta?.[YOURS_KEY]);

/** When a session became yours: its record, else when the person last wrote in it (`reply.userAt`, ms). */
export function effectiveYours(recorded: unknown, w: { reply?: { userAt?: number } | null }): number | undefined {
  const at = seconds(recorded);
  if (at !== undefined) return at;
  const userAt = w.reply?.userAt;
  return typeof userAt === 'number' && Number.isFinite(userAt) && userAt > 0 ? Math.floor(userAt / 1000) : undefined;
}

/** Launch meta with the record in it, when a person starts the session and it has none yet. */
export function withYoursMeta<T extends Record<string, unknown>>(person: boolean, meta: T, at = Math.floor(Date.now() / 1000)): T {
  if (!person || yoursFromMeta(meta) !== undefined) return meta;
  return { ...meta, [YOURS_KEY]: seconds(at) ?? Math.floor(Date.now() / 1000) };
}

type YoursRegistry = {
  get: (uid: string) => { meta: Record<string, unknown> } | undefined;
  setMeta: (uid: string, key: string, value: unknown) => void;
};

/** Writes the record once, at the first moment a person made the session theirs. */
export function markYours(registry: YoursRegistry, uid: string, at = Math.floor(Date.now() / 1000)): number | undefined {
  const rec = registry.get(uid);
  if (!rec) return undefined;
  const was = yoursFromMeta(rec.meta);
  if (was !== undefined) return was;
  const when = seconds(at) ?? Math.floor(Date.now() / 1000);
  registry.setMeta(uid, YOURS_KEY, when);
  return when;
}

type PersonWindow = {
  yours?: number;
  chief?: string;
  reply?: { userAt?: number } | null;
  supervision?: { managedBy?: string | null; [key: string]: unknown } | null;
};

/**
 * The copy a signed-in person's devices get: a session that is theirs stands in the
 * normal list once, so `supervision.managedBy` is left out of it there and only there.
 * `chief` still names its Chief for the page. Everything else (the Chief's own tools,
 * `ah list`, MCP, alerts, jobs, what a linked machine tells the hub) keeps the real
 * field, because this copy is made at the edge and the shared state is never touched.
 */
export function personState<S extends { windows: PersonWindow[] }>(state: S): S {
  let windows: PersonWindow[] | null = null;
  state.windows.forEach((w, i) => {
    const yours = effectiveYours(w.yours, w);
    if (yours === undefined) return;
    const managedBy = w.supervision?.managedBy;
    if (!managedBy && w.yours === yours) return;
    windows ??= [...state.windows];
    const copy: PersonWindow = { ...w, yours };
    if (managedBy) {
      copy.chief = managedBy;
      const supervision = { ...w.supervision };
      delete supervision.managedBy;
      if (Object.keys(supervision).length) copy.supervision = supervision;
      else delete copy.supervision;
    }
    windows[i] = copy;
  });
  return windows ? { ...state, windows } : state;
}
