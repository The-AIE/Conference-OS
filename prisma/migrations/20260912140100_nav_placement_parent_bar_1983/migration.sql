-- #1983: additive enum value for SITE-scope links in the parent-site bar.
-- Old code never writes or reads PARENT_BAR rows. No backfill.

ALTER TYPE "NavPlacement" ADD VALUE IF NOT EXISTS 'PARENT_BAR';
