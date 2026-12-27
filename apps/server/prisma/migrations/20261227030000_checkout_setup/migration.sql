-- What a person answered about setting up a new session's copy of a project, on this machine: one shell line and
-- the ignored files copied into it (server/checkouts/setup.ts).
CREATE TABLE "CheckoutSetup" (
    "project" TEXT NOT NULL PRIMARY KEY,
    "command" TEXT,
    "filesJson" TEXT NOT NULL DEFAULT '[]',
    "secretsJson" TEXT NOT NULL DEFAULT '[]',
    "proposal" TEXT,
    "at" INTEGER NOT NULL DEFAULT 0,
    "by" TEXT
);
