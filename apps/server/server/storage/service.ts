import { projectUsage, type Checkout, type FileCount, type Session, type StorageView } from './model.ts';
import type { StorageUsage } from '../searchReader.ts';

type Deps = { host: () => string; files: () => Promise<FileCount>; index: () => Promise<StorageUsage>; sessions: () => Session[]; checkouts: () => Promise<Checkout[]>; now?: () => number };
const EVERY_MS = 5 * 60_000;

/** One background count shared by every device. The first GET does not wait for a filesystem walk or an index scan. */
export class StorageService {
  private deps: Deps;
  private counting: Promise<void> | null = null;
  private triedAt = -Infinity;
  private snapshot: StorageView;
  constructor(deps: Deps) {
    this.deps = deps;
    this.snapshot = { host: deps.host(), state: 'counting', countedAt: 0, totalBytes: 0, availableBytes: 0, agentBytes: 0, partial: false, unreadableCount: 0, unreadableParts: [], agentPartial: false, parts: [], projects: [], files: [], freeDatabaseBytes: 0 };
  }
  view(): StorageView {
    if (!this.counting && this.now() - this.triedAt >= EVERY_MS) {
      this.triedAt = this.now();
      this.counting = this.count().finally(() => { this.counting = null; });
    }
    return this.snapshot;
  }
  /** Next view() recounts promptly (called after automatic upload cleanup removes files). */
  invalidate(): void {
    this.triedAt = -Infinity;
  }
  private now() { return this.deps.now?.() ?? Date.now(); }
  private async count(): Promise<void> {
    try {
      const results = await Promise.allSettled([this.deps.files(), this.deps.index(), this.deps.checkouts()]);
      if (results[0].status === 'rejected') throw results[0].reason;
      const { owned, databaseBytes, databaseId, ...files } = results[0].value;
      const index = results[1].status === 'fulfilled' ? results[1].value : { searchBytes: 0, freeBytes: 0, sources: [] };
      const checkouts = results[2].status === 'fulfilled' ? results[2].value : [];
      files.partial ||= results.some((r) => r.status === 'rejected') || !!index.partial;
      const other = files.parts.find((p) => p.kind === 'other')!;
      const search = files.parts.find((p) => p.kind === 'search')!;
      // File allocation and SQLite pages are different measurements: never attribute more than the file occupies.
      search.bytes = Math.min(databaseBytes, index.searchBytes);
      other.bytes -= search.bytes;
      const database = files.files.find((f) => f.id === databaseId);
      if (database) { database.bytes -= search.bytes; database.name = 'Database details'; }
      this.snapshot = { ...files, host: this.deps.host(), state: files.partial ? 'partial' : 'ready', countedAt: this.now(), freeDatabaseBytes: index.freeBytes, projects: projectUsage({ ...index, searchBytes: search.bytes }, this.deps.sessions(), checkouts, owned) };
    } catch {
      this.snapshot = { ...this.snapshot, state: 'partial', partial: true };
    }
  }
}
