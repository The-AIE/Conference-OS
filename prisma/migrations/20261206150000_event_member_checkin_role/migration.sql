-- #531: per-event check-in role.
-- Additive enum value only. Install-wide Clerk `checkin` users are not
-- copied onto events here: that grant is the vulnerability this migration
-- closes. Data placement is planInstallCheckinMigration in
-- src/lib/checkin-event-role.ts (one event: CHECKIN on that event; more
-- than one event: no rows; existing rows are left unchanged).

ALTER TYPE "EventMemberRole" ADD VALUE IF NOT EXISTS 'CHECKIN';
