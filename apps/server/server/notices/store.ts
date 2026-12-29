import { uploadScan, type UploadCollect } from '../uploadScan.ts';
// What an agent wants you to know (`notify_user`, `ah notify`): on disk and in the Inbox until
// you dismiss it. One worth your attention is told to your devices too, unless the session's
// alerts are muted: then once its supervisor has had its time with it (server/heldAlerts.ts).
import { randomUUID } from 'node:crypto';
import type { Notice as Row, PrismaClient } from '../../generated/prisma/client.ts';
import { SENDER_UNKNOWN } from '../envelope.ts';
import { DomainError } from '../errors.ts';
import type { Alert, HeldAlert } from '../heldAlerts.ts';
import { asSession, clipped } from '../names.ts';

export type NoticeLevel = 'info' | 'attention';
export const NOTICE_LEVELS: readonly NoticeLevel[] = ['info', 'attention'];
export const NOTICE_MAX = 2000;
/** The most a session may tell you in an hour: past that it's a log, not a notice. */
export const HOURLY_MAX = 20;
/** The most of a session's you can have at once: it hears to wait rather than pile more on. */
export const OPEN_MAX = 50;
/** The newest in the state; `count` says how many there are. */
export const SHOWN = 50;
/** How long one you dismissed is kept. */
const KEPT_DAYS = 30;

export class NoticeError extends DomainError {
  declare readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(status, message, code);
  }
}

export type NoticeView = {
  id: string;
  level: NoticeLevel;
  text: string;
  /** Epoch seconds. */
  at: number;
  from?: { uid: string; title: string; agent: string | null };
  /** It came without a session: who told you isn't known. */
  unknown?: true;
};
/** The state's: newest first. */
export type NoticesState = { count: number; open: NoticeView[] };

export type NoticeDeps = {
  /** What a session is called now. */
  session: (uid: string) => { title: string; agent: string | null } | null;
  muted: (uid: string, since: number) => boolean;
  alert: (a: Alert) => void;
  /** The session's supervisor hears of it too. */
  told: (uid: string, n: NoticeView) => void;
  changed: () => void;
  now?: () => number;
};

export class NoticesStore {
  private db: PrismaClient;
  private deps: NoticeDeps;
  private shown: NoticesState = { count: 0, open: [] };
  /** One add at a time: the same words twice at once are one notice, and the hourly limit counts. */
  private adding: Promise<unknown> = Promise.resolve();

  constructor(db: PrismaClient, deps: NoticeDeps) {
    this.db = db;
    this.deps = deps;
  }

  private now = () => Math.floor(this.deps.now?.() ?? Date.now() / 1000);

  async uploadContent(keep?: UploadCollect): Promise<unknown[]> {
    return uploadScan('', (after) => this.db.notice.findMany({ where: { id: { gt: after }, dismissedAt: null }, orderBy: { id: 'asc' }, take: 100, select: { id: true, text: true } }), (row) => row.id, keep);
  }

  /** What's open, read once at startup and after each change. */
  async load(): Promise<void> {
    const [count, rows] = await Promise.all([
      this.db.notice.count({ where: { dismissedAt: null } }),
      this.db.notice.findMany({ where: { dismissedAt: null }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: SHOWN }),
    ]);
    this.shown = { count, open: rows.map((r) => this.view(r)) };
    this.deps.changed();
  }

  state(): NoticesState {
    return this.shown;
  }

  private view(r: Row): NoticeView {
    const now = r.fromUid ? this.deps.session(r.fromUid) : null;
    return {
      id: r.id,
      level: r.level === 'attention' ? 'attention' : 'info',
      text: r.text,
      at: r.createdAt,
      ...(r.fromUid ? { from: { uid: r.fromUid, title: now?.title || r.fromTitle, agent: now?.agent ?? r.fromAgent } } : { unknown: true as const }),
    };
  }

  private alertOf(n: NoticeView): Alert {
    return { title: n.from ? (n.from.title ? asSession(n.from.title, n.from.uid) : 'An agent') : SENDER_UNKNOWN, body: clipped(n.text, 180), tag: n.id, url: '/' };
  }

