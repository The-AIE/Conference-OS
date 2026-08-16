-- Additive enum value for #1293 I3 (dispute freezes, never deletes).
-- Existing writers that omit DISPUTED keep working. Old code ignores the
-- new value. No backfill: no live row is disputed until the webhook lands.

ALTER TYPE "RegistrationStatus" ADD VALUE IF NOT EXISTS 'DISPUTED';
