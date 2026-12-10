# UploadThing safe deletion: architecture note and owner-decision record

Status: **design only; implementation HOLD**

Issue unit: **#475 / 475-D1**

Source baseline: `2ea266474866fdbbd23bb9a67a7b8c421f7c8e67`
(`origin/main`, reviewed 2026-12-10)

This note records a fail-safe deletion architecture and the owner decisions
needed before implementation. It does not authorize production code, schema,
provider behavior, retention policy, hosted-service access, or a product
decision.

The source references below are deliberately **illustrative, not exhaustive**.
They are examples of upload producers, database columns, readers, writers,
copy paths, clear paths, and aliases—not a coverage ledger. A hand-maintained
list is not an acceptable rollout gate. The later implementation unit owns a
two-sided generator: it derives candidate storage from the Prisma schema,
discovers relevant source sites, and reconciles every discovered site to a
named source contract. Its checker must fail closed when an upload completion,
writer, reader, copy, clear, erasure, cascade, or provider-deletion call is
uncontracted, including a new writer or copy into an existing URL column.

## Conclusions

1. Current flows commonly retain an HTTPS URL while dropping the provider key.
   `ProjectTaskAttachment.fileKey` is one counterexample
   (`prisma/schema.prisma:4814-4837`), while the speaker-headshot callback
   returns a URL that can reach `CfpSubmission.photoUrl`
   (`src/app/api/uploadthing/core.ts:627-663`;
   `src/app/(public)/events/[eventSlug]/cfp/actions.ts:213-225`).
2. Current cleanup is best effort. The helper calls `UTApi.deleteFiles`, logs
   failures, and has no durable operation record
   (`src/lib/uploadthing-cleanup.ts:30-74`). The rejection path checks only a
   task-attachment key and acknowledges that other references are not protected
   (`src/app/api/uploadthing/core.ts:74-95`).
3. A URL host allowlist is not ownership proof. The current predicate accepts
   broad UploadThing host families (`src/lib/project-collab-core.ts:156-171`).
4. Safe deletion needs a durable reservation, normalized live references, an
   irreversible database fence, and a durable deletion operation committed
   before the provider call.
5. Provider documentation leaves important outcomes unknown. The design can
   protect database references despite those unknowns, but it cannot promise
   eventual provider deletion or recovery.
6. Existing URL-only values default to unmanaged and never-delete until an
   owner-approved classification/backfill proves app ownership and the
   generated inventory proves that relevant source contracts are covered.

## Terms and safety boundary

- **Provider key**: UploadThing's opaque `file.key` or upload-response
  `data.key`, used by `deleteFiles`. It is not an ordinary URL.
- **Managed URL**: a URL proven to belong to this installation's UploadThing
  app and linked to a durable reservation. Host allowlisting is insufficient.
- **Ordinary URL**: an HTTPS or site-relative value that may point anywhere. It
  grants no deletion authority.
- **Live reference**: a product dependency whose behavior renders, downloads,
  promotes, copies, or otherwise depends on the blob.
- **Fence**: a committed, irreversible database state that makes a later attach
  fail before provider deletion begins.

The safety claim is narrow: a blob admitted through the proposed protocol
cannot be deleted by ConferenceOS while the protocol records a live reference.
This depends on the generated source-contract gate preventing bypass. It does
not claim that the examples describe the whole repository, that a provider
call eventually succeeds, or that a legacy URL is safe to delete.

## Illustrative current-source evidence

These examples are a snapshot, not a coverage ledger.

### Producer and storage examples

