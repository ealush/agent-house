-- Who last changed a job's words ('': its maker's still), who made a review's decision and who sent its fixes.
-- A row from before ah kept who is marked so ('before', server/envelope.ts): it reads as the owner's, as it did.
-- One made from here on with nothing kept is from nobody ah can name.
ALTER TABLE "Job" ADD COLUMN "wordsBy" TEXT NOT NULL DEFAULT '';
UPDATE "Job" SET "createdBy" = 'before' WHERE "createdBy" = '';
ALTER TABLE "ReviewDispatch" ADD COLUMN "by" TEXT NOT NULL DEFAULT '';
UPDATE "ReviewDispatch" SET "by" = 'before';
ALTER TABLE "ReviewDecision" ADD COLUMN "by" TEXT NOT NULL DEFAULT '';
UPDATE "ReviewDecision" SET "by" = 'before';
-- Whose a task was only said to be.
ALTER TABLE "FleetTask" ADD COLUMN "claimedOwner" TEXT;
