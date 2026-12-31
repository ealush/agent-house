ALTER TABLE "Launch" ADD COLUMN "taskId" TEXT;

CREATE INDEX "Launch_taskId_state_idx" ON "Launch"("taskId", "state");
