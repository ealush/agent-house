import { createHash } from 'node:crypto';
import { basename, sep } from 'node:path';
import type { StorageUsage } from '../searchReader.ts';

export type StorageKind = 'search' | 'archive' | 'copies' | 'attachments' | 'other';
export type Part = { kind: StorageKind; bytes: number };
export type Session = { uid: string; ref: string; title: string; cwd: string; at: number };
export type Checkout = { path: string; repoRoot: string };
export type OwnedBytes = { cwd: string; ref: string; title: string; kind: StorageKind; bytes: number };
export type StoredFile = { id: string; name: string; kind: StorageKind; bytes: number; changedAt: number; assigned: boolean };
export type FileCount = { parts: Part[]; totalBytes: number; databaseBytes: number; databaseId: string; availableBytes: number; agentBytes: number; partial: boolean; unreadableCount: number; unreadableParts: StorageKind[]; agentPartial: boolean; owned: OwnedBytes[]; files: StoredFile[] };
export type StoredSession = { id: string; title: string; bytes: number; lastUsedAt: number; estimated: true };
export type Project = { id: string; name: string; bytes: number; lastUsedAt: number; worktrees: number; estimated: true; parts: Part[]; sessions: StoredSession[] };
export type StorageView = Omit<FileCount, 'owned' | 'databaseBytes' | 'databaseId'> & { host: string; state: 'counting' | 'ready' | 'partial'; countedAt: number; freeDatabaseBytes: number; projects: Project[] };
export type ProjectSummary = Omit<Project, 'sessions'> & { sessionCount: number };
export type UploadAgeDays = 7 | 14 | 30 | 180 | null;
export type UploadAgeSetting = { days: UploadAgeDays; lastRunAt: number; lastRemoved: number; lastBytes: number };
export type UploadAgePreview = { days: Exclude<UploadAgeDays, null>; files: number; bytes: number; held: { kind: string; title: string } | null };
export const UPLOAD_AGE_KEY = 'storage.uploads.age';
const AGE_LABELS: Record<Exclude<UploadAgeDays, null>, string> = { 7: 'a week', 14: 'two weeks', 30: 'a month', 180: 'six months' };
const UPLOAD_DATE = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-/;
const pos = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

export function parseUploadAge(raw: string | null | undefined): UploadAgeSetting {
  try {
    const v = raw ? (JSON.parse(raw) as Partial<UploadAgeSetting>) : {};
    const d = Number(v.days);
    return { days: v.days !== null && d in AGE_LABELS ? (d as Exclude<UploadAgeDays, null>) : null, lastRunAt: pos(v.lastRunAt), lastRemoved: pos(v.lastRemoved), lastBytes: pos(v.lastBytes) };
  } catch { return { days: null, lastRunAt: 0, lastRemoved: 0, lastBytes: 0 }; }
}

/** Pure age rule: a file goes when the newest of mtime and ctime is older than `days`. A clock before the file's time keeps it. */
export function isUploadExpired(stat: { mtimeMs: number; ctimeMs: number }, days: UploadAgeDays, nowMs: number): boolean {
  if (!days) return false;
  const newest = Math.max(stat.mtimeMs, stat.ctimeMs);
  return Number.isFinite(newest) && nowMs >= newest && nowMs - newest > days * 86_400_000;
}

export const uploadAgeLabel = (days: Exclude<UploadAgeDays, null>): string => AGE_LABELS[days];

export function removedAfterText(days: UploadAgeDays, fileName: string, nowMs: number): string | null {
  const m = days ? UPLOAD_DATE.exec(fileName) : null;
  if (!m) return null;
  const ts = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`);
  return Number.isFinite(ts) && nowMs >= ts && nowMs - ts > days! * 86_400_000 ? `Removed after ${AGE_LABELS[days!]}` : null;
}

export type StorageSummary = Omit<StorageView, 'projects' | 'files'> & { projectCount: number; projectBytes: number; assignedParts: Part[]; automaticCleanup: boolean };
export type StoragePage<T> = { items: T[]; total: number; countedAt: number; state: StorageView['state'] };

const within = (path: string, root: string) => path === root || path.startsWith(root + sep);
const idOf = (path: string) => createHash('sha256').update(path).digest('hex').slice(0, 24);

/** Shared index pages are attributed by text bytes. This is an estimate, never a claim of individually reclaimable pages. */
export function projectUsage(usage: StorageUsage, sessions: Session[], checkouts: Checkout[], owned: OwnedBytes[] = []): Project[] {
  const local = new Map(sessions.flatMap((s) => [[s.uid, s], [s.ref, s]] as Array<[string, Session]>));
  const identities = new Map(usage.sources.filter((s) => s.uid && s.ref && s.uid !== s.ref).map((s) => [s.uid, s.ref]));
  const roots = [...checkouts].sort((a, b) => b.path.length - a.path.length);
  const groups = new Map<string, { project: Project; worktrees: Set<string>; sessions: Map<string, StoredSession> }>();
  const logical = usage.sources.reduce((sum, s) => sum + s.bytes, 0);
  const share = logical ? usage.searchBytes / logical : 0;
  const add = (source: { uid: string; ref: string; cwd: string; title: string; bytes: number; at: number }, kind: StorageKind, bytes: number) => {
    const record = local.get(source.uid) ?? local.get(source.ref);
    const cwd = record?.cwd || source.cwd;
    if (!cwd) return;
    const checkout = roots.find((r) => within(cwd, r.path));
    const root = checkout?.repoRoot || cwd;
    const id = idOf(root);
    let group = groups.get(id);
    if (!group) groups.set(id, (group = { project: { id, name: basename(root) || 'Project', bytes: 0, lastUsedAt: 0, worktrees: 0, estimated: true, parts: [], sessions: [] }, worktrees: new Set(), sessions: new Map() }));
    if (checkout && checkout.path !== checkout.repoRoot) group.worktrees.add(checkout.path);
    const key = record?.uid || identities.get(source.uid) || source.ref || source.uid || idOf(cwd + source.title);
    let session = group.sessions.get(key);
    if (!session) group.sessions.set(key, (session = { id: key, title: record?.title || source.title || 'Untitled session', bytes: 0, lastUsedAt: 0, estimated: true }));
    session.bytes += bytes;
    session.lastUsedAt = Math.max(session.lastUsedAt, record?.at ?? 0, source.at);
    let part = group.project.parts.find((p) => p.kind === kind);
    if (!part) group.project.parts.push((part = { kind, bytes: 0 }));
    part.bytes += bytes;
  };
  for (const session of sessions) add({ ...session, bytes: 0 }, 'other', 0);
  for (const source of usage.sources) add(source, 'search', Math.floor(source.bytes * share));
  for (const file of owned) add({ ...file, uid: '', at: 0 }, file.kind, file.bytes);
  return [...groups.values()].map(({ project, worktrees, sessions }) => {
    project.sessions = [...sessions.values()].sort((a, b) => b.bytes - a.bytes);
    project.bytes = project.sessions.reduce((sum, s) => sum + s.bytes, 0);
    project.lastUsedAt = Math.max(0, ...project.sessions.map((s) => s.lastUsedAt));
    project.worktrees = worktrees.size;
    return project;
  }).sort((a, b) => b.bytes - a.bytes);
}
