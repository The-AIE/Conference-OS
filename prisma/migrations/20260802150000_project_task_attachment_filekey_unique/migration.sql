-- #972 round 2 review, HIGH finding: a retried/replayed UploadThing callback
-- for the SAME file must be idempotent (no duplicate row, no wrong-object
-- cap-eviction). Nullable unique index — Postgres treats every NULL as
-- distinct, so legacy rows (created before fileKey existed) never collide.
-- Additive only; IF NOT EXISTS for re-run safety.

CREATE UNIQUE INDEX IF NOT EXISTS "ProjectTaskAttachment_fileKey_key"
  ON "ProjectTaskAttachment"("fileKey");
