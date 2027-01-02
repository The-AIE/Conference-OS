# Operations, projects, integrations, and administration how-to

This chapter explains event projects, teams, reports/readiness, navigation,
integrations, data requests, site administration, Demo Mode, and AI-agent
access. It is for authorized organizers and instance operators; individual
accounts see only the actions their permissions allow.

## Understand event and site scope

Event routes under `/organizer/events/<event-slug>` change one event. Site
administration under `/organizer/admin` can affect the installation, provider
status, or access model across events. Confirm both the event and the permission
boundary before every configuration change.

The presence of a page is not authority to perform a secret, billing, legal,
schema, destructive-production, or outward-facing action. Those operations keep
their explicit owner and operator gates.

## Search organizer records without crossing event boundaries

1. Open **Organizer search** and choose the event whose records you need.
2. Enter a narrow name, email, title, organization, or other reliable term.
3. Review the result type before opening it; sessions, registrations, sponsors,
   CFP submissions, expenses, and vendors can share similar names.
4. Confirm the event name again on the destination record before taking action.
5. Refine or clear the query rather than assuming that no result means no record
   exists.

Search is deliberately event-scoped. Do not copy private results into another
event or broaden access merely to make cross-event discovery easier.

## Search within one event

1. Open **Search** inside the intended event workspace.
2. Enter a narrow name, email, title, organization, or other reliable term.
3. Review the result type before opening it; sessions, registrations, sponsors,
   CFP submissions, expenses, and vendors can share similar names.
4. Confirm the event name and source record on the result before taking action.
5. Refine or clear the query rather than assuming that no result means no record
   exists.

This search never crosses the current event boundary. Return to Organizer
search only when you need to choose a different event first.

## Run the event overview and readiness checklist

1. Open the event workspace root.
2. Review the current registration, attendance, program, budget, and readiness
   signals.
3. Open every incomplete or warning item and inspect its source record.
4. Assign an owner and due date through the appropriate project or CRM task
   workflow.
5. Recheck the overview after the underlying work is saved.

![ConferenceOS organizer event overview](../../public/help/images/1.0/organizer-event-overview.jpg)

_Figure 1 — The overview summarizes current event data; it is an operational
starting point, not proof that every launch requirement has been reviewed._

A warning is not automatically a blocker, and a green summary is not evidence
for external requirements ConferenceOS cannot observe.

## Moderate reviews across events

1. Open **Reviews** in the sitewide organizer navigation.
2. Filter by event, moderation status, and rating before reviewing a record.
3. Read the complete conference review or testimonial in its event context.
4. Approve only content suitable for the intended public use; reject content
   that violates policy or cannot be attributed safely.
5. Highlight a review only after its moderation status and event are correct.
6. Recheck the affected public or recap surface after saving.

Review moderation does not grant permission to disclose private attendee data
or reuse a quote outside its approved context.

## Manage event projects and team assignments

Use **Operations → Projects** for bounded event work that needs status, dates,
tasks, and ownership beyond a single CRM follow-up.

1. Create a project with a specific outcome, event, owner, and target date.
2. Add tasks small enough to complete and verify.
3. Assign only event members who need the work and data.
4. Update task and project state as work changes.
5. Use **Projects → Team** to review event assignments and remove stale access.
6. Close the project only after its outcome, not merely its task count, is
   verified.

Project assignment does not automatically grant site-admin, finance, support,
or check-in permissions. Manage access through the supported membership model.

## Configure the public navigation

1. Open **Operations → Navigation**.
2. Review event-header items and footer columns.
3. Add, label, reorder, hide, or remove only links that belong to this event.
4. Prefer event-local routes for ConferenceOS features and approved HTTPS URLs
   for external destinations.
5. Test every result signed out and on mobile.

Navigation controls discovery, not record visibility. A link to a protected
route remains protected, while deleting a link does not delete its destination.

## Configure sitewide navigation

Use **Site Admin → Navigation** for links that appear outside a single event.

1. Identify whether the item belongs in the site header or a named footer
   column.
2. Use a concise label and an approved internal route or HTTPS destination.
3. Order the item relative to the other installation-wide links.
4. Save, then test the home page and another non-event page signed out.
5. Verify the result on desktop and mobile and confirm that legal links still
   point to their intended documents.

Sitewide navigation affects every event hosted by the installation. It does not
replace event-level navigation and does not make a protected route public.

## Configure event integrations

1. Open **Operations → Settings**, then select the named provider section,
   such as **Slack** or **Discord**. For site-wide provider setup, open
   **Site Admin → Integrations** instead.
2. Read the displayed provider status before enabling event-level behavior.
3. Configure non-secret mapping such as account, list, channel, board, or
   trigger only for the current event.
4. Run the least-destructive available connection test.
5. Verify the provider-side result without printing or copying credentials.
6. Document which system is authoritative and how failures are handled.

Saving event integration settings preserves recognized settings from the other
editors. A partial save also preserves fields it omits; submit an empty value to
clear a field. Clearing all field mappings stores an empty list, clearing both
signup flow selections removes routing, and blank CFP tags restore the default.
Saving configuration does not change whether the integration is enabled; a new
integration starts disabled.

Credentials stay in the deployment or provider's secret-management surface.
An unconfigured integration must degrade safely and must not be described as
active.

## Review site integration status

1. Open **Site Admin → Integrations**.
2. Read the provider's configured, unavailable, or attention-required state.
3. Open the dedicated provider page only when the installation owner has
   authorized configuration work.
4. Use a status or connection test that does not send customer-facing content.
5. Return to the integration hub and confirm the displayed state changed as
   expected.

The status page does not reveal secret values and does not authorize creating
accounts, changing billing, rotating credentials, or enabling outbound sends.

## Configure Slack or Discord notifications

