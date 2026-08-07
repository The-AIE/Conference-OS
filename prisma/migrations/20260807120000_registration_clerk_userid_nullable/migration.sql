-- #1142: EventBrite bulk import — allow Registration rows without a Clerk account.
-- Imported historical attendees often never authenticated; the loader creates
-- Registration rows with clerkUserId = NULL and links later on first sign-in.
--
-- This is a deliberate non-additive constraint change (DROP NOT NULL). The
-- additive-only drift guard in scripts/build.mjs will refuse it as schema
-- drift until a coordinator-authorized deploy path is used. Do not weaken the
-- guard; see PR description for #1142.

ALTER TABLE "Registration" ALTER COLUMN "clerkUserId" DROP NOT NULL;
