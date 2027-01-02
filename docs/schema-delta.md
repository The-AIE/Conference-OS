# Schema Delta — SMS Engagement Suite + Agent-Native Foundations

## Sponsor pass column guard (#878 follow-up, 2027-01-02)

`20261224202400_sponsor_pass_assignee_878` is unchanged. Conference-OS
nonproduction databases already recorded that migration and its checksum.
A later ledger can already have nullable `SponsorCompTicket.lastSentAt`
from `20261219120000_org_memberships_foundation`. The original single
`ALTER TABLE` then fails with PostgreSQL 42701 and creates neither
`assigneeName` nor `assigneeEmail`.

`20270102020000_sponsor_pass_assignee_guard_878` adds those three nullable
columns with `ADD COLUMN IF NOT EXISTS`. On the Conference-OS ledger the
columns already exist, so the statements are no-ops. On a ledger that is
missing any of the three columns, the guard creates only the missing ones.
No row is backfilled. Existing pass IDs, tokens, status and inventory stay
as they are.

This follow-up does not rewrite the applied #878 file. A database that has
not recorded #878 still executes that original SQL first.

### Guard release checks

- Keep `20261224202400_sponsor_pass_assignee_878` byte-identical to the
  applied checksum `9abcc4649b4cb86e30b055839186b30480006a40bc59f3245fac8d8779f5d514`.
- Apply `20270102020000_sponsor_pass_assignee_guard_878` after the current
  ledger tip. Confirm the three columns exist and remain nullable.
- Replay the guard on a disposable database where `lastSentAt` already
  exists and the assignee columns do not. The guard must add the missing
  columns and leave existing `lastSentAt` values unchanged.
- Old code continues to ignore the nullable columns. Rollback is code
  rollback with additive storage left in place.

## Sponsor deliverable revisions (#890, 2026-12-26)

This change adds one empty table, `CrmDeliverableRevision`, and the
`CrmDeliverableSubmissionKind` enum. It also adds two unique keys on
`CrmDeliverable` so a revision can bind to its deliverable's event and
sponsorship. It performs no backfill, changes no existing column, and
adds no reader, writer, route or access. Existing deliverables keep
working with no revisions. Organizers still mark receipt by hand until
#894 writes submissions.

### What the database guarantees

- Each revision belongs to one `CrmDeliverable`. The composite key
  `(deliverableId, eventId, eventSponsorId)` must match that deliverable.
  A revision cannot name another event or another sponsorship. A
  deliverable with a null `eventSponsorId` cannot receive a revision.
- `(eventSponsorId, eventId)` must match an `EventSponsor`. Cross-event
  sponsorship references are refused.
- `revision` is a per-deliverable sequence starting at 1. The same number
  on two deliverables is allowed. A duplicate number on one deliverable
  is rejected. Writers insert `max(revision)+1` and treat a unique
  conflict as a stale submit.
- There is no `updatedAt`.
- `kind` is `MATERIALS`, `SESSION` or `DEMO`. `payload` is a JSON object
  whose keys are limited by kind:
  - MATERIALS: required `title`; optional `url`, `notes`, `fileUrl`
  - SESSION: required `title`; optional `abstract`, `speakerName`,
    `speakerEmail`, `speakerBio`, `durationMinutes`
  - DEMO: required `title`; optional `description`, `url`,
    `requirements`, `contactName`, `contactEmail`
  Unknown keys, a missing title, a non-HTTPS URL, or a duration outside
  1–480 are refused. Writers still validate and bound the payload, and
  they reject unsafe links, before insert.
- Deleting the deliverable deletes its revisions. Deleting the
  sponsorship deletes its revisions and still clears
  `CrmDeliverable.eventSponsorId` as before. Existing deliverables with
  no revisions are unchanged.

### Writer contract

- Later writers insert the next revision and leave prior versions in
  place. Append-only is that writer contract for #894, matching volunteer
  waiver text: this schema installs no database trigger and does not
  claim database-level immutability. A SQL `UPDATE` or `DELETE` of a
  stored revision currently succeeds. Parent deletion still cascades
  those rows.

### Privacy, export, erasure and account deletion

- The revision is a shared organization record. Subject export and
  erasure leave it unchanged. A speaker name, speaker email, contact
  name or contact email in `payload` is submission content for the
  sponsorship, not a personal profile row.
- `submittedBy` is a Clerk user id kept for attribution. It grants
  nothing. It follows the person on an account merge. Account deletion
  does not remove the revision history.
- `payload` carries no Clerk user id.

### What later changes must do

- #894 inserts a revision and sets `RECEIVED` in one transaction. It
  rechecks membership, event, sponsorship, current revision and waiver
  at write time. A stale revision conflicts without writing. Waived
  items stay read-only. `SponsorBenefitStatus` is not updated.
- Read the latest revision by `deliverableId` ordered by `revision`
  descending. Insert the next revision. Do not update or delete a stored
  row.

### #890 release checks

Follow the [migration checklist](release-architecture/migration-safety-checklist.md)
and obtain owner approval of the reviewed revision before release.

1. Apply `20261226141821_crm_deliverable_revision_890` before any client
   that reads the table. Prisma Migrate 7.10.1 sends this file statement
   by statement, matching the other committed migrations that do not wrap
   `BEGIN`/`COMMIT`. A failure part-way can leave earlier objects in
   place, and a retry then stops because those objects already exist.
   Recover by inspecting the schema and `_prisma_migrations`, finishing
   the remaining statements, and marking the migration applied. Allow
   for brief locks on `CrmDeliverable` and `EventSponsor`.
2. Verify the ledger checksum, no unresolved entries, and no drift against
   the authored schema. Confirm the table is empty and existing
   deliverable rows are unchanged. Test the previous client against
   existing deliverables, including deleting a sponsorship.
3. Roll back code with the additive table intact. The previous client
   never reads it, and its deliverable and sponsorship deletes still
   succeed. Rehearse physical rollback only on disposable databases with
   the table empty.

## Long legacy partner paths (#886 follow-up, 2026-12-31)

This change adds two nullable columns to `PartnerPage`, `legacyLongSlug` and
`legacyLongSlugKey`, one unique index and one check. It performs no backfill
and changes no existing column, check or index. It lifts the bounded scope
recorded below: a legacy name path longer than 80 characters is now stored
on the first save instead of refusing the record.

### What the database guarantees

- A record has a short legacy path in `legacySlug`, a long one in
  `legacyLongSlug`, or neither. Never both. The two cannot collide with each
  other because their lengths are disjoint: 80 or fewer, and more than 80.
- `legacyLongSlug` is stored verbatim with no upper bound and follows the
  same format as the other two path columns, including the CUID-shape
  refusal.
- `legacyLongSlugKey` is always the SHA-256 of the stored text. The unique
  index is on `(eventId, legacyLongSlugKey)`, so the text never has to fit
  an index entry and the same path can be used in another event.
- `slug` and `legacySlug` keep their 80-character limit.

### What readers and writers must do

- Hash in application code with `partnerPageLongSlugKey` and pass the bytes.
  `convert_to` is STABLE, so a key computed in SQL is planned as a filter
  rather than an index condition.
- After a lookup by key, compare the stored text with the requested
  segment and treat a mismatch as not found.
- Reserve a long legacy path exactly like a short one. A later partner whose
  name produces the same path gets a suffixed canonical slug and no legacy
  alias. Withdrawal keeps the reservation.
- Never rewrite either legacy column after creation.

A first save that was refused before this change left no record, so a path
lost to a rename in that window cannot be recovered from the database.

### Rollback

Roll back code with the columns intact. The previous client selects neither
column and preserves both on rows it edits. Drop the columns only on a
disposable database, and only while no record has a long path.

## Partner page records (#886, 2026-12-25)

This change adds one empty table, `PartnerPage`, and the
`PartnerPageStatus` enum. It performs no backfill, changes no existing
column and adds no reader, writer, route or access. Public partner pages
render exactly as before until a later change reads the table.

### What the database guarantees

- At most one record per `EventSponsor`. The composite key to
  `EventSponsor (id, eventId)` binds the record to its sponsorship's event.
  A record cannot name another event, and a sponsorship cannot move events
  underneath its record. Deleting the sponsorship deletes the record.
- `slug` is unique within an event and is a stored value, not a function of
  the company name, so a rename never changes it. It is lowercase ASCII
  words joined by single hyphens, 80 characters at most, compared bytewise
  so the database locale cannot widen it. A slug shaped like a CUID is
  refused because the public resolver reads that shape as a record ID.