| Example | Current behavior and evidence |
|---|---|
| Task attachment | The callback writes URL and key in its completion transaction (`src/app/api/uploadthing/core.ts:253-269`), and the schema keeps a nullable unique key (`prisma/schema.prisma:4814-4837`). |
| Event image | The callback returns URL metadata and drops the key after possible rejection (`src/app/api/uploadthing/core.ts:399-432`). Event settings are one consumer (`src/app/(admin)/organizer/events/[slug]/settings/sections/event-image-upload.tsx:39-69`). |
| Bug screenshot | The callback hands URL metadata to the client (`src/app/api/uploadthing/core.ts:484-520`); `submitBugReportAction` is one durable writer (`src/app/(admin)/organizer/bug-reports/actions.ts:125-153`). |
| Speaker headshot | The callback returns URL data and drops the key (`src/app/api/uploadthing/core.ts:627-663`). CFP creation and the owned-submission updater write `photoUrl` (`src/app/(public)/events/[eventSlug]/cfp/actions.ts:213-225`; `src/app/(public)/speaker/actions.ts:87-101`). |
| Organization media | Image and video callbacks drop the key (`src/app/api/uploadthing/core.ts:776-883`). The main organization save is one writer (`src/app/(admin)/organizer/organization/actions.ts:34-78`), while first-run setup is another writer for identity data including `logoUrl` (`src/app/setup/actions.ts:233-269`). |
| MCP event image | The tool keeps key and URL long enough to write an event field and audit payload, or only the audit payload when not applying (`src/lib/mcp-tools/upload-event-image.ts:204-235,328-374`). |
| External-image ingestion | The uploader drops `data.key`, then compare-and-swaps URLs into declared targets; its in-memory cache may reuse one uploaded URL (`src/lib/ingest-external-images.ts:57-74,1072-1097,1193-1227`). |
| Support attachment | `uploadFilesFromUrl` returns key and URL, but the stored representation retains URL metadata and drops the key (`src/lib/support/attachments.ts:18-24,61-106`). |
| Testimonial video | The callback returns a URL and drops the key; this note makes no product or schema choice about its eventual ownership (`src/app/api/uploadthing/core.ts:889-938`). |

The omitted surface is material. Prisma contains additional URL slots in
event/video, booth, media-resource, workshop, CFP, organization, testimonial,
registration-avatar, and other families. Their existence is why these examples
cannot serve as the inventory. The implementation gate must discover relevant
scalar and JSON leaves from schema metadata and connect them to explicit source
contracts.

### Copy, read, and clear examples

- Scheduling an accepted CFP copies `CfpSubmission.photoUrl` into
  `Session.speakerPhoto` (`src/lib/schedule-service.ts:456-482`). Adding a CFP
  speaker can copy it into `SessionSpeaker.imageUrl`
  (`src/lib/session-speaker-service.ts:171-202,224-306`). A surviving copy is
  its own live reference after the source changes.
- Media-partner approval copies `MediaPartnerApplication.logoUrl` into both
  `Sponsor` and `EventSponsor` inside one transaction
  (`src/app/(public)/events/[eventSlug]/media-partners/actions.ts:335-407`).
- Full-object saves matter. `saveOrganization` rewrites normalized media fields
  (`src/app/(admin)/organizer/organization/actions.ts:34-78`), profile PUT
  upserts parsed input (`src/app/api/profile/route.ts:69-87`), and
  `saveFirstRunOrgIdentity` separately creates or updates identity data
  (`src/app/setup/actions.ts:233-269`). An unchanged managed value needs an
  explicit pass-through rule.
- Testimonial and directory fields demonstrate alias risk: values may be
  written and rendered without carrying a provider key
  (`src/app/(admin)/organizer/reviews/actions.ts:67-181`;
  `src/lib/homepage-testimonials.ts:32-100`;
  `src/app/(public)/events/[eventSlug]/me/directory/actions.ts:52-137`).
- Data-subject erasure declares `CfpSubmission.photoUrl` in the primary-model
  policy (`src/lib/data-subject-rights/primary-models.ts:66-70`). The
  transactional dispatcher calls `applyErasureDelta`
  (`src/lib/data-subject-rights/erasure-pass.ts:27-39`), whose closed
  `CfpSubmission` branch performs the write
  (`src/lib/data-subject-rights/erasure-adapters.ts:91-104`). The illustrative
  erasure acceptance case must enter through that dispatcher, detach the
  reference atomically, and retain erasure ownership, row-count, idempotency,
  and verification protections.
- Registration transfer bulk-clears an avatar URL
  (`src/app/(public)/events/[eventSlug]/register/transfer/actions.ts:261-289`).
  Whether that slot is managed remains an owner/backfill decision.

### Current deletion examples

