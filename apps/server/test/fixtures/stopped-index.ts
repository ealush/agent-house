// One pass of the search index in a process that is killed at its nth write to the database, as a
// crash would: no rollback, no tidying. `node stopped-index.ts <db> <sources.json> <n>`; ends with
// status 0 when the pass had fewer writes than that.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { getDb } from '../../server/db.ts';
import { SearchIndexer } from '../../server/search.ts';

const [path, sources, nth] = process.argv.slice(2);
const Database = createRequire(createRequire(import.meta.url).resolve('@prisma/adapter-better-sqlite3'))('better-sqlite3');
const memory = new Database(':memory:');
const statement = Object.getPrototypeOf(memory.prepare('SELECT 1'));
memory.close();
let n = 0;
const run = statement.run;
statement.run = function (this: { source: string }, ...args: unknown[]) {
  if (/transcript_fts|SearchSource|^\s*(BEGIN|COMMIT)/.test(this.source) && !/^\s*CREATE/.test(this.source) && ++n >= Number(nth)) process.kill(process.pid, 'SIGKILL');
  return run.apply(this, args);
};
const list = JSON.parse(readFileSync(sources!, 'utf8'));
await new SearchIndexer(getDb(path!), async () => list).refresh();
process.exit(0);
