# Attendee history import — ownership and auto-claim

How imported registration history becomes linked to a returning attendee’s
Clerk account. Applies to **any** organizer/tenant doing a historical import
(EventBrite bulk import via `scripts/import-eventbrite-attendees.ts`, CSV, or a
future source that leaves `Registration.clerkUserId` null). Implementation:
`src/lib/registration-claim.ts` (#1180).

## Intentional unowned rows

Imported `Registration` rows land with **`clerkUserId = null`**. That is by
design:

- Historical attendees predate any ConferenceOS / Clerk account.
- Import loaders must **not** invent Clerk accounts or invent ownership.
- EventBrite import already documents this: it never provisions Clerk; it
  requires the nullable `clerkUserId` migration.

Do **not** treat null ownership on import as a bug to work around at load time.

## Auto-claim (no admin merge for the common case)

When the same person later has a Clerk account whose **verified primary email**
matches an unowned registration’s email (case-insensitive), ConferenceOS
attaches those rows to that account:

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
   `scripts/import-eventbrite-attendees.ts`).
2. Confirm sample imported rows have `clerkUserId = null` and the expected
   emails.
3. Have a test attendee sign in with a **verified** email that matches an
   imported row, then open `/profile` — the ticket should appear (Imported
   badge for non-native sources).
4. Or have them register for another event with that account — claim also runs
   on register success.

## Related

- EventBrite loader: `scripts/import-eventbrite-attendees.ts` (#1142 / #1151)
- Claim implementation: `src/lib/registration-claim.ts`
- Identity boundary sibling: `canAccessRegistrationAsOwner` in
  `src/lib/registration-verify.ts`
- Schema note on `Registration.clerkUserId` (nullable for imports)