- `legacySlug` holds the name path the partner had before the record
  existed, when that path was unambiguous. It is unique within an event and
  follows the same format. Null means the partner had no name path.
  **Bounded scope:** the legacy name path generator has no length limit, and
  names up to 200 characters can produce segments up to 399 characters. This
  column stores legacy paths of 80 characters or fewer only. A longer path
  must not be truncated, replaced by an ID or stored as null, since each of
  those loses the old link. It is stored in `legacyLongSlug`; see the
  follow-up section above.
- `draft` and `published` are separate JSON objects. `revision` starts at 1
  and counts draft saves. `publishedRevision` can never exceed it.
- DRAFT has no snapshot. PUBLISHED always has `published`,
  `publishedRevision` and `publishedAt` together. WITHDRAWN always has
  `withdrawnAt` and keeps or drops the whole snapshot. No other
  combination can be stored.

### What later changes must do

- Reading. No record means the legacy page. Any record is authoritative:
  only PUBLISHED is public, and it serves `published`, never `draft`. DRAFT
  and WITHDRAWN show nothing and never fall back to the legacy page. Use
  `partnerPageVisibility` in `src/lib/partner-page-state.ts`. Never delete a
  record to hide a page. Deleting it would bring the legacy page back.
  Withdraw it instead.
- Resolving a path. Match `slug` first, then `legacySlug`, both inside the
  event. The database keeps each column unique but does not compare one
  column with the other. When assigning a slug, refuse a value that is
  another record's `legacySlug`, or the current name path of a partner that
  has no record yet. Capture `legacySlug` from `uniquePartnerPaths` at
  creation and never rewrite it. The CUID-shape check covers generated
  IDs. Also refuse a slug equal to any sponsorship ID in the event.
- Saving a draft. Update where the ID and the revision the editor loaded
  both match, increment `revision`, and treat zero updated rows as a stale
  edit. Do not write `published` in a draft save.
- Publishing. Copy `draft` to `published` and set `publishedRevision`,
  `publishedAt` and `publishedBy` in one conditional update.
- Content. Store public fields only: name, logo, description, website,
  social links and call to action. Never store contacts, ticket data,
  discount codes or credentials. Validate and bound the JSON before writing.
- `publishedBy`, `withdrawnBy` and `updatedBy` are Clerk user IDs kept for
  attribution. They grant nothing. They follow the person on an account
  merge. The record belongs to the organization, so it stays out of subject
  export and erasure.

### #886 release checks

Follow the [migration checklist](release-architecture/migration-safety-checklist.md)
and obtain owner approval of the reviewed revision before release.

1. Apply `20261225191500_partner_page_886` before any client that reads the
   table. It is one transaction that creates an empty table. Allow for a
   brief foreign key lock on `EventSponsor`. It needs the existing
   `EventSponsor (id, eventId)` unique key and no extension or collation
   beyond the built-in `"C"`.
2. Verify the ledger checksum, no unresolved entries, and no drift against
   the authored schema. Confirm the table is empty and existing sponsorship
   rows are unchanged. Test the previous client against existing
   sponsorships, including deleting one.
3. Roll back code with the additive table intact. The previous client never
   reads it, and its sponsorship deletes still cascade. Once records exist,
   do not run older page-rendering code that ignores them, because it would
   show legacy pages for drafts and withdrawn pages. Rehearse physical
   rollback only on disposable databases with the table empty.

## Community partner applications (#881, 2026-12-24)

This change adds empty application and organizer tables and two status
enums. It performs no backfill, grants no access and sends no mail.

### Submission and review

- #884 writes a CommunityPartnerApplication and its organizers atomically.
  Use an opaque, nonpersonal `retryKey`. Uniqueness applies to the event
  and key together. Only that conflict means replay. Return the original
  confirmation without changing the contacts or repeating a receipt.
  Names are not unique. Keep contacts out of the shared group name,
  website and description. Validate those fields and normalize each
  organizer using `normalizeContactEmail` before insertion. The database
  checks canonical email storage and uniqueness within the application.
- #885 and #888 must authorize the event and condition the decision on
  event ID, application ID and PENDING status. Exactly one update must win.
  Store the acting Clerk user ID in `reviewedBy` and set `reviewedAt` in
  that write. Only APPROVED may have a sponsorship link. Use the existing
  EventSponsor (id, eventId) key for an explicit same-event match or a new
  sponsorship. A group can submit another application for the same partner.
  The SQL foreign key clears only eventSponsorId on sponsorship deletion.
  The event and decision survive. Never provision again from a missing link.

### Invitations and privacy

- #888 queues eligible organizers in the approval transaction. #891
  dispatches after commit. Null delivery state means no work. Claim
  QUEUED work by setting SENDING and `deliveryClaimedAt` together. Check
  the same claim on completion and clear its timestamp when marking SENT
  or FAILED. Store the current unique `inviteId` before contacting the
  provider. Reconcile interrupted work before retrying. Recheck the
  approved application, exact sponsorship, recipient email, eligibility,
  limits and invitation lifecycle. The foreign key alone checks only that
  the invitation exists. A missing reference does not authorize a resend.
- Each verified mailbox exports only its own organizer contact, delivery
  status, timestamps and a synthetic handle. The shared group record,
  reviewer, retry key, delivery claim and invite ID stay private. Erasure
  redacts the name, replaces the address with a row-specific alias and
  clears the invitation reference, state and claim together. Never enqueue
  erased addresses. The existing invite policy handles its own records.
  Do not log contact details or store credentials on the application.

### #881 release checks

Follow the [migration checklist](release-architecture/migration-safety-checklist.md)
and obtain owner approval of the reviewed revision before release. Confirm
PostgreSQL 15+ for column-specific SET NULL, the existing sponsorship key
and the Unicode collation with `SELECT to_regcollation('"und-x-icu"')`.
Stop if unavailable. Prisma warns about the required event field on the
composite SetNull relation. The migration limits deletion to the optional
column. Rehearse unlinking and verify the event ID remains intact.

1. Apply `20261224231700_community_partner_applications_881` before the new
   client. Allow for foreign key locks on the referenced tables. Then run
   `20261224231701_dsar_lower_email_indexes_community_organizer_881` and
   `20261224231702_dsar_identifier_indexes_community_organizer_881` as
   separate concurrent statements outside transactions.
2. Verify all three ledger checksums, no unresolved entries, and no drift
   against both the authored schema and normalized post-apply capture.
   Run `node scripts/dsar-index-validity.mjs` to check expression index
   definitions and readiness. Test the previous client against existing
   sponsorships and invitations before any application writes.
3. Keep the prior build available. Roll back code with additive storage
   intact. If organizer data exists, pause intake, delivery and data
   subject processing until privacy-aware code is restored. Rehearse
   physical rollback only on disposable databases with both new tables
   empty. Verify the original catalog, ledger and legacy rows afterward.

## Sponsor pass recipients (#878, 2026-12-24)

`SponsorCompTicket.assigneeName`, `assigneeEmail` and `lastSentAt` are nullable
and have no defaults. No data is backfilled. Existing allocated, sent,
claimed and revoked passes keep their IDs, status, token hashes, expiry,
registration links and inventory impact. This change assigns no passes
and sends no messages.

### Recipient and claimant privacy

The intended recipient may differ from the person who redeems a link.
Never derive either identity from the other. The public lookup omits both
identities. Subject exports match the two email addresses independently.
Only a matching recipient gets the stored recipient name and delivery time.
A claimant can export their own redemption email. Neither party receives
the registration ID or the token fields from this row.

Recipient erasure clears all three assignment fields. Claimant erasure
applies the existing alias to the redemption email. A matching address in
both roles receives both treatments. Preserve a different person's data
and the underlying seat. Recheck current ownership before writing.

### Delivery contract for #882

1. Require a valid, trimmed recipient email for any assignment. Authorize
   the exact event, sponsorship and unused seat. On assignment, reassignment
   or resend, commit a fresh token hash and expiry, the recipient, ALLOCATED
   status and a null `lastSentAt` on that same seat before contacting the
   provider. Keep the raw link out of logs and audit records.
2. Only provider acceptance of the current assignment may set SENT and
   `lastSentAt` together. Match the recipient, token hash, event, sponsorship
   and still-unused seat atomically. Failure leaves the same seat retryable.
   A stale response cannot confirm newer delivery. A legacy SENT flag alone
   provides no proof of delivery. Block manual marking of assigned passes.
3. Recheck the current token hash, expiry, unclaimed state and scope in the
   final claim transaction. Roll back the registration if the claim loses
   a race. Never send to a cleared address or reassign a claimed seat.

