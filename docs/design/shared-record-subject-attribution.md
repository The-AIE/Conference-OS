# Shared-record subject attribution — 421-D1

Status: **design proposal; implementation HOLD**. Source baseline:
`044026a3392cab3d42469d4713b5ffef5d803c87`, 2026-12-11.
Scope: [issue #421](https://github.com/The-AIE/Conference-OS/issues/421),
including all five comments and its current “Next admissible unit: design only”.
This document does not authorize coverage, selector, redaction, schema, or
operational changes. Privacy and schema review must approve each child unit.
Approval of this document alone does not establish historical ownership.

## Source inventory and present behavior

| Source | Contract read for this design |
| --- | --- |
| S1: [schema](../../prisma/schema.prisma) | Exact model fields and relationship cardinality for every matrix row; display names and foreign keys are not proof of exclusive ownership. |
| S2: [coverage catalog](../../src/lib/data-subject-rights/coverage-models.ts), [primary policies](../../src/lib/data-subject-rights/primary-models.ts) | `COVERAGE_MODELS`, `REMOVED_LINKED_MODELS`, `ownedColumns`, `ownedVia`, and purchaser/billing/invite mailbox partitions. |
| S3: [inventory](../../src/lib/data-subject-rights/inventory.ts) | `KNOWN_LIMITS`, `PII_EXEMPTIONS`, `PERSON_REFERENCE_EXEMPTIONS`, organization exclusions, and field allowlists. |
| S4: [coverage selectors](../../src/lib/data-subject-rights/coverage.ts), [copied identity](../../src/lib/data-subject-rights/copied-identity.ts), [email lookup](../../src/lib/data-subject-rights/email-lookup.ts) | Fixed identity set, typed record anchors, copied-parent email checks, exact actor matches, and process-receipt exception. |
| S5: [export entry](../../src/lib/data-subject-rights/export.ts), [collector](../../src/lib/data-subject-rights/export-read.ts), [field policies](../../src/lib/data-subject-rights/export-fields.ts), [projection](../../src/lib/data-subject-rights/export-projection.ts), [serialization](../../src/lib/data-subject-rights/export-serialize.ts) | Snapshot ownership, field-level provenance, strict shared payload masking, credential exclusion, limits, JSON/CSV artifacts and published exclusions. |
| S6: [discovery](../../src/lib/data-subject-rights/erasure-discovery.ts), [planner](../../src/lib/data-subject-rights/erasure-plan.ts), [adapters](../../src/lib/data-subject-rights/erasure-adapters.ts), [pass](../../src/lib/data-subject-rights/erasure-pass.ts), [verification](../../src/lib/data-subject-rights/erasure-verification.ts), [orchestration](../../src/lib/data-subject-rights/erasure-orchestration.ts) | Re-read ownership before writing, closed policies, per-field deltas, bounded transactions, retained projections, post-commit verification and claim checks. |
| S7: [redaction](../../src/lib/data-subject-rights/redact.ts), [subject types](../../src/lib/data-subject-rights/subject.ts), [retention](../../src/lib/data-subject-rights/retention.ts), [receipts](../../src/lib/data-subject-rights/receipts.ts) | Exact identifier token rewriting, no name matching, collision-preserving JSON rewrite, subject-free outcomes and retained audit evidence. |
| S8: [onboarding](../../src/lib/partner-onboarding-server.ts), [CSAT](../../src/lib/support/csat.ts), [CRM registry](../../src/lib/crm/registry.ts), [collision writer](../../src/lib/crm/contact-spine.ts) | Redeemer versus company contact, bearer feedback attribution, typed CRM subjects, and incoming/existing collision snapshots. |
| S9: [foundation tests](../../tests/unit/data-subject-foundations.test.ts), [coverage tests](../../tests/unit/data-subject-coverage.test.ts), [inventory tests](../../tests/unit/data-subject-pii-inventory.test.ts), [export read tests](../../tests/unit/data-subject-export-read.test.ts), [projection tests](../../tests/unit/data-subject-export-projection.test.ts), [erasure plan tests](../../tests/unit/data-subject-erasure-plan.test.ts) | Existing negative selectors, shared-field masking, paired-wrapper cases and column-partition behavior; these are baseline evidence, not tests of this proposal. |

The issue comments describe earlier revisions. At this baseline:

- Of the sixteen moved rows, `GroupSeat` already covers **only** exact
  `inviteEmail` ownership through the primary catalog. It does not select seats
  through purchaser, group order or registration links. The other fifteen
  remain excluded whole rows. `GroupOrder` has its own purchaser policy.
- `Sponsor` and the other named organization containers remain LINKED.
  Onboarding now binds the sponsor inside `redeemInvite`; the older comment's
  `bindSponsorClerkUser` name is not a current function. Redeemer identity still
  does not prove embedded contact ownership.
- `SupportCase` currently selects `fromEmail`; its catalog also rewrites
  `fromName`, `csatComment` and `csatToken`. Export allows `csatScore` and
  `csatComment` alongside sender fields, with strict text projection. It is
  inaccurate to describe current coverage as only `fromEmail/fromName`.
- `Session` remains LINKED with an explicit eight-column primary-speaker
  erasure policy and seven profile export columns on verified Clerk match.
  `SessionSpeaker` with a verified Clerk link is independently covered.
- Ordinary `AuditLog` and `DomainEvent` selection is actor-only. Process
  receipts have a separate indexed candidate search and ownership recheck.
  Receipt lookup is no longer generally an unindexed action/name scan.
- `tokenRanges` already requires the reverse closing wrapper before treating
  an opening wrapper run as punctuation. S9 tests preserve unpaired prefixed
  mailboxes. R28 records the historical finding and remaining ambiguity;
  this design must not claim to fix an unchanged matcher.
- Current export can emit some subject-authored/identity text verbatim when
  provenance permits it. Authorship is not a guarantee that text describes
  only its author. The shared-record proposal below must not inherit blanket
  verbatim export of mixed prose. Current erasure `text` operations clear an
  owned field; reusing those operations for shared prose would be unsafe.

## Proposed attribution and transformation contract

**G — gate for every proposed extension.** A row is a candidate, a participant
is a role, and an individual field or text span is a disclosure/write unit.
These are three distinct decisions. A relationship can establish candidacy
without establishing either participant identity or ownership of its content.
Every child must name the schema field, writer, role and relevant time that
prove the subject owns each selected value. Unknown or conflicting provenance
means **HOLD**: do not broaden selectors, export that value, or overwrite it.
Record the unresolved limitation without claiming complete erasure of it.
The hold is a design/review outcome, not a new request-status enum.

**I — identity is fixed.** Use the requested normalized mailbox, the account
identifier independently verified for that mailbox, and the existing trusted
phone boundary. Names, other mailboxes, phones, account ids, mentions and quoted
headers read from a candidate must never enter discovery. Phone-only matches
remain insufficient for dependent ownership. Owned record ids remain typed,
scoped anchors; require copied identity and transfer-history checks wherever
applicable. A stale account/contact link, recycled address, shared inbox, or
conflicting name requires review, not an assumption that both people are one.

**P — subject-only export.** Export only the row's listed proven subject
values and separately approved nonpersonal context. Replace every other or
unproven participant value with the fixed placeholder `[redacted]`.
Do not expose raw peer ids, addresses, names, recipient lists, attachments,
capabilities or URLs. Within mixed prose, emit only proven subject spans;
mask everything else, including unknown third parties, rather than attempting
to enumerate all other people. An inseparable sentence/JSON leaf is one masked
value. JSON keys require the same treatment; preserve duplicate masked entries
with an entry representation rather than silently overwriting them. Unproven
rows are excluded with a limitation, not exported as empty evidence. Do not
enumerate otherwise undisclosed participants just to add placeholders.

**E — subject-only erasure.** Change only the listed subject columns or proven
subject spans. Use existing alias/null/name terminals only on an independently
owned scalar; do not apply a whole-field `text` clear to mixed content. Retain
all other values byte-for-byte, including unknown participants. Preserve joins,
financial totals, moderation decisions, and shared access unless a separate
decision authorizes them. Re-read the proof at write time; conflicting updates
abort/retry without broadening. Preserve JSON entries and HTML structure; if
safe span mapping is unavailable, HOLD that field. A repeated erase must be a
no-op, and verification must prove both removal of subject values and
preservation of every non-subject value. Retention reasons below justify
preserving shared structure; they establish no new legal retention period.

**N — whole-token names, only after attribution.** Proposed matching is
case-insensitive and Unicode-aware. Compare NFC-normalized complete approved
name variants with Unicode case handling; map results back to original code
points before a write. Letters, combining marks, numbers and connector
punctuation form token interiors. A hyphen or apostrophe joining name parts
must not make a shorter component sufficient proof. Do not use ASCII `\b`,
substring replacement, accent stripping, transliteration, fuzzy matching,
nickname inference or splitting a full name into guessed components.
Names come from an independently attributed identity profile or reviewed
evidence, never by adopting a co-participant's display name. Name variants are
local transformation evidence, never global discovery identifiers.

N applies only inside a proved subject partition, or an explicitly listed
text/JSON field with independently reviewed occurrence attribution. A name in
an allowlisted field is still not proof of which person it describes. No
unbounded name scan or automatic selection of an otherwise unrelated row is
proposed. Same-name people, uncertain quotations, unsegmented scripts, and
normalization/case-fold expansion without reversible offsets stay HOLD.
Each child must pin its supported normalization/boundary cases with tests;
this document does not choose a new runtime library or expand current matching.

## Exhaustive matrix

Each R row is one model or separately required category. S references resolve
above. “N conditional” means the full N contract, not permission to match now.
P and E apply to every row, including rows whose current coverage is narrower.
All examples are synthetic; Ann, Joanne, Ada, Grace and reviewer/staff Lee are
different people. Unproved example content remains masked on export and
unchanged on erasure. Child identifiers are proposals, not created issues.

| Row / model or category / source | Exact attribution proof required | Exact subject field selector; excluded ownership | Export proposal | Erasure proposal | Retention reason | Name matching | Synthetic multi-person example / child |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R01 AttendeeMessage — S1–S7 | `fromRegistrationId` or `toRegistrationId` equals an independently owned registration in the same event; prove identity at message time after transfers. Each edge proves only its own role. | Own sender/recipient reference as role evidence; proven subject spans of `body`. `inReplyToId` does not confer ownership of the parent message. | P: subject body spans and own role; peer reference/body values become placeholders. | E: only proven subject body spans; retain both relationship ids and delivery/moderation state pending reference policy. | Other participant's conversation and delivery history. | N conditional in `body`; no name-based edge discovery. | Ann sends Joanne “Ann can attend; Joanne cannot”; export Ann plus masked remainder; erase only attributed Ann span. C01. |
| R02 Broadcast — S1–S7 | A `BroadcastRecipient` with independently matched `email` or authorized copied registration identity proves only that recipient's delivery relationship, not ownership of the broadcast. `createdBy` is operator provenance. | Subject entries in `audience` only with a declared, verified payload path; proven spans in `subject`, `body`, `smsBody`, `audienceLabel`. No whole audience or counts as personal ownership. | P: own recipient values/spans; all other audience members and unproved prose masked. | E: rewrite own proven paths/spans only; no deletion of broadcast, audience wholesale, or delivery totals. | Multi-recipient delivery and campaign evidence. | N conditional in the four named text fields and approved audience leaves; arbitrary JSON paths HOLD. | Ann and Joanne receive a broadcast naming both; Ann's export never includes Joanne's name/address; Joanne's source entry survives. C02. |
| R03 CfpReviewRecusal — S1–S7 | `reviewerClerkId` exact verified subject proves reviewer role; `submissionId` matching owned CFP proves applicant role only. `clearedByClerkId` is separate operator provenance. | Proven subject spans of `reason`, `clearNote`; reviewer reference only as own role evidence. No applicant ownership of reviewer identity or clearing note. | P: subject values only; reviewer/applicant/operator values outside that proof masked. Confidential-review disclosure remains HOLD. | E on proven spans only; retain recusal and clearing state and operator references pending policy. | Conflict-of-interest and review integrity. | N conditional in `reason`, `clearNote`. | Lee recuses from Ann's application because of Joanne; Ann cannot receive or erase Joanne's reason merely through submission. C03. |
| R04 CfpScore — S1–S7 | Exact `reviewerClerkId` proves reviewer; owned `submissionId` proves applicant, not author. Neither alone attributes the full assessment. | Only proven subject spans of `notes`; `relevance`, `clarity`, `speakerCred`, `overall` are shared assessment, not identifying fields to clear. | P; applicant/reviewer access to numeric assessments and confidential judgments requires separate policy approval. | E on attributed note spans only; preserve scores, reviewer relationship and decision history. | Program selection fairness and audit. | N conditional in `notes`. | Lee scores Ann and compares her with Joanne; Ann's export masks Joanne and unapproved reviewer material, erasure preserves scores. C03. |
| R05 CfpSubmissionNote — S1–S7 | Owned `submissionId` proves applicant relationship; exact `authorClerkId` proves writer. `authorName` must be tied to that writer snapshot, not to applicant name. | Author's own `authorName` when independently proved; subject-specific `body` spans. `stage` and author reference are retained context/provenance. | P: only subject's name/spans; other author's name and mixed body masked. | E: only owned author display value and proven body spans; preserve stage and peer authors. | Shared submission workflow and staff notes. | N conditional in `body`; no matching `authorName` to select rows. | Lee writes about Ann and Joanne; Ann is not the author and cannot erase Lee's display name. C03. |
| R06 CrmActivity — S1–S8 | A coherent registered `subjectKindKey`/fallback `subjectKind`, same-event `subjectId` and independently owned personal target establish candidacy. Organization targets do not. `actorClerkId` proves actor only. | Proven spans in `summary` and individually declared `payload` keys/leaves. No arbitrary payload ownership through target or actor. | P: own values only; actor/other contacts and undeclared JSON masked. | E on approved paths/spans; retain activity kind, time and unrelated payload. | Shared CRM timeline and operator provenance. | N conditional in `summary` and approved payload leaves. | Activity on Ann's registration says “Ann introduced Joanne”; no new Joanne selector, no export of Joanne. C04. |
| R07 CrmContactCollision — S1–S8 | `contactId` must prove the historical existing person; `incomingEmail` exact equality is only incoming-side candidate evidence. Require provenance binding each snapshot to a distinct verified person; a collision can be two people sharing an address. | Incoming partition: `incomingEmail`, `incomingFirstName`, `incomingLastName`, `incomingPhone`, `incomingCompanyName`, `incomingJobTitle`, `incomingTags`, `incomingRoleHints`, each only if proved. Existing partition: `existingFirstName`, `existingLastName`, only with snapshot proof. `incomingSubjectId` needs typed historical evidence; fingerprint/labels are not discovery. | P per partition; mask the other snapshot and mixed tags. Same-mailbox conflicting identities HOLD both ambiguous snapshots. | E per proven partition; preserve the other snapshot, resolution evidence, dedupe fingerprint and references pending dedicated policy. | Collision adjudication must not overwrite an unrelated contact. | N conditional only within proven snapshot text/list leaves; cannot resolve a collision by names. | Incoming Ann collides with existing Joanne on a shared mailbox: no automatic erasure of either name. C05. |
| R08 CrmNote — S1–S8 | Same typed, scoped personal-target proof as R06; `createdByClerkId` establishes writer only. | Subject-attributed `body` spans only; creator is not automatically the described person. | P: own spans, placeholders for other people and unproved text. | E: replace only subject spans, not full note or creator reference. | Other contacts' notes and staff workflow. | N conditional in `body`. | Lee's note on Ann says “Joanne handles invoices”; Ann's request leaves that clause unchanged in storage. C04. |
| R09 CrmTask — S1–S8 | Same typed, scoped personal-target proof as R06; `createdByClerkId` is creator evidence, not task-subject ownership. | Only subject-attributed spans of `title`; `dueAt`, `completedAt` and creator reference are shared workflow. | P: subject spans; other names masked. | E: only own title spans; preserve due/completion state. | Outstanding obligations may involve several people. | N conditional in `title`. | “Call Ann and Joanne” on Ann's target becomes “Call [redacted] and Joanne” only at the proved Ann span, not deletion of the task. C04. |
| R10 GroupSeat — S1–S7 | Current exact `inviteEmail` match proves only invite mailbox partition. `groupOrderId` or `registrationId` alone never proves invitee identity, including after reassignment. | `inviteEmail` only; own lifecycle context may be separately allowed. Exclude `claimToken`, peer registration and purchaser identity. | P: own invite email and approved timestamps; no other seats or purchaser values. | E: alias only own invite email; preserve other seats, registration link and shared claim capability pending access policy. | Group fulfillment, other invitees and shared purchaser access. | No: no name field or eligible prose. | Ann purchases a seat invited to Joanne: Ann's request cannot touch Joanne's invite; Joanne's request affects that address only. C06. |
| R11 PromoterReport — S1–S7 | Exact `promoterEmail` can prove report recipient, not everyone in `reportData`. A data subject within report JSON needs a versioned payload-path identity proof independent of recipient. | Proven promoter's `promoterEmail`, `promoterName`; separately proved subject leaves/keys in `reportData`. `token` is never exportable or automatically revocable for another holder. | P: recipient identity only when owned; subject's report slice only when proved; other report people masked. | E on own identity/paths only; retain report, aggregates and other participants; capability changes HOLD. | Shared referral/report evidence and recipient access. | N conditional in declared report leaves; promoter name is a bound scalar only. | Report sent to Lee lists Ann and Joanne; Ann does not own Lee's name, mailbox or report token. C07. |
| R12 Referral — S1–S7 | Exact `referrerClerkId` equals verified subject proves referrer role. A referred person's registration or conversion does not establish ownership. | Referrer's role only; no free-text personal fields. `code` is shared referral linkage/capability; clicks/conversions are aggregates. | P: approved own role and aggregate context; exclude code and any joined referred-person identities. | HOLD clearing `referrerClerkId`/code until link and accounting policy; do not change referral for a referred subject. | Attribution accounting and existing referral links. | No: no name-bearing field. | Joanne follows Ann's link; Joanne's erasure cannot rewrite Ann's referral or conversion totals. C07. |
| R13 SupportCaseMessage — S1–S7 | Independently prove exact `fromEmail` sender or an exact `toEmails` recipient element; `caseId` only bounds candidates. Quoted sender headers are not author proof. | Own `fromEmail` or matching `toEmails` elements; proven spans of `subject`, `bodyText`, `bodyHtmlSanitized`. `attachmentsJson`, message threading ids and provider ids confer no ownership. | P: own address/spans; all other recipients/quotes masked. Attachment metadata/content withheld without separate proof and projection. | E only on own address elements and safely mapped subject spans; preserve other recipients, threading and attachments. No raw HTML replacement. | Conversation integrity, threading and other correspondents. | N conditional in the three text fields after quoted-speaker attribution; attachments HOLD. | Ann emails support, CC Joanne; quoted Joanne text is masked in Ann's export and unchanged by Ann's erase. C08. |
| R14 SupportCaseNote — S1–S7 | Exact `authorClerkId` proves writer; exact membership in `mentionedClerkIds` proves a mention only. `caseId` does not own participants or content. | Own mention elements and proven `bodyMarkdown` spans; author reference remains operator evidence pending policy. | P: own spans/mention; other authors and mentions masked. | E on proved own mentions/spans; retain others and case note. Notification-link semantics need approval before changing mention array. | Internal support workflow and other participants' notes. | N conditional in `bodyMarkdown`; mention names cannot seed discovery. | Lee notes “Ann waiting for Joanne” with both mentioned; Ann cannot erase Joanne or Lee. C08. |
| R15 SupportMessage — S1–S7 | `chatId` must refer to subject-owned `SupportChat.visitorEmail`; this establishes visitor context only. `role` distinguishes user/assistant turns but does not authenticate the author of every shared chat turn. | Only independently attributed subject spans in `content`; all turns and quoted people remain shared. | P: own spans; assistant answers and other people's content masked unless proved to be the subject's values. | E on subject spans only; no deletion/blanking of the whole chat. | Shared chat context and staff/assistant responses. | N conditional in `content`; no inference from user role alone. | Ann's chat quotes Joanne; visitor ownership does not turn the Joanne quotation into Ann's data. C09. |
| R16 UnroutedInboundEmail — S1–S7 | Independently established exact `fromEmail` or `toEmail` proves that address role; header claims alone do not verify the human author. `resolvedCaseId` grants no ownership. | Only own sender/recipient scalar and proven `subject` spans; `rawPayload` requires an allowlist of typed sender/recipient/body paths before any use. | P: subject values only; other addresses, raw headers and unproved payload masked. | E on proved address/spans/paths only; retain routing, idempotency message id and other people's payload. | Delivery recovery and webhook replay safety. | N conditional in `subject` and future approved payload paths; unknown paths HOLD. | Ann sends to Joanne's address and routing fails; Ann cannot erase Joanne's address or obtain full raw email. C10. |
| R17 AuditLog entity-only rows — S1–S7 | `entityId` exact verified Clerk id **and** a writer-backed `entityType` identifying that person; alternatively an approved typed owned-record mapping. `entityId` string equality without namespace proof is insufficient. `actorId` belongs to the actual actor. | Subject's entity reference as proof; approved subject paths/spans in `diff`. `ip` belongs to actor/request context, not automatically the entity. | P: own diff values and approved action/time context; staff actor, IP and other diff participants masked. | E only on proved subject diff spans; entity reference retention/pseudonymization requires privacy/schema audit decision. Never clear another actor or their IP. | Audit integrity and accountability for staff actions. | N conditional in explicitly approved `diff` leaves, not selector expansion. | `entityId` is Ann's verified account, `actorId` is staff Lee; Ann's export masks Lee, and Ann's erasure leaves Lee's actor/IP intact. C11. |
| R18 DomainEvent actor/payload-only rows — S1–S7 | Existing exact `actorId` proves actor role only. There is no `entityId` field. Subject-only payload selection needs an allowlisted event `name`, version and typed payload path tied to I; actor-only semantics cannot be relabeled entity ownership. | Proven subject keys/leaves of `payload`; own actor reference only per audit policy. No blanket ownership of payload. | P: own payload values, other actor/participants masked. | E on subject payload values only; preserve another actor and dispatch/event structure. Unmapped payload-only rows HOLD. | Event delivery/outbox evidence and other participants. | N conditional within mapped payload paths; no arbitrary name search. | Lee emits an event about Ann and Joanne; no actor ownership for Ann, and a known Ann path does not authorize Joanne's path. C12. |
| R19 Sponsor contact attribution — S1–S8 | `clerkUserId` proves onboarding redeemer only. Exact `contactEmail` plus reviewed binding of embedded contact snapshot to the subject is required; an `OrgPartnerContact` or invite link cannot supply that missing binding. | Proven embedded `contactName`, `contactEmail`, `contactPhone` only. `linkedinUrl`, `xHandle` require separate person-versus-company proof. Company name, website, logo and description are not personal ownership. | P for proved contact partition only; all other contacts masked. If only redeemer matches, no Sponsor export. | E only on proven contact fields; never change company row, other contacts, or redeemer link by inference. Existing exclusion remains until gate. | Shared company relationship and other contacts. | No name-based selection; N conditional only if future reviewed contact text explicitly supports it. | Ada redeems invite, Grace is embedded contact: Ada export contains no Sponsor; Ada erasure changes no Sponsor field. C13. |
| R20 AffiliateOrganization — S1–S8 | Exact `contactEmail` plus verified binding of original embedded contact; separately match each `OrgPartnerContact.email`. Organization id, membership or scholarship relation is not ownership. | Proved embedded `contactEmail`, `contactName`; subject spans of `notes` only with occurrence proof. Other contacts' fields belong to their own rows. | P: own contact values/note spans; other contacts and organization notes masked. | E on proved own contact/spans only; preserve `quota`, `name`, scholarships and all other contacts. | Organization quota and partnership obligations. | N conditional in `notes`; never infer ownership from organization name. | Ann is original contact, Joanne a partner contact; Ann's erase leaves Joanne and quota unchanged. C14. |
| R21 Vendor — S1–S8 | Exact `contactEmail` plus embedded contact snapshot provenance; shared inbox or company association alone is insufficient. | Proven `contactName`, `contactEmail`, `contactPhone`; attributed spans of `notes`. `quoteReference`, `quoteUrl`, `website`, expenses and quote amount are shared business material, withheld pending document attribution. | P for contact/note slice only; no other quote signatories or document links. | E only on own contact/spans; retain quotes, expenses and other business values. | Shared procurement and financial evidence. | N conditional in `notes`; no name matching on quote references/URLs. | Ann is vendor contact, Joanne signs the quote; Ann cannot obtain or erase Joanne's signature through vendor ownership. C15. |
| R22 MediaPartnerApplication — S1–S8 | Exact `contactEmail` and verified contact snapshot identify contact only; `reviewedBy` is reviewer, and approved sponsor link does not own publication. | Proved `contactName`, `contactEmail`; only attributed spans in `description`, `ctaTitle`, `ctaDescription`, `ctaLabel`, `reviewNotes`. URLs/logo/organization name are not personal selectors. | P: own contact/spans; reviewer and other publication participants masked. | E on own contact/spans; preserve status, organization, CTA business meaning and other people's review values; inseparable copy HOLD. | Organization application and publication commitments. | N conditional in listed prose fields only. | Ann applies for a publication edited by Joanne; Ann's erasure does not delete Joanne's CTA or review. C16. |
| R23 EventSponsor — S1–S8 | Neither `sponsorId`, onboarding nor contact relation proves a person owns the event-company contract. Need explicitly reviewed subject paths/spans backed by contact identity and contract provenance. | No currently proved personal scalar. Candidate `notes`, `customBenefits` paths and CTA text (`ctaTitle`, `ctaDescription`, `ctaLabel`) require separate proof; `contractUrl`/payment fields are not subject fields. | HOLD row inclusion until proof; then P for only attributed values, masking other signatories/contacts; no contract URL export. | E on approved spans only; preserve contract, benefits, payments, booths and company linkage. | Shared sponsorship contract and financial obligations. | N conditional in listed prose/benefit leaves after proof, never through company name. | Ann and Joanne represent one sponsor; Ann's request must not revoke Joanne's benefits or the contract. C17. |
| R24 SupportCase — S1–S8 | Exact `fromEmail` proves requester address partition; case participation proves only participant role. CSAT currently uses a one-time bearer token sent to requester; forwarded token/shared feedback does not independently prove every comment value's author. | Proven `fromEmail`, `fromName`; subject spans of `subject`, `csatComment`, `tags` only with occurrence proof. CSAT score attribution and token access require explicit review; assignee/CRM link is not subject ownership. | P: own requester values/spans; other participants masked. Existing `csatScore` export is current behavior, not evidence that all feedback belongs to requester. | Proposed E only on own values/spans; retain shared subject/CSAT, other participants and case state when unproved. Review current whole-comment clear separately before extending it. | Shared support resolution, service evidence and feedback. | N conditional in `subject`, `csatComment`, approved tag elements; not case discovery. | Ann opens a case with Joanne; “Ann arrived; Joanne needs access” must not be exported verbatim or wholly cleared for Ann. C08. |
| R25 Session — S1–S7 | Verified `speakerClerkUserId` proves only embedded primary-speaker profile. Independently linked `SessionSpeaker` does not own other speakers or session text. | Existing profile: `speakerName`, `speakerTitle`, `speakerCompany`, `speakerBio`, `speakerPhoto`, `speakerXHandle`, `speakerLinkedin`, `speakerClerkUserId` (last excluded from export). Additional subject spans in `title`, `description`, `speakerBlurb`, `recapSummary`, `newsletterSummary` need explicit occurrence proof. | P for profile and proved spans; mixed bio and other speaker content masked. Do not broaden current seven-column export into session export. | E for proved profile/spans only; preserve other speakers, shared program, recordings/slides and scheduling. Unlinked profiles HOLD. | Program integrity, co-speakers and editorial content. | N conditional in listed prose/profile bio; no discovery from `speakerName`. | Ann is verified primary speaker, Joanne co-speaker named in bio and recap; Ann's erase cannot clear Joanne's profile/recap contribution. C18. |
| R26 SessionPullQuote — S1–S7 | No verified personal key. `sessionId`, fallback primary speaker and `speakerName` do not prove who said a quote. Require approved quotation-to-person provenance before inclusion. | None automatically; after proof, attributed `speakerName` and subject spans of `quoteText`, `sourceExcerpt` only. | HOLD until provenance; then P, masking other quoted participants and unproved excerpts. | E only on proved values/spans; preserve other quotes and publication state. | Shared editorial quotation and source evidence. | N conditional in `quoteText`, `sourceExcerpt` after proof; never proof from display name. | Quote attributed to Ann contains Joanne's quoted answer; primary-speaker fallback is insufficient to erase either. C19. |
| R27 Post — S1–S7 | `authorName` is only display text; no verified author/person id. Require explicit approved author/occurrence attribution before any subject partition exists. | None automatically; after proof, own `authorName` and subject spans of `title`, `excerpt`, `body`, `category`. Image/slug/publication are not identity proof. | HOLD inclusion; then P with other authors/people masked and safe HTML projection. | E only on proved spans/display value; preserve co-authors, article and publication structure; unsafe HTML mapping HOLD. | Shared editorial record and other authors. | N conditional in listed prose, never by matching author display text alone. | Ann and Joanne co-author an article with only “Ann” in byline; no automatic whole-article ownership. C20. |
| R28 Email leading-wrapper over-match — S4, S7, S9 | Whole-column ownership remains exact normalized equality. Free-text token candidacy needs complete mailbox boundaries; wrapper syntax is not identity proof. | Only exact subject email spans in already approved text/JSON fields; no neighboring prefix, different mailbox or JSON key can become owned by substring. | P: only proved subject mailbox values; other mailboxes masked, unproved mixed leaf masked wholesale. | E: replace only subject span, never the suffix of another person's mailbox. Existing reverse-closing-wrapper check is baseline; balanced but ambiguous mailbox/prose stays HOLD. | Another person's valid address and surrounding content must survive. | No name matching; this is email tokenization, independent of N. | Subject ada@example.com differs from `_ada@example.com`; preserve unpaired prefix. Balanced `_ada@example.com_` is current wrapper behavior but ambiguous intent needs a separate test/policy. C21. |
| R29 GroupOrder and shared purchase category — S1–S7 | Exact `purchaserEmail` proves purchaser partition only; no ownership of seats, billing party or registrations via order. `TicketOrder` purchaser and billing each need their own matching mailbox. | Group purchaser `purchaserFirstName`, `purchaserLastName`, `purchaserEmail`; existing order lifecycle/money context separately allowed. Ticket billing partition remains independently gated, not expanded here. | P: own purchaser values and approved totals; other invitees/billing party masked or excluded without traversal. Never export access/claim tokens. | E only on purchaser fields; keep other seats, billing partition and financial totals. Existing GroupOrder access-token rotation must not be generalized to other shared capabilities. | Purchase accounting and other attendees' entitlements. | No free-text name matching; scalar names require their own mailbox partition. | Ann buys for Joanne while Grace pays invoice: Ann's request owns neither Joanne's seat nor Grace's billing address. C06. |
| R30 SupportCaseParticipant — S1–S7 | Exact participant `email` match only. `caseId` is not a selector granting ownership; verify name belongs to that participant snapshot. | That row's `email`, proved `name`, own source/time context; no other participant's fields. | P: Ann's values only; if an approved shared representation includes Joanne, her values are placeholders. Do not export Joanne's participant row by case traversal. | E only on Ann's email/name; Joanne's row and shared case remain unchanged. | Other participants' contact/access context. | No name-based discovery; N only if a future explicitly attributed mixed name value requires spans. | Two rows in one case: Ann/ann@example.com and Joanne/joanne@example.com. Only Ann's row is selected for Ann. C08. |
| R31 Name-only free text / JSON category — S3–S7 | No identity discovery by name. Require independently attributed record/partition or reviewed occurrence within an R-row-listed field. Name-only evidence with no such proof is HOLD. | Only approved complete subject-name spans and proven subject values; no implicit wildcard fields, JSON keys or aliases. | P: own proved names/values, placeholder for all other or unresolved material. | E on proved subject spans only; same-name ambiguity means leave field unchanged and report limitation. | Avoid corrupting unrelated people or claiming unsupported coverage. | N required; Unicode whole-token, case-insensitive, no identifier expansion. | Ann versus Joanne/Annette; Élodie versus MÉlodie; two different people named Ann. Only independently attributed complete tokens qualify. C22, then each family. |
| R32 Receipt lookup by action/name — S3, S4, S6, S7 | Only four allowlisted DSAR process receipt actions/names; token index gives candidates, exact receipt subject ownership rechecked. Ordinary actor/entity rules remain separate. | Matching subject email tokens/approved canonical receipt subject fields, not operator id, all payloads or all same-action rows. | Existing strict P projection: own subject values and approved context; operators/other subjects masked. No performance change proposed. | Preserve canonical receipt evidence; rewrite only the subject's approved receipt values, not other subjects or actor identity. | DSAR process evidence and replay/verification. | No name matching in receipt discovery. | Lee processes Ann and Joanne requests; same action/name cannot make Joanne's receipt Ann's. Indexed baseline; further performance work deferred C23. |

## Boundary examples and future red-first acceptance tests

These are proposed assertions for implementation children, not claims that the
current runtime supports name or shared-prose transformations.

1. **Substring and Unicode:** in a proved Ann span, `Ann` and `ANN` qualify;
   `Joanne`, `Annette`, `Ann_2`, and a different participant also named Ann do
   not. Do not redact `Ann` within `Ann-Marie` without that complete approved
   variant. For verified Élodie, NFC `ÉLODIE` and canonically equivalent
   decomposed `Élodie` qualify with correct original offsets; `Elodie` and
   `MÉlodie` do not. Chinese/Japanese text without a defensible token boundary
   is HOLD, not an ASCII-boundary shortcut. Tests must assert unchanged peer
   values and unchanged discovery identifiers, not just replacement counts.
2. **Mixed JSON:** a declared payload partition `{person: Ann, email: Ann's
   mailbox}` can be owned after its mailbox/role proof. A sibling partition for
   Joanne is not owned. Ann's export keeps only Ann's proved values and
   substitutes placeholders for Joanne's values; Ann's erasure changes only
   Ann's values. If names occur as object keys, preserve every original entry
   through masking/redaction collisions. An unknown third person never becomes
   exportable because a detector failed to recognize their name.
3. **Two-participant support case:** create independently verified Ann and
   Joanne participant rows under the same case, with Ann as `fromEmail`, Joanne
   in `toEmails`, and Lee as note author. Approved occurrence evidence binds
   the two spans in “Ann arrived; Joanne needs access”. Ann's export has her
   own sender/participant values; Joanne's recipient value is `[redacted]`,
   Lee's authorship value is `[redacted]`, and unapproved prose is masked.
   Ann's erasure aliases her address and replaces only her attributed name
   span: `[redacted] arrived; Joanne needs access`. Assert Joanne's entire
   participant row, address, note spans, case status and Lee's author id remain
   byte-for-byte unchanged. With missing occurrence evidence, export masks the
   whole sentence and erasure leaves it unchanged with HOLD. Run the converse
   Joanne request too; `caseId` must never select Ann's participant row for it.
4. **Company contact:** Ada's verified account is `Sponsor.clerkUserId` while
   Grace's values populate every contact field. Assert no Sponsor in Ada's
   export and exact equality of every Sponsor field before/after Ada's erase.
   Grace's request still needs embedded-contact proof; never borrow Ada's link.
5. **Email prefix:** separately test leading underscore, asterisk, tilde,
   vertical bar, apostrophe, backtick and opening brace as valid other-mailbox
   prefixes; unpaired/mismatched wrappers remain unchanged. Positive paired
   wrapper tests must not silently grant ownership to ambiguous mailbox text.
   Distinguish current ASCII boundaries from SMTPUTF8 collisions such as a
   longer Unicode mailbox containing the subject mailbox; the existing
   `KNOWN_LIMITS` warning remains. No fix is implemented here.
6. **Revalidation:** change a participant address, contact snapshot, typed
   target, or parent ownership between discovery and write. Require refusal
   without peer mutation. Test transfer histories, shared inboxes, sparse or
   malformed JSON, nested quotes, HTML attributes, alias idempotency and size
   limits. Negative tests must fail before a child adds behavior; no weakened
   existing assertions, and use real persisted effects for database children.

## Checklist traceability and explicit deferrals

| Issue item / comment | Disposition |
| --- | --- |
| Sixteen checkbox models moved from #422 | Exactly R01–R16, one distinct row each; GroupSeat's current invite-only exception is explicit. |
| #409 CRM rows about the subject | R06, R08, R09; typed ownership, not a bare `subjectId`. |
| #409 support-case content and attendee messages | R01, R13–R15, R24, R30; two-participant test above. |
| #409 group/shared orders, seats, broadcasts | R02, R10, R29; separate purchaser, invitee and billing partitions. |
| #409 name-only free text / JSON | R31 plus each row's explicit field list; unproved occurrences HOLD. |
| #409 AuditLog/DomainEvent entity rather than actor | R17, R18; DomainEvent has no entity column. |
| #409 receipt lookup performance and wrapper over-match | R32 and R28 respectively; both distinguish historical reports from current source. |
| Acceptance 1: Unicode whole-token names, no discovery expansion | I, N, R31 and per-row N column; boundary tests 1–2. |
| Acceptance 2: subject-only export/erase of shared rows | P/E and all R rows; ambiguity masks export but does not authorize erasure. |
| Acceptance 3: red-first Ann/Joanne and support tests | Proposed assertions 1 and 3; execution deferred to implementation children, since D1 changes no runtime behavior. |
| Acceptance 4: remaining limits in `KNOWN_LIMITS` | Proposed limit updates below; changing S3 is prohibited in D1. |
| [Comment 7197557350](https://github.com/The-AIE/Conference-OS/issues/421#issuecomment-7197557350): AuditLog entity-only checkbox | R17; another person's actor and IP retained. |
| [Comment 7206323259](https://github.com/The-AIE/Conference-OS/issues/421#issuecomment-7206323259): leading wrappers | R28; S7/S9 already contain closing-wrapper behavior. |
| [Comment 7208747002](https://github.com/The-AIE/Conference-OS/issues/421#issuecomment-7208747002): Sponsor checkbox | R19 and boundary test 4. The nine checked individual Clerk-selector models remain out of extension scope as listed below. |
| [Comment 7209316120](https://github.com/The-AIE/Conference-OS/issues/421#issuecomment-7209316120): two runtime findings | O1 and O2 below, separate operational follow-ups, not attribution-gated work. |
| [Comment 7219568668](https://github.com/The-AIE/Conference-OS/issues/421#issuecomment-7219568668): AffiliateOrganization, Vendor, MediaPartnerApplication, EventSponsor, SupportCase, Session/SessionPullQuote/Post checkboxes | R20–R27, distinct rows; current SupportCase/Session exceptions documented. |
| Same comment: broader LINKED categories and CONFIG exclusions | D01–D16 below, individually justified; D17–D19 also preserve related current catalog exclusions. |
| Same comment: independently owned records and phone-only CRM | D20–D22 below and I; no regression of existing selector boundaries. |
| D1 matrix fields, synthetic examples and child PR families | All R rows provide proof, selector, export, erase, retention, names and example; C01–C23 below. |

The additional catalog categories mentioned in comments are explicit deferrals,
not permission to classify them OWNED. S1/S3 record the following boundaries.
For each D row, current exclusion/limited policy is preserved; no new subject
fields, exports, erasures or name searches are proposed. A future child must
supply the full G/P/E/N proof before lifting the named hold.

| Deferral | Model/category and exact reason for retaining the boundary |
| --- | --- |
| D01 | `VolunteerWaiverAcceptance`: typed name and signed text are legal evidence linking volunteer and waiver version; existing manual-review refusal stays. Owner/legal retention decision is required, not name matching. |
| D02 | `MessageReport`: reporter, reported message and resolver are distinct roles; moderation disclosure and safety retention need a separate policy. Resolver identity owns no message. |
| D03 | `SessionAttendanceEvidence`: attendee versus recording staff; recorder id is not attendee attribution. CE evidence retention and correction policy required. |
| D04 | `AttendanceException`: attendee versus resolving staff; preserve exception/resolver evidence pending CE policy. |
| D05 | `SupportCaseViewer`: staff presence on a case is not visitor identity; presence retention and staff privacy require their own decision. |
| D06 | `CrmDeliverable`: shared partner obligations, no single contact ownership; separate contract-party attribution needed. |
| D07 | `Project`: creator plus multiple participants; creator does not own all project content. |
| D08 | `ProjectMilestone`: shared project milestone has no independent personal attribution; a name in its title proves nothing. |
| D09 | `ProjectTask`: creator, assignee and described people differ; role-specific task policy required. |
| D10 | `ProjectTaskNote`: author and `mentionedClerkIds` prove roles, not ownership of all note content; mention-notification semantics need separate review. |
| D11 | `ProjectTaskAttachment`: uploader is not every person in a file; document attribution, content projection and access retention need separate design. |
| D12 | `EventPlan`: creator and approver are operator provenance for shared event content; no whole-plan erasure. |
| D13 | `EventPlanFigure`: staff acknowledgement is not ownership of all people in a figure; shared-plan evidence retained. |
| D14 | `EventPlanDocument`: generator is provenance, not document subject; document-level attribution needed. |
| D15 | `BoothStaffToken`: issuer is not holder; shared credential revocation would change another person's access. Keep credential values excluded. |
| D16 | CONFIG records in `PII_EXEMPTIONS` and operator columns in `PERSON_REFERENCE_EXEMPTIONS`: retain each existing explicit reason. Configuration labels and staff ids do not become personal selectors because they resemble names. No CONFIG-to-OWNED migration proposed. |
| D17 | `PageView`: a browser/device can serve several people; registration visitor link cannot establish exclusive telemetry ownership. |
| D18 | `DirectoryConnection`, `MessageBlock`: preserve existing initiating-side metadata exports only, peer/incoming exclusions, and no erasure of shared contact/safety edges. |
| D19 | `EventTestimonial`, `TicketInvoice`: display-only testimonial attribution and shared invoice capability/financial evidence remain excluded under their separate S3 reasons; neither is solved by a name or order link. |
| D20 | `CommPreference`, `VolunteerSignup`, `CfpReviewer`, `SpeakerApplicant`, `BugReport`, `PushSubscription`, `EventMember`, `CeProgramRole`, `PartnerOnboardingInvite`: comment confirms individual Clerk selectors; no new discovery or shared-company ownership through them. Existing free-text limitations still apply. |
| D21 | `SessionSpeaker`, `UserBadge`, `KarmaLedgerEntry`, `McpOAuthAuthorizationCode`: keep verified Clerk ownership and credential export exclusion. Unlinked speaker display names remain HOLD; a linked speaker does not own R25–R27 shared content. |
| D22 | `CrmContactEnrichment`, `CrmContactLink`, `OrgPartnerContact`: retain existing independently proved per-person policies; phone-only CRM does not seed dependent ownership and partner-contact links do not own company containers. |

## Held decisions and proposed limit updates

Privacy/schema reviewers must decide historical person-to-field provenance,
role-specific audit/reference retention, confidential CFP disclosure, collision
snapshot ownership, company/social-profile attribution, bearer CSAT ambiguity,
and editorial/attachment attribution. No guessed identifier, default “all
fields”, name-only join, or assumed legal retention period resolves those holds.
Even an exact email can require a HOLD for shared inbox or conflicting snapshot
evidence. A name boundary algorithm cannot resolve two people with the same name.

Each approved implementation child must update `KNOWN_LIMITS` and export
exclusions to state its **actual** supported fields, remaining held partitions,
normalization support, historical/transfer limitations and retention reason.
Keep the present names-are-not-identifiers, third-party-text, unlinked-speaker,
SMTPUTF8, processor-copy and manual-waiver limitations until code and real tests
justify narrowing them. For ambiguous erasure, preserve data and expose a
subject-free retained/manual-review outcome rather than a false completeness
claim. D1 proposes this outcome contract without changing request status,
retention code, runtime notes, receipts or catalogs.

## Small child units, one model family per PR

These are a sequence proposal. No child issue, branch or implementation is
created by D1. Each child rechecks live file claims and current source; shared
catalog/projection edits serialize, even when domain families are independent.
Begin with a failing effect test, implement only the approved family partition,
prove peer preservation and idempotency, then update that family's limits.
Any additive schema unit must be separately approved and delivered before the
behavior depending on it; no schema choice is presumed by this design.

| Child | Family / rows | Small deliverable after approval |
| --- | --- | --- |
| C01 | Attendee conversation / R01 | Sender/recipient role proofs and body partition tests. |
| C02 | Broadcast delivery / R02 | Recipient-bound audience path contract; no full broadcast ownership. |
| C03 | CFP review records / R03–R05 | One confidential-review policy, reviewer/applicant separation; split further if review size requires. |
| C04 | CRM personal-target annotations / R06, R08, R09 | Typed scoped target proof and per-field note/task/activity spans. |
| C05 | CRM collision snapshots / R07 | Incoming/existing historical identity proof, including shared-address refusal. |
| C06 | Group purchase / R10, R29 | Independent purchaser/invitee partitions and retained billing/access boundaries. |
| C07 | Referral reporting / R11, R12 | Referrer versus report recipient versus referred-person partitions. |
| C08 | Support cases / R13, R14, R24, R30 | Two-participant proof first; requester/CSAT/quoted message/author partitions, no case-wide ownership. |
| C09 | Support chat / R15 | Visitor context versus turn author; selective content policy. |
| C10 | Unrouted mail / R16 | Sender/recipient partitions and versioned raw-payload contract. |
| C11 | AuditLog / R17 | Writer-backed entity type mapping, actor/IP preservation and audit retention. |
| C12 | DomainEvent / R18 | One approved event payload contract first; no generic JSON discovery. |
| C13 | Sponsor contact / R19 | Redeemer/contact distinction with Ada/Grace negative test. |
| C14 | Affiliate contact / R20 | Original versus additional contacts; quota/notes preservation. |
| C15 | Vendor contact / R21 | Contact partition separate from quotes/expenses. |
| C16 | Media application / R22 | Contact partition separate from publication/review content. |
| C17 | Event sponsorship / R23 | Contract-party evidence; keep business benefits/payments intact. |
| C18 | Session program / R25 | Verified primary-profile boundary and shared bio/program spans. |
| C19 | Session quotations / R26 | Quote-speaker provenance before display-name treatment. |
| C20 | Post editorial / R27 | Author/occurrence provenance and safe HTML span policy. |
| C21 | Email token boundaries / R28 | Reproduce only remaining ambiguity; preserve existing paired-wrapper regression tests. No unrelated model coverage. |
| C22 | Name transformation contract / R31 | Pure supported-boundary tests and reviewed occurrence proof interface; no discovery or model enablement. Families adopt separately. |
| C23 | Process receipt lookup / R32 | Separate performance investigation only if current indexed behavior warrants it; prove query plans on authorized disposable data in its own unit. |

O1 and O2 are **separate operational runtime follow-ups**, outside D1 and not
blocked on attribution approval:

- **O1 — watchdog release:** the reported rollback/old-watchdog terminal
  `FAILED` path can leave `activeErasureKey` held. A coordinator-owned follow-up
  must verify release on every terminal transition, including rollback cases.
- **O2 — discovery heartbeat:** long discovery without progress can be retired
  as stale and revived alongside a newer request. A separate follow-up must
  test heartbeat and conditional revival/claim ownership under concurrent runs.

Relevant current sources are [watchdog](../../src/inngest/data-subject-request-watchdog.ts),
[request lifecycle](../../src/lib/data-subject-rights/requests.ts), S6 and their
[watchdog tests](../../tests/unit/data-subject-request-watchdog.test.ts).
This document records the reported findings; it neither implements fixes nor
attests that either defect is currently reproduced or resolved.
