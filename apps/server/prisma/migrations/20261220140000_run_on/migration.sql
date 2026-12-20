-- AlterTable
ALTER TABLE "Host" ADD COLUMN "inventoryJson" TEXT;

-- CreateTable
CREATE TABLE "Launch" (
    "requestId" TEXT NOT NULL PRIMARY KEY,
    "uid" TEXT NOT NULL,
    "hostId" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "status" INTEGER,
    "resultJson" TEXT,
    "createdAt" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" INTEGER NOT NULL DEFAULT 0
);

-- CreateTable
CREATE TABLE "RemoteWindow" (
    "n" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "key" TEXT NOT NULL,
    "hostId" TEXT NOT NULL,
    "uid" TEXT NOT NULL
);

-- CreateIndex
CREATE INDEX "Launch_hostId_state_idx" ON "Launch"("hostId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "RemoteWindow_key_key" ON "RemoteWindow"("key");