1. Confirm the site operator has configured the provider credential.
2. In event Settings or Integrations, select the approved channel/server target.
3. Choose only the event triggers the destination should receive.
4. Send an approved test event.
5. Verify event name, link, content, and channel on the provider side.
6. Disable the integration if the channel changes or starts exposing event data
   to unintended members.

Notifications are copies outside ConferenceOS. Apply the destination's access
and retention rules to the data they contain.

## Operate continuing-education readiness

Use **Operations → CE readiness** when an event offers continuing education.

1. Review the program, attendance, provider/license, evidence, and certificate
   readiness sections.
2. Resolve each item through its authoritative event or operator workflow.
3. Verify attendance and eligibility before any certificate or credit outcome.
4. Keep a documented N/A case only when the event genuinely does not require
   that item.

ConferenceOS must not invent a license writer or claim a regulated credential
is complete merely to exercise a technical workflow.

## Handle compliance data requests

Authorized site operators can use `/organizer/compliance/data-requests` for
supported privacy requests.

1. Verify the requester's identity through the operator's approved process.
2. Record request type, scope, receipt time, jurisdictional deadline, and owner.
3. Use the supported export, correction, restriction, or deletion workflow.
4. Review the result for event and identity scope before release or execution.
5. Record completion evidence without putting exported personal data into an
   issue, chat, screenshot, or public log.

New export and erasure bookkeeping stores keyed subject references, bounded counts,
and fixed failure reasons. It does not store the submitted email or raw exception
text. `DATA_SUBJECT_ERASURE_KEY` is REQUIRED for erasure and export in every
environment before deployment. Without a usable key, both fail closed before
writing anything. The app can still boot; bootstrap classifies the key as a
feature requirement for erasure and export. The watchdog skips legacy plaintext
rows with reason `ERASURE_KEY_UNAVAILABLE` and continues recovering already-keyed
rows. Preserve the key to keep historical aliases discoverable.

The admin data-requests table shows the keyed ledger value (`dsr1.<hex>`) for
new rows, not an email. Use the request ID to correlate operational evidence.
Erasure now applies the declared owned-field policies across the coverage catalog.
Each pass rechecks ownership and volunteer waiver evidence in a Serializable
transaction before changing product data. Passes have a 60-second timeout,
three attempts on serialization conflicts, and a default limit of 5,000 discovered
rows, including ledger rows and receipts. Exceeding that limit fails closed with
`ERASURE_ROW_LIMIT_EXCEEDED`; an operator must investigate before retrying.

After each committed pass, a read-only RepeatableRead snapshot rediscovers product
rows, answers under erased registrations, and attributable historical evidence.
Completion requires every declared field and receipt to have reached its terminal
form. A pending snapshot triggers another pass, up to three cycles. A dirty third
snapshot records `ERASURE_VERIFICATION_INCOMPLETE` and FAILED; earlier committed
passes remain applied. Every ID freshly discovered in the verification snapshot
must be returned by its read. Rows retained only from earlier passes may have been
deleted. An omitted freshly discovered row, a failed read, changed ownership, or
a lost claim cannot produce a successful verification.

A separate ledger transaction commits COMPLETED with `data_subject.erasure_verified`
audit and domain evidence, including the verification time and pass number. Receipt
failure rolls back completion. This attests the verified snapshot: it does not block
later product submissions. Retrying performs fresh discovery; a clean rerun leaves
product aliases, capability tokens and timestamps unchanged while recording a new
request and receipts. A crash before a pass commit rolls back that pass. A crash
after it leaves the committed changes anonymized. Each completion receipt covers
only rows inspected in its own execution. Rows anonymized in earlier committed
passes of an interrupted execution may have lost their discovery selectors. Rows
anonymized by an earlier interrupted execution that are no longer discoverable
are not listed or re-verified by the completing execution and are absent from its
in-memory retained list. Rows anonymized in the completing execution's own passes
remain in its retained list and are re-verified after their selectors are cleared.
Rows that remain discoverable are inspected again and included in its retained
list for verification.
Retrying creates a new request record after the stale claim is retired;
it does not replay the earlier request ID or restore its in-memory projections.

Every new `data_subject.erasure_verified` audit receipt (`diff.coverageStatement`)
and matching domain receipt (`payload.coverageStatement`) quotes this statement,
including uninterrupted executions and no-op completions:

> This receipt covers only rows inspected in this execution. Rows anonymized by an earlier interrupted execution and no longer discoverable are not re-verified or listed here. Rows that remain discoverable are inspected again.

Financial values and relationship links are retained. Orders erase purchaser and
billing fields independently. Shared and configuration rows remain unchanged except
for the catalog's explicit owned-column policies. Waiver evidence requires manual
review. Selector-less rows are checked against committed projections during the run;
a restart cannot attribute newly reintroduced data on rows whose only selector was
removed. External processor deletion and name-only matching are outside this path.
Rows matched only by a request-supplied phone remain unchanged and are not pending
erasure. `PHONE_ONLY_ROWS_RETAINED` appears in the completion result, fixed operator
note and verified receipts; account-scope limitations remain reported alongside it.
Pass, verification and completion timeouts report `ERASURE_TRANSACTION_TIMEOUT`
when failure bookkeeping succeeds; otherwise the public result is `ERASURE_FAILED`.
Neither outcome establishes completion. Retained projections contain third-party
data and remain solely in trusted process memory.
After a failed erasure action, the page refreshes the ledger and keeps the
confirmation dialog open. Inspect the stored failure note before retrying:
earlier committed passes may already have changed the subject's data.

Export content itself remains subject data and needs the handling described above.

The catalog orchestrator distinguishes two fixed waiver failure notes. Before any erasure pass
commits, it records "Volunteer waiver acceptance requires manual review before erasure".
After a pass commits, it records "A volunteer waiver was found after erasure writes were committed; manual review required; erasure is partially applied."
Both require manual review and leave the request FAILED, never COMPLETED. The
second note means committed pass writes remain; failure does not undo them.

