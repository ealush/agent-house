-- Cache writes kept for an hour cost more than those kept for five minutes (server/usage/prices.ts).
ALTER TABLE "UsageDaily" ADD COLUMN "cacheWrite1hTokens" REAL NOT NULL DEFAULT 0;
-- What was counted before the two were told apart: read once more, this far, for that alone (server/usage/service.ts).
ALTER TABLE "UsageCursor" ADD COLUMN "recountTo" REAL;
UPDATE "UsageCursor" SET "recountTo" = "offset" WHERE "offset" > 0;
