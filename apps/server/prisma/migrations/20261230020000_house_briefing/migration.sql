CREATE TABLE "BriefingMirror" (
    "hostId" TEXT NOT NULL,
    "uid" TEXT NOT NULL,
    "turn" INTEGER NOT NULL,
    "snapshotId" INTEGER NOT NULL,
    "createdAt" INTEGER NOT NULL,
    "promptExcerpt" TEXT NOT NULL,
    "project" TEXT NOT NULL,
    "filesChanged" INTEGER,
    "insertions" INTEGER,
    "deletions" INTEGER,

    PRIMARY KEY ("hostId", "uid", "turn")
);

CREATE INDEX "BriefingMirror_hostId_createdAt_idx" ON "BriefingMirror"("hostId", "createdAt");

CREATE TABLE "BriefingSync" (
    "hostId" TEXT NOT NULL PRIMARY KEY,
    "cursor" INTEGER NOT NULL DEFAULT 0,
    "lastSyncedAt" INTEGER,
    "completeAsOf" INTEGER,
    "complete" BOOLEAN NOT NULL DEFAULT false,
    "clockOffset" INTEGER
);