The catalog orchestrator reports account links outside verified ownership if a committed
pass or its clean verification snapshot observes them on a registration or CFP
submission that still matches the subject. This includes a link added after the pass
to a row anonymized for the same subject, because its anonymized mailbox still
matches. A row keyed to another subject whose Clerk link changes to an unverified
account no longer matches either subject anchor: the ownership check fails, the
request ends `FAILED` with `ERASURE_FAILED`, and no completed account-retention
result is recorded. Completion attests to its clean snapshot; later changes require
a fresh request.

Erasure admission checks provider-verified email ownership and requires a recognized operator ID; unavailable or ambiguous ownership refuses admission.
An unsupported provider ID permits an address-only claim with `UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY`. Verifying the account again does not change its identifier. Work with the operator to arrange a supported account identifier or provider integration before account-wide erasure; a verified-address retry remains address-only while the identifier is unsupported.
Verified addresses on one account share an active claim. Existing PROCESSING claims for any verified mailbox, including legacy null-key rows, block another mailbox's admission.
Ownership refresh, conflict checks, eligible retirement, and insertion share one Serializable transaction with a 60-second timeout; exhausted serialization retries leave admission unsuccessful, and the public erasure entry reports `ERASURE_FAILED`. An active-claim refusal means a conflicting claim was observed. Provider changes after the final ownership refresh are not ordered by PostgreSQL isolation; the real-PostgreSQL interleaving proof remains a layer 3 P6 requirement.
Claims with no progress for over 15 minutes are eligible for admission or watchdog retirement with failure evidence, which never verifies completion. Pause intake and drain older erasure/export workers before rollout; their address-only claims cannot enforce account-wide exclusion. Before rollback, pause new intake and drain new workers before restoring older writers.

Housekeeping leaves PROCESSING rows unchanged. For other rows it preserves progress timestamps, keys plaintext subjects, and invalidates export pointers without deleting external files; unrecognized historical requester IDs become `unknown`.
Legacy plaintext notes and notes outside the fixed allowlist become “Historical request evidence retained; personal details removed.” Already-keyed rows preserve known notes, including waiver failures, completion counts, and retirement reasons.

`UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED` on its own means an address-matched registration or CFP submission linked to an account not verified for this request. Address-matched data was erased; account-keyed rows under other addresses, if any existed, were outside this erasure's scope. The code does not establish whether such rows exist. It appears in request notes, the audit receipt, and the completion result.
Submit the erasure as the operator for a mailbox verified for the linked account and accepted by this screen's email validation. Provider verification alone does not guarantee acceptance: a quoted mailbox containing spaces, for example, is rejected. If rejected, try another verified mailbox of the same account; if none passes, stop and escalate to the operator responsible for the provider integration. An anonymized alias cannot be verified; use a real mailbox of that account. If no mailbox is verified, ask the subject to verify one in the identity provider first. Retrying an unverified address or alias leaves any account-keyed rows under other addresses outside scope. Signing in alone does not establish ownership in this operator flow. With a supported account identifier, an accepted verified retry selects registrations and CFP submissions by that account ID, including rows under other addresses. Verified account IDs also select the catalog’s declared account-owned rows. Completion of the address-only request does not claim that any account-keyed rows under other addresses were erased.
For the combined reason `UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY`, rows keyed to the unsupported identifier require a supported account identifier or provider integration. Check whether any retained rows belong to a different linked account with a supported identifier; an accepted, verified mailbox of that account can select those rows. If necessary, ask the subject to verify a mailbox first; if the screen accepts none of that account’s verified mailboxes, stop and escalate.
Catalog passes canonicalize attributable historical erasure and export receipts before verification permits completion.

Subject email intake accepts at most 254 UTF-8 bytes in total, including stored
addresses with more than 64 bytes before `@`. Receipt discovery recognizes email
addresses next to Unicode prose.
For a mailbox containing no ASCII letters or digits, receipt lookup scans only
privacy process receipts; this can take longer than the indexed token lookup.
This fallback applies only to receipt lookup. Ordinary email selectors still run.

When supplying a phone for subject discovery, use a verified number with at
least seven digits after normalization. Punctuation does not count toward the
minimum; an invalid supplied phone rejects discovery instead of being silently
ignored. Punctuation and `00` variants normalize to the same digits. International
`+44…` and `0044…` forms match. Repeated `00` prefixes also normalize across
separators: `00 00 44 20 7946 0958` is fully redacted for subject `442079460958`. A 10-digit subject matches the same number prefixed with `1`.
Only an 11-digit subject explicitly supplied with `+1` or `%2B1` also
matches its 10-digit national form when that form stays unchanged by normalization.
For example, `+10055512345` does not expand to `0055512345` or `55512345`.
A bare 11-digit subject starting with
`1` is never reduced: `13812345678` does not match `3812345678`. This
directional rule also applies to indexed whole-column lookup. Leading `%2B`/`%2b` is decoded as plus. Other country
codes and trunk prefixes are not inferred. A shared or recycled number can identify more than one person, so review the matched records before proceeding.

