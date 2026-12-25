-- CreateTable
CREATE TABLE "TrustedSpace" (
    "space" TEXT NOT NULL PRIMARY KEY,
    "folder" TEXT NOT NULL,
    "stamp" TEXT NOT NULL,
    "at" INTEGER NOT NULL DEFAULT 0
);
