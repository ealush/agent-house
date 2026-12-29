// Loose preferences share one table across contexts. This projection only reads persisted values.
import type { PrismaClient } from '../generated/prisma/client.ts';
import { uploadScan, type UploadCollect } from './uploadScan.ts';
import { uploadJson } from './uploadReferences.ts';
export class SharedSettings {
  private db: PrismaClient;
  constructor(db: PrismaClient) { this.db = db; }
  async uploadContent(keep?: UploadCollect): Promise<unknown[]> {
    const values = (rows: Array<{ value: string }>) => rows.map((row) => /^\s*[\[{]/.test(row.value) ? uploadJson(row.value, 'saved preferences') : row.value);
    const rows = await uploadScan('', (after) => this.db.setting.findMany({ where: { key: { gt: after } }, orderBy: { key: 'asc' }, take: 100 }), (row) => row.key, keep ? (page) => keep(values(page)) : undefined);
    return values(rows);
  }
}