Phone redaction and discovery compare spans of whole digit groups, joined by
hyphens or periods (ASCII or full-width), Unicode hyphen, en dash, minus sign,
parentheses (ASCII or full-width), or horizontal whitespace (including repeated
spaces, tabs, nonbreaking spaces, narrow nonbreaking spaces, and other Unicode
space separators). Leading `+`, URL-encoded `%2B`/`%2b`, and international `00`
prefixes use the same canonical digits. Adjacent numbers separated by whitespace
or parentheses remain independent candidates; commas, newlines, and sentence
punctuation also bound numbers. A digit group never splits, and a direct hyphen
or period continuation cannot be cut off: `0958.123` remains one number.
Letter-digit labels such as `v1.` before a phone do not extend that phone.
Unicode prose directly adjoining a phone does not extend its digit boundaries:
`電話5551234567です` becomes `電話[redacted]です`, and
`電話+819012345678` becomes `電話[redacted]` for subject `819012345678`.
ASCII letters and token punctuation (including `#` and `_`) still block a phone match: `#5551234567`, `phone_5551234567`, and `5551234567_cell` stay unchanged.
Attached `x` or `ext` extensions require ASCII or full-width digits (`5551234567x2`,
`5551234567ext.23`, `555-123-4567x２`); in free text and JSON, the complete attached phone and
extension are redacted together. Spaced extensions are not consumed:
`555-123-4567 x5551234567` becomes `[redacted] x5551234567`, retaining the
second copy. Whole-column lookup does not recognize extensions:
`555-123-4567x2` does not match subject `5551234567`. This syntax is
ambiguous in free text: a product code such as `SKU 1234567x2` is also redacted
for subject phone `1234567`. Longer same-width digit
groups and alphanumeric continuations still do not match a shorter subject phone.
Overlapping matches for multiple supplied phones redact their entire combined span.

Full-width labels and extension letters bound ASCII subject spans. They remain
token glue around folded full-width digit spans: `ＳＫＵ５５５１２３４５６７` and
`Ｖ５５５１２３４５６７ｘ` stay unchanged. Full-width extension letters are not consumed. Compact ASCII `+` and `%2B`/`%2b` retain their original
country-prefix boundaries. Run-level foreign-number protection requires an
ASCII plus encoding directly attached to an all-ASCII first digit group.
Spaced pluses, full-width `＋`, and mixed-width calling-code groups cannot
suppress a later subject span. A supported wide prefix alone cannot protect
later subject digits. Different-final-digit neighbours and complete compact
ASCII foreign numbers remain intact where the original ASCII matcher preserves them.
Full-width digits, hyphens, periods and parentheses, Unicode hyphen, en dash
and minus sign are recognized in free text and JSON; whole-column lookup still
uses ASCII digits. Complete ASCII subject spans retain their original boundaries
beside full-width digits and every recognized Unicode separator. Longer
all-full-width groups stay intact. Original ASCII matches remain eligible across
width transitions and Unicode punctuation: subject `1234567` turns
`+44 ５５５ 123 4567` into `+44 ５５５ [redacted]`. That span remains eligible after
supported, unsupported, short, zero, and four-or-more-digit prefixes.
Unicode punctuation joins complete digit groups without discarding intervening
full-width groups: subject `1234567` leaves `５５５－123－4567` and
`５５５．123．4567` unchanged, while subject `5551234567` erases either whole number.
Foreign-number protection is evaluated once per candidate within its tokenizer
view and cannot suppress a match in the original ASCII view.
A full-width plus glued between ASCII token glue and the subject digits still
allows those digits to be discovered and erased. Foreign-prefix protection
ends at raw digit 15 within each view; candidates ending after it still use the
existing boundary rules.
For subject `5551234567`, both `+44 555 123 4567` and `%2B44 555 123 4567`
stay unchanged. Spaced prefixes do not protect the local span, including at
the start of a new line. Spaced prefixes remain outside replacement spans:
the subject's `+ 1 555 123 4567` becomes `+ [redacted]`.
`Café+ 12 555 123 4567` becomes `Café+ 12 [redacted]`; the same rule applies
after punctuation and symbols.
A literal `(0)` directly after a plus-marked country group is optional even
when the plus is attached to Unicode prose, so the matching international
subject is still redacted.
Line breaks do not join a prefix to its digits or join digit groups:
`555-123-\n4567` stays unchanged. This boundary avoids combining unrelated
numbers on separate lines; review multiline values separately.
An explicit prefix blocks later starts while the digits from that
prefix through the candidate's end total at most 15 (one plausible E.164 number). Beyond 15 digits,
starts after whitespace or parentheses are allowed again: in
`+1 555 987 6543 555-123-4567`, the second number can match `5551234567`.
Leading `00` is still canonicalized within a tested span, but does not block
later starts. This deliberately favors erasure recall: for subject `5551234567`,
`0044 555 123 4567` becomes `0044 [redacted]`, while `+44 555 123 4567`
stays unchanged. NANP leading `1` is the exception: subject `5551234567`
matches all of `+1 555 123 4567`, `+15551234567`, `1-555-123-4567`,
`1 555 123 4567`, `1 (555) 123-4567`, and `%2B15551234567`, replacing the
entire number with `[redacted]`. Conversely, subject `+15551234567` or `%2B15551234567` matches
`555-123-4567`; bare subject `15551234567` does not. This equivalence applies to redaction and discovery, including
JSON values and keys. It never strips any other country code or splits a longer
same-width digit group. A literal `(0)` group directly after an explicit country-code
group is optional for matching, so `+44 (0) 20 7946 0958` matches either
`442079460958` or the literal digit sequence `4402079460958`. This also applies
to spaced and full-width plus forms, including prefixes with leading `00`.
A different final digit remains intact.
This trunk-prefix exception applies to free text and JSON;
whole-column phone lookup compares canonical digits with the same NANP leading-1
equivalence.

### Invoice links after erasure

Invoice links remain valid after subject erasure. `TicketInvoice.accessToken`
is retained with shared financial evidence because the purchaser, billing party,
and link holder may differ; erasure does not revoke their invoice access. The
link resolves the current retained invoice and billing data. Tokens are excluded
from subject export; invoice-access revocation is a separate authorized action.

### Coverage policies

The staged coverage catalog distinguishes a shared record from the subject's
own columns. For a session linked to the subject's verified Clerk account,
only the primary speaker's name, title, company, bio, photo, X handle and
LinkedIn URL are in the export policy; erasure also clears that account link.
Session titles, descriptions, organizer-authored blurbs and other speakers
remain outside that policy. For support cases matched by requester email,
the policy includes the requester's satisfaction score and comment, clears
the comment, and replaces the rating token without exporting it.