### #878 release checks

- Keep the previous build available. Wait for owner approval of the reviewed
  revision and follow the [migration checklist](release-architecture/migration-safety-checklist.md).
  Rehearse the full pending span on a fresh isolated target. Apply before
  serving the new client. Check lock availability for the additive ALTER.
- Apply `20261224202400_sponsor_pass_assignee_878` first, then
  `20261224202401_dsar_lower_email_indexes_sponsor_assignee_878` alone,
  outside a transaction. Verify both finished ledger rows and checksums,
  no unresolved entries and no drift from the authored or normalized
  post-apply schema. Run `node scripts/dsar-index-validity.mjs` on the
  approved target. It checks the definition and readiness of the concurrent
  lower-email index, which Prisma diff does not verify. Stop on invalid,
  missing or conflicting indexes. A matching name alone is insufficient.
- Confirm old-client reads and writes, unchanged legacy links and pass
  counts. Roll back application traffic to the saved build if needed,
  leaving additive storage in place. Before reverting to code without
  recipient privacy support, suspend assignment and subject processing
  if any recipient data exists. Physical rollback is for disposable
  rehearsals with empty assignment fields only. Verify the original catalog,
  ledger and legacy rows after reversal.

## Sponsor entitlements (#874, 2026-12-24)

This migration adds storage only. It assigns no packages, classifies no
tickets and changes no portal, pass, report or session-scan permissions.
All four new tables start empty. Existing models gain relations and parent
indexes without new scalar fields. Default reads of those models work with
both client versions before and after the migration.

- `SponsorEntitlementPolicy` belongs to one event. Missing policy or a false
  switch preserves existing behavior for that category. Enable tickets and
  attendee reports separately. In an enabled category, no applicable grant
  means no allowance. Removing the last source leaves the switches intact.
- `SponsorTicketRule` can classify an event ticket as conference or training.
  A null class leaves it unclassified. Restriction is independent. A required
  choice references a registration question in the same event and requires
  the training class. A name, price, role, booth or scan cannot grant access.
- `SponsorEntitlementSource` refers to exactly one event-owned tier, add-on
  or sponsorship. Each may appear once per event and exposes a single
  optional `entitlementSource`. Each unique key follows its foreign key
  order (parent ID, event ID) so Prisma can validate the inferred inverse
  after introspection. A separate event index supports event-wide lookups.
  A sponsorship exception requires the approving organizer's account ID,
  approval time and a nonblank business reason. Keep personal details out
  of that reason. Retain the original approver as audit evidence. Global
  tiers continue to work as before. They cannot receive direct event grants,
  but an individual sponsorship on a global tier can receive an approved
  exception.
- A source can explicitly allow or deny the attendee report. Null records
  no decision. Each `SponsorTicketAllowance` links a source and ticket type
  in the same event, once per pair. Quantities must be nonnegative integers.
  A stored zero is explicit. Deleting a source removes its allowances.
  Deleting a ticket removes its rule and allowances. Remove references before
  deleting a tier, add-on, sponsorship, required question or source policy.
  Deleting an entire event cascades to its configuration.

### Checks for consumers

