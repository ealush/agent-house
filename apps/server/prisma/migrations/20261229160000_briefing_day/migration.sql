-- A day's retained turn starts, in newest-first order, without scanning history.
CREATE INDEX "Snapshot_kind_createdAt_id_idx" ON "Snapshot"("kind", "createdAt", "id");

-- Covering indexes for Briefing's overlapping-session check (same Session.cwd between two captures).
CREATE INDEX "Session_cwd_uid_idx" ON "Session"("cwd", "uid");
CREATE INDEX "Snapshot_uid_createdAt_idx" ON "Snapshot"("uid", "createdAt");