Connections and message blocks remain shared records. The export policy
includes only outgoing connection source/date and the subject's own block
creation dates. It excludes peer identifiers and incoming connections or
blocks. Erasure preserves those edges so it does not change shared contact
access or restore unwanted messages. Staff creator, reviewer, approver and
updater identifiers remain operator audit evidence, separate from subject
profile data. Erasure and export execute these catalog policies.

Identity verification, legal deadlines, exceptions, and destructive production
operations remain owner/operator responsibilities. A UI action is not legal
advice.

### Recover a missing, invalid, or mismatched DSAR index

After `prisma migrate deploy`, the controlled production migration runner checks
DSAR index presence, `pg_index.indisvalid`, and normalized `pg_get_indexdef`
definitions against the staged migrations through `scripts/dsar-index-validity.mjs`. A failed or interrupted concurrent build can
leave an invalid index behind. `CREATE INDEX CONCURRENTLY IF NOT EXISTS` does
not repair it: PostgreSQL skips the existing name, even when the index is invalid.
If a recovery stopped after `DROP INDEX CONCURRENTLY` succeeded but before
`CREATE INDEX CONCURRENTLY` started, the checker reports **missing**, not invalid.
Missing, invalid, and mismatched definitions need repair even if Prisma already
recorded the migration as applied. These repairs are operator actions; the
checker reads the catalog and does not drop or rebuild indexes.

For the **#325 retarget handoff**, inspect rehearsal and preview databases that
may have applied earlier versions of `20261127191001_dsar_receipt_tokens_1` and
`20261127191002_dsar_receipt_tokens_2`. Those migration files were edited in place
with `IF NOT EXISTS`; an already-existing unconditional receipt index is not
replaced by that statement. A valid index can therefore still have the wrong
expression or lack the committed action predicate. The definition check reports
that state by index name without printing the stored definition or row data.

Confirm the reported index's schema and name, then use a direct database
connection and its exact committed definition. Run each statement separately,
outside a transaction. This example uses the definition from
`20261127132345_dsar_coverage_indexes_1` with an explicit `public` schema qualifier:

```sql
DROP INDEX CONCURRENTLY IF EXISTS "public"."AttendeeConsent_clerkUserId_idx";
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AttendeeConsent_clerkUserId_idx"
  ON "public"."AttendeeConsent"("clerkUserId");
```

| Index state | Recovery action |
| --- | --- |
| Present but invalid | Fix the cause of the failed build, drop the invalid index concurrently, then execute the exact committed `CREATE INDEX CONCURRENTLY` statement. |
| Missing, including interruption after the drop | Resume at the exact committed `CREATE INDEX CONCURRENTLY` statement. There is no invalid index left to drop. |
| Present and valid, but definition mismatches | Drop the named index concurrently and recreate it from the exact committed statement, including its expression, collation, and predicate. |
| Present, valid, and matching | No index repair is needed; check Prisma's migration state below. |

Use the corresponding migration's exact index name and definition for sibling
coverage, email, phone, and receipt indexes. Reconcile Prisma separately:

| Prisma migration state | Recovery action |
| --- | --- |
| Failed | Repair the cause and index as above, then mark only that failed migration rolled back with `npx prisma migrate resolve --rolled-back <migration-directory>` and run `npx prisma migrate deploy`. The committed `IF NOT EXISTS` statement can safely skip the repaired, valid, definition-matching index. |
| Successfully recorded as applied | Execute the missing index's exact committed creation statement manually (or drop and recreate an invalid or mismatched index). `migrate deploy` will not replay an applied migration. Do not mark it rolled back or edit its migration record. |
| Not yet recorded | Run `npx prisma migrate deploy` to apply it. The runner checks index presence after migrations have been applied; a missing index fails the run at that point, rather than blocking migration deployment. Restore the missing index using its exact committed creation statement, then retry the runner. |

Use a checkout whose migration directory matches the intended migration payload.
With `DATABASE_URL` supplied securely for the target database, the standalone
read-only check is:

```bash
node scripts/dsar-index-validity.mjs
```

A missing, invalid, or mismatched index causes a nonzero exit. Retry the normal
migration runner after repairing the indexes and reconciling any failed Prisma
migration. An empty Prisma schema diff alone does not prove expression indexes
are present, valid, or definition-matching. For #325, retain the checkout SHA,
migration payload reference, affected index names, and checker outcome in the
operator handoff; omit connection strings and row data.


## Configure site identity and organization settings

1. Open **Site settings** and review the current organization name, public
   identity, contact information, branding, and installation defaults.
2. Change only fields whose installation-wide consequence you understand.
3. Preview public identity and branding on a signed-out page.
4. Confirm that event-specific branding still belongs to the event rather than
   the site default.
5. If the page reports a pending schema requirement, stop and use the approved
   migration process instead of trying to work around it.

Site settings affect the installation, not only the event you most recently
opened. Secrets, domains, billing, and schema work retain their separate gates.

## Arrange the home page

With no saved homepage section rows, the public home page uses this order:
hero, sponsor logos, sizzle reel, tracks, program days, past speakers,
testimonials, events directory, news, newsletter, contact, and site directory.
Sponsor logos provide social proof immediately below the hero when available.
Tracks and program days preview up to 12 rows each from the featured public
event (or the next upcoming public event when none is featured). Testimonials
preview up to 6 highlighted, approved, consented quotes from public events.
These three sections disappear entirely when they have no eligible data.

Saved homepage rows keep their order, visibility, and section configuration;
omitted sections are not added automatically. Saved tracks and program days
have a defensive database limit of 100 rows each; saved testimonials retain
their existing 100-row limit.

1. Open **Site settings → Homepage order and visibility**.
2. To add a section, scroll to **Add a section**, enter a key (lowercase words
   joined by hyphens, for example `home-next-up`), choose a type, and select
   **Add section**. Save any unsaved order changes first, because adding a
   section reloads the list.
