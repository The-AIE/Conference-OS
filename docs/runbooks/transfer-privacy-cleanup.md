# Ticket transfer privacy and historical cleanup (#498)

Transfer acceptance removes holder-specific data in the same serializable
transaction that changes the registration identity and writes the transfer audit.
A cleanup failure rolls that transaction back. Replaying a completed transfer token
returns success without running cleanup again.

## Data inventory and decisions

This inventory covers the registration fields, every schema field ending in
`RegistrationId` or named `registrationId`, and the CRM/sync polymorphic links.
“Delete” below means rows matching the transferred registration; other registrations
are outside those predicates. These decisions apply to new transfer acceptance.

| Record or fields | Decision and reason |
| --- | --- |
| RegistrationAnswer | Delete: dietary, accessibility and other answers belong to the previous holder. |
| DirectoryProfile | Delete: profile fields and visibility/contact choices require the recipient's own input. |
| SessionSignup | Delete: session choices and contact details belong to the previous holder; deleting releases the signup. |
| VirtualRegistration | Delete: identity and viewing telemetry must not become the recipient's history. |
| SessionReview | Delete: rating, name and free text belong to the previous holder. |
| EventReview | Delete: feedback must not be attributed to the recipient. |
| BroadcastRecipient | Delete: stored delivery addresses and status describe the previous holder. |
| PushSubscription | Delete: the previous holder's browser must not receive recipient notifications through this registration. |
| AttendeeMessage | Delete in either direction: the recipient must not inherit private conversations. |
| MessageReport | Delete in either direction, with additional reports cascading from deleted messages: reports describe the previous parties. |
| MessageBlock | Delete in either direction: previous personal blocking relationships do not transfer. |
| DirectoryConnectToken | Delete: revoke previous contact-exchange credentials. |
| DirectoryConnection | Delete in either direction: the recipient has not made these connections. |
| CeParticipantProfile | Delete: licenses, profession and credit preferences identify the previous holder. |
| SessionAttendanceEvidence | Delete: the recipient did not earn the previous holder's attendance evidence. |
| AttendanceException | Delete: attendance corrections and notes belong to the previous holder. |
| TermsAcceptance | Delete: the previous holder's clickwrap, IP and user agent cannot be treated as recipient acceptance. |
| GroupSeat | Reset invite email and rotate claim token; keep the registration link and claim/status timestamps so the occupied seat remains occupied. |
| SponsorCompTicket | Reset claimed email and rotate/expire claim token; keep claimed registration and status so allocated capacity is not freed or reclaimed. |
| ScholarshipApplication | Reset registration link; retain the independently email-addressed application and review history with its original applicant. |
| MediaRegistration | Reset registration link and revoke press-kit token access; retain the independently email-addressed application. |
| Invitee | Reset registration link and invite token/expiry; retain the original email-addressed invitation record. |
| CrmContactLink | Delete registration-subject links: old contact identity and enrichment must not attach to the recipient. |
| CrmContactCollision | Delete registration-subject collisions: incoming identity payloads describe the previous holder. |
| CrmNote | Delete registration-subject notes: organizer free text can describe the previous holder. |
| CrmTask | Delete registration-subject tasks: holder-specific work must not target the recipient. |
| CrmTagAssignment | Delete registration-subject assignments: previous holder classifications do not transfer. |
| CrmActivity | Delete registration-subject activity: summaries and payloads can contain previous holder data. |
| CrmDeliverable | Delete registration-subject deliverables: obligations and descriptions can be personal. |
| SupportCase | Reset registration-subject attachment; keep the case, messages and related records under the original sender email. |
| Registration identity/contact fields | Replace name/email, rotate anonymous Clerk identity and QR, and clear avatar, organization, job title, social handles, phone and SMS consent. |
| Registration verification fields | Reset email/phone verification timestamps, hashes and expiries: previous verification does not verify the recipient. |
| Registration Eventbrite fields | Keep attendee ID and order ID as organizer-only purchase/import provenance, like stripePaymentId; retaining the attendee ID prevents duplicate imports after an email change. Clear the barcode; keep registrationSource. |
| Registration attribution fields | Clear visitor ID, first/last-touch UTM and click-ID data: previous browser activity must not follow the recipient. |
| Registration moderation/benefit flags | Reset peerMessagingDisabled, isScholarship and isMediaCredential: previous holder restrictions and personal qualifications do not transfer. |
| Registration checkInAt and printed badge | Keep checkInAt null: acceptance rejects checked-in registrations; QR rotates, but already printed physical badges cannot be recalled by this transaction. |
| Registration ticket/payment fields; TicketOrder; PendingRefund | Keep: these represent admission inventory, purchase and refund obligations; purchaser identity remains on the purchase record. |
| AuditLog | Keep: historical actor, payment and transfer audit evidence remains an organizer audit record; the new transfer audit uses email/QR hashes. |
| AttendeeConsent | Keep under its existing email/Clerk identity: it has no registration link and is not reassigned to the recipient. |
| CommPreference | Keep under its existing email/Clerk identity: unsubscribes and channel choices belong to that identity. |
| KarmaLedgerEntry and UserBadge | Keep under the original Clerk identity: karma and achievement badges are not registration-owned. |
| CrmContact and CrmContactEnrichment | Keep under their original contact identity after removing registration links. |
| EspSync | Delete registration-record links: old provider contact IDs and error text must not attach to the recipient. |
| CrmSync | Delete registration-record links: old success receipts must not suppress syncing the replacement holder. |
| DomainEvent | Keep historical product/payment event snapshots under their original actor and event: these are eventing/audit evidence, not recipient profile input. |
| IdempotencyClaim and SlackDelivery/DiscordDelivery | Keep operation/delivery receipts: their keys prevent replaying completed side effects, including original registration operations. |
| Lead | Keep under the captured email identity: booth leads have no registration link to reassign. |

