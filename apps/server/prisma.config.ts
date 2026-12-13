// The Prisma CLI's settings (Prisma 7 reads the database's URL here, not from the schema).
// ah runs the CLI itself (server/db.ts) with DATABASE_URL set to the host's database, and
// AH_PRISMA_SCHEMA only when it deploys another schema (tests): its migrations are beside it.
// `prisma generate` at install needs no database, so an unset URL is empty, not an error.
import { dirname, join } from 'node:path';
import { defineConfig } from 'prisma/config';

const schema = process.env.AH_PRISMA_SCHEMA || 'prisma/schema.prisma';

export default defineConfig({
  schema,
  migrations: { path: join(dirname(schema), 'migrations') },
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