3. The new section appears hidden at the end of the list. Move it into place,
   select its visibility button so it shows **Visible**, and select **Save
   homepage order**.
4. For types with a configuration editor, edit the JSON and save it on that
   section.
5. Check the public home page signed out.

Adding a section never changes the public page by itself, because new
sections start hidden. A site admin with MCP access can do the same steps
through an agent; see [Running your conference with an AI agent](using-agents.md).

## Manage karma activities and achievement badges

1. Open **Site Admin → Karma activities** to review reusable activity types,
   points, visibility, and lifecycle state.
2. Create or edit an activity only when its user behavior and scoring outcome
   are clear.
3. Open **Achievement badges** to review badge criteria, imagery, and status.
4. Confirm that an activity or badge is active only when the corresponding
   product behavior exists.
5. Test with fictional or approved test data before exposing a new reward to
   real users.

Changing a catalog definition can affect incentives across events. Do not use a
badge or score to imply certification, entitlement, or regulated achievement.

## Review site hardening

1. Open **Site Admin → Site hardening**.
2. Read each control's current state, evidence, and recommended follow-up.
3. Separate application controls from provider, DNS, secret, or deployment
   work that must be completed elsewhere.
4. Resolve a finding through its authoritative configuration or code path.
5. Refresh the page and record the verified result without copying secret
   values into tickets or screenshots.

A green hardening summary is not a penetration test, legal conclusion, or
authorization to weaken a control for convenience.

## Manage site access and administration

Open `/organizer/admin` only as an authorized site admin.

1. Review system and integration status before changing access.
2. Grant event membership or narrow roles according to the person's job.
3. Prefer the `checkin` role for check-in-only staff and event-scoped access for
   organizers, reviewers, sponsors, and agents.
4. Remove temporary accounts, invitations, report links, and API keys when the
   work ends.
5. Recheck access from the affected role rather than relying only on the admin
   display.

Do not solve a missing feature by granting sitewide admin. Escalate the product
or configuration problem while preserving least privilege.

**Site Admin → Users & roles** lists everyone with site admin, event team, or
MCP access in one place, and is where you add, change, and remove that access.
See [Users and roles](./users-and-roles.md) for what each role allows.

## Inspect system identity

1. Open **Site Admin → System**.
2. Compare the displayed application version, commit, deployment identity, and
   runtime status with the environment you intended to inspect.
3. Use the links and copy controls only for non-secret identifiers.
4. If the version is unexpected, investigate the release record before making
   any configuration or schema change.

The System page is evidence about the running installation; it is not a release
button and does not authorize production promotion.

## Apply a controlled application update

1. Open **Site Admin → Updates** and read the installed and available revision.
2. Review the release notes, database compatibility, rollback path, and current
   event freeze window.
3. Obtain the required release and schema approvals before starting an update.
4. Run the supported update action once and keep the page open for its final
   result.
5. Verify the new version, health checks, public routes, and rollback readiness.

Never use Updates to bypass branch promotion, production migration, provider,
or owner gates. A failed or interrupted update requires the documented recovery
procedure rather than repeated clicks.

## Publish counsel-approved legal documents

1. Open **Legal documents** and select the intended sitewide document.
2. Confirm that the Markdown was approved for this installation by the
   appropriate owner or counsel.
3. Preview formatting and links without changing the meaning of the supplied
   text.
4. Publish only the approved version, then inspect its public route signed out.
5. Record the approval source and effective date outside the document body when
   required by the organization's process.

ConferenceOS templates are placeholders, not legal advice. Do not draft,
reinterpret, or silently publish customer-facing legal language through this
workflow.

## Use Demo Mode and test controls

Demo Mode presents fictional events and role-shaped interfaces without
requiring a real account. It covers event-scoped preview surfaces; site
administration and some sensitive event pages still require a real
administrator sign-in. The picker includes Organizer, Staff, Volunteer,
Sponsor, and Attendee previews. Speaker, Reviewer, and Promoter use the entry
points described in their role guides. The orange banner identifies the
session, and server guards reject mutations.

![ConferenceOS Demo Mode event and role picker](../../public/help/images/1.0/demo-mode-event-picker.jpg)

_Figure 2 — Demo Mode lets an evaluator choose a fictional event and role
without receiving live write access._

1. Start from the Demo Mode event/role picker.
2. Choose the role and event you want to understand.
3. Navigate the available event-scoped interface and note the read-only banner.
4. Do not interpret visible controls as proof the preview can mutate data.
5. Leave Demo Mode and sign in with an authorized account for real operations.

QA Mode and test controls are operator tools, not a workaround for production
permissions or provider configuration.

## Connect an AI agent safely

ConferenceOS exposes role-filtered MCP tools at `/api/mcp` and a versioned
organizer skills library under `plugins/conference-os-admin/`.

1. Turn on MCP access for the person in **Site Admin → Users & roles**, or
   create an event-scoped API key with only the required `mcp` scope.
2. Store the key in the approved client secret store; never paste it into chat,
   documentation, screenshots, or source control.
3. Connect the MCP client and inspect `tools/list` for that principal.
4. Start with read-only discovery and one event.
5. Dry-run any batch-capable workflow, review the proposed event, records, and
   count, then confirm only the intended write.
6. Revoke the key when the task or operator relationship ends. For a Claude or
   ChatGPT app sign-in, use **Revoke** or **Sign out everywhere** in
   **Site Admin → MCP access**; that page also sets how long new app sign-ins
   last (1–365 days, 365 by default).

See [Running your conference with an AI agent](./using-agents.md) for client
setup, roles, skills, design-contract use, and safety boundaries.

## Use reports for operational handoff

1. Choose a report that matches the handoff question.
2. Verify event, time range, fields, and data sensitivity.
3. Prefer an authenticated view for internal operators.
4. If a tokenized report is required, test it signed out and treat the URL as a
   bearer credential.
