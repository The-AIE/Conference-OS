# Attendee history import — ownership and auto-claim

How imported registration history becomes linked to a returning attendee’s
Clerk account. Applies to **any** organizer/tenant doing a historical import
(EventBrite bulk import via `scripts/import-eventbrite-attendees.ts`, CSV, or a
future source). Implementation: `src/lib/registration-claim.ts` (#1180) and
ephemeral Clerk provisioning `src/lib/ephemeral-clerk-user.ts` (#1144).

## Ephemeral Clerk users at import time (#1144)

EventBrite live import **creates or links** a Clerk user per attendee email
before writing `Registration`:

- Existing Clerk user with that email → link (`Registration.clerkUserId` =
  that id).
- No Clerk user → create an ephemeral account with
  `publicMetadata: { importedFrom: 'eventbrite', importedAt: <ISO> }`.
- Dry-run never calls Clerk `createUser`. It reads `getUserList` to report
  create vs link **when `CLERK_SECRET_KEY` is set**; without the key every
  attendee is reported as `would-create`, including existing users.

This keeps `Registration.clerkUserId` non-null (required on Production).

## Auto-claim (no admin merge for the common case)

When the same person later signs in with a Clerk account whose **verified
primary email** matches an imported registration’s email (case-insensitive),
ConferenceOS re-points those rows from the **ephemeral** clerk user (or legacy
`clerkUserId = null`) to the signed-in user’s id:

| Trigger | Where |
| --- | --- |
| Profile visit | `/profile` — claim runs before the “Your tickets & events” query |
| New registration | Public register success path — claim runs after `registration.create` |

After claim:

- Rows appear on the attendee’s profile with all other owned registrations.
- Profile shows an **Imported** badge when `registrationSource !== 'NATIVE'`
  (provenance only; ownership is the same as native once claimed).
- Check-in / QR / transfer behave like any other owned registration, subject to
  existing product rules (e.g. no Stripe payment to refund on an import).

Matching email is **only** the session’s verified email from `getCurrentUser()`
— never a form field, query param, or other caller-supplied value. The claim
API takes **zero arguments** so that invariant is hard to violate.

## Mismatched or typo’d import emails

Auto-claim uses exact case-insensitive equality on the verified Clerk email.
If the import source has a typo or a different address than the one the person
uses for Clerk, that row **never** auto-claims. That is an accepted tradeoff
(same class of limit as industry email-based account linking).

**Known follow-up (out of scope for #1180):** there is **no** admin “merge
attendees” / manual claim tool for mismatch cases. Flag operator support
requests for a future tool; do not invent ad-hoc Production data merges
outside a claimed, logged task.

Also out of scope: merging two different Clerk accounts under two different
emails; changing import scripts so they set `clerkUserId` at import time.

## Operator checklist

1. Run the historical import (dry-run first for EventBrite — see
   `docs/integrations/eventbrite.md`). Dry-run never writes Clerk users.
   The printed `clerk=would-create` / `clerk=would-link` split is accurate
   **only when `CLERK_SECRET_KEY` is set** (dry-run calls `getUserList`);
   without the key every attendee is reported as `would-create`, including
   emails that already have Clerk accounts.
2. Live import requires `CLERK_SECRET_KEY`. Confirm sample imported rows have a
   non-null `clerkUserId` and the expected emails; ephemeral users carry
   `publicMetadata.importedFrom = 'eventbrite'`.
3. Have a test attendee sign in with a **verified** email that matches an
   imported row, then open `/profile` — the ticket should appear (Imported
   badge for non-native sources). Claim re-points ephemeral → real when ids differ.
4. Or have them register for another event with that account — claim also runs
   on register success.

## Related

- EventBrite loader: `scripts/import-eventbrite-attendees.ts` (#1142 / #1151)
- Ephemeral Clerk provisioning: `src/lib/ephemeral-clerk-user.ts` (#1144)
- Claim implementation: `src/lib/registration-claim.ts` (#1180 / #1144)
- Identity boundary sibling: `canAccessRegistrationAsOwner` in
  `src/lib/registration-verify.ts`
