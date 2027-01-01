-- CreateTable
CREATE TABLE "ExternalThread" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentId" TEXT NOT NULL,
    "targetUid" TEXT NOT NULL,
    "targetTitle" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "createdAt" INTEGER NOT NULL,
    "lastAt" INTEGER NOT NULL,
    "ownerSeenSeq" INTEGER NOT NULL DEFAULT 0,
    "closedAt" INTEGER
);

-- CreateTable
CREATE TABLE "ExternalMessage" (
    "seq" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "targetUid" TEXT NOT NULL,
    "grantId" TEXT,
    "direction" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "authorUid" TEXT,
    "body" TEXT NOT NULL,
    "intent" TEXT,
    "clientId" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "signature" TEXT,
    "keyId" TEXT,
    "signedAt" INTEGER,
    "signedText" TEXT,
    "state" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" INTEGER NOT NULL,
    "markJson" TEXT,
    "attemptedAt" INTEGER
);

-- CreateIndex
CREATE UNIQUE INDEX "ExternalThread_agentId_targetUid_key" ON "ExternalThread"("agentId", "targetUid");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalMessage_id_key" ON "ExternalMessage"("id");

-- CreateIndex
CREATE INDEX "ExternalMessage_agentId_direction_seq_idx" ON "ExternalMessage"("agentId", "direction", "seq");

-- CreateIndex
CREATE INDEX "ExternalMessage_threadId_seq_idx" ON "ExternalMessage"("threadId", "seq");

-- CreateIndex
CREATE INDEX "ExternalMessage_state_targetUid_seq_idx" ON "ExternalMessage"("state", "targetUid", "seq");

-- CreateIndex
CREATE INDEX "ExternalMessage_grantId_state_idx" ON "ExternalMessage"("grantId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalMessage_agentId_clientId_key" ON "ExternalMessage"("agentId", "clientId");
