-- Who last changed a job's words, who made a review's decision and who sent its fixes, and whose a task was only said to be: '' is as before (the job's maker; the owner).
ALTER TABLE "Job" ADD COLUMN "wordsBy" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ReviewDispatch" ADD COLUMN "by" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ReviewDecision" ADD COLUMN "by" TEXT NOT NULL DEFAULT '';
ALTER TABLE "FleetTask" ADD COLUMN "claimedOwner" TEXT;