5. Include as-of time, filters, owner, and next action with the handoff.

Do not paste report tokens or attendee exports into public project tasks or AI
prompts.

## Triage submitted bug reports

Scroll past the page controls to **Report a bug / feedback**. Press Enter
to open the form or Escape to close it and return focus to the button.

Signed-out visitors can submit a bug or a feedback note from the public site.
Those rows have no Clerk id. Name and email are optional and are collected
only so an organizer can follow up. Screenshot attachments stay limited to
signed-in and demo sessions. Publishing a report to GitHub stays a manual
triage action; anonymous reports are never published automatically.

The stored page address keeps the site and path, or the relative path. The
query string and fragment are removed when a report is captured, saved,
exported, or copied into a GitHub issue. That removal does not read the title,
description, or other free text, and it does not rewrite reports already in
the database. A screenshot link keeps its query string so an upload signature
still works. If a visitor closes the form after a failed attempt and opens it
again, the previous error is cleared and the text they typed stays.

1. Open **Bug reports** and filter by status, source, type, or page.
2. Read the report, page context, reporter details, and available screenshot
   without exposing personal data in a public issue.
3. Reproduce the behavior in the matching event and role when it is safe to do
   so.
4. Link or create a GitHub issue only when the report is actionable and does not
   contain secrets or private customer content.
5. Update the report status and preserve the link to the resulting work.

Marking a report resolved means the reported outcome was addressed or
deliberately dispositioned, not merely copied into another queue.

## Monitor site health

1. Open **Health** and confirm the environment and observation window.
2. Review aggregate status, top 404 paths, and outbound-link failures.
3. Open a failing route or destination only when doing so is safe and expected.
4. Distinguish a transient provider failure from a reproducible application or
   content defect.
5. Record a bounded follow-up with the route, time, environment, and evidence.
6. Refresh after remediation and confirm the observed failure no longer recurs.

Health signals are operational evidence, not permission to deploy, rotate
credentials, change DNS, or suppress a failing check.

## Close an event operationally

1. Reconcile registrations, attendance, provider imports, refunds, and support.
2. Complete sponsor, partner, vendor, volunteer, media, and speaker obligations.
3. Publish only approved recordings, slides, reviews, and recap content.
4. Finish or reassign open projects, CRM tasks, and support cases.
5. Revoke temporary roles, invitations, report links, API keys, and integrations.
6. Apply retention, deletion, accounting, and incident-review policy.
7. Move the event to the appropriate completed lifecycle state only after the
   public and operational consequences are understood.

## Troubleshoot operations and administration

- **A readiness item stays incomplete:** change the authoritative source record,
  then refresh; do not edit a summary to mask the problem.
- **A teammate cannot open a page:** verify event membership and exact
  permission before expanding access.
- **An integration says unavailable:** check operator configuration and event
  mapping without exposing secret values.
- **A notification went to the wrong channel:** disable the event mapping,
  assess exposure, correct it, and run a narrow test.
- **Demo Mode appears writable:** verify the banner and server result; visible
  controls can be part of the realistic preview while mutations fail closed.
- **An agent lacks a tool:** inspect `tools/list` and the principal's role; do
  not replace the key with site-admin access as a shortcut.
- **A data request is ambiguous:** pause destructive work and obtain identity,
  scope, legal, or owner clarification.

Ticket-order erasure redacts only the purchaser or billing contact whose email matches the subject. The other contact and neighbouring orders remain unchanged.

### Internal catalog erasure pass (P4)

The public erasure entry calls this pass through the catalog orchestrator, which owns completion and post-commit verification. Ownership requires the subject's address (case-insensitive, following the catalog) or a verified account bound to the claim. A supplied phone alone grants no ownership and never selects dependents. Owned rows still have their phone columns cleared. Copied identity ownership follows the parent-email matching rules below.

`PHONE_ONLY_ROWS_RETAINED` means discovery found rows matched only by a supplied phone. Those rows were left unchanged while the pass processed owned rows. The pass returns the code and records it in its receipt and fixed request note. If the rows belong to the subject, the operator can resubmit with the address on those rows after the person verifies it.

`ERASURE_TRANSACTION_TIMEOUT` during a pass means that transaction failed closed and committed no writes; earlier committed passes remain applied. The operator should investigate database load, then retry from fresh discovery with an active claim; if the timeout repeats, escalate for a smaller scoped processing design. A timeout does not verify completion.

The pass accepts at most 5,000 candidate rows, checking the budget during discovery and again before writes. Event, Organization and QueueRoutingRule are configuration models: they are excluded from discovery, counts and writes, even if their configuration mentions the subject. Any owned volunteer profile with waiver acceptance evidence aborts the entire pass before writes and requires manual review; it does not merely retain the waiver while erasing other rows.

### Copied identity ownership

Catalog erasure, verification, and export use the same ownership selectors. VirtualRegistration, ScholarshipApplication, SessionSignup, MediaRegistration, and BroadcastRecipient can be reached through an owned registration only when their copied email matches that registration's email before erasure. A CrmContact can be reached through a registration link only with the same email match; its enrichment and link rows then follow the owned contact. SpeakerComm applies the same rule to its owned CFP submission and recipient email. These parent emails remain in memory during a run so verification can detect an unerased copy after its parent is anonymized; they are not stored as request bookkeeping or added as global email selectors. An earlier erasure can also supply proof: the copied address must reproduce the exact erased alias on a parent already owned by this subject. An already erased per-row copy must match the full derived alias for that row and parent. Other aliases and parent links alone never establish ownership. If neither current nor recoverable identity proves ownership, the copy remains unchanged and is reported as retained. A parent identity change between discovery and the write transaction stops the pass before writes; retry from fresh discovery.

