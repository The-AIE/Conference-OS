-- #1232: EVENT-scoped footer link columns (NavPlacement.FOOTER).
--
-- Additive only: one new enum value on NavPlacement. Existing HEADER,
-- FOOTER_LEGAL, and FOOTER_EVENTS values — and every existing NavItem row —
-- are untouched. EVENT FOOTER rows hold the parent/child column→link tree
-- for EventPublicFooter; SITE rows continue to use FOOTER_LEGAL /
-- FOOTER_EVENTS only.
--
-- IF NOT EXISTS keeps the migration safe to re-run against a database that
-- already has the value (preview branches, partial applies).

ALTER TYPE "NavPlacement" ADD VALUE IF NOT EXISTS 'FOOTER';
