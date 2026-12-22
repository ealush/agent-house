-- CreateTable
CREATE TABLE "Notice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "level" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "fromUid" TEXT,
    "fromTitle" TEXT NOT NULL DEFAULT '',
    "fromAgent" TEXT,
    "held" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" INTEGER NOT NULL DEFAULT 0,
    "dismissedAt" INTEGER
);

-- CreateIndex
CREATE INDEX "Notice_dismissedAt_createdAt_idx" ON "Notice"("dismissedAt", "createdAt");

-- CreateIndex
CREATE INDEX "Notice_fromUid_createdAt_idx" ON "Notice"("fromUid", "createdAt");