A purchaser's recipient/contact left on a claimed seat, or another attendee's virtual identity, remains unchanged when its email does not match the owned parent. `COPIED_IDENTITY_ROWS_RETAINED` reports those omitted copies alongside any other retention reasons. The fixed explanation is: “COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned parent were left unchanged and excluded from export. A parent link alone does not prove that these records belong to the subject.” Direct requested-email or verified-account ownership remains valid independently of a parent link. EulaAcceptance is selected by its accepted email or verified account id; erasure anonymizes its email and clears its IP while retaining the account id as legal evidence.

Export still applies its field projection rules: reaching an owned alternate-mailbox record does not make every field verbatim. PageView is shared browser telemetry; a registration's attribution visitor id does not prove exclusive personal ownership, so PageView is neither erased nor exported. The declared field contract also retains Registration organization/job title/avatar/social fields and ScholarshipApplication demographic fields; completion does not claim those fields were cleared.

### Subject export artifacts

Exports above the 5,000 discovered-row cap fail closed with `EXPORT_ROW_LIMIT_EXCEEDED`; no partial artifact is returned. The operator receives this message: “The export exceeded the 5,000-row limit and nothing was exported; fulfil the request with a database-side extract under the same ownership rules, or contact the maintainers.” A database-side extract requires authorized database access and the same verified identity, row ownership and field projection rules described below; do not broaden selection to phone-only matches or expose excluded fields. Contact the maintainers if those rules cannot be applied safely. The request is marked FAILED when failure bookkeeping is available; an unavailable failure write leaves it for watchdog retirement.

JSON format version 2 contains all 52 personal model sections discovered for the fixed subject identity. The legacy top-level arrays are sanitized views of those sections. CSV keeps its header and contains registrations only; event and account columns are blank. CSV prefixes an apostrophe before cells starting with `=`, `+`, `-`, `@`, their full-width variants (`＝`, `＋`, `－`, `＠`), tab, carriage return or line feed, or spaces, tabs, carriage returns or line feeds followed by a formula initiator. This CSV protection does not alter JSON values. Answers are in `models.RegistrationAnswer`. Row handles such as `row-1` are local to a model within the export. The compatibility `subjectClerkUserIds` array is empty.

The collector resolves account ownership through verified provider email evidence; an account id found on an email-matched registration cannot expand export ownership. Source rows and historical requests remain unchanged. Processing starts with a keyed request; completion and its count-only audit evidence commit atomically after serialization. A failure returns no artifact and uses a fixed error. If failure bookkeeping is unavailable, the request remains processing for the watchdog.

Subject-authored fields are preserved under the projection policy, including third-party details the subject supplied. Name-only mentions are not detected (tracked in #421). Other text and shared JSON use strict projection, including JSON keys. Phone-only rows are excluded before dependent discovery, even when a caller supplies verified phones. Pre-transfer children, equal transfer/creation timestamps and unverifiable parent histories restrict authored content. App-clock transfer times and database-clock creation times can differ; an explicit post-transfer marker is pending #498. Billing text is available verbatim only to the purchaser; billing-contact-only exports receive strict projection.

Signed VolunteerWaiverAcceptance contents are excluded; the compatibility array is empty. Linked and configuration exclusions are listed in the artifact's `knownLimits`, together with the explicit owned-column exceptions. Sealed answers are opened before projection; a decryption or collection failure aborts export. Downloads use the subject-free filename base `dsar-export`.

To deliver an access request:

1. Verify the requester using the approved identity process before entering their email at `/organizer/compliance/data-requests`. Site-admin access is required. The email input is not itself proof of the requester's identity.
2. Select **Export JSON + CSV**. Account ownership comes from provider-verified email evidence. The current form supplies no verified phone, and the export spans matching records across events.
3. Confirm that both `dsar-export.json` and `dsar-export.csv` downloaded. The browser initiates both downloads; its download permissions may require allowing multiple files. The service does not archive these artifacts or store a download link in the request.
4. Inspect the JSON `models`, `knownLimits.notes`, `knownLimits.exclusions` and `knownLimits.retainedReferenceColumns`. Empty arrays mean no matching rows were emitted for those models. CSV alone is not the complete access artifact. Do not use a `row-N` handle to query the database or correlate separate exports.
5. Review authored content before delivery: names and prose can include another person's details, and authored JSON keys are also preserved. Strict/shared JSON instead uses an `entries` array of `{key, value}` objects, with positional keys where attribution is unavailable; this preserves colliding entries. Do not interpret a redaction marker as proof the stored value was empty.
6. Deliver the reviewed artifact through the organization's approved private channel. Record the **Request ID** and completion status from the request ledger as evidence; do not copy artifact content or subject identifiers into public operational records.

An export describes one RepeatableRead database snapshot, not changes committed after its first read. Discovery uses the catalog's indexed selectors; padded stored email addresses can be missed because lookup lowercases without trimming. Phone matching follows the shared supported normalization rules, not arbitrary international-number interpretation. Legacy plaintext receipts may be discovered; keyed-only historical receipts are not generally part of the subject artifact. Export does not rewrite historical plaintext bookkeeping.

Collection is bounded to 5,000 discovered rows. Missing delegates, unverifiable ownership, decryption errors and structured-payload/aggregate limits abort the artifact. Oversized scalar prose can instead be masked under the projection policy. For failures other than the row-limit outcome described above, the UI reports **Export failed. No artifact was returned.** When the exporter supplies its created ledger ID with that failure, the toast appends **Request ID: <id>.**; use it to inspect the row’s current status. The client refreshes the ledger after every failed action result. Failures before ledger creation, the fixed row-limit outcome and errors from the surrounding action may have no ID in the toast; the ledger displays the request ID for each of the 200 most recent stored requests. Investigate provider configuration, encryption-key configuration and any ledger failure status; retry only after addressing the cause. A successful empty export still has the JSON model sections and known limits. Neither an empty result nor a completed receipt proves that excluded or unsupported records do not exist.
