-- #1983: public track-list visibility. Additive only; every existing track stays listed.
ALTER TABLE "Track" ADD COLUMN "listed" BOOLEAN NOT NULL DEFAULT true;
