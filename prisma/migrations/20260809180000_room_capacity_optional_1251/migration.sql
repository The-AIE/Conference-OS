-- #1251: Room.capacity is optional (null = unlimited / unknown).
--
-- Organizers should be able to save a room without entering a capacity.
-- Existing populated rows keep their values; only the NOT NULL constraint is
-- relaxed. Null means "no capacity limit set" — the same semantic as
-- Session.capacityOverride null in session-signups (not zero, not a sentinel).
--
-- This is a deliberate non-additive constraint change (DROP NOT NULL). The
-- additive-only drift guard in scripts/build.mjs will refuse it as schema
-- drift until a coordinator-authorized exception is present. Do not weaken
-- the guard; see prisma/schema-drift-exceptions.json for #1251.

ALTER TABLE "Room" ALTER COLUMN "capacity" DROP NOT NULL;
