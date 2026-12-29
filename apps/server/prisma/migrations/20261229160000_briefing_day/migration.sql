-- A day's retained turn starts, in newest-first order, without scanning history.
CREATE INDEX "Snapshot_kind_createdAt_id_idx" ON "Snapshot"("kind", "createdAt", "id");