The cleanup helper's strict interpretation of SDK output is defensive code,
not a documented provider contract (`src/lib/uploadthing-cleanup.ts:30-74`).
Illustrative callers include router rejection
(`src/app/api/uploadthing/core.ts:82-96`), MCP rejection
(`src/lib/mcp-tools/upload-event-image.ts:221-252,330-374`), explicit attachment
deletion
(`src/app/(admin)/organizer/events/[slug]/projects/task-collab-actions.ts:171-192`),
task deletion
(`src/app/(admin)/organizer/events/[slug]/projects/actions.ts:483-512`), and
event deletion
(`src/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle.ts:112-166`).

The helper records no durable retry operation
(`src/lib/uploadthing-cleanup.ts:8-11,51-73`). This is not a claim that these
are the only callers or cleanup paths.

## Required generated inventory gate

Implementation begins with a red-first, machine-generated inventory. Its
artifact and checker become the authoritative rollout gate; this note does not.
The implementation unit must:

1. derive candidate URL/key scalar fields and JSON leaves from the Prisma
   schema;
2. use checked-in discovery rules over repository source to find upload
   completions, direct uploads, writers, live readers, server copies, bulk
   clears, erasures, cascades, and provider-deletion calls that can touch a
   candidate slot or provider object;
3. reconcile every discovered site to a stable named source contract, and
   fail closed on an unmatched site, an unresolved dynamically constructed
   access, or a contract whose discovered source no longer agrees with it;
4. require every candidate and every discovered site to have an explicit
   disposition and an implementation acceptance case. Dispositions include a
   managed reference, ordinary/external URL, historical evidence,
   authoritatively unmanaged legacy value, or documented exclusion;
5. prove red-first that adding a writer or copy into an already-known URL
   column, without its own contract, disposition, and acceptance case, fails
   even though the Prisma schema is unchanged; and
6. run the generated checker continuously in the gate controlling
   managed-deletion activation.

The red fixtures also exercise uncontracted sites from the other discovery
classes. A schema-only diff check, a hand-named source list, or a fixed example
count cannot satisfy this gate.
Seed examples include accepted-CFP scheduling, media-partner approval,
`saveFirstRunOrgIdentity`, the CFP erasure dispatcher, support promotion,
ingestion cache reuse, and registration-avatar clearing. These examples do not
define the gate's coverage.

## Provider contract: public primary documentation only

Reviewed 2026-12-10 without authentication or a provider API call.

