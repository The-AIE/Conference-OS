-- Additive indexes for data-subject erasure discovery (#409 round 4).
-- Discovery selects AuditLog / DomainEvent by actorId (and AuditLog.entityId)
-- instead of scanning every row. GroupSeat.inviteEmail is matched by exact
-- subject mailbox. IF NOT EXISTS for re-run safety.

CREATE INDEX IF NOT EXISTS "AuditLog_actorId_idx" ON "AuditLog"("actorId");
CREATE INDEX IF NOT EXISTS "AuditLog_entityId_idx" ON "AuditLog"("entityId");
CREATE INDEX IF NOT EXISTS "DomainEvent_actorId_idx" ON "DomainEvent"("actorId");
CREATE INDEX IF NOT EXISTS "GroupSeat_inviteEmail_idx" ON "GroupSeat"("inviteEmail");
