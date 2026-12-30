// Metadata only. Never follow a symlink or open an agent's conversation, config or credentials.
import { createHash } from 'node:crypto';
import { lstat, readdir, statfs } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { FileCount, OwnedBytes, StoredFile, StorageKind } from './model.ts';

export type CopyOwner = { id: string; cwd: string; ref: string; title: string };

export async function storageFiles(stateDir: string, uploadDir: string, agentDirs: string[], owners: CopyOwner[] = []): Promise<FileCount> {
  const sums: Record<StorageKind, number> = { search: 0, archive: 0, copies: 0, attachments: 0, other: 0 };
  const seen = new Set<string>();
  let partial = false;
  let unreadableCount = 0;
  const unreadableParts = new Set<StorageKind>();
  let agentPartial = false;
  let databaseBytes = 0;
  const files: StoredFile[] = [];
  const owned = new Map<string, OwnedBytes>();
  const ownerDirs = new Map(owners.map((o) => [join(stateDir, 'portable', o.id), o]));
  const noteUnreadable = (kind?: StorageKind, isAgent = false) => {
    partial = true;
    unreadableCount++;
    if (kind) unreadableParts.add(kind);
    if (isAgent) agentPartial = true;
  };
  const walk = async (path: string, count: (bytes: number) => void, kind?: StorageKind, ancestor?: CopyOwner, isAgent = false): Promise<void> => {
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink()) return;
      const key = `${info.dev}:${info.ino}`;
      if (seen.has(key)) return;
      seen.add(key);
      const bytes = info.blocks * 512;
      const owner = ownerDirs.get(path) ?? ancestor;
      if (info.isDirectory()) {
        const entries = await readdir(path);
        count(bytes);
        if (owner && kind) {
          const groupKey = owner.id + ':' + kind;
          let group = owned.get(groupKey);
          if (!group) owned.set(groupKey, (group = { cwd: owner.cwd, ref: owner.ref, title: owner.title, kind, bytes: 0 }));
          group.bytes += bytes;
        }
        for (const name of entries) await walk(join(path, name), count, kind, owner, isAgent);
      } else {
        count(bytes);
        if (path === join(stateDir, 'ah.db')) databaseBytes = bytes;
        if (owner && kind) {
          const groupKey = owner.id + ':' + kind;
          let group = owned.get(groupKey);
          if (!group) owned.set(groupKey, (group = { cwd: owner.cwd, ref: owner.ref, title: owner.title, kind, bytes: 0 }));
          group.bytes += bytes;
        }
        if (kind) files.push({ id: createHash('sha256').update(path).digest('hex').slice(0, 24), name: basename(path), kind, bytes, changedAt: Math.floor(info.mtimeMs), assigned: !!owner });
      }
    } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') noteUnreadable(kind, isAgent); }
  };
  await walk(uploadDir, (n) => { sums.attachments += n; }, 'attachments');
  try {
    for (const name of await readdir(stateDir)) {
      const kind: StorageKind = name === 'archives' ? 'archive' : name === 'portable' || name === 'backups' ? 'copies' : 'other';
      await walk(join(stateDir, name), (n) => { sums[kind] += n; }, kind);
    }
  } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') noteUnreadable('other'); else partial = true; }
  try { for (const name of await readdir(dirname(uploadDir))) if (name !== basename(uploadDir)) await walk(join(dirname(uploadDir), name), (n) => { sums.other += n; }, 'other'); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') noteUnreadable('other'); }
  for (const root of [stateDir, dirname(uploadDir)]) {
    try { const info = await lstat(root); const key = `${info.dev}:${info.ino}`; if (!seen.has(key)) { seen.add(key); sums.other += info.blocks * 512; } } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') noteUnreadable('other'); }
  }
  const totalBytes = Object.values(sums).reduce((a, b) => a + b, 0);
  let agentBytes = 0;
  for (const dir of agentDirs) await walk(dir, (n) => { agentBytes += n; }, undefined, undefined, true);
  let availableBytes = 0;
  try { const disk = await statfs(stateDir); availableBytes = Number(disk.bavail) * Number(disk.bsize); } catch { partial = true; }
  return { databaseBytes, databaseId: createHash('sha256').update(join(stateDir, 'ah.db')).digest('hex').slice(0, 24), owned: [...owned.values()], files, parts: Object.entries(sums).map(([kind, bytes]) => ({ kind: kind as StorageKind, bytes })), totalBytes, availableBytes, agentBytes, partial, unreadableCount, unreadableParts: [...unreadableParts], agentPartial };
}
