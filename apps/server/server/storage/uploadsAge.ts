// Plain age-based upload cleanup: Clear's clearUploadDir with an age filter, once a day while on.
import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import type { PrismaClient } from '../../generated/prisma/client.ts';
import { clearUploadDir, type Cleared } from '../files.ts';
import type { UploadProtection } from '../uploadReferences.ts';
import { isUploadExpired, parseUploadAge, removedAfterText, UPLOAD_AGE_KEY, type UploadAgeDays, type UploadAgePreview, type UploadAgeSetting } from './model.ts';

export type UploadAgeDeps = {
  db: PrismaClient;
  uploadDir: string;
  pendingUploads: (keep: (content: unknown[]) => void) => Promise<UploadProtection>;
  currentUploadContent: () => unknown[];
  watchUploadWrites: (add: (content: unknown[]) => void) => () => void;
  auditPrune: (detail: { removed: number; bytes: number; days: number }) => void;
  onChanged?: () => void;
  now?: () => number;
  startDelayMs?: number;
  checkIntervalMs?: number;
};

export class UploadAgeService {
  private readonly d: UploadAgeDeps;
  private cached: UploadAgeSetting = { days: null, lastRunAt: 0, lastRemoved: 0, lastBytes: 0 };
  private loaded = false;
  private loading: Promise<UploadAgeSetting> | null = null;
  private gen = 0;
  private writing: Promise<void> = Promise.resolve();
  private running: Promise<{ removed: number; bytes: number; held: Cleared['held'] }> | null = null;
  private initial: ReturnType<typeof setTimeout> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  constructor(deps: UploadAgeDeps) { this.d = deps; }
  private now = () => this.d.now?.() ?? Date.now();
  daysSync = (): UploadAgeDays => this.cached.days;

  missingMessage(inputPath: string): string | null {
    if (!this.cached.days) return null;
    const abs = resolve(inputPath);
    let realDir: string, realParent: string;
    try { realDir = realpathSync(this.d.uploadDir); realParent = realpathSync(dirname(abs)); } catch { return null; }
    if (realParent !== realDir && !realParent.startsWith(realDir + sep)) return null;
    try { lstatSync(abs); return null; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return null; }
    return removedAfterText(this.cached.days, basename(abs), this.now());
  }

  async load(): Promise<UploadAgeSetting> {
    if (this.loaded) return { ...this.cached };
    if (!this.loading) {
      this.loading = this.d.db.setting.findUnique({ where: { key: UPLOAD_AGE_KEY } }).then(
        (row) => { this.cached = parseUploadAge(row?.value); this.loaded = true; return { ...this.cached }; },
        () => { this.loading = null; return { ...this.cached }; },
      );
    }
    return { ...(await this.loading) };
  }

  async preview(days: Exclude<UploadAgeDays, null>): Promise<UploadAgePreview> {
    let files = 0, bytes = 0;
    const res = await clearUploadDir(this.d.uploadDir, this.d.pendingUploads, this.d.currentUploadContent, this.d.watchUploadWrites, {
      dryRun: true,
      filter: (info) => !info.isSymbolicLink() && isUploadExpired(info, days, this.now()),
      onFile: (info) => { files++; bytes += info.size; },
    });
    return { days, files, bytes, held: res.held };
  }

  async set(days: UploadAgeDays): Promise<{ setting: UploadAgeSetting; removed: number; bytes: number; held: Cleared['held'] }> {
    const cur = await this.load();
    const tighter = days !== null && (cur.days === null || days < cur.days);
    const gen = ++this.gen;
    if (!tighter) {
      this.cached = { ...this.cached, days };
      this.loaded = true;
      await this.persist();
      return { setting: { ...this.cached }, removed: 0, bytes: 0, held: null };
    }
    await this.persist({ ...this.cached, days });
    if (this.gen !== gen) return { setting: { ...this.cached }, removed: 0, bytes: 0, held: null };
    this.cached = { ...this.cached, days };
    this.loaded = true;
    while (this.running) await this.running.catch(() => {});
    if (this.cached.days !== days) return { setting: { ...this.cached }, removed: 0, bytes: 0, held: null };
    const run = await this.runOnce();
    return { setting: { ...this.cached }, ...run };
  }

  async runOnce(): Promise<{ removed: number; bytes: number; held: Cleared['held'] }> {
    if (this.running) return this.running;
    const task = (async () => {
      const { days: startedDays } = await this.load();
      if (!startedDays) return { removed: 0, bytes: 0, held: null };
      let removed = 0, bytes = 0;
      const res = await clearUploadDir(this.d.uploadDir, this.d.pendingUploads, this.d.currentUploadContent, this.d.watchUploadWrites, {
        filter: (info) => this.cached.days === startedDays && !info.isSymbolicLink() && isUploadExpired(info, startedDays, this.now()),
        onFile: (info) => { removed++; bytes += info.size; },
      });
      const completed = !res.held && this.cached.days === startedDays;
      if (completed || removed > 0) {
        this.cached = { ...this.cached, lastRunAt: completed ? this.now() : this.cached.lastRunAt, lastRemoved: removed, lastBytes: bytes };
        await this.persist();
      }
      if (removed > 0) { this.d.auditPrune({ removed, bytes, days: startedDays }); this.d.onChanged?.(); }
      return { removed, bytes, held: res.held };
    })();
    this.running = task;
    try { return await task; } finally { if (this.running === task) this.running = null; }
  }

  start(): void {
    if (this.timer || this.initial) return;
    const check = () => void this.load().then((s) => (s.days && this.now() - s.lastRunAt >= 86_400_000 ? this.runOnce() : undefined))
      .catch((e) => console.error('old uploads cleanup failed:', (e as Error).message));
    (this.initial = setTimeout(() => { this.initial = null; check(); }, this.d.startDelayMs ?? 300_000)).unref?.();
    (this.timer = setInterval(check, this.d.checkIntervalMs ?? 3_600_000)).unref?.();
  }

  stop(): void { if (this.initial) clearTimeout(this.initial); if (this.timer) clearInterval(this.timer); this.initial = this.timer = null; }

  private persist(snapshot?: UploadAgeSetting): Promise<void> {
    const run = this.writing.then(async () => {
      const value = JSON.stringify(snapshot ?? this.cached);
      await this.d.db.setting.upsert({ where: { key: UPLOAD_AGE_KEY }, create: { key: UPLOAD_AGE_KEY, value }, update: { value } });
    });
    this.writing = run.catch(() => {});
    return run;
  }
}
