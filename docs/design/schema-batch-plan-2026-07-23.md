# Batch schema plan — 2026-07-23

**Status:** Approved design (Fable, delegated design authority)
**Scope:** Design only. No `prisma/schema.prisma` edits, no migrations, no app code.
**Claim:** `schema-batch-design` (historical claim ledger, since retired).

---

## 1. Why this document exists

The last wave fanned out parallel agent branches that each independently added
fields/models to `prisma/schema.prisma`. Because a merge to `main` is a guarded
Production schema apply (Vercel `scripts/build.mjs` → additive gate →
`prisma migrate deploy`, no down-migrations), every schema PR must merge
serialized and drift-checked — and independently-guessed shapes collided at
merge time (naming overlaps, competing models for the same concept, relation
churn in the `Event` model block).

This document is the ONE coherent design pass for every schema-relevant issue
in the next wave. Implementation agents build against the shapes below instead
of inventing their own. Rules of engagement (unchanged, from `AGENTS.md`,
`AGENTS.md` schema rules, and `docs/release-architecture/migration-safety-checklist.md`):

- **Additive only.** New models, optional-or-defaulted columns, new enum
  values, new indexes. Never rename/reformat/drop existing lines. Follow the
  existing repo precedent of `Boolean? @default(false)`-style
  nullable-plus-default for new columns on populated tables.
- **Single schema claimant at a time; schema merges serialize** even when the
  branches were built in parallel. This plan reduces merge-time conflicts and
  design incoherence; it does not remove serialization.
- **Relation back-fields on `Event` append at the END of the Event model's
  relation block**, one line, with the issue number in a trailing comment.
  This is the highest-traffic conflict region in the file; append-at-end makes
  every rebase a trivial take-both.
- Every new model carries `///` doc comments naming the owning issue, matching
  the existing house style.
- Secrets stay in env (repo convention); models store non-secret config,
  status, and ledgers.

### Issues covered

