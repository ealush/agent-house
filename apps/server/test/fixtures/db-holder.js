// Another program that has ah's database open: `node db-holder.js <db> read|write`. It says "held" once it has it, and lets
// go at a line on its stdin. `read` as a backup or a query does (others may read, none can commit), `write` so that
// nobody else gets at it at all. `node db-holder.js <db> rows <sql>`: what a fresh connection finds on disk, as JSON.
// A process of its own: two copies of SQLite in one process undo each other's locks.
import { DatabaseSync } from 'node:sqlite';

const [path, how, sql] = process.argv.slice(2);
const db = new DatabaseSync(path, { timeout: 5000 });
if (how === 'rows') {
  console.log(JSON.stringify(db.prepare(sql).all()));
  db.close();
} else {
  db.exec(how === 'write' ? 'BEGIN EXCLUSIVE' : 'BEGIN');
  if (how === 'read') db.prepare('SELECT count(*) FROM sqlite_master').get();
  console.log('held');
  process.stdin.once('data', () => {
    db.exec('COMMIT');
    db.close();
    console.log('free');
    process.exit(0);
  });
  process.stdin.once('end', () => process.exit(0));
}