The organizer and pass workflows (#877 and #879) must verify authorization,
source precedence and event ownership on writes. Count only actual qualifying
purchases for this exact sponsorship and add-on. Deduplicate overlapping
sources and enforce the shared pass budget and inventory in the transaction.
Recheck each training question at configuration and claim. Require an active
choice question applicable to the ticket and any conditions, and a submitted
answer matching an available option. Reject missing or stale choices. Record
configuration changes and exception approvals in the audit trail. Report
access (#880) still needs the separate event grant, consent and export audit.

### Entitlement resolver (#877)

`src/lib/sponsor-entitlements.ts` is the one place that combines these rows.
`resolveSponsorEntitlements` is pure. `loadSponsorEntitlements` reads one
sponsorship inside one event and returns null for a sponsorship outside it.
Neither writes, assigns a package or checks authorization. Nothing calls
them yet, so sponsor behavior is unchanged.

- **Not configured.** A missing policy or a false switch resolves that
  category to `configured: false`. This never grants report access.
- **Applicable sources.** The source for the sponsorship's own tier, the
  source for each paid add-on held by this exact sponsorship in this
  event, and the approved exception for this exact sponsorship. A source or
  purchase supplied twice counts once.
- **Tickets.** An exception row replaces the package total for the ticket
  type it names and leaves other ticket types alone. Otherwise the limit is
  the tier quantity plus each paid add-on quantity. A ticket type no
  applicable source names has no allowance. A stored zero is an explicit
  limit of zero. Conference, training and unclassified totals never pool.
- **Attendee report.** A decision on the exception wins. Otherwise an
  explicit denial from the tier or a paid add-on denies, then an
  explicit allowance allows, then there is no decision. Only an allowance
  permits, and #880 still applies its own grant, consent and audit checks.
- **Bad rows.** Rows from another event are never applied and are counted
  in `ignored`. Every supplied row in this event that breaks a storage rule
  above throws `SponsorEntitlementDataError`, so a caller can only fail
  closed. That includes allowances on a source that does not apply to the
  sponsorship, and rules and allowances for an event whose tickets are not
  configured. A rule that requires a training question without the
  training class throws. So do two copies of one source ID that disagree,
  so the answer never depends on the order rows arrive in. Identical
  copies count once.

Only `EventSponsorAddOn.paid === true` activates the add-on. An unpaid
purchase cannot grant tickets, allow a report or veto another permission.
An organizer may separately approve a scoped exception with a reason,
approver and time. Only the specific decisions in that exception apply.
A lower limit does not revoke issued seats. Organizer controls, reduction
warnings and exception retirement remain open in #877.

### 874 release checks

1. Preserve the previous production deployment ID and verify the built
   artifact can still be promoted without rebuilding against a changed
   database. Keep it serving. Stop if that fallback is unavailable.
2. After owner approval on the reviewed revision and integration Preview
   verification, rehearse the entire migration span on an isolated clone of
   each target. Include the [#869 checks](#869-migration-before-traffic)
   if that dependency is still pending. Before each apply run the
   [read-only preflight](release-architecture/sponsor-entitlements-preflight.sql)
   in the target schema. Require **five rows, all ready**. Save each parent
   index state and OID. `IF NOT EXISTS` checks only the name. Plan for writes
   to pause during index construction and foreign key validation.
3. Dispatch `production-migrate` from trusted `main` with the install key,
   full reviewed `payload_sha`, an isolated named `rehearsal_target` and
   `ephemeral_rehearsal` false. Verify the rehearsal first. Only with separate
   production authorization for that install and payload, repeat the
   preflight and dispatch with the same inputs and an empty target.
4. Verify each database before advancing its pin or routing traffic. Require
   a finished, unrolled ledger row and matching checksum for
   `20261224175600_sponsor_entitlements_874`, no unresolved migrations, and
   zero unintended schema drift. Capture the post-apply schema with the
   rehearsal helper and verify the normalized introspection also produces
   an empty diff against the database. Compare the five parent keys, eleven
   validated foreign keys and four validated SQL checks with the
   [migration](../prisma/migrations/20261224175600_sponsor_entitlements_874/migration.sql).
   Prisma diff alone cannot verify checks. Confirm preserved index OIDs,
   empty new tables on first apply and successful old and new client reads
   of existing parents. Test new client reads of the four tables. For an
   already applied migration, verify without replaying or clearing data.
   Then advance the pin, wait for READY and smoke-test existing workflows.

On failure keep or restore the saved build. Inspect the actual schema and
ledger for partial application with the database owner before retrying.
Leave the additive schema in place on a code rollback. Once enforcement
ships, freeze dependent writes and exports before reverting to code that
ignores these rules. Physical reversal is for disposable rehearsals only.
It discards configuration. Compare against the recorded baseline, retain
pre-existing parent keys and dependent constraints, then verify the original
catalog, ledger and existing rows.

## Community organization links (#869, 2026-12-24)

An event sponsorship may now identify one affiliate organization in its
own event. Each affiliate can belong to at most one such sponsorship.
The new `EventSponsor.affiliateOrganizationId` is nullable. Existing rows
keep their notes and start with no typed link. The migration performs no
backfill. It changes no quotas, contacts, pass balances or permissions.

`readCommunityPartnerLink` is a read-only lookup for an authorized event.
It resolves associations as follows.

1. Read the sponsorship in the requested event. Prefer its typed ID. Verify
   the reverse link and check any existing markers for conflicts. A typed
   pair may have plain notes.
2. Only if no typed link exists, follow a note naming an affiliate in this
   event. Require the affiliate to name this sponsorship in return and have
   no typed owner. Self-identifiers in the markers must agree.
3. A sponsorship with neither marker nor typed ID is unlinked. Missing,
   malformed, duplicated, conflicting or foreign references are invalid.
   Never choose a different target from a conflicting note or merge records
   by name or email. Reading does not write a link.

The resolver treats a line starting with `[cos:communityPartner` after
optional whitespace as a marker. A mention within prose does not count.
A second marker or malformed marker line invalidates the association.

The existing manager and pass workflows still use notes. Preserve both
reciprocal markers for their readers and for older clients. A typed link
alone does not activate those workflows. Use the caller’s transaction
snapshot for decisions and check authorization separately.

The composite foreign key checks the event and restricts reassignment of
the referenced key. On deletion, PostgreSQL 15+ clears only the affiliate
ID. Preserve the SQL column list if recreating the key. Prisma represents
this as `SetNull` and warns about the required event ID. Deleting a
sponsorship leaves the affiliate intact. For a code rollback keep the
additive schema. In a disposable schema reversal compare against the actual
baseline, preserve any pre-existing parent index and its dependencies, and
verify the restored ledger and legacy notes. Reversing the schema discards
any newly populated typed links.

### 869 migration before traffic

The generated client selects `EventSponsor.affiliateOrganizationId` on
default reads. The sponsor portal and partner manager can fail with
`P2022` even when no typed links exist. Complete this exception to the
[release order](RELEASING.md#cut-a-release-normal-path) for each install.
Keep the old build serving until all checks pass. If this migration has
already finished, verify steps 3 and 4 without replaying it.

1. After the reviewed `main` commit passes integration Preview and drift
   checks, rehearse the full pending migration span on an isolated clone of
   the install's database. Before each apply, run the [read-only preflight](release-architecture/community-partner-link-preflight.sql)
   in the target schema. Require `ready = true` and record `index_state`.
   The parent index must match exactly because `IF NOT EXISTS` checks
   only its name. Plan for write locks on both tables.
2. Dispatch **Actions → production-migrate** from `main` with the exact
   `install` key, full 40-hex `payload_sha` and named `rehearsal_target`.
   Leave `ephemeral_rehearsal` false. Verify the clone as below. Only with
   separate release-captain authorization for this deployment and install,
   preflight production and repeat with the same payload and an empty
   `rehearsal_target`. This second dispatch applies to production.
3. On **each target**, require a finished, unrolled ledger entry for
   `20261224160043_community_partner_link_869`, no unresolved migrations
   and zero drift against the reviewed schema. Check the nullable text
   column and compare both unique indexes and the validated composite
   foreign key with the [migration](../prisma/migrations/20261224160043_community_partner_link_869/migration.sql).
   Require both indexes valid and ready. Confirm `ON UPDATE RESTRICT`
   and `ON DELETE SET NULL` limited to `affiliateOrganizationId`.
4. Before routing traffic, use the candidate build's generated Prisma
   client against that target to run the sponsor portal and partner manager
   `eventSponsor.findMany` queries with their normal `include` clauses.
   A column-only probe or a narrow `select` skips this check. Verify both
   default reads succeed. Only then advance the pin, wait for READY and
   smoke-test both paths.

On failure, stop promotion and retain the old build. Save the logs and
compare the ledger and actual objects against the recorded baseline.
Resolve partial DDL and ledger discrepancies with the database owner
before any retry. Repeat verification after recovery. If already promoted,
restore the previous build and retain the additive schema and link data.

## Sponsor invitation integrity (#862, 2026-12-24)

An invitation with an event sponsorship must name the same company as that
sponsorship. A company-only invitation remains valid. Changing a referenced
sponsorship’s company fails while an invite still names the original company.
Deleting the sponsorship keeps the invitation, its history and its company.

Before applying `20261224150925_sponsor_invite_sponsorship_862`, run the
[read-only preflight](release-architecture/sponsor-invite-preflight.sql)
in the target schema. **Stop unless the single result has `ready = true`.**
It requires PostgreSQL 15 or later, zero mismatched invitations and either
an absent or a compatible `EventSponsor_id_sponsorId_key`. Record the index
state. Investigate mismatches separately with the data owner. The migration
does not repair data. PostgreSQL validates existing rows when it adds the
foreign key. Its `IF NOT EXISTS` index clause checks the name alone, so the
preflight also verifies the table, column order and index definition.

The new unique index covers `EventSponsor(id, sponsorId)`. The original two
foreign keys remain. The added composite key uses `ON UPDATE NO ACTION` and
`ON DELETE SET NULL ("eventSponsorId")`. Prisma represents the latter as
`SetNull` and warns about the required `sponsorId`. Preserve the explicit
column list in SQL if the key is recreated. An unqualified composite
`SET NULL` can try to clear the required company. Schedule the index build
and foreign key validation when writes to both tables can wait.

Existing clients can continue writing matching and company-only invitations
after a code rollback. Leave the additive schema in place. For a disposable
rollback rehearsal, reverse the actual diff against the captured baseline.
A pre-existing index and its other references must survive. Only a newly
created index belongs to this migration’s rollback. Verify the restored
schema, migration history and invitation rows.

## Implemented: UTM registration and revenue attribution (#141, 2026-07-19)

`PageView` now records bounded source, medium, campaign, content, and term UTM
labels alongside its anonymous visitor id. `Registration` stores optional
first- and last-touch snapshots, that same visitor id, and the immutable amount
confirmed by Stripe for a paid single-ticket checkout. This allows the report
engine to connect landing traffic to sold registrations without copying contact
data into analytics rows or reconstructing revenue from editable ticket prices.
All 17 fields and three supporting indexes are additive; existing registrations
remain valid and report as direct traffic with unverified revenue counted as $0.

## Implemented: self-service ticket transfers (#136, 2026-07-19)

`Event` gains an opt-in transfer gate and organizer-set cutoff. `Registration`
stores only a SHA-256 bearer-token hash and expiry, a send-cooldown timestamp,
and transfer history counters. A successful transfer rotates the QR credential
and consumes the old link. All fields are additive and safely default transfers
to disabled for existing events; fields added to existing tables remain nullable
to satisfy the production schema guard.

## Implemented: group registration and seat claims (#135, 2026-07-19)

`GroupOrder` records an idempotent card or invoice purchase, bearer dashboard
token, pricing snapshot, payment state, and configurable claim deadline.
`GroupSeat` links each reserved registration to a revocable single-seat claim
token. The models, enum, indexes, and foreign keys are additive only.

## Implemented: custom registration questions (#1, 2026-07-19)

`RegistrationQuestion` stores event-scoped question configuration, eight
question types, ordered display, optional ticket targeting, and nested
conditional visibility. `RegistrationAnswer` stores the validated JSON answer
snapshot against a registration with one answer per question. Both models are
additive; production applies the matching committed migration via `migrate deploy` as described in
`docs/DEPLOYMENT.md`, while the matching migration is for CI and future clean
environments only.

> **Historical baseline:** written against `prisma/schema.prisma` @ 2026-07-17 (42 models/enums, before `prisma/migrations/` existed). The schema now has 123 models and 67 committed migrations. Names follow existing conventions: cuid ids, `createdAt`, event-scoped with `onDelete: Cascade`.

## A. Fix phantom models referenced by existing (untracked) code

These are already imported by code in the working tree and must exist for the build to go green:

1. **SessionReview** — `sessionId`, `rating Int (1–5)`, `comment?`, `attendeeName?`, `status ReviewStatus (PENDING|APPROVED|REJECTED)`, `isHighlighted`, `source ReviewSource (WEB|SMS)`. Doubles as the Phase 5 ratings table — one model for web widget + SMS ratings. Add `registrationId?` and `smsMessageId?` for provenance.
2. **AuditLog** — `actorType (HUMAN|API_KEY|AGENT|SYSTEM)`, `actorId`, `action`, `entityType`, `entityId`, `diff Json?`, `ip?`, `createdAt`. Append-only (no update/delete paths).
3. **SpeakerDeadline** — `eventId`, `cfpSubmissionId`, `kind`, `dueDate`, `completed`, `remindersSent Int`. Referenced by `api/comms/ticklers`.
4. **EventTheme** (park or build) — only if we keep the theme editor; otherwise delete those pages for now.
5. `Event.githubRepo/githubToken` (park) — backups feature; recommend parking, and never storing a GitHub token in plaintext DB column anyway.

## B. SMS core

```
model SmsContact {
  id               String   @id @default(cuid())
  eventId          String   // event-scoped consent (TCPA: consent is per-program)
  phone            String   // E.164
  clerkUserId      String?
  registrationId   String?  @unique
  cfpSubmissionId  String?  @unique  // speakers
  role             SmsRole  // ATTENDEE | SPEAKER | BOTH
  optInStatus      SmsOptInStatus @default(PENDING) // PENDING|CONFIRMED|STOPPED
  consentRequestedAt DateTime?
  consentConfirmedAt DateTime?   // set when they reply YES
  stoppedAt        DateTime?
  awaitingContext  Json?    // router state machine: {kind, refId, expiresAt}
  quietHoursOk    Boolean  @default(true)
  @@unique([eventId, phone])
}

model SmsMessage {
  id            String  @id @default(cuid())
  eventId       String
  contactId     String?
  direction     SmsDirection // OUTBOUND | INBOUND
  toPhone       String
  fromPhone     String
  body          String
  kind          SmsKind // OPT_IN|BROADCAST|TALK_REMINDER|SPEAKER_REMINDER|RATE_TALK|RATE_CONFERENCE|REPLY|SYSTEM
  status        CommStatus @default(PENDING) // reuse existing enum
  twilioSid     String? @unique
  errorCode     String?
  segments      Int?
  price         Decimal?
  relatedId     String?  // sessionId / broadcastId etc.
  createdAt     DateTime @default(now())
  deliveredAt   DateTime?
}

model SmsBroadcast {
  id          String @id @default(cuid())
  eventId     String
  audience    Json   // {type: all|attendees|speakers|by_talk, sessionId?}
  body        String
  status      BroadcastStatus // DRAFT|SENDING|SENT|CANCELLED
  createdBy   String
  sentCount   Int @default(0)
  failedCount Int @default(0)
  createdAt   DateTime @default(now())
  sentAt      DateTime?
}
```

`Registration` gains: `phone String?`. Consent lives on `SmsContact`, not Registration — one place to honor STOP.

## C. Schedule & reminders

```
model ScheduleItem {   // attendee saves a talk
  id             String @id @default(cuid())
  registrationId String
  sessionId      String
  createdAt      DateTime @default(now())
  @@unique([registrationId, sessionId])
}

model Reminder {       // one row per planned send; idempotency anchor
  id          String @id @default(cuid())
  eventId     String
  contactId   String
  sessionId   String?
  kind        ReminderKind // TALK_T15|SPEAKER_T60|SPEAKER_T15|RATE_TALK_T10|RATE_CONFERENCE
  scheduledAt DateTime
  status      ReminderStatus // PLANNED|SENT|CANCELLED|SKIPPED
  inngestRunId String?
  @@unique([contactId, sessionId, kind]) // no double-sends by construction
}
```

`Registration` gains `showTalksInDirectory Boolean @default(false)` (networking hook, opt-in).

## D. Profiles & directory

Attendee directory opt-in: `Registration.directoryOptIn Boolean @default(false)`, plus profile fields `bio?`, `photoUrl?`, `interests String[]?`. Speakers already have profile data on `CfpSubmission`/`Session`; speaker directory pages exist.

## E. Conference rating & testimonials

```
model Testimonial {
  id           String @id @default(cuid())
  eventId      String
  contactId    String?
  registrationId String?
  rating       Int?    // 1–5 conference rating
  body         String?
  attributionConsent Boolean @default(false)
  attributedName     String?
  status       ReviewStatus // reuse PENDING|APPROVED|REJECTED
  source       ReviewSource // SMS|WEB
  createdAt    DateTime @default(now())
  moderatedBy  String?
  moderatedAt  DateTime?
}
```

## F. Venue maps

```
model VenueMap {
  id        String @id @default(cuid())
  venueId   String
  title     String
  floor     String?
  fileUrl   String   // UploadThing; image/PDF only, magic-byte validated, re-encoded; NO SVG
  mimeType  String
  displayOrder Int @default(0)
}
```
`Room` gains `venueMapId?` so schedule room names deep-link to the right map.

## G. Agent-native / eventing

```
model DomainEvent {   // transactional outbox
  id         String @id @default(cuid())
  eventId    String?   // conference scope, nullable for global
  name       String    // schedule.item_added, profile.updated, session.time_changed, sms.inbound_received...
  payload    Json
  actorType  ActorType // HUMAN|API_KEY|AGENT|SYSTEM
  actorId    String?
  dispatchedAt DateTime?   // null = pending outbox pickup
  createdAt  DateTime @default(now())
  @@index([dispatchedAt, createdAt])
}

model WebhookSubscription {  // phase 7+; lets external agents subscribe
  id        String @id @default(cuid())
  eventId   String
  url       String
  secret    String   // HMAC signing
  eventNames String[]
  isActive  Boolean @default(true)
}
```

`CommChannel` enum gains `SMS` (SpeakerComm can then log SMS speaker comms alongside email).

## H. Migration strategy

> **Superseded 2026-07-27.** This section described the pre-#89 world. `prisma/migrations/` now exists and Production's `_prisma_migrations` table was reconciled on 2026-07-22; the baseline step below is historical.

Apply deltas as reviewed migrations (A → B/C → D/E → F/G, matching build phases). Ship the migration file with the schema change — `scripts/build.mjs` runs `prisma migrate deploy` and fails the build if the database still differs from `prisma/schema.prisma` afterward. Do not reintroduce the push-based apply path against the production branch.

## I. Seeder additions (Phase 0)

Extend `prisma/seed.ts`: ~200 faker attendees with mixed `SmsContact` states (pending/confirmed/stopped), saved schedules with deliberate overlaps (conflict badges), reminders in every status, ratings + comments across sources, testimonials in every moderation state, 2 venue maps, one in-flight broadcast. Idempotent: delete-by-event then recreate, single command.

## J. Marketing site & featured content (added 2026-07-17)

- `Event` gains hero fields: `heroHeadline?`, `heroSubhead?`, `heroImageUrl?`, `themeTokens Json?` (design-token JSON; default = Launchpad: primary #307fe2, accent #ef8b39, dark hero)
- `Session.isFeatured Boolean @default(false)` + `featuredOrder Int?` — drives homepage featured-speakers grid
- `EventSponsor.isFeatured Boolean @default(false)` — pins to top of marquee

## K. Speaker & sponsor profiles

```
model SpeakerProfile {          // one per human, reusable across events/years
  id          String @id @default(cuid())
  clerkUserId String? @unique
  firstName   String
  lastName    String
  title       String?
  company     String?
  bio         String?
  photoUrl    String?
  linkedinUrl String?
  xHandle     String?
  websiteUrl  String?
  cfpSubmissions CfpSubmission[]   // add speakerProfileId? to CfpSubmission
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
}
```

`Sponsor` gains: `blurb String?` (card-length), `descriptionLong String?`, `tagline String?`. CFP acceptance auto-creates/links a SpeakerProfile; `Session` speaker fields become a denormalized cache of it.

## L. Asset deadlines (generalizes phantom SpeakerDeadline)

```
model AssetDeadline {
  id              String @id @default(cuid())
  eventId         String
  ownerType       DeadlineOwner   // SPEAKER | SPONSOR | PARTNER
  cfpSubmissionId String?
  eventSponsorId  String?
  communityPartnerId String?
  assetKind       AssetKind       // SLIDES|HEADSHOT|BIO|AV_NEEDS|TRAVEL|CONFIRMATION|LOGO|BLURB|BOOTH_GRAPHIC|ATTENDEE_LIST|CONTRACT|CUSTOM
  label           String?
  dueDate         DateTime
  status          DeadlineStatus @default(PENDING) // PENDING|SUBMITTED|APPROVED|OVERDUE
  submittedUrl    String?
  submittedAt     DateTime?
  approvedBy      String?
  remindersSent   Int @default(0)
  createdAt       DateTime @default(now())
}
```

Reminders at 7/3/1 days via Inngest (email always; SMS when opted in). Replaces `api/comms/ticklers` cron. `SpeakerDeadline` is not created; the untracked ticklers route is rewritten against AssetDeadline.

## M. Sponsor-attached attendees (roster)

```
model SponsorRosterEntry {
  id             String @id @default(cuid())
  eventSponsorId String
  firstName      String   // required
  lastName       String   // required
  company        String   // required
  title          String   // required
  email          String   // required, validated
  status         RosterStatus @default(INVITED) // INVITED|REMINDED|REGISTERED|DECLINED
  registrationId String? @unique
  claimToken     String @unique @default(cuid())
  invitedAt      DateTime @default(now())
  lastRemindedAt DateTime?
  reminderCount  Int @default(0)
  @@unique([eventSponsorId, email])
}
```

Roster size capped by `SponsorTier.ticketsIncluded` (overflow requires admin approval or paid registration). Claim link pre-fills registration; completion links back and flips status. Auto-reminders +3d/+7d then stop; sponsor manual re-send rate-limited to 1/person/week.

## N. Community partners + delegated profile editing

```
model CommunityPartner {
  id          String @id @default(cuid())
  eventId     String
  name        String
  logoUrl     String?
  blurb       String?
  description String?
  websiteUrl  String?
  linkedinUrl String?
  xHandle     String?
  isPublished Boolean @default(true)
  displayOrder Int @default(0)
  members     CommunityPartnerMember[]
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
}

model CommunityPartnerMember {   // leadership attaches someone to maintain the profile
  id          String @id @default(cuid())
  partnerId   String
  email       String
  role        PartnerMemberRole @default(EDITOR) // LEADER | EDITOR
  clerkUserId String?          // set when invite is claimed
  inviteToken String @unique @default(cuid())
  invitedBy   String
  claimedAt   DateTime?
  @@unique([partnerId, email])
}
```

Partners get a public directory section (like sponsors, unpaid tier). LEADERs can invite/remove EDITORs; both edit the partner profile through the same service layer (audited like every other write). Partner assets (logo, blurb) can carry AssetDeadlines via `ownerType PARTNER`.

## O. Organization home + multi-event showcase (added 2026-07-17, later session)

```
model OrgSettings {        // singleton — the organization behind all events
  id            String @id @default(cuid())
  name          String            // "Example Conf"
  tagline       String?           // "Your Launchpad for AI in Business"
  logoUrl       String?
  heroHeadline  String?
  heroSubhead   String?
  heroImageUrl  String?
  themeTokens   Json?             // org-level default theme (Launchpad)
  newsletterEmbed String?         // ESP form embed/id
  linkedinUrl   String?
  xHandle       String?
  youtubeUrl    String?
  footerLinks   Json?
}
```

IA: `/` = org home (hero, save-the-date for next event, value props, FAQ, newsletter CTA). `/[eventSlug]` = event sites; year slugs (`/2026`) act as the archive showcase (COMPLETED events render recap-mode: speakers, sessions w/ slides + recordings, sponsors, testimonials). `/organizer` = admin console (renamed from `/admin`; redirect kept).

## P. Roles, permissions & badges

- Clerk OAuth (Google/Microsoft/GitHub/LinkedIn) for ALL member types — attendees, speakers, sponsors, partners, organizers.
- `EventRole` model: `eventId`, `clerkUserId`, `role (OWNER|ADMIN|STAFF|REVIEWER|SPEAKER|SPONSOR|PARTNER|ATTENDEE)`, granted/revoked by, timestamps — per-event permission grid managed in `/organizer` (permissions interface), synced to Clerk metadata for middleware checks.
- `BadgeTemplate` per event + role class (ATTENDEE|SPEAKER|SPONSOR|ORGANIZER): design tokens (color band, label), fields shown. Badge render = server-generated PDF/PNG per registration: name, company, title, role band, QR (existing `Registration.qrCode`). Bulk export for pre-print + single on-demand render at check-in.

## Q. SEO/AEO settings

```
model SeoSettings {       // one per page/entity; falls back to auto-generated defaults
  id          String @id @default(cuid())
  eventId     String?      // null = org-level pages
  path        String       // "/", "/2026", "/2026/speakers/jane-doe", "/go/linkedin-mar"
  title       String?
  description String?
  canonicalUrl String?
  ogImageUrl  String?
  schemaType  String?      // Event | Person | Organization | FAQPage | ...
  schemaOverrides Json?    // merged into auto-generated JSON-LD
  noindex     Boolean @default(false)
  @@unique([path])
}
```

Auto-generated defaults: Event JSON-LD on event pages, Person on speaker pages, Organization on org home, FAQPage on FAQ, BreadcrumbList everywhere; per-page overrides via `/organizer` SEO panel. Sitemap + OG images generated per entity.

## R. Campaign landing pages

```
model CampaignPage {      // conversion-optimized ad landing pages — a setting, not code
  id          String @id @default(cuid())
  eventId     String
  slug        String       // /go/[slug]
  headline    String
  subhead     String?
  heroImageUrl String?
  ctaText     String @default("Get Tickets")
  ctaTarget   String       // ticket type or URL
  sections    Json         // ordered blocks: social proof, speakers subset, countdown, FAQ subset
  utmDefaults Json?
  variant     String?      // A/B variant key
  discountCodeId String?   // auto-applied
  isActive    Boolean @default(true)
  @@unique([eventId, slug])
}
```

Conversions tracked as Umami goals per campaign slug.

## S. Analytics (Umami)

No schema. Env: `NEXT_PUBLIC_UMAMI_SCRIPT_URL`, `NEXT_PUBLIC_UMAMI_WEBSITE_ID`. Script in root layout; custom events: `register_click`, `ticket_purchase`, `newsletter_signup`, `sms_opt_in`, `campaign_cta` (per campaign slug), `slides_download`, `recording_play`. Self-host Umami on Vercel + Neon or use Umami Cloud — decision at Phase 2.

**PostHog** (added 2026-07-17) complements Umami: Umami = lightweight public-site stats; PostHog = product analytics for the "bulletproof experience" work — registration/checkout funnels with drop-off analysis, session replay on errors (see exactly what an attendee hit), error tracking, and A/B experiments (campaign-page variants ride PostHog experiments instead of hand-rolled). Env: `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST`. Load via next/script afterInteractive (INP budget); mask PII in replays (PostHog autocapture masking on inputs); respect a cookie-consent gate; identify users only post-login with Clerk id, never phone numbers. Server-side capture for money events (ticket_purchase) so ad-blockers don't hole the funnel.

## T. Media, notes, KB, integrations (added 2026-07-17, later session)

```
model PhotoAlbum {   // per event/year: staged archives + highlights
  id        String @id @default(cuid())
  eventId   String
  title     String        // "Example Conf 2026 — Day 1"
  description String?
  coverUrl  String?
  isPublished Boolean @default(false)
  displayOrder Int @default(0)
  photos    Photo[]
}

model Photo {
  id        String @id @default(cuid())
  albumId   String
  fileUrl   String        // re-encoded, EXIF-stripped (GPS/PII), no SVG
  caption   String?
  credit    String?
  source    PhotoSource   // STAFF | ATTENDEE
  submittedBy String?     // registrationId for attendee submissions
  status    ReviewStatus @default(PENDING)  // attendee uploads require staff approval; staff uploads auto-approve
  moderatedBy String?
  createdAt DateTime @default(now())
}

model StaffNote {   // internal notes on any profile — staff/admin only, never public
  id         String @id @default(cuid())
  entityType String   // registration | speakerProfile | sponsor | communityPartner | scholarship
  entityId   String
  body       String
  authorId   String
  createdAt  DateTime @default(now())
  // edits append, never overwrite (audit-friendly); rendered newest-first
}

model KbArticle {  // knowledge base backing the support chatbot + help center
  id        String @id @default(cuid())
  eventId   String?   // null = org-wide
  title     String
  body      String    // markdown
  category  String?
  isPublished Boolean @default(true)
  displayOrder Int @default(0)
  updatedAt DateTime @updatedAt
}
```

- `Registration` gains `dietaryPreferences String[]` + `dietaryNotes String?` (collected at registration; catering report in `/organizer` aggregates counts; treated as sensitive PII — excluded from exports by default, in the PII deletion path).
- `Testimonial` gains `speakerProfileId?` / display-on-profile toggle: members can submit a testimonial from their own profile page (same moderation queue as SMS testimonials) and approved ones can render on their public profile.
- `EventRole` roles list gains `READ_ONLY` — a read-only administrator who can view the entire `/organizer` back-end (including dashboards and logs) but has no mutations; enforced in the service layer, not just UI.
- **SupportChat escalation** gains: on escalation, generate an email inquiry (Resend, to event support address, full transcript) AND a Monday.com item (board/group configurable per event; env `MONDAY_API_TOKEN`, `MONDAY_BOARD_ID`) with contact info + topic + transcript link. Chatbot grounds on `KbArticle` + `FaqItem` + event data (existing agent context pattern).
- **Integrations** (per-event settings page): Beehiiv (ESP provider exists — surface list/automation pick in UI), Monday.com (CRM tickets + optional volunteer sync, also specified in `docs/marketing-site-and-profiles-spec.md`), Meetup.com (pull the group's upcoming meetups onto the org home / community page; Meetup API access is limited — fall back to ICS/RSS ingestion), generic outbound webhooks (§G) for other CRMs.

## U. Speaker notification & social cards

- **Speaker confirmation flow**: on CFP acceptance, speaker gets a notification (email; SMS if opted in) with a required-profile checklist — email, title, bio, and social links (LinkedIn/X/website) are REQUIRED before status flips to CONFIRMED; enforced by Zod on the speaker portal form. Missing fields become AssetDeadlines (BIO, HEADSHOT) with the standard 7/3/1 reminder cadence.
- **Speaker cards**: server-generated social share images (1200×630 OG + 1080×1080 square) from SpeakerProfile + session data — photo, name, title/company, talk title, event branding (Launchpad theme tokens). Generated via @vercel/og (satori); downloadable from the speaker portal ("Share that you're speaking!") and used as the speaker page's OG image. Same generator later serves sponsor cards and session cards.

## V. Booth selection map

```
model BoothSpace {   // sponsor-pickable expo inventory drawn on a venue map
  id            String @id @default(cuid())
  eventId       String
  venueMapId    String        // the expo floor plan image
  boothNumber   String
  geometry      Json          // {x,y,w,h} or polygon, percentage coords on the map image
  sizeLabel     String?       // "10x10"
  tierIds       String[]      // which sponsor tiers may pick this space
  status        BoothStatus @default(AVAILABLE) // AVAILABLE|HELD|ASSIGNED|BLOCKED
  eventSponsorId String? @unique
  heldUntil     DateTime?     // 30-min hold while sponsor confirms
  price         Int?          // optional upcharge
}
```

Admin draws booth rectangles over the uploaded expo map (`/organizer` editor); sponsor portal shows the interactive map filtered to their tier — click → 30-min hold → confirm → ASSIGNED (writes `EventSponsor.boothNumber/boothLocation`, which the attendee-facing sponsor page and venue map already display). Concurrency-safe: holds are transactional; expired holds auto-release via Inngest.

## W. Check-in kiosk + badge printing

No new models beyond §P badges; kiosk is a mode, printing is a driver.

- **Kiosk mode** (`/organizer/checkin/kiosk`): full-screen tablet UI, locked to one event, staff-PIN to exit. Flow: QR scan (camera) or name/email search → confirm identity → check in (existing `Registration.checkInAt` + `qrCode`) → print badge → "Welcome!" reset. Works offline-first (queued check-ins sync on reconnect); walk-up path opens registration with on-the-spot payment (Stripe Tap to Pay later; link/QR to checkout now).
- **Badge printing — same class of hardware Eventbrite-style check-in apps use**: Brother QL-series thermal label printers over Wi-Fi — QL-820NWB (recommended; Wi-Fi + Bluetooth + Ethernet) or QL-810W. Media: 62mm continuous (DK-2205) or 60×86mm die-cut (DK-1234, ≈2.3×3.4in) — the de-facto standard across Guest Manager, Eventify, run.events; Eventbrite Organizer likewise prints via Brother QL/Star hardware. Wi-Fi lets 2–4 tablets share one printer; Bluetooth is 1:1; AirPrint/USB-only models (QL-800) don't work for this pattern.
- **Implementation**: render badge (from §P BadgeTemplate: name, company, role band, QR) → raster to the label size → Brother's SDK/IPP driver from a tiny local print-bridge, or generate print-ready PDF per label as fallback for any printer. Full-sheet pre-print export (Avery/4"x6") remains for events without thermal printers.

## X. Lead systems & lead sync (added 2026-07-17, prod-setup session)

```
model Lead {                       // any captured lead: booth scan, campaign form, chatbot, newsletter
  id            String @id @default(cuid())
  eventId       String
  eventSponsorId String?          // set for booth-scan leads (owned by that sponsor)
  source        LeadSource        // BADGE_SCAN | CAMPAIGN_PAGE | CHATBOT | NEWSLETTER | MANUAL
  registrationId String?          // when the lead is a known attendee
  firstName     String?
  lastName      String?
  email         String?
  company       String?
  title         String?
  phone         String?
  notes         String?           // booth staff notes
  rating        Int?              // 1–5 booth-staff qualification
  consentAt     DateTime?         // attendee consented to share with this sponsor (badge scan = explicit consent step)
  campaignSlug  String?
  utm           Json?
  createdAt     DateTime @default(now())
}

model LeadSyncTarget {             // where leads flow; per event or per sponsor
  id            String @id @default(cuid())
  eventId       String
  eventSponsorId String?          // null = organizer-level target
  provider      LeadSyncProvider  // HUBSPOT | WEBHOOK | MONDAY | BEEHIIV | CSV_EXPORT
  config        Json              // encrypted (SECRETS_ENCRYPTION_KEY): tokens, portal ids, field mapping
  filterSources String[]          // which LeadSource kinds to deliver
  isActive      Boolean @default(true)
  lastSyncAt    DateTime?
}

model LeadSyncDelivery {           // per-lead delivery log w/ retries (Inngest)
  id           String @id @default(cuid())
  leadId       String
  targetId     String
  status       CommStatus @default(PENDING)  // reuse enum
  attempts     Int @default(0)
  lastError    String?
  deliveredAt  DateTime?
  @@unique([leadId, targetId])
}
```

Flow: lead created → DomainEvent `lead.captured` → Inngest fans out to active targets (retries w/ backoff, dead-letter surfaces in /organizer). Sponsors configure their own target in the sponsor portal (their HubSpot/webhook), organizers configure event-level targets. CSV export always available (no lock-in principle).

## Y. Feature flags

`Event.features Json` + org defaults in `OrgSettings.features` — one `/organizer → Features` page of toggles, checked server-side via `isEnabled(event, 'sms_suite')`. Initial flags: sms_suite, attendee_directory, photo_sharing, testimonials, booth_picker, booth_traffic_toolkit, kiosk_checkin, chatbot, campaign_pages, community_partners, group_registration, incident_reporting, gamification, lead_sync, meetup_feed. Off = feature invisible in UI, its routes 404, its jobs no-op. Env vars gate capability (bootstrap doctor); flags gate product exposure — both must be on.

## Z. Code of Conduct + incident reporting w/ staff group text

- CoC already exists (`Event.codeOfConduct`) → public `/[eventSlug]/code-of-conduct` page, footer link, required checkbox at registration and CFP.

```
model Incident {
  id          String @id @default(cuid())
  eventId     String
  channel     IncidentChannel   // WEB | SMS
  reporterName  String?         // anonymous allowed
  reporterPhone String?
  reporterEmail String?
  location    String?
  body        String
  severity    IncidentSeverity @default(UNTRIAGED) // UNTRIAGED|LOW|URGENT
  status      IncidentStatus @default(OPEN)        // OPEN|ACKNOWLEDGED|RESOLVED
  assignedTo  String?
  resolutionNotes String?       // staff-only
  createdAt   DateTime @default(now())
  acknowledgedAt DateTime?
  resolvedAt  DateTime?
}

model StaffAlertRoster {         // who gets the group text, when
  id        String @id @default(cuid())
  eventId   String
  clerkUserId String
  phone     String              // E.164
  onDutyFrom DateTime?
  onDutyTo   DateTime?
  isActive  Boolean @default(true)
}
```

Flow: report via web form (anonymous-capable, on the CoC page) or SMS keyword (text REPORT → router switches `awaitingContext` to incident intake) → Incident row → **immediate group SMS to all on-duty StaffAlertRoster members** ("CoC incident #47, Expo Hall — first to reply CLAIM 47 takes it"), reply CLAIM assigns + acknowledges; escalation re-pings if unacknowledged in 5 min. All access staff-only + audited; PyCon/DevOpsDays procedure pattern.

### X.1 Lead capture app (phones, minimum friction)

**PWA, not an app-store app**: `/scan` route, installable to home screen, works in any phone browser — zero install friction for booth staff. Camera QR scanning via `BarcodeDetector`/getUserMedia (jsQR fallback for iOS Safari), offline-first (IndexedDB queue, syncs when connectivity returns — expo-hall WiFi is unreliable), one-tap notes + 1–5 rating after scan. Access: sponsor portal generates magic links per booth-staff phone (`BoothStaffToken` — no account creation at the booth); scans attribute to that sponsor + staffer. Attendee consent: first scan shows "Share your contact with <Sponsor>?" on the staffer's screen for verbal yes + tap, recorded in `Lead.consentAt`; attendees can revoke in their profile.

## AA. Sponsor contracts + benefits (added 2026-07-17, sponsor session)

```
model SponsorContract {
  id             String @id @default(cuid())
  eventSponsorId String
  title          String              // "Example Conf 2027 Gold Sponsorship Agreement"
  documentUrl    String?             // uploaded PDF, or generated from template
  templateBody   String?             // markdown template w/ merge fields (tier, price, benefits)
  status         ContractStatus @default(DRAFT) // DRAFT|SENT|SIGNED|COUNTERSIGNED|VOID
  signerName     String?
  signerTitle    String?
  signerEmail    String?
  signedAt       DateTime?
  signatureIp    String?
  signedPdfUrl   String?             // immutable stamped copy stored on sign
  countersignedBy String?
  countersignedAt DateTime?
  sentAt         DateTime @default(now())
}

model SponsorBenefit {                // instantiated from tier defaults, per sponsor
  id             String @id @default(cuid())
  eventSponsorId String
  name           String              // "Logo on main stage screen", "4 conference passes"
  description    String?
  quantity       Int?
  status         BenefitStatus @default(PENDING) // PENDING|IN_PROGRESS|DELIVERED|WAIVED
  dueDate        DateTime?
  deliveredAt    DateTime?
  evidenceUrl    String?             // photo/link proving delivery
  visibleToSponsor Boolean @default(true)
  displayOrder   Int @default(0)
}
```

- **E-sign flow**: admin generates contract from a tier template (merge fields: sponsor, tier, price, benefits list) or uploads a PDF → sponsor signs in their portal via click-wrap (typed name + title + "I agree" + timestamp + IP, stamped into an immutable PDF) — valid under ESIGN/UETA and avoids per-envelope DocuSign fees; DocuSign/Dropbox Sign integration is a later LeadSyncTarget-style provider option. Payment can be gated on SIGNED (`EventSponsor.paid` flow). Unsigned contracts get the standard 7/3/1 AssetDeadline reminders.
- **Benefits outline on the sponsor's logged-in page**: tier benefits auto-instantiate as SponsorBenefit rows; the sponsor portal shows "What you get" with per-item delivery status/evidence; admin side is the fulfillment checklist (the review research flat says dropped benefits are what costs renewals). Benefit delivery states feed the sponsor ROI report.

## AB. Virtual booths

No new model needed beyond fields: `EventSponsor.virtualBooth Json` (feature-flagged `virtual_booth`):

```
{ introVideoUrl,            // YouTube/Vimeo embed (uploads later via UploadThing video)
  gallery: [{url, caption}],
  links: [{label, url}],    // demo, docs, careers
  resources: [{label, fileUrl}],   // PDFs — same upload validation rules
  meetingUrl,               // Calendly-style external link or our 1:1 scheduler (R-4)
  leadFormEnabled: true }
```

Virtual booth renders as an expanded section of the sponsor's public page: video hero, gallery, links, resources, and an embedded **lead-capture form** ("Get a demo" — name, email, company, note) creating `Lead` rows with `source: VIRTUAL_BOOTH` that flow through the sponsor's LeadSyncTarget like badge scans. Visible year-round (archive mode keeps it), giving remote/post-event traffic the same funnel as the expo floor. Sponsor edits it in their portal; all writes audited.


## AC. AI inquiry analysis (added 2026-07-17)

Uses the existing `ANTHROPIC_API_KEY` — no new key needed (one env var powers the chatbot AND analysis). Every inbound inquiry (chatbot escalation, contact form, inbound SMS reply that the router can't classify, incident report) gets an async analysis pass (Inngest, non-blocking): category, sentiment, urgency, one-line summary, suggested reply draft. Stored on the inquiry record (`SupportChat.topic/sentiment` fields already exist — extend with `urgency`, `summary`, `suggestedReply`); rendered in the `/organizer` unified inbox where staff approve/edit the draft before sending (human always in the loop — drafts are never auto-sent). Weekly digest: inquiry themes + volume trends → flags FAQ/KB gaps ("14 people asked about parking — add a KB article"). Feature flag: `ai_inquiry_analysis`.

## AD. Health & technical status (added 2026-07-17)

- **`/api/health`** (unauthenticated, cheap): `{status, db, version, uptime}` — for uptime monitors and Vercel checks.
- **`/api/health/deep`** (CRON_SECRET or admin): live connectivity probes — DB latency, Twilio (fetch account), Stripe (balance ping), Resend (domain status), Inngest (last heartbeat), Clerk (JWKS reachable), UploadThing — plus operational gauges: pending reminders due in next 15 min, Inngest dead-letter count, webhook failure rate (last hour), SMS error rate, oldest unmoderated item.
- **`/organizer/health`** renders it: green/amber/red per service, env-config status (runtime twin of `npm run bootstrap`), last deploy, migration status, queue depths, recent job failures with retry buttons. Amber/red states can notify staff (existing group-text rails).

### X.1 amendment — lead-capture authentication (F-39, hardened)

`BoothStaffToken`: short-lived signed JWT (24h, event-day scoped), issued from the sponsor portal per staff phone number, bound to (eventSponsorId, eventId), revocable (jti denylist), single active session per token, optional device binding on first use. `/scan` refuses without a valid token; server re-validates on every batch sync (offline queue replays are idempotent by (jti, qrCode, capturedAt)). Rate limit 30 scans/min/token with anomaly alerts. Organizer roles may also scan via their Clerk session (no token needed). All issuance/revocation audited.

## AE. Conference socials + on-site info (added 2026-07-17, final)

- `Event` already has `xHandle`, `linkedinUrl`, `hashtag` — extend with `socials Json` ({youtube, instagram, bluesky, mastodon, tiktok, discord/slack community}) and `hashtags String[]` (primary + track/day tags). Rendered: footer + event header icons, share buttons pre-filled with hashtags (speaker cards, session pages, "I'm attending" share), OG tags. Optional hashtag wall on the event page embedding recent posts (feature flag `social_wall`; API-availability dependent — X API is paid, start with "share" out-links + curated embeds).
- **Wi-Fi + on-site info in the attendee experience** (`Venue.wifiNetwork/wifiPassword` exist): "My Schedule" PWA gets an event-day info card — Wi-Fi (tap-to-copy password), venue address/maps link, emergency contact, code of conduct link, help desk location. Shown only to registered attendees, only when the event is live (feature flag `onsite_info`); included in the day-of welcome SMS ("Wi-Fi: ExampleConf-2027 / pw in app").

### AD.1 Configuration panel — required vs optional services

`/organizer/settings/services` (part of the health page family; same probe data, config-focused view). Grouped exactly as `scripts/bootstrap.ts` classifies them — one source of truth:

**Required (platform will not run without):**
| Service | Purpose | Vars |
|---|---|---|
| Neon Postgres | database | DATABASE_URL |
| App URL | links/ICS/OG/sitemaps | NEXT_PUBLIC_APP_URL |

**Required in production (dev fallback exists):**
| Clerk | auth/OAuth/roles | NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, CLERK_SECRET_KEY |
| Stripe | payments + webhooks | STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET |
| Resend | transactional email | RESEND_API_KEY |
| Secrets | cron guard + tenant-secret encryption | CRON_SECRET, SECRETS_ENCRYPTION_KEY |

**Optional (feature-gated — flag §Y + env; feature hides when unconfigured):**
| Twilio | SMS suite | TWILIO_* | flag `sms_suite` |
| Inngest | reminders/jobs/lead delivery | INNGEST_* | required once any scheduled feature is on |
| Anthropic | chatbot + inquiry analysis | ANTHROPIC_API_KEY | flags `chatbot`, `ai_inquiry_analysis` |
| UploadThing | maps/photos/assets/booth files | UPLOADTHING_TOKEN | upload features |
| Umami | site stats | NEXT_PUBLIC_UMAMI_* | — |
| PostHog | funnels/replay/experiments | NEXT_PUBLIC_POSTHOG_* | — |
| Beehiiv/Kit/Mailchimp | newsletter sync | provider keys | per-event ESP setting |
| Monday.com | support tickets/CRM | MONDAY_* | escalation target |
| HubSpot | lead sync | HUBSPOT_ACCESS_TOKEN | lead targets |

Panel behavior: each row shows configured/unconfigured (env presence — values never displayed, masked like Twilio creds per the original decision), probe status (green/red from §AD deep health), which features it unlocks, and a "setup instructions" link into the runbook section (docs-as-data help, F-24). Unconfigured optional service = its features show a "requires setup" state in the flags page instead of silently vanishing.
