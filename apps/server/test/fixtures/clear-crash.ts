// Killed by upload-clear.test.ts. Only the supplied scratch upload folder is used.
import { join } from 'node:path';
import { clearUploadDir } from '../../server/files.ts';
process.on('message', () => {}); // Keep the isolated child alive until its parent kills it.
let looked = 0;
await clearUploadDir(process.argv[2], async () => {
  if (process.argv[3] !== 'deleting') {
    process.send?.('scanning');
    await new Promise<void>(() => {});
  }
  return { content: [join(process.argv[2], 'pending.txt')] };
}, () => {
  if (++looked === 10) process.send?.('deleting');
  return [];
});