Deleting TermsAcceptance and MessageReport removes legal/moderation evidence.
The current schema cannot detach those required registration references. This is
an explicit privacy-first tradeoff for owner Tier C review, not an archival feature.
The recipient has no inherited acceptance rows; this change does not add a new
terms-acceptance screen. Eventbrite attendee and order IDs remain organizer-only
provenance; the attendee ID preserves import deduplication after transfer. The
transaction does not recall external provider records, sent email, printed
badges, exports, or already queued work holding a copy of old data.

## Owner-only historical cleanup

The script repairs criterion 3 of #498: **RegistrationAnswer and DirectoryProfile
rows created strictly before the registration's current `transferredAt`**. It does
not repair other historical holder-linked records in the inventory above. Those
require separate review because the latest transfer timestamp alone cannot safely
identify ownership of every current field or external record.

Answers created before transfer are removed. Inherited directory profiles are
removed only if both `createdAt` and `updatedAt` are strictly before the transfer.
Profiles updated exactly at or after transfer are skipped by default because the
current holder may have edited them. `--include-edited-profiles` explicitly allows
deleting these inherited profiles too. Rows created at or after transfer always
remain, even with this flag. Registrations without `transferredAt` are ignored.

The agent must not run cleanup against a database. The owner workflow is:

1. Deploy the transfer fix and take a restorable backup of the target database.
2. Rehearse on a disposable copy. Supply `DATABASE_URL` through the environment;
   the script does not load an env file. Run the default dry-run:
   `npx tsx scripts/cleanup-transferred-registration-data.mjs`.
3. Review all four counts: `registrations`, `answers` and `profiles` count planned
   deletions; `profilesUpdatedSinceTransfer` counts profiles with
   `updatedAt >= transferredAt`, including newly created profiles. Apply with
   `npx tsx scripts/cleanup-transferred-registration-data.mjs --apply`.
   Only after reviewing potentially edited inherited profiles, opt in with
   `--include-edited-profiles` on both the dry-run and apply commands.
4. Rerun dry-run with the same flags. Absent new qualifying writes, the first
   three counts are zero. The fourth can remain nonzero because protected profiles
   remain. On apply, it reports the count observed before deletion.

Both modes refuse protected or unproven database hosts using the repository's
`isProductionDatabaseHost` guard. A production runtime is also refused. The owner
can override with the existing `BACKFILL_FORCE=1` convention, after backup and
rehearsal; the script still requires `--apply` to mutate. Output contains only mode
and the four counts described above. Each registration is processed in
a separate serializable transaction, with up to three attempts for serialization
conflicts. A failed run can leave earlier registrations committed; rerun to finish.
No API key, connection URL, identity, answer, or profile is printed by the script.

## Verification

- `npx vitest run tests/unit/ticket-transfer-privacy.test.ts --maxWorkers=2`
  exercises the real action against transactional in-memory storage.
- `node --test scripts/cleanup-transferred-registration-data.test.mjs`
  tests historical cleanup against in-memory storage without connecting to a database.
- Run the PostgreSQL integration suite exactly as CI does:
  `COS_REQUIRE_POSTGRES=1 npx vitest run --config vitest.integration.config.ts --reporter=verbose`.
  PostgreSQL server binaries must be installed. The shared `describeWithPostgres`
  harness creates an isolated loopback database, replays committed migrations,
  and stops the server and removes its data directory after the suite. It ignores
  ambient database URLs; no manually prepared database is required.
- `tests/integration/ticket-transfer.integration.ts` exercises transfer commit,
  replay, rollback and Eventbrite import deduplication against PostgreSQL. It does not invoke the historical
  cleanup script. To run only this suite, append its path to the CI command above.
