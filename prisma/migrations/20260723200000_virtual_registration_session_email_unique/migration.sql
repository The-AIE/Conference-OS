-- #578: Additive unique on VirtualRegistration(virtualSessionId, email).
-- Pre-req: run scripts/dedupe-virtual-registration-session-email.ts
-- (dry-run, then --apply) so no duplicate pairs remain before this index.
-- Production still ships schema via guarded db-push (DEPLOYMENT.md) until #89;
-- this migration keeps clean-replay CI and nonprod migrate deploy in sync.

CREATE UNIQUE INDEX "VirtualRegistration_virtualSessionId_email_key"
  ON "VirtualRegistration"("virtualSessionId", "email");