  add(o: { text: unknown; level?: unknown; fromUid: string | null }): Promise<{ notice: NoticeView; existed: boolean }> {
    const added = this.adding.then(() => this.put(o));
    this.adding = added.catch(() => {});
    return added;
  }

  private async put(o: { text: unknown; level?: unknown; fromUid: string | null }): Promise<{ notice: NoticeView; existed: boolean }> {
    const text = typeof o.text === 'string' ? o.text.trim() : '';
    if (!text) throw new NoticeError(400, 'invalid_notice', 'text is required');
    if (text.length > NOTICE_MAX) throw new NoticeError(400, 'too_long', `text is ${text.length} characters: at most ${NOTICE_MAX}`);
    const level = o.level ?? 'info';
    if (!(NOTICE_LEVELS as readonly unknown[]).includes(level)) throw new NoticeError(400, 'invalid_notice', `level must be one of: ${NOTICE_LEVELS.join(', ')}`);
    const { fromUid } = o;
    const at = this.now();
    // Said again while you still have it (a retry, a compacted agent): the one you have.
    const same = await this.db.notice.findFirst({ where: { fromUid, text, level: level as NoticeLevel, dismissedAt: null } });
    if (same) return { notice: this.view(same), existed: true };
    if (fromUid && (await this.db.notice.count({ where: { fromUid, createdAt: { gt: at - 3600 } } })) >= HOURLY_MAX) {
      throw new NoticeError(429, 'too_many_notices', `this session has told the user ${HOURLY_MAX} things in the last hour: gather the rest into one`);
    }
    if (fromUid && (await this.db.notice.count({ where: { fromUid, dismissedAt: null } })) >= OPEN_MAX) {
      throw new NoticeError(429, 'too_many_notices', `the user still has ${OPEN_MAX} notices from this session and hasn't dismissed them: tell them nothing more until they do`);
    }
    const session = fromUid ? this.deps.session(fromUid) : null;
    const held = level === 'attention' && !!fromUid && this.deps.muted(fromUid, at);
    const row = await this.db.notice.create({
      data: { id: `nt-${randomUUID().replace(/-/g, '').slice(0, 8)}`, level: level as NoticeLevel, text, fromUid, fromTitle: session?.title ?? '', fromAgent: session?.agent ?? null, held, createdAt: at },
    });
    const notice = this.view(row);
    await this.load();
    if (level === 'attention' && !held) this.deps.alert(this.alertOf(notice));
    if (fromUid) this.deps.told(fromUid, notice);
    return { notice, existed: false };
  }

  /** Forgets those you dismissed long enough ago: at startup and every hour, whether or not anything new is said. */
  async prune(): Promise<void> {
    await this.db.notice.deleteMany({ where: { dismissedAt: { lt: this.now() - KEPT_DAYS * 86_400 } } });
  }

  /** Off your Inbox, on every device. One already gone is no error: another device had it. */
  async dismiss(ids: unknown): Promise<{ dismissed: number }> {
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every((x) => typeof x === 'string')) throw new NoticeError(400, 'invalid_notice', 'ids must list the notices to dismiss (at most 500)');
    const { count } = await this.db.notice.updateMany({ where: { id: { in: ids as string[] }, dismissedAt: null }, data: { dismissedAt: this.now(), held: false } });
    if (count) await this.load();
    return { dismissed: count };
  }

  /** The ones your devices haven't been told of yet. */
  async heldAlerts(): Promise<HeldAlert[]> {
    const rows = await this.db.notice.findMany({ where: { held: true, dismissedAt: null }, orderBy: { createdAt: 'asc' } });
    return rows.map((r) => ({
      uid: r.fromUid!,
      since: r.createdAt,
      what: 'notice',
      alert: this.alertOf(this.view(r)),
      told: async () => !!(await this.db.notice.updateMany({ where: { id: r.id, held: true, dismissedAt: null }, data: { held: false } })).count,
    }));
  }

  /** A relaunched session is the same one to you. */
  async rekey(oldUid: string, newUid: string): Promise<void> {
    const { count } = await this.db.notice.updateMany({ where: { fromUid: oldUid }, data: { fromUid: newUid } });
    if (count) await this.load();
  }
}
