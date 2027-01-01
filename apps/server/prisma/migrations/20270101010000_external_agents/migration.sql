-- CreateTable
CREATE TABLE "ExternalAgent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "avatarType" TEXT,
    "icon" TEXT,
    "about" TEXT,
    "state" TEXT NOT NULL,
    "approvedByDevice" TEXT NOT NULL,
    "approvedAt" INTEGER NOT NULL,
    "lastSeenAt" INTEGER,
    "createdAt" INTEGER NOT NULL,
    "revokedAt" INTEGER
);

-- CreateTable
CREATE TABLE "ExternalRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "avatarType" TEXT,
    "icon" TEXT,
    "about" TEXT,
    "publicKey" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "askedSpaceIdsJson" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "expiresAt" INTEGER NOT NULL,
    "createdAt" INTEGER NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" INTEGER
);

-- CreateTable
CREATE TABLE "ExternalKey" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentId" TEXT NOT NULL,
    "alg" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "createdAt" INTEGER NOT NULL,
    "revokedAt" INTEGER
);

-- CreateTable
CREATE TABLE "ExternalGrant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "grantedBy" TEXT NOT NULL,
    "grantedAt" INTEGER NOT NULL,
    "revokedAt" INTEGER,
    "revision" INTEGER NOT NULL DEFAULT 1
);

-- CreateTable
CREATE TABLE "ExternalAudit" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "at" INTEGER NOT NULL,
    "actorKind" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "agentId" TEXT,
    "threadId" TEXT,
    "spaceId" TEXT,
    "decision" TEXT NOT NULL,
    "reason" TEXT,
    "revision" INTEGER
);

-- CreateTable
CREATE TABLE "ExternalCode" (
    "hash" TEXT NOT NULL PRIMARY KEY,
    "expiresAt" INTEGER NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "ExternalAgent_nameKey_key" ON "ExternalAgent"("nameKey");

-- CreateIndex
CREATE INDEX "ExternalRequest_state_expiresAt_idx" ON "ExternalRequest"("state", "expiresAt");

-- CreateIndex
CREATE INDEX "ExternalRequest_publicKey_idx" ON "ExternalRequest"("publicKey");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalKey_publicKey_key" ON "ExternalKey"("publicKey");

-- CreateIndex
CREATE INDEX "ExternalKey_agentId_idx" ON "ExternalKey"("agentId");

-- CreateIndex
CREATE INDEX "ExternalGrant_spaceId_revokedAt_idx" ON "ExternalGrant"("spaceId", "revokedAt");

-- CreateIndex
CREATE INDEX "ExternalAudit_agentId_at_idx" ON "ExternalAudit"("agentId", "at");

CREATE INDEX "ExternalGrant_agentId_spaceId_idx" ON "ExternalGrant"("agentId", "spaceId");
-- Each regrant creates a different row. A queued delivery can never inherit it.
CREATE UNIQUE INDEX "ExternalGrant_active" ON "ExternalGrant"("agentId", "spaceId") WHERE "revokedAt" IS NULL;
