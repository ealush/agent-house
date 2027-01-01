-- A revoked name asked for again is a fresh agent with a fresh id, so its old
-- threads and inbox stay the old agent's. The name is unique only while held.
DROP INDEX "ExternalAgent_nameKey_key";
CREATE INDEX "ExternalAgent_nameKey_idx" ON "ExternalAgent"("nameKey");
CREATE UNIQUE INDEX "ExternalAgent_held_nameKey" ON "ExternalAgent"("nameKey") WHERE "state" != 'revoked';

-- Which source asked (hashed, never shown), for the per-source pending cap, and
-- whether this name was revoked here before, for the approval card to say.
ALTER TABLE "ExternalRequest" ADD COLUMN "sourceKey" TEXT;
ALTER TABLE "ExternalRequest" ADD COLUMN "wasRevoked" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "ExternalRequest_state_sourceKey_idx" ON "ExternalRequest"("state", "sourceKey");