- UploadThing, [UTApi `deleteFiles`](https://docs.uploadthing.com/api-reference/ut-api#delete-files),
  says the method accepts a file key or keys and deletes files from the server.
  Its documented return type is only `object`.
- [Working Files — Other File Operations](https://docs.uploadthing.com/working-with-files#other-file-operations)
  points file operations back to UTApi.
- The [REST API specification](https://docs.uploadthing.com/api-reference/openapi-spec)
  did not add the missing deletion guarantees in the public rendered material
  reviewed for this note.

| Needed property | Public documentation | Design treatment |
|---|---|---|
| Input and general effect | A key or key array may be submitted to delete files from the server. | Use one immutable key per durable operation. |
| Idempotency and repeat safety | Unknown. | A retry never reopens attachment; an ambiguous state remains `DELETE_UNKNOWN`. |
| Detailed success/error semantics | Unknown beyond an object return. No documented guarantee covers SDK fields, statuses, exceptions, partial success, or per-key outcomes. | Do not mark final success from undocumented fields without an owner-approved, versioned policy or contract. |
| Missing-key behavior | Unknown. | A missing-key response is not confirmation. |
| Soft delete, recovery, or retention | Unknown. | Treat provider deletion as irreversible; recovery uploads a new blob under a new key. |

These unknowns affect liveness and reporting, not the database fence. They
prevent a claim that retries conclusively remove a blob or that a deleted blob
is recoverable.

## Proposed reservation, reference, and tombstone protocol

### Owner-gated schema concept

Names are illustrative. A separate owner-approved additive schema decision is
required.

`UploadObject` represents one immutable provider key:

- opaque reservation id, provider, unique provider key, canonical URL,
  app/tenant identity, content metadata, creator, and route;
- state such as `RESERVED`, `ATTACHED`, `ATTACH_FENCED`, `DELETE_FENCED`,
  `DELETE_IN_FLIGHT`, `DELETE_CONFIRMED`, or `DELETE_UNKNOWN`;
- monotonically increasing generation, immutable fence time, optional
  reservation expiry, and durable operation/lease/attempt/outcome evidence; and
- no transition from a fence/delete state back to an attachable state.

`UploadReference` represents one live product dependency, with an object id
plus a typed-target strategy chosen in schema review, a unique target slot, and
creation/removal in the same transaction as the product value. Audit history
does not automatically create a live reference. JSON arrays need element-level
accounting under the eventual schema design. An opaque attach capability binds
reservation id, actor/scope, intended route, and generation; the browser never
supplies a provider key as authority.

### Normative protocol invariants

These requirements apply to paths activated as managed; they do not claim that
the illustrative source list is complete.

1. A new or changed managed URL is written only while its locked object is
   attachable and the caller has a valid capability or an authorized named
   server-copy transition. An unchanged save uses pass-through.
2. A managed live target and normalized reference commit atomically. Multiple
   references require the owner-approved accounting model.
3. `ATTACH_FENCED` and delete states reject later capabilities and replays.
   `ATTACH_FENCED` records a blocker and is not deletion authority. Delete
   states are irreversible.
4. The provider is not called until a transaction commits `DELETE_FENCED`, a
   durable operation, zero normalized references, and no known or conservative
   alias blocker.
5. A stale worker acts only on the same immutable key and operation. A key is
   never restored or repurposed.
6. Ordinary external URLs grant no deletion authority. An unknown legacy value
   remains unmanaged and blocks deletion when it matches a known canonical URL.
7. Activation is forbidden until the generated inventory/source-contract gate
   is green. A point-in-time scan or these examples cannot close a writer race.

### Ordered transitions

#### A. Upload and reservation

The provider upload returns a key and URL. Transaction U validates provenance
and inserts or idempotently reads the object in `RESERVED`. Replay must match
URL, owner/scope, route, and metadata. U commits before returning a capability.
A uniqueness conflict re-reads and never deletes the object. Failure to prove
ownership/reference state leaks and alerts rather than risking deletion.

#### B. Attach, replace, or pass through

Transaction A locks the reservation and target, verifies scope, generation,
URL, and attachable state, then writes the product value and reference
atomically. Same-object/same-target replay is a no-op. Replacement attaches the
new object and detaches the old target in A. When the old reference count
reaches zero, A invalidates its old capability and commits either
`DELETE_FENCED` plus a unique operation or `ATTACH_FENCED` without an operation
when an alias blocks deletion. The provider call happens later.

For an unchanged full-object save, transaction B0 verifies that the stored
value, canonical URL, target, and reference still agree, then preserves them
without a fresh browser capability. Changed or inconsistent values use attach,
authorized copy, or legacy fail-closed classification.

#### B1. Authorized server-side copy

A named transition authorizes source and destination identities, not a client
URL/key. In one transaction it locks the source reference/object and
destination, verifies the source and generation, then writes the canonical
value and a distinct destination reference. Source detach/fence uses the same
lock order. Accepted-CFP scheduling, CFP-to-lineup addition, lineup
synchronization, media-partner approval, ingestion cache reuse, and support
promotion are examples. `saveFirstRunOrgIdentity` is a writer example rather
than necessarily a copy. The generated inventory determines the named
contracts at implementation time. Supported sharing and accounting remain
owner choices.

#### B2. Reject before attachment

Rejection alone does not authorize deletion. Transaction R creates or reads and
locks the object. A compatible attached object or live reference means replay.
Only a compatible reserved object with zero references and no blocker may
commit `DELETE_FENCED` and its operation. Failure to prove or commit state leaks
and alerts.

#### C. Detach and fence

Transaction F locks the target/reference and object, clears the product value
and reference, and counts normalized references. A survivor keeps the object
attached. A legacy alias commits the detach but moves the object to
`ATTACH_FENCED`, invalidates old capabilities, and creates no operation.
Reconciliation may adopt a typed reference without restoring old capabilities,
or advance to `DELETE_FENCED` only after blockers are authoritatively gone.
Domain cascades must participate; a cascade alone is not proof of no references.

#### D. Provider worker and outcome

After F commits, a worker CAS-claims one operation with a bounded lease,
attempt, and unpredictable token. It performs one-key network I/O without a
database/global lock. Transaction O records an outcome only when object,
operation, generation, attempt, and token still match. Documented,
owner-approved confirmation may mark `DELETE_CONFIRMED`; an exception, timeout,
undocumented/partial response, missing-key ambiguity, or lost response stays
`DELETE_UNKNOWN`. Lease expiry installs a new attempt/token. Retries never
unfence.

## Concurrency and crash analysis

- **Attach wins:** A commits the reference; F observes it and does not fence.
- **Detach wins:** F commits the fence; A observes the changed state/generation
  and rejects.
- **Replay after domain deletion:** the tombstone survives, preventing
  resurrection.
- **Two attaches versus detach:** consistent locking counts a pre-fence attach
  and rejects a post-fence attach.
- **Replacement racing deletion:** new attach and old detach/fence commit
  together; a worker for the old key cannot affect the new key.
- **Copy racing source detach:** the shared source lock makes the copy commit a
  counted destination reference first or reject after the fence.
- **Stale worker:** a new attempt/token owns outcome writes; the old call can
  affect only the permanently fenced key.

| Crash window | Result and recovery | Broken live managed reference? |
|---|---|---|
| Provider upload succeeds; U never commits | The blob/key may be orphaned. No capability is returned. Recovery needs an approved provider-inventory policy. | No managed reference. |
| U commits; producer crashes before attach | It remains reserved until approved expiry reconciliation. | No. |
| A or F rolls back | The product/reference or prior state rolls back together; no operation permits a call. | No new deletion. |
| F commits; process crashes before call | Attaches are fenced; a later worker retries. A leak is possible. | No. |
| Provider fails, times out, or the response is lost/undocumented | Record unknown and retry under policy; never unfence for liveness. | No. |
| Provider succeeds; O never commits | It remains fenced/in-flight/unknown; missing-key retry semantics remain unknown. | No. |
| Worker lease expires | A new token owns retry/outcome; the late worker affects only the fenced key. | No. |
| A legacy URL is assumed owned without mapping | Unsafe; keep it unmanaged/never-delete pending classification. | Potentially, so activation is refused. |
| A writer bypasses the protocol | Unsafe; the generated inventory and activation control must prevent bypass. | Yes, so activation is refused. |

## Dependency-ordered implementation units (HOLD)

Current best-effort cleanup remains live until guarded cutover; intermediate
units stay dark.

1. **475-D2 — owner decisions, generated-gate bootstrap, and additive ledger
schema.** Depends on D1 and the recorded owner approvals. Before schema or
ledger implementation, red fixtures must make the generated fail-closed gate
reject uncontracted sites in its discovery classes, including a writer or copy
into an unchanged URL column. The unit then adds the generator, named-contract
dispositions, and acceptance cases for every site it discovers.
Owner choices cover schema shape, retention, confirmation, legacy/backfill,
shared references, support promotion, and MCP non-apply policy. No production
path uses the ledger.
2. **475-D3 — pure transitions and concurrency tests.** Depends on D2 and its
green generated inventory. Before transition implementation, red acceptance
cases tied to the discovered contracts cover attach-after-fence, replay,
races, stale generations, stale outcome writes, and cascade bypass. Each
discovered transition/cascade site needs a disposition and case. No provider
call is live.
3. **475-D4 — keyed attachment adoption and dark outbox.** Depends on D3 and a
green generated inventory. Before adoption, a red acceptance case must show a
fake provider can run before the fence and durable operation commit; the
implementation must make that case pass by refusing the call until both have
committed, including rollback and replacement paths. Every discovered keyed
writer, cascade, and deletion-call site needs a disposition and case. Keyed
rows become typed references or ambiguous/unmanaged blockers.
4. **475-D5 — reservation at discovered producers.** Depends on D4 and a green
generated inventory. Before producer changes, red acceptance cases add an
uncontracted upload completion and direct upload and require the generated
gate to reject each. Every discovered producer receives a disposition and
case. No capability or outbox path is exposed.
5. **475-D6 — scalar writers, copies, aliases, erasures, and clears.** Depends
on D5 and a green generated inventory. Before path changes, red acceptance
cases add an uncontracted writer, reader, copy, clear, and erasure site and
require the generated gate to reject each. Every discovered site receives a
disposition and case. Seed cases include `submitBugReportAction`, accepted-CFP
scheduling, media-partner approval, lineup synchronization,
`saveOrganization`, profile PUT, `saveFirstRunOrgIdentity`, ingestion reuse,
support promotion, directory and testimonial aliases, and registration-avatar
clearing. The CFP erasure case must run from
`src/lib/data-subject-rights/primary-models.ts:66-70` through
`executeErasurePass` in `src/lib/data-subject-rights/erasure-pass.ts:27-39`
and the `CfpSubmission` branch of `applyErasureDelta` in
`src/lib/data-subject-rights/erasure-adapters.ts:91-104`; a direct mock update
is not acceptance evidence. These are seed cases, not a fixed fixture total.
6. **475-D7 — JSON and batch adoption.** Depends on D6 and a green generated
inventory. Before adoption, red acceptance cases add uncontracted JSON-leaf,
batch, and CAS sites and require the generated gate to reject them; every
discovered site receives a disposition and case. Contract cases then cover
references, reuse, promotion, failure, and rollback.
7. **475-D8 — retry/reconciliation under approved provider policy.** Depends
on D7, owner-approved provider policy, and a green generated inventory. Before
worker implementation, red acceptance cases must show a stale or late worker
can write an outcome after its lease/attempt token is superseded; the
implementation must make those writes fail. Generated discovery must also
reject an uncontracted provider-deletion or outcome-write site, and every
discovered site needs a disposition and case. Fake-provider cases cover
exception, timeout, lost/undocumented response, missing key, duplicate
delivery, and lease expiry. The worker stays dark.
8. **475-D9 — legacy classification and guarded rollout.** Depends on D8 and
requires the generated inventory to be green against the then-current schema
and source. Before rollout work, red acceptance cases must show that an
unclassified candidate, an uncontracted discovered site, or a site without an
acceptance case blocks activation. Classification cases cover unknown,
external, other-app, ambiguous, and managed outcomes without a hand-maintained
total. Every discovered rollout-relevant site needs a disposition and case.
Dry-run evidence, backfill, adoption, worker readiness, rollback control, and
reconciliation evidence precede cutover. Hosted provider access needs separate
authorization and is outside D1.

## Owner decisions blocking implementation

1. Approve or reject the additive schema, `ATTACH_FENCED`, typed targets, and
   irreversible tombstones.
2. Define expiry/retention for abandoned uploads, `testimonialVideo`, MCP
   non-apply uploads, failed ingestion CAS, and failed support ingestion.
3. Choose supported shared-reference flows and accounting. Known examples
   include CFP/session/lineup copies, media-partner approval, ingestion cache
   reuse, support promotion, and possible capability reuse across organization
   or testimonial targets. Blanket single-reference accounting does not fit
   these examples.
4. Obtain a primary provider contract or approve a conservative policy for
   confirmation, missing keys, retries, and permanent `DELETE_UNKNOWN`.
5. Decide whether soft deletion/recovery is required. Public documentation
   provides no recovery contract; new-key upload is the safe default, not a
   product decision.
6. Approve legacy URL classification/backfill. Until then, URL-only rows and
   URL-inferred keys remain unmanaged and never-delete; a matching unmanaged
   canonical URL blocks deletion of a known keyed object.
7. Define alerting, retry limits, tombstone retention, reconciliation, and
   durable operational evidence.
8. Define erasure completion for shared blobs and ambiguous outcomes, including
   confirmation, replacement of legitimate remaining references, and status
   while the provider outcome is unknown.
9. Decide ownership and behavior for the unattached `testimonialVideo`
   producer.

Implementation remains **HOLD**. This note resolves no schema, provider,
retention, sharing, legacy-URL, testimonial-video, or erasure product choice.