| Wave | Issue | Schema payload |
|---|---|---|
| 0 | #578 | `@@unique` on `VirtualRegistration` |
| A (Luma, Tier C) | #198 | `TicketType.tierGroup/tierOrder/tierProgressionRule` |
| A | #514 | `LumaEventLink`, `LumaTicketTypeMap`, `LumaCouponMap` |
| A | #513 | `LumaWebhookEvent`, `LumaOrderMirror` |
| B (CE Ops #518) | #519 | `CeProgram`, `CeProviderApproval`, `CeProgramRole`, `CeParticipantProfile` |
| B | #520 | `SessionAttendanceEvidence`, `AttendanceException` |
| B | #521 | `CeCreditOffering`, `CeProgramSession`, `SessionLearningMeta`, `CompletionRule`, `CeAssessment`, `CeAssessmentResult`, `CompletionAward`, `CompletionAwardBatch` |
| B | #522 | `IssuedCertificate` |
| B | #523 | `CredlyTemplateMap`, `CredlyIssuance` |
| B | #524 | `CreditReportBatch`, `CreditReportRow` |
| C (independents) | #116 | `Event.visibility` + `accessPasswordHash` |
| C | #3 | `Event.customDomain` |
| C | #137 | `EmbedConfig` |
| C | #115 | `DiscordIntegration`, `DiscordDelivery` |
| Held | #6, #296, #13, #20 | see §5 |

### Excluded — already claimed in `docs/active-work.md` with an explicit schema decision

#142 (Event certificate-of-attendance settings), #165 (`SessionTranscript`),
#60 (`Session.isFeatured/featuredOrder`), #8 (`SeatingChart/Seat/SeatAssignment`),
#9 (`EventHotelBlock`), #80 (`FieldMapping`), #279 (`MeetupMemberLink`),
#579 (explicitly no-schema; reuses `CommPreference`). Do not re-plan these.
Their in-flight shapes were checked for collisions with everything below.

---

## 2. Per-issue designs

### Wave 0 — #578: `VirtualRegistration` idempotency unique

```prisma
model VirtualRegistration {
  // ... existing fields unchanged ...
  @@unique([virtualSessionId, email])
}
```

**Rationale.** Two concurrent writers (auto-enroll + Beehiiv reconcile cron)
can both miss an existing row and double-insert. The unique constraint plus
upsert in both creation paths closes it.

**Sequencing constraint.** Adding a unique constraint to a populated table is
additive-safe ONLY if no duplicate `(virtualSessionId, email)` pairs exist.
The PR must ship with (a) a nonprod duplicate scan, (b) a documented dedupe
plan for Production if any are found (Mark-authorized data mutation per the
checklist), and (c) the migration rehearsed on a Neon branch (#585 workflow).
This lands FIRST because #520's virtual-evidence lane leans on
`VirtualRegistration` rows being one-per-person-per-session.

---

### Wave A — Luma checkout (epic #512, Tier C, `agent:codex` lane)

Design doc of record: `docs/integrations/luma-checkout.md`. The shapes below
make its §7 illustrative sketch concrete.

#### #198 — sequential ticket ladders (prerequisite for #514)

```prisma
/// #198: progression rule for a tier ladder. Stored on each member row and
/// validated app-side to be uniform within a (eventId, tierGroup).
enum TierProgressionRule {
  SOLD_OUT            // next tier unlocks only when prior tier sells out
  SOLD_OUT_OR_EXPIRED // ...or when the prior tier's sale window ends
}

model TicketType {
  // ... existing fields unchanged ...
  /// #198: ladder membership. Null = standalone ticket type (today's behavior).
  tierGroup           String?
  /// #198: 1-based position within tierGroup; unique per (event, group), app-validated.
  tierOrder           Int?
  tierProgressionRule TierProgressionRule?

  @@index([eventId, tierGroup, tierOrder])
}
```

**Decisions.** (1) No `TicketTierGroup` join model — the group is a string key
on the member rows, mirroring how the issue itself specs it; a two-field
config does not justify a table, and the centralized validator enforces
uniform rule + unique positive ordering per group. (2) The ladder evaluator is
pure app code over occupied inventory (confirmed registrations + unexpired
holds) — deliberately **no** cached "activeTier" column; count-don't-cache is
the established repo pattern (`TicketType.sold` is the legacy exception, not
the model).

**Coupling.** #514 pushes each ladder tier as its own Luma ticket type and
Luma enforces open/closed at point of sale, but our native display and any
surviving native flows (invoice, group claim) still need the evaluator, so
#198 stays a real feature, not display sugar. #198 merges before #514.

#### #514 — catalog + coupon push (mapping tables)

```prisma
/// #514: one row linking a ConferenceOS event to its Luma event. Created when
/// the organizer connects/publishes the catalog to Luma. Credentials (Luma
/// Plus API key) are env-only; this stores non-secret identifiers + state.
model LumaEventLink {
  id                String    @id @default(cuid())
  eventId           String    @unique
  event             Event     @relation(fields: [eventId], references: [id], onDelete: Cascade)
  lumaEventApiId    String    @unique
  lumaCalendarApiId String?
  /// EMBED | DIRECT_LINK — buyer handoff mechanics (Apple Pay needs direct link).
  checkoutMode      String    @default("EMBED")
  enabled           Boolean   @default(false)
  lastPushedAt      DateTime?
  lastError         String?
  createdAt         DateTime  @default(now())
  updatedAt         DateTime  @updatedAt
}

/// #514: TicketType -> Luma ticket type mapping. lastPushHash detects drift
/// and suppresses no-op writes (rate limits: 200/min calendar key).
model LumaTicketTypeMap {
  id                  String    @id @default(cuid())
  eventId             String
  event               Event     @relation(fields: [eventId], references: [id], onDelete: Cascade)
  ticketTypeId        String    @unique
  ticketType          TicketType @relation(fields: [ticketTypeId], references: [id], onDelete: Cascade)
  lumaTicketTypeApiId String    @unique
  lastPushedAt        DateTime?
  lastPushHash        String?
  /// ACTIVE | RETIRED (retired = deleted/closed on Luma; row kept for audit).
  status              String    @default("ACTIVE")
  lastError           String?
  createdAt           DateTime  @default(now())
  updatedAt           DateTime  @updatedAt

  @@index([eventId])
}

enum LumaCouponScope {
  EVENT
  CALENDAR
}

/// #514: DiscountCode -> Luma coupon mapping. Comp/scholarship codes are
/// expressed as 100%-off coupons.
model LumaCouponMap {
  id              String          @id @default(cuid())
  eventId         String
  event           Event           @relation(fields: [eventId], references: [id], onDelete: Cascade)
  discountCodeId  String          @unique
  discountCode    DiscountCode    @relation(fields: [discountCodeId], references: [id], onDelete: Cascade)
  lumaCouponApiId String          @unique
  scope           LumaCouponScope @default(EVENT)
  code            String
  lastPushedAt    DateTime?
  lastPushHash    String?
  status          String          @default("ACTIVE")
  lastError       String?
  createdAt       DateTime        @default(now())
  updatedAt       DateTime        @updatedAt

  @@index([eventId])
}
```

**Decision (recorded per epic requirement, was an open question in the design
doc §8):** group/corporate buy-N-assign-later (F-31/#134) and pay-by-invoice
**stay native**. Existing `GroupOrder`/`GroupSeat`/`TicketOrder`/`TicketInvoice`
machinery already implements claim links and invoice terms; forcing them
through Luma multi-quantity + guest invitations would put a second
source-of-truth in the middle of the highest-reconciliation-risk flow for no
buyer-visible gain. Luma covers card-checkout single/multi-quantity paths.
Consequence: reconciliation (§9 of the design doc) treats native invoice/group
registrations as ConferenceOS-authoritative and excludes them from the
Luma-order diff. This is an integration-architecture call within delegated
authority; the *commercial* Luma Plus prerequisite is flagged for Mark (§6).

#### #513 — webhook ingest + reconciliation (merges after #514)

```prisma
/// #513: raw webhook audit row — persisted BEFORE any action is taken, so a
/// bad handler can be replayed. dedupeKey = provider delivery id when present,
/// else sha256(type + object id + payload timestamp).
model LumaWebhookEvent {
  id             String    @id @default(cuid())
  eventId        String?
  lumaEventType  String
  lumaObjectId   String?
  dedupeKey      String    @unique
  signatureValid Boolean
  raw            Json
  /// RECEIVED | PROCESSED | SKIPPED | ERROR
  status         String    @default("RECEIVED")
  error          String?
  receivedAt     DateTime  @default(now())
  processedAt    DateTime?

  @@index([eventId, receivedAt])
  @@index([status, receivedAt])
}

enum LumaOrderStatus {
  REGISTERED
  CHECKED_IN
  CANCELED
  REFUNDED
}

/// #513: per-ticket mirror of a Luma sale. lumaTicketApiId unique = the
/// idempotency spine (webhook redelivery is a no-op). Links back to the
/// Registration created/updated by the ingest.
model LumaOrderMirror {
  id                  String          @id @default(cuid())
  eventId             String
  event               Event           @relation(fields: [eventId], references: [id], onDelete: Cascade)
  lumaGuestApiId      String
  lumaTicketApiId     String          @unique
  lumaTicketTypeApiId String?
  registrationId      String?         @unique
  registration        Registration?   @relation(fields: [registrationId], references: [id], onDelete: SetNull)
  stripePaymentRef    String?
  amountCents         Int?
  currency            String          @default("usd")
  couponCode          String?
  status              LumaOrderStatus @default(REGISTERED)
  raw                 Json?
  webhookReceivedAt   DateTime?
  createdAt           DateTime        @default(now())
  updatedAt           DateTime        @updatedAt

  @@index([eventId, status])
  @@index([lumaGuestApiId])
  @@index([stripePaymentRef])
}
```

**Decisions.** (1) Idempotency lives at TWO levels: `LumaWebhookEvent.dedupeKey`
(transport) and `LumaOrderMirror.lumaTicketApiId` unique (domain) — redelivery
can never double-create a Registration or double-decrement inventory.
(2) The mirror keeps `registrationId` nullable + `SetNull`: a mirror row must
survive even if the local registration is erased (GDPR #140), because it is
the money audit trail. (3) Reconciliation findings are computed, reported (AI
may summarize), and remediated by humans/code — **no reconciliation-state
model**; a report is derived, not stored, consistent with count-don't-cache.

---

### Wave B — CE Operations (epic #518)

The epic's own architectural principles drive every choice here:
`CompletionAward` is the single immutable source of truth; certificates,
Credly badges, transcripts, and rosters are projections of the same award;
engagement `Badge`/`UserBadge` (karma) are never touched; check-in/`SessionSignup`
never equal attendance; no universal `ceuCount`.

**The unifying decision (biggest cross-issue coupling in this batch):**
#519 and #521 both call for provider/program records, #520 needs a policy
anchor, and #522/#523/#524 all need "the same award identifier." One spine,
owned as follows: **#519 owns the governance layer** (`CeProgram` and its
satellites), **#521 owns the learning/award layer** and — critically — the
public identifier: `CompletionAward.serial` + `verificationToken` live on the
award itself, NOT on the certificate. The certificate (#522), the Credly badge
(#523), the transcript (computed), and the roster row (#524) all resolve to
that one serial. No second ledger anywhere.

A second standing decision: **all CE data keys on `registrationId`, never
`clerkUserId`** — #521/#523 require guest attendees (no Clerk account) to earn
credentials. Approver/actor fields use Clerk ids; subjects use registrations.

#### #519 — readiness wizard + provider governance

```prisma
/// #519/#524: credential bodies the platform understands. OTHER + the
/// body-name string on approvals covers unlisted bodies without migrations.
enum CreditBodyKind {
  SHRM
  PMI
  ISACA
  NASBA
  NC_CLE
  IACET
  OTHER
}

enum CeProgramStatus {
  DRAFT
  READY      // preflight green
  PUBLISHED  // advertised to attendees
  ARCHIVED
}

/// #519: a credit-bearing education program for an event. The anchor row for
/// the whole CE spine; everything in #520–#524 hangs off it directly or
/// through CompletionAward.
model CeProgram {
  id            String          @id @default(cuid())
  eventId       String
  event         Event           @relation(fields: [eventId], references: [id], onDelete: Cascade)
  name          String
  description   String?
  status        CeProgramStatus @default(DRAFT)
  /// Latest preflight result snapshot {check, pass, detail}[] — display only,
  /// recomputed on demand; gates are enforced in app code from live data.
  preflightJson Json?
  /// Attendee-facing completion criteria + credit disclaimers, generated from
  /// configured truth and editable copy.
  attendeeCopy  String?
  createdAt     DateTime        @default(now())
  updatedAt     DateTime        @updatedAt

  approvals    CeProviderApproval[]
  roles        CeProgramRole[]
  offerings    CeCreditOffering[]   // #521
  sessions     CeProgramSession[]   // #521
  rules        CompletionRule[]     // #521
  assessments  CeAssessment[]       // #521
  awards       CompletionAward[]    // #521
  awardBatches CompletionAwardBatch[] // #521
  reportBatches CreditReportBatch[] // #524

  @@index([eventId, status])
}

/// #519: provider/program approval evidence + deadline calendar for one
/// credential body. "Credit-bearing sessions cannot be published as approved
/// when required approval evidence is absent or expired" is enforced in app
/// code against these rows.
model CeProviderApproval {
  id                  String         @id @default(cuid())
  programId           String
  program             CeProgram      @relation(fields: [programId], references: [id], onDelete: Cascade)
  body                CreditBodyKind
  /// Free-text body name when body = OTHER.
  bodyName            String?
  providerLegalName   String
  /// Provider/sponsor number issued by the body (e.g. NASBA sponsor id).
  providerExternalId  String?
  /// Program/activity id where the body issues one.
  activityExternalId  String?
  /// PLANNED | APPLIED | APPROVED | DENIED | EXPIRED
  status              String         @default("PLANNED")
  approvedAt          DateTime?
  expiresAt           DateTime?
  applicationDeadline DateTime?
  reportingDeadline   DateTime?
  evidenceUrl         String?
  notes               String?
  createdAt           DateTime       @default(now())
  updatedAt           DateTime       @updatedAt

  @@index([programId, body])
  @@index([status, expiresAt])
}

enum CeProgramRoleKind {
  PROGRAM_ADMIN     // may approve award batches
  CONTENT_REVIEWER
  EVENT_MONITOR
  PRIVACY_OWNER
}

/// #519: required human roles. Email is the assignment key (may predate
/// sign-in), same pattern as CfpReviewer/EventMember.
model CeProgramRole {
  id          String            @id @default(cuid())
  programId   String
  program     CeProgram         @relation(fields: [programId], references: [id], onDelete: Cascade)
  role        CeProgramRoleKind
  email       String
  clerkUserId String?
  name        String?
  createdAt   DateTime          @default(now())
  updatedAt   DateTime          @updatedAt

  @@unique([programId, role, email])
  @@index([programId])
}

/// #519 (consumed by #524): optional registration-time CE discovery —
/// profession, jurisdiction, requested bodies, and body-required license ids.
/// Structured (not a RegistrationQuestion) because #524 roster exports need
/// typed access. licenseIdsJson is a {bodyKey: licenseId} map, server-only,
/// collected ONLY for bodies that require roster reporting (data
/// minimization); candidates for field-level encryption when #95 lands.
model CeParticipantProfile {
  id              String       @id @default(cuid())
  eventId         String
  event           Event        @relation(fields: [eventId], references: [id], onDelete: Cascade)
  registrationId  String       @unique
  registration    Registration @relation(fields: [registrationId], references: [id], onDelete: Cascade)
  profession      String?
  jurisdiction    String?
  requestedBodies CreditBodyKind[] @default([])
  licenseIdsJson  Json?
  createdAt       DateTime     @default(now())
  updatedAt       DateTime     @updatedAt

  @@index([eventId])
}
```

**Decision.** The wizard/preflight/runbook/marketing-gate machinery of #519 is
app code + docs; only the durable governance facts get tables. `preflightJson`
is a display snapshot, never an enforcement input.

#### #520 — session attendance evidence

```prisma
/// #520: one evidence fact. Append-only; corrections are NEW rows pointing at
/// the row they supersede — evidence is never edited in place.
enum AttendanceEvidenceKind {
  ENTRY_SCAN
  EXIT_SCAN
  VIRTUAL_JOIN
  VIRTUAL_LEAVE
  CHECKPOINT
  MANUAL
}

model SessionAttendanceEvidence {
  id             String                 @id @default(cuid())
  eventId        String
  event          Event                  @relation(fields: [eventId], references: [id], onDelete: Cascade)
  sessionId      String
  session        Session                @relation(fields: [sessionId], references: [id], onDelete: Cascade)
  registrationId String
  registration   Registration           @relation(fields: [registrationId], references: [id], onDelete: Cascade)
  kind           AttendanceEvidenceKind
  occurredAt     DateTime
  /// scanner | virtual:<provider> | manual | import
  source         String
  deviceId       String?
  /// Staff/actor identity for scans + manual entries.
  recordedByClerkId String?
  /// Client-generated id for offline-capable scanners; the unique below makes
  /// offline replay/retry idempotent. Null for server-originated evidence.
  clientEventId  String?
  /// For VirtualRegistration-derived telemetry: the source row id (audit).
  virtualRegistrationId String?
  /// HIGH | MEDIUM | LOW — e.g. exit inferred from session end vs scanned.
  confidence     String    @default("HIGH")
  /// Correction chain: this row replaces supersededId (reason required app-side).
  supersededId   String?
  reason         String?
  createdAt      DateTime  @default(now())

  @@unique([eventId, clientEventId])
  @@index([sessionId, registrationId, occurredAt])
  @@index([eventId, registrationId])
  @@index([registrationId, kind])
}

/// #520: anomaly queue row (overlap, duplicate, scan-and-leave, late entry,
/// early exit, impossible attendance). detail carries detector output incl.
/// previous/new values for manual corrections.
model AttendanceException {
  id                String    @id @default(cuid())
  eventId           String
  event             Event     @relation(fields: [eventId], references: [id], onDelete: Cascade)
  sessionId         String?
  registrationId    String
  /// OVERLAP | DUPLICATE | SCAN_AND_LEAVE | LATE_ENTRY | EARLY_EXIT | IMPOSSIBLE
  kind              String
  /// OPEN | RESOLVED | DISMISSED
  status            String    @default("OPEN")
  detail            Json?
  resolutionNote    String?
  resolvedByClerkId String?
  resolvedAt        DateTime?
  createdAt         DateTime  @default(now())
  updatedAt         DateTime  @updatedAt

  @@index([eventId, status, createdAt])
  @@index([registrationId])
}
```

**Decisions.** (1) No stored per-session attendance *summary* — eligible
minutes are computed by #521's evaluator from the evidence chain and snapshotted
into the award; storing both invites drift. (2) Virtual evidence rows are
derived from `VirtualRegistration` telemetry (join/leave/watch-time already
captured there) into the same evidence table so #521 evaluates ONE shape;
`virtualRegistrationId` preserves provenance. This is why #578 merges first.
(3) `Registration.checkInAt` and `SessionSignup` are inputs to *detectors*
(e.g. signup-but-no-scan) but never become evidence rows themselves.

#### #521 — completion engine + immutable award ledger

```prisma
/// #521: what a program offers for one credential body. No universal ceuCount:
/// unit semantics live in the adapter identified by adapterKey.
model CeCreditOffering {
  id           String              @id @default(cuid())
  programId    String
  program      CeProgram           @relation(fields: [programId], references: [id], onDelete: Cascade)
  body         CreditBodyKind
  /// e.g. "PDC" | "CPE" | "CLE hour" | "completion-hours"
  creditType   String
  /// Adapter key: "neutral-hours" first; branded adapters land in #524.
  adapterKey   String              @default("neutral-hours")
  approvalId   String?
  approval     CeProviderApproval? @relation(fields: [approvalId], references: [id], onDelete: SetNull)
  createdAt    DateTime            @default(now())
  updatedAt    DateTime            @updatedAt

  awards       CompletionAward[]
  credlyTemplates CredlyTemplateMap[] // #523

  @@index([programId])
}
```
*(add `approvals`→`CeCreditOffering[]` back-relation on `CeProviderApproval`)*

```prisma
/// #521: which sessions count toward a program, with per-program eligibility.
model CeProgramSession {
  id              String    @id @default(cuid())
  programId       String
  program         CeProgram @relation(fields: [programId], references: [id], onDelete: Cascade)
  sessionId       String
  session         Session   @relation(fields: [sessionId], references: [id], onDelete: Cascade)
  /// Override of eligible instructional minutes (excl. breaks/meals/sales
  /// segments). Null = derive from SessionLearningMeta / session duration.
  eligibleMinutes Int?
  required        Boolean   @default(false)
  createdAt       DateTime  @default(now())

  @@unique([programId, sessionId])
  @@index([sessionId])
}

/// #521: learning-design metadata for a session (1:1). Program-independent
/// facts; program-specific eligibility lives on CeProgramSession.
model SessionLearningMeta {
  id                       String   @id @default(cuid())
  sessionId                String   @unique
  session                  Session  @relation(fields: [sessionId], references: [id], onDelete: Cascade)
  eventId                  String
  objectives               String[] @default([])
  instructionalLevel       String?
  prerequisites            String?
  deliveryMethod           String?  // group-live | group-internet-based | ...
  fieldOfStudy             String?
  eligibleMinutes          Int?
  instructorQualifications String?
  createdAt                DateTime @default(now())
  updatedAt                DateTime @updatedAt

  @@index([eventId])
}

/// #521: versioned completion rule. definition is the full rule document
/// (min %, required scan kinds, checkpoints, evaluation/assessment
/// requirements, pass score). Rows are immutable once an award references
/// them; edits create a new version.
model CompletionRule {
  id               String    @id @default(cuid())
  programId        String
  program          CeProgram @relation(fields: [programId], references: [id], onDelete: Cascade)
  version          Int
  /// DRAFT | ACTIVE | RETIRED
  status           String    @default("DRAFT")
  definition       Json
  createdByClerkId String?
  createdAt        DateTime  @default(now())

  awards CompletionAward[]

  @@unique([programId, version])
}

/// #521: an assessment or evaluation attached to a program (optionally to one
/// session). definition holds the instrument; results are separate.
model CeAssessment {
  id        String    @id @default(cuid())
  programId String
  program   CeProgram @relation(fields: [programId], references: [id], onDelete: Cascade)
  sessionId String?
  /// ASSESSMENT | EVALUATION
  kind      String
  title     String
  definition Json?
  passScore Int?
  required  Boolean   @default(false)
  createdAt DateTime  @default(now())
  updatedAt DateTime  @updatedAt

  results CeAssessmentResult[]

  @@index([programId])
}

model CeAssessmentResult {
  id             String       @id @default(cuid())
  assessmentId   String
  assessment     CeAssessment @relation(fields: [assessmentId], references: [id], onDelete: Cascade)
  registrationId String
  registration   Registration @relation(fields: [registrationId], references: [id], onDelete: Cascade)
  score          Int?
  passed         Boolean?
  responsesJson  Json?
  submittedAt    DateTime     @default(now())

  @@unique([assessmentId, registrationId])
  @@index([registrationId])
}

enum CompletionAwardStatus {
  PENDING_APPROVAL
  APPROVED
  REPLACED   // superseded by a correction/replacement award
  REVOKED
}

/// #521: THE immutable source of truth for the whole epic. Certificate (#522),
/// Credly badge (#523), transcript, and roster rows (#524) are projections of
/// this row and resolve via `serial`. Corrections/replacements create a NEW
/// award pointing at the old one; nothing is edited after approval.
model CompletionAward {
  id                String                @id @default(cuid())
  eventId           String
  event             Event                 @relation(fields: [eventId], references: [id], onDelete: Cascade)
  programId         String
  program           CeProgram             @relation(fields: [programId], references: [id], onDelete: Cascade)
  offeringId        String?
  offering          CeCreditOffering?     @relation(fields: [offeringId], references: [id], onDelete: SetNull)
  registrationId    String
  registration      Registration          @relation(fields: [registrationId], references: [id], onDelete: Cascade)
  ruleId            String
  rule              CompletionRule        @relation(fields: [ruleId], references: [id])
  batchId           String?
  batch             CompletionAwardBatch? @relation(fields: [batchId], references: [id], onDelete: SetNull)
  status            CompletionAwardStatus @default(PENDING_APPROVAL)
  /// Frozen evidence inputs at evaluation time (attendance chain refs, minutes,
  /// assessment results, exceptions considered).
  evidenceSnapshot  Json
  /// Deterministic calculation record: adapterKey, adapterVersion, unit math,
  /// human-readable explanation.
  calculationJson   Json
  /// Body-specific unit amount + label ("1.75", "PDC"). Display convenience;
  /// calculationJson is authoritative.
  unitsAmount       Decimal?              @db.Decimal(8, 2)
  unitsLabel        String?
  /// Public identifier printed on the certificate, in Credly evidence, and in
  /// rosters. Human-safe opaque id, generated with crypto randomness.
  serial            String                @unique
  /// Opaque token for the public verification page (#522). Distinct from
  /// serial so verification URLs can be rotated without reprinting serials.
  verificationToken String                @unique
  approvedByClerkId String?
  approvedAt        DateTime?
  /// Replacement chain (correction): this award replaces replacesAwardId.
  replacesAwardId   String?
  revokedAt         DateTime?
  revokedReason     String?
  createdAt         DateTime              @default(now())
  updatedAt         DateTime              @updatedAt

  certificates   IssuedCertificate[] // #522
  credlyIssuance CredlyIssuance?     // #523
  reportRows     CreditReportRow[]   // #524

  @@index([eventId, programId, status])
  @@index([registrationId])
  @@index([programId, offeringId, registrationId, status])
}

/// #521: approval batch — an authorized PROGRAM_ADMIN approves a batch after
/// reviewing its exceptions.
model CompletionAwardBatch {
  id                String    @id @default(cuid())
  eventId           String
  programId         String
  program           CeProgram @relation(fields: [programId], references: [id], onDelete: Cascade)
  /// DRAFT | APPROVED | CANCELED
  status            String    @default("DRAFT")
  exceptionSummary  Json?
  approvedByClerkId String?
  approvedAt        DateTime?
  createdAt         DateTime  @default(now())
  updatedAt         DateTime  @updatedAt

  awards CompletionAward[]

  @@index([programId, status])
}
```

**Decisions.** (1) "One active award per (registration, offering)" is enforced
in app code, not a DB unique, because replacement chains legitimately hold
multiple rows; the partial-unique alternative isn't expressible in Prisma.
(2) `serial`/`verificationToken` on the AWARD (not the certificate) is the
keystone: epic AC "certificate, transcript, verification page, and Credly
badge resolve to the same award identifier" falls out structurally.
(3) `ruleId` has NO cascade from rule deletion — rules referenced by awards
are immutable and undeletable (app-enforced; Prisma default `Restrict`
behavior on required relations backs this).

#### #522 — certificates, transcript, verification

```prisma
enum CertificateKind {
  ATTENDANCE
  SESSION_COMPLETION
  TRACK_COMPLETION
  ASSESSMENT_COMPLETION
  PROFESSIONAL_CREDIT
}

/// #522: a rendered-certificate ledger row — a PROJECTION of CompletionAward,
/// never a second source of truth. Facts on the PDF come from the award's
/// immutable snapshot. Re-renders/replacements bump version; the prior row is
/// marked REPLACED, preserving the trail.
model IssuedCertificate {
  id          String          @id @default(cuid())
  eventId     String
  awardId     String
  award       CompletionAward @relation(fields: [awardId], references: [id], onDelete: Cascade)
  kind        CertificateKind
  templateKey String
  version     Int             @default(1)
  /// CURRENT | REPLACED | REVOKED
  status      String          @default("CURRENT")
  pdfUrl      String?
  /// Render inputs hash — regenerate-on-demand cache key + audit.
  contentHash String?
  generatedAt DateTime        @default(now())
  emailedAt   DateTime?
  createdAt   DateTime        @default(now())
  updatedAt   DateTime        @updatedAt

  @@unique([awardId, version])
  @@index([eventId])
}
```

**Decisions.** (1) The attendee **transcript is computed** (awards + evidence +
sessions per registration) — no table. (2) The public verification page reads
`CompletionAward` by `verificationToken` and exposes only approved facts +
state (valid/replaced/revoked); no schema beyond #521. (3) **Boundary with
in-flight #142:** #142's event-level certificate-of-attendance settings and
generator stay exactly as claimed (bounded, event check-in based). #522's
`CertificateKind.ATTENDANCE` exists so a *program* can also issue an
award-backed attendance credential, but #522 must NOT modify #142's Event
fields or routes. If unification is ever wanted, it is an app-level refactor
in a later wave — not schema.

#### #523 — Credly by Pearson

```prisma
/// #523: ConferenceOS credential offering -> approved Credly badge template.
/// Credly API credentials are env-only (no connection/token model).
model CredlyTemplateMap {
  id               String           @id @default(cuid())
  offeringId       String
  offering         CeCreditOffering @relation(fields: [offeringId], references: [id], onDelete: Cascade)
  credlyTemplateId String
  active           Boolean          @default(true)
  notes            String?
  createdAt        DateTime         @default(now())
  updatedAt        DateTime         @updatedAt

  @@unique([offeringId, credlyTemplateId])
}

enum CredlyIssuanceStatus {
  PENDING
  ISSUED     // created at Credly, not yet accepted
  ACCEPTED
  DECLINED
  PRIVATE    // accepted, earner keeps it private
  REPLACED
  REVOKED
  FAILED
}

/// #523: issuance ledger, 1:1 with CompletionAward (replacement awards get
/// their own issuance row — chain mirrors the award chain). Asynchronous +
/// idempotent: idempotencyKey guards the create call; webhook sync updates
/// status from authoritative provider state.
model CredlyIssuance {
  id              String               @id @default(cuid())
  eventId         String
  awardId         String               @unique
  award           CompletionAward      @relation(fields: [awardId], references: [id], onDelete: Cascade)
  credlyBadgeId   String?              @unique
  /// Synthetic earner id sent to Credly. NEVER a license/government identifier.
  issuerEarnerId  String
  status          CredlyIssuanceStatus @default(PENDING)
  attempts        Int                  @default(0)
  idempotencyKey  String               @unique
  lastError       String?
  lastWebhookAt   DateTime?
  issuedAt        DateTime?
  acceptedAt      DateTime?
  revokedAt       DateTime?
  raw             Json?
  createdAt       DateTime             @default(now())
  updatedAt       DateTime             @updatedAt

  @@index([eventId, status])
}
```

**Decisions.** (1) No `CredlyConnection` model — the issue itself mandates
environment-only credentials; status/errors live per-issuance. (2) The 1:1
`awardId` unique is the duplicate-issuance guard the epic demands ("the same
approved award produces a matching certificate and Credly badge without
duplicate issuance"). (3) Deliberately NOT named anything with `Badge` —
karma `Badge`/`UserBadge` stay untouched and unconfusable.

#### #524 — professional-credit adapters + reporting

```prisma
/// #524: one roster/export submission run for a body. Adapter identity +
/// rule provenance (source URL, effective date) are pinned so results remain
/// reproducible after body rules change.
model CreditReportBatch {
  id                String         @id @default(cuid())
  eventId           String
  programId         String
  program           CeProgram      @relation(fields: [programId], references: [id], onDelete: Cascade)
  body              CreditBodyKind
  adapterKey        String
  adapterVersion    String
  ruleSourceUrl     String?
  ruleEffectiveDate DateTime?
  /// DRAFT | VALIDATED | SUBMITTED | ACKNOWLEDGED | ERROR | RESUBMITTED
  status            String         @default("DRAFT")
  /// Validation report (per-row errors, totals) produced before submission.
  validationJson    Json?
  /// Generated artifact (CSV/PDF roster) location.
  artifactUrl       String?
  submittedAt       DateTime?
  acknowledgedAt    DateTime?
  errorDetail       String?
  createdByClerkId  String?
  createdAt         DateTime       @default(now())
  updatedAt         DateTime       @updatedAt

  rows CreditReportRow[]

  @@index([programId, body, status])
  @@index([eventId])
}

/// #524: one award's projection into one batch. payloadJson holds the
/// body-specific fields (built from the award snapshot + CeParticipantProfile
/// license ids for opted-in participants only).
model CreditReportRow {
  id          String            @id @default(cuid())
  batchId     String
  batch       CreditReportBatch @relation(fields: [batchId], references: [id], onDelete: Cascade)
  awardId     String
  award       CompletionAward   @relation(fields: [awardId], references: [id])
  payloadJson Json
  /// PENDING | INCLUDED | REJECTED | ERROR
  status      String            @default("PENDING")
  error       String?
  createdAt   DateTime          @default(now())

  @@unique([batchId, awardId])
  @@index([awardId])
}
```

**Decision.** Adapters themselves (SHRM quarter-hour, NASBA 50-minute
never-round-up, PMI/ISACA evidence package, NC CLE) are versioned CODE with
fixtures, not schema; the schema only pins which adapter+version produced
which artifact. Deadline reminders reuse `CeProviderApproval`'s deadline
fields (#519) — no separate reminder model.

#### New `Event` relation back-fields for Wave B (append at end of Event block)

```prisma
  cePrograms            CeProgram[]              // #519
  ceParticipantProfiles CeParticipantProfile[]   // #519
  attendanceEvidence    SessionAttendanceEvidence[] // #520
  attendanceExceptions  AttendanceException[]    // #520
  completionAwards      CompletionAward[]        // #521
  lumaEventLink         LumaEventLink?           // #514
  lumaTicketTypeMaps    LumaTicketTypeMap[]      // #514
  lumaCouponMaps        LumaCouponMap[]          // #514
  lumaOrderMirrors      LumaOrderMirror[]        // #513
  embedConfigs          EmbedConfig[]            // #137
  discordIntegration    DiscordIntegration?      // #115
  discordDeliveries     DiscordDelivery[]        // #115
```

Also: `Registration` gains back-relations (`ceParticipantProfile`,
`attendanceEvidence`, `assessmentResults`, `completionAwards`,
`lumaOrderMirror`), `Session` gains (`attendanceEvidence`, `ceProgramSessions`,
`learningMeta`), `TicketType` gains `lumaMap`, `DiscountCode` gains `lumaMap` —
same append-at-end rule in each model.

---

### Wave C — small independents

#### #116 — public vs private events

```prisma
enum EventVisibility {
  PUBLIC
  PRIVATE
}

model Event {
  // additive; nullable + default per repo precedent (demoMode) so the
  // additive guard accepts it. Null/absent = PUBLIC (today's behavior).
  visibility         EventVisibility? @default(PUBLIC)
  /// bcrypt/argon hash; never plaintext; server-only read. Null = no password
  /// (private+no-password = unlisted-but-linkable).
  accessPasswordHash String?
}
```

#### #3 — custom domains per event

```prisma
model Event {
  /// #3: apex or subdomain served for this event (host-based routing in
  /// middleware). Stored lowercase, no scheme. Null = default /[slug] path.
  customDomain String? @unique
}
```

#### #137 — embeddable schedule widget (after #116 merges)

```prisma
enum EmbedKind {
  SCHEDULE
}

/// #137: one embeddable surface configuration. token identifies the config
/// server-side (allowlist is never trusted from the client). Empty
/// allowedDomains = deny all (fail-closed).
model EmbedConfig {
  id             String    @id @default(cuid())
  eventId        String
  event          Event     @relation(fields: [eventId], references: [id], onDelete: Cascade)
  kind           EmbedKind @default(SCHEDULE)
  token          String    @unique
  /// Exact hosts or wildcard subdomains ("*.example.com").
  allowedDomains String[]  @default([])
  /// CIDR ranges, e.g. "203.0.113.0/24".
  allowedCidrs   String[]  @default([])
  enabled        Boolean   @default(true)
  createdBy      String?
  createdAt      DateTime  @default(now())
  updatedAt      DateTime  @updatedAt

  @@index([eventId])
}
```

#### #115 — Discord outbound announcements

Mirrors the Slack pair exactly (webhook URL is a credential-grade value → its
own model with a redacted DTO, not `EventIntegration.config`; delivery ledger
for idempotency). Own `DiscordTrigger` enum rather than reusing `SlackTrigger`
so the two integrations stay independently evolvable.

```prisma
enum DiscordTrigger {
  ANNOUNCEMENT
  NEW_REGISTRATION
  CFP_SUBMISSION
  TICKET_MILESTONE
}

model DiscordIntegration {
  id         String            @id @default(cuid())
  eventId    String            @unique
  event      Event             @relation(fields: [eventId], references: [id], onDelete: Cascade)
  webhookUrl String
  enabled    Boolean           @default(false)
  triggers   DiscordTrigger[]  @default([])
  createdAt  DateTime          @default(now())
  updatedAt  DateTime          @updatedAt
  deliveries DiscordDelivery[]

  @@unique([id, eventId])
}

enum DiscordDeliveryStatus {
  PENDING
  SENT
  FAILED
  SKIPPED
}

model DiscordDelivery {
  id             String                @id @default(cuid())
  eventId        String
  event          Event                 @relation(fields: [eventId], references: [id], onDelete: Cascade)
  integrationId  String
  integration    DiscordIntegration    @relation(fields: [integrationId, eventId], references: [id, eventId], onDelete: Cascade)
  trigger        DiscordTrigger
  idempotencyKey String
  status         DiscordDeliveryStatus @default(PENDING)
  attempts       Int                   @default(1)
  claimedAt      DateTime              @default(now())
  sentAt         DateTime?
  lastError      String?
  createdAt      DateTime              @default(now())
  updatedAt      DateTime              @updatedAt

  @@unique([eventId, idempotencyKey])
  @@index([eventId, status, createdAt])
}
```

---

## 3. Cross-issue collision audit (what was checked)

- **No name reuse** against all 118 existing models/enums. Notables avoided:
  Credly work never uses `Badge`/`UserBadge` (karma); attendance evidence is
  not `SessionSignup`/`checkInAt`; CE certificates don't touch #142's Event
  fields; `CeProgramRole` ≠ `EventMemberRole`.
- **One ledger, not two:** #519 vs #521 provider/program overlap resolved into
  a single `CeProgram` spine (§2 Wave B); #522/#523/#524 all key off
  `CompletionAward.serial` instead of minting their own identifiers.
- **Relation ordering:** #578 → #520 (virtual evidence); #198 → #514 (ladder
  fields pushed to Luma); #514 → #513 (`LumaEventLink` + maps before mirrors);
  #519 → #521 (`CeProgram` FK) and #520 → #521 (evidence input);
  #521 → #522/#523 → #524; #116 → #137 (visibility interaction).
- **Event-model hot region:** #116, #3, and in-flight #142 all add scalar
  fields to `Event`; #514/#513/#519/#520/#521/#137/#115 add relation lines.
  All follow append-at-end + trailing issue comment; conflicts reduce to
  trivial take-both rebases.
- **Additive safety:** every new column is optional or defaulted; the only
  constraint on existing data is #578's unique, which carries its own dedupe
  precondition (§2 Wave 0). No renames, no narrowing, no required columns.

---

## 4. Dispatch sequencing for the next wave

Schema PRs still MERGE one at a time (serialized, drift-checked, Neon-branch
rehearsed per #585). "Parallel" below means parallel *build* in separate
worktrees against these agreed shapes.

**Merge order (schema PRs):**

1. **#578** (tiny; unblocks trust in virtual evidence)
2. **#198** (TicketType ladder fields)
3. **#514** (Luma link + maps) — then **#513** (webhook models)
4. **#519** — then **#520** — then **#521** — then **#522**, **#523** — then **#524**
5. **#116**, **#3**, **#115**, **#137** — anywhere in the gaps; each is a
   one-model/one-field PR that can interleave between the bigger merges.

**Parallel build lanes (no shared file regions except the Event append zone):**

- **Lane 1 (Tier C, `agent:codex`):** #198 → #514 → #513. Money path; never a
  cheap model; cos-review Tier C on every PR.
- **Lane 2 (CE Ops):** #519 and #520 build concurrently (disjoint models;
  #520's evidence tables don't FK CeProgram), then #521 (needs both merged),
  then #522 ∥ #523 concurrently, then #524.
- **Lane 3 (independents):** #116, #3, #115, #137 (build #137 behind #116).
  Any agent, any time; smallest-first merges.

**Recommendation:** dispatch Lanes 1–3 simultaneously; a schema-merge marshal
(cos-monitor + the active-work claim) sequences the actual merges per the
order above, one claimant at a time.

**Held back this wave:**

| Issue | Why held |
|---|---|
| #6 (1:1 meetings + AI matchmaking) | No concrete acceptance criteria yet; schema would be guesswork (slots, locations, sponsor office hours, matchmaking profile fields). Needs a spec pass first — not a Mark decision, just not ready to hand an agent. |
| #296 (abandonment recovery) | Its whole capture surface (native checkout) is being displaced by Luma (#512). Design after #513/#514 land, against the real funnel (pre-handoff capture vs Luma-side abandonment). |
| #13 (automation workflows) | Depends on #451 durable Inngest queue, in flight today. Design `AutomationRule` next wave against the landed queue patterns. |
| #20 (checkout compliance: `TicketTerms`/`TermsAcceptance`) | Superseded-as-launch-blocker by the Luma decision; whether first-party Terms-of-Sale clickwrap is still required when Luma runs checkout is a legal/product call — flagged below. |

---

## 5. Flagged for Mark (genuine product/business calls only)

1. **Luma Plus subscription** — #513/#514 need the Plus API + webhooks against
   a real calendar. Commercial signup/payment is yours; schema and code can
   land env-gated before it.
2. **Credly/Pearson commercial agreement** (#523) — issuer org, API
   credentials, approved badge templates. Schema/adapter land env-gated;
   nothing issues until this exists.
3. **First target credential body + delivery event for CE** (#518 explicitly
   leaves this to you) — decides which #524 adapter is validated end-to-end
   first (SHRM vs NASBA vs NC CLE vs PMI/ISACA self-report lane).
4. **Terms-of-Sale clickwrap under Luma checkout** (#20) — with Luma as the
   point of sale, do we still need first-party clickwrap + `TermsAcceptance`
   evidence (attorney question)? If yes, #20's models get designed into the
   following wave; if no, #20 gets rescoped/closed.

Everything else in this document is decided under delegated design authority,
with rationale recorded inline.
