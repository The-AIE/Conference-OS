# UploadThing safe deletion: inventory and fenced protocol

Status: **design only; implementation is HOLD**
Issue unit: **#475 / 475-D1**
Source baseline: `53850d46cd5eb55c26552379e388a76836ba4fa8`
(`origin/main`, reviewed 2026-12-10)

This document inventories the current UploadThing lifecycle and specifies the
minimum protocol that could make deletion safe. It does not authorize a schema,
retention period, provider-policy assumption, or implementation. Those choices
are called out as owner decisions below.

## Conclusions first

1. ConferenceOS has **12 upload-producing completion paths**: nine FileRouter
   `onUploadComplete` callbacks and three server-side upload functions. They can
   populate **30 durable database columns across 15 models (31 JSON/scalar leaf
   paths)**. Only `ProjectTaskAttachment.fileKey` stores a provider key as a
   first-class column. The MCP audit payload also stores a key in JSON. Most
   families keep only the ordinary HTTPS URL and discard the key.
2. There are **five calls** to the shared deletion helper. Four domain/rejection
   flows reach it plus the router-wide `rejectUploadedFile` flow; there is no
   background retry/reconciliation worker. Failed cleanup is logged and then
   forgotten.
3. The only pre-delete database ownership check is a lookup of
   `ProjectTaskAttachment.fileKey`. It does not protect any URL-only reference,
   JSON reference, or an attachment made after the lookup. The source itself
   records this limitation (`src/app/api/uploadthing/core.ts:74-95`).
4. UploadThing's primary public documentation does not establish idempotency,
   missing-key behavior, detailed success/error semantics, soft deletion, or
   recovery. The design therefore cannot use any of those properties as a
   safety premise.
5. Safe deletion requires a durable reservation plus normalized reference rows.
   In one database transaction the deleter must lock the reservation, detach or
   reject every live reference, and commit an irreversible fence. Only then may
   a worker call the provider. A fenced key is never attachable or reusable.
6. This protocol prevents a live database reference from pointing to a blob
   deleted by ConferenceOS. It deliberately does **not** promise eventual blob
   removal: when the provider succeeds and ConferenceOS crashes before recording
   the outcome, the row must remain fenced and `DELETE_UNKNOWN` until an
   owner-approved provider confirmation policy exists.

## Terms and scope

- **Provider key**: UploadThing's opaque `file.key` / upload response `data.key`,
  used by `deleteFiles`. It is not an ordinary URL.
- **Managed URL**: a URL proven to belong to this install's UploadThing app and
  linked to a durable reservation. Host allowlisting alone does not prove that.
- **Ordinary URL**: an HTTPS or site-relative value that may point to any host.
  It is not deletion authority. Current URL columns mix ordinary and managed
  URLs.
- **Live reference**: a product record whose behavior can render, download,
  promote, or otherwise depend on the blob. Historical audit evidence may store
  a key or URL but is metadata, not a live attachment.
- **Fence**: a committed, irreversible database state that makes every later
  attach attempt fail before provider deletion begins.

The inventory covers production source and schema. Tests corroborate behavior
but are not treated as production paths. Dependency declarations, CSP hosts,
setup documentation, and rendered reads are included only when they affect
ownership or deletion decisions.

## Reproducible coverage method

The audit used independent searches so an omission in one vocabulary is caught
by another. Run these from the repository root at the baseline above:

```bash
# Provider entry points and all router completions (expected: 9 callbacks,
# 3 direct server upload calls, 1 provider delete call).
rg -n '\.onUploadComplete|new UTApi|\.uploadFiles\(|\.uploadFilesFromUrl\(|\.deleteFiles\(' src scripts

# Every generated client route consumer (expected endpoint uses: 10; eventImage
# and speakerHeadshot each have two consumers).
rg -n 'endpoint="[A-Za-z]+"|UploadButton|UploadDropzone|useUploadThing' src

# Durable keys, URL hand-offs, reference checks, and cleanup (expected:
# 28 router rejection branches and 5 deleteUploadThingFiles call sites).
rg -n 'file\.key|data\.key|fileKey|serverData|rejectUploadedFile|deleteUploadThingFiles|orphanedKeys' src prisma scripts

# Directly declared durable JSON/scalar stores and upload-owned target lists.
rg -n 'UploadThing|attachmentsJson|rawPayload|diff Json|fileKey|Url String|url String' prisma/schema.prisma src/lib/ingest-external-images.ts src/lib/support src/lib/mcp-tools/upload-event-image.ts

# Negative/background sweep: this returns no UploadThing cleanup job under
# src/inngest; only synchronous/best-effort cleanup and comments about a future
# reaper are found elsewhere.
rg -n -i 'uploadthing|orphan.*(retry|reap)|cleanup.*upload' src/inngest src/lib src/app
```

Counts were obtained with anchored variants, not by counting prose hits:

```bash
rg -c '^  [A-Za-z][A-Za-z0-9]+: f\(' src/app/api/uploadthing/core.ts # 9
rg -c '\.onUploadComplete' src/app/api/uploadthing/core.ts           # 9
rg -c 'return rejectUploadedFile' src/app/api/uploadthing/core.ts    # 28
rg -n '\.(uploadFiles|uploadFilesFromUrl)\(' src/lib scripts         # 3
rg -n 'deleteUploadThingFiles\(' src | rg -v 'export async function' # 5
```

For each FileRouter endpoint, the audit followed `serverData.url` through every
client consumer and its save action. For each direct server upload, it followed
the returned URL/key to a scalar or JSON write. The schema was then searched in
reverse from every discovered model/field. Finally, every deletion symbol and
every `fileKey` read was followed to its transaction boundary. This two-way
method is why, for example, the generic `eventImage` route's sponsor and
attendee-organization destinations are included even though their model names
do not mention UploadThing.

## Current producers and completion paths

### FileRouter: nine provider callbacks

All nine routes are declared in one router (`src/app/api/uploadthing/core.ts:105-939`).
All receive a provider key, validate the returned URL, and can call the common
rejection cleanup. Only the first persists the key.

| Route | Completion evidence | What happens to key and URL |
|---|---|---|
| `projectTaskAttachment` | `src/app/api/uploadthing/core.ts:168-306` | In the completion transaction, writes URL and key to `ProjectTaskAttachment` (`:253-269`). Replay lookup is by key (`:207-232`); a unique-conflict winner is re-read by key (`:273-290`). |
| `eventImage` | `src/app/api/uploadthing/core.ts:399-432` | Returns URL, kind, type, and size; drops the key after possible rejection. Direct settings consumers are at `src/app/(admin)/organizer/events/[slug]/settings/sections/event-image-upload.tsx:39-69`; the generic consumer is `src/components/hosted-image-field.tsx:99-123`. |
| `bugReportScreenshot` | `src/app/api/uploadthing/core.ts:484-520` | Returns the URL and metadata; drops the key. Client hand-off: `src/components/bug-report-screenshot-field.tsx:72-101`; report creation writes it at `src/app/api/public/report-problem/route.ts:178-193`. |
| `profileAvatar` | `src/app/api/uploadthing/core.ts:554-590` | Returns the URL; drops the key. Client puts it in the profile payload (`src/app/(public)/profile/profile-form.tsx:218-275`); the API upserts parsed data (`src/app/api/profile/route.ts:78-87`). |
| `speakerHeadshot` | `src/app/api/uploadthing/core.ts:627-663` | Returns the URL; drops the key. CFP creation writes `photoUrl` (`src/app/(public)/events/[eventSlug]/cfp/actions.ts:213-225`); the owned-submission updater writes it at `src/app/(public)/speaker/actions.ts:87-101`. |
| `aiAgentAvatar` | `src/app/api/uploadthing/core.ts:696-732` | Returns the URL; drops the key. Client stages it (`src/app/(admin)/organizer/events/[slug]/settings/sections/ai-agent.tsx:159-180`) and save normalizes/writes it (`src/app/(admin)/organizer/events/[slug]/settings/actions/integrations.ts:377-410`). |
| `organizationImage` | `src/app/api/uploadthing/core.ts:776-816` | Returns URL and image kind; drops the key. The organization form maps uploads to five columns (`src/app/(admin)/organizer/organization/organization-client.tsx:493-541`) and saves the normalized object (`src/app/(admin)/organizer/organization/actions.ts:34-78`). |
| `organizationVideo` | `src/app/api/uploadthing/core.ts:847-883` | Returns the URL; drops the key. The same form maps it to two video columns (`src/app/(admin)/organizer/organization/organization-client.tsx:511-521`) and uses the save action above. |
| `testimonialVideo` | `src/app/api/uploadthing/core.ts:889-938` | Returns only `{url}` and drops the key. No production client references endpoint `testimonialVideo`; current testimonial media fields are manual URL fields. Thus upload can complete but no current production attach path consumes its callback. |

`eventImage` is intentionally generic and has more destinations than event
branding:

- Event settings stage `Event.bannerUrl`, `EventPageConfig.logoUrl`, and
  `EventPageConfig.heroImageUrl`
  (`src/app/(admin)/organizer/events/[slug]/settings/sections/event-details.tsx:515-555`,
  `src/app/(admin)/organizer/events/[slug]/settings/sections/public-page.tsx:815-871`).
- `HostedImageField` feeds sponsor onboarding, sponsor overrides, community
  partners, and attendee-organization logos
  (`src/app/(public)/sponsor/onboarding/[inviteId]/wizard-client.tsx:227-239`,
  `src/app/(admin)/organizer/events/[slug]/sponsorship/components/sponsors-tab.tsx:37-63`,
  `src/app/(admin)/organizer/events/[slug]/community-partners/community-partners-manager.tsx:224-246`,
  `src/app/(admin)/organizer/events/[slug]/settings/sections/attendee-organizations.tsx:217-226,310-324`).
  Those write `Sponsor.logoUrl`, `EventSponsor.logoUrl`, or
  `EventAttendeeOrganization.logoUrl`; examples of the final writes are
  `src/app/(public)/sponsor/onboarding/wizard-actions.ts:145-173`,
  `src/lib/services/sponsorship.ts:1234-1258`,
  `src/lib/community-partners.ts:281-316,361-422`, and
  `src/app/(admin)/organizer/events/[slug]/settings/actions/attendee-orgs.ts:39-101`.

### Three server-side producers

| Producer | Upload evidence | Durable result |
|---|---|---|
| MCP `upload_event_image` | `src/lib/mcp-tools/upload-event-image.ts:204-235` | Keeps URL and key in memory. With `apply=true`, writes one event field and an `AuditLog.diff` containing both (`:328-374`); with `apply=false`, only the audit row/response records them (`:330-351`). |
| External-image ingestion | `src/lib/ingest-external-images.ts:1072-1097` | Returns only URL and loses `data.key`. It compare-and-swaps the URL into one of 14 declared targets (`:57-74,1193-1227`). Multiple rows may reuse one uploaded URL through an in-memory source cache (`:1193-1215`). |
| Inbound-support attachment storage | `src/lib/support/attachments.ts:61-106` | `uploadFilesFromUrl` returns key and URL, but only URL metadata is retained in `StoredAttachmentRef`; key is dropped (`:18-24,84-100`). The array is stored on case messages and may first be held in unrouted raw payload (`src/lib/support/inbound.ts:387-417`; `src/lib/support/unrouted-inbound.ts:62-72,108-115,180-190`). |

The wrapper `scripts/ingest-external-images.mjs` invokes the library ingestion
path; it is not an additional producer (`scripts/ingest-external-images.mjs:8-15`).

## Durable storage inventory

The table distinguishes provider keys from URL strings. A URL column may also
hold a pasted external or site-relative value; its presence alone is not proof
that ConferenceOS owns a provider object.

| Model / storage path | Kind | Producer family and evidence |
|---|---|---|
| `ProjectTaskAttachment.fileKey` | **provider key** | Only first-class key column (`prisma/schema.prisma:4814-4837`); FileRouter direct attach at `src/app/api/uploadthing/core.ts:253-262`. |
| `ProjectTaskAttachment.url` | URL | Same row/schema (`prisma/schema.prisma:4814-4829`). |
| `AuditLog.diff.key` | **provider key in JSON** | MCP audit diff (`prisma/schema.prisma:1871-1882`; `src/lib/mcp-tools/upload-event-image.ts:333-340,361-372`). Historical evidence, not a live reference. |
| `AuditLog.diff.url` | URL in JSON | Same MCP audit payload and schema evidence. Historical evidence. |
| `Event.bannerUrl` | URL | FileRouter settings, MCP, and ingestion (`prisma/schema.prisma:71-81`; ingestion target `src/lib/ingest-external-images.ts:67`). |
| `Event.logoUrl` | URL | Ingestion target (`prisma/schema.prisma:80-82`; `src/lib/ingest-external-images.ts:68`). |
| `Event.agentAvatarUrl` | URL | `aiAgentAvatar` (`prisma/schema.prisma:93-98`). |
| `Event.sizzlePosterUrl` | URL | MCP event-image tool (`prisma/schema.prisma:290-293`; kind mapping at `src/lib/event-image-field-write.ts:160-169`). |
| `EventPageConfig.logoUrl` | URL | FileRouter settings, MCP, ingestion (`prisma/schema.prisma:2787-2805`). |
| `EventPageConfig.heroImageUrl` | URL | FileRouter settings, MCP, ingestion (same schema range). |
| `EventPageConfig.heroPosterUrl` | URL | MCP (same schema range; mapping `src/lib/event-image-field-write.ts:146-157`). |
| `BugReport.screenshotUrl` | URL | Screenshot route (`prisma/schema.prisma:2973-2992`). |
| `UserProfile.avatarUrl` | URL | Profile avatar (`prisma/schema.prisma:2083-2101`). |
| `CfpSubmission.photoUrl` | URL | Headshot route and ingestion (`prisma/schema.prisma:1040-1062`). |
| `CfpSubmission.slidesUrl` | URL | Ingestion (`prisma/schema.prisma:1049-1062`; target `src/lib/ingest-external-images.ts:74`). |
| `Organization.logoUrl` | URL | Organization image and ingestion (`prisma/schema.prisma:321-330`). |
| `Organization.faviconUrl` | URL | Organization image (same schema range). |
| `Organization.sizzleVideoUrl` | URL | Organization video (`prisma/schema.prisma:364-378`). |
| `Organization.sizzlePosterUrl` | URL | Organization image (same schema range). |
| `Organization.heroBackgroundImageUrl` | URL | Organization image (same schema range). |
| `Organization.heroBackgroundVideoUrl` | URL | Organization video (same schema range). |
| `Organization.heroBackgroundPosterUrl` | URL | Organization image (same schema range). |
| `Sponsor.logoUrl` | URL | Generic event-image consumer and ingestion (`prisma/schema.prisma:1581-1602`). |
| `EventSponsor.logoUrl` | URL | Generic event-image consumer and ingestion (`prisma/schema.prisma:1605-1618`). |
| `EventAttendeeOrganization.logoUrl` | URL | Generic event-image consumer and ingestion (`prisma/schema.prisma:5025-5042`). |
| `SessionSpeaker.imageUrl` | URL | Ingestion (`prisma/schema.prisma:1341-1349`; target `src/lib/ingest-external-images.ts:61`). |
| `Session.speakerPhoto` | URL | Ingestion (`prisma/schema.prisma:1269-1301`; target `src/lib/ingest-external-images.ts:62`). |
| `Session.slidesUrl` | URL | Ingestion (same schema range; target `src/lib/ingest-external-images.ts:63`). |
| `Session.slidesBaseUrl` | URL | Ingestion (same schema range; target `src/lib/ingest-external-images.ts:64`). |
| `SupportCaseMessage.attachmentsJson[].url` | live URL in JSON | Support attachment pipeline (`prisma/schema.prisma:4426-4455`; type/write `src/lib/support/attachments.ts:18-24,93-100`). |
| `UnroutedInboundEmail.rawPayload.attachmentsJson[].url` | live URL in JSON | Held support payload may later be promoted (`prisma/schema.prisma:4574-4589`; `src/lib/support/unrouted-inbound.ts:108-115,180-190`). |

That is 30 Prisma columns. `AuditLog.diff` contributes two leaf paths, producing
31 scalar/JSON leaf paths. `EventTestimonial.mediaUrl`, `captionsUrl`, and
`mediaPosterUrl` (`prisma/schema.prisma:2560-2577`) are ordinary manual URL
fields today: no production consumer connects them to `testimonialVideo`, so
they are excluded from the current UploadThing-produced storage total.

### Ephemeral key-bearing payloads

These are not durable ownership records:

- Every FileRouter callback receives `file.key`, but eight routes return only a
  URL to the browser. The generated client upload response may expose provider
  file metadata, but no domain writer accepts a reservation or durable key.
- MCP returns `key` to its caller (`src/lib/mcp-tools/upload-event-image.ts:378-386`)
  as well as putting it in audit JSON.
- Ingestion and support upload responses contain `data.key` according to the
  SDK object, but current code discards it.

## Current reference checks and deletion paths

### Checks that can influence deletion

1. `rejectUploadedFile` checks only
   `ProjectTaskAttachment.findUnique({where:{fileKey}})` and skips deletion when
   that row exists (`src/app/api/uploadthing/core.ts:74-95`). Its own comment
   states other tables and later writes are not protected.
2. The attachment completion transaction recognizes a replay via
   `ProjectTaskAttachment.fileKey` (`src/app/api/uploadthing/core.ts:207-232`),
   and its unique-conflict handler re-reads the winning row (`:273-290`). The
   schema's nullable unique constraint is at `prisma/schema.prisma:4831-4837`.
   Hard deletion removes this replay evidence.
3. Attachment, task, and event deletions read `fileKey` before/coupled with the
   domain deletion (`src/app/(admin)/organizer/events/[slug]/projects/task-collab-actions.ts:171-192`,
   `src/app/(admin)/organizer/events/[slug]/projects/actions.ts:483-512`,
   `src/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle.ts:112-166`).
4. `isAllowedUploadThingUrl` is only a protocol/hostname allowlist
   (`src/lib/project-collab-core.ts:156-171`). It is used by the router and URL
   validators; it does not prove this app owns a key or that the URL is live.
   Ingestion adds an app-id/key-shape check
   (`src/lib/ingest-external-images.ts:559-599`), but still stores no key.
5. There is no query spanning the 30 storage columns, no normalized reference
   registry, no fence check in any URL writer, and no database constraint that
   couples a stored managed URL to a provider key. The coverage searches above
   find no other key-based reference check.

### Cleanup/deletion call graph

The shared helper filters empty keys, returns success for an empty request,
skips and logs when configuration is absent, calls `UTApi.deleteFiles`, and
accepts success only when `success` is true and `deletedCount` equals the batch
size (`src/lib/uploadthing-cleanup.ts:30-74`). That strict local interpretation
is sensible defensive code, but it is not a documented provider contract.

Its five callers are:

1. Router rejection through `rejectUploadedFile`
   (`src/app/api/uploadthing/core.ts:82-96`), reached by 28 validation/persistence
   failure branches across all nine callbacks.
2. MCP upload rejection when URL validation, audit, or field write fails
   (`src/lib/mcp-tools/upload-event-image.ts:221-252,330-374`).
3. Explicit attachment deletion, after hard-deleting its row
   (`src/app/(admin)/organizer/events/[slug]/projects/task-collab-actions.ts:185-192`).
4. Task deletion, after the serializable transaction reads keys and cascade
   deletes rows (`src/app/(admin)/organizer/events/[slug]/projects/actions.ts:483-512`).
5. Event deletion, after the serializable transaction reads attachment keys and
   cascade deletes the event (`src/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle.ts:112-166`).

There is **no background cleanup or reconciliation path**. The helper comment
mentions “future reapers” and operator recovery, but failures exist only in logs
(`src/lib/uploadthing-cleanup.ts:8-11,51-73`). No Inngest function reads orphaned
keys, and no durable row records a pending attempt. URL-only families have no
normal deletion path at all: replacement/row deletion leaves the blob at the
provider.

## Provider deletion contract: public primary documentation only

Reviewed 2026-12-10 without authenticating or making a provider API call.

Primary sources:

- UploadThing, [UTApi `deleteFiles`](https://docs.uploadthing.com/api-reference/ut-api#delete-files).
  Minimal documented fact: it “takes in a fileKey or an array of fileKeys and
  deletes them from the server.” Parameters allow `fileKey` (default) or
  `customId`; the documented return is only `object`.
- UploadThing, [Working with Files — Other File Operations](https://docs.uploadthing.com/working-with-files#other-file-operations),
  which directs file operations back to UTApi and the primary OpenAPI page.
- UploadThing, [REST API specification](https://docs.uploadthing.com/api-reference/openapi-spec),
  described as the latest endpoint documentation. Its public rendered page did
  not add a deletion guarantee beyond the UTApi page.

| Property required by this design | What primary docs establish | Design treatment |
|---|---|---|
| Deletion input/effect | A file key or array of keys may be submitted to delete files “from the server.” | Established only at this general level. Use one key per operation so a batch cannot obscure which key changed. |
| Idempotency / safe repeat | **Unknown.** No repeat-call guarantee is documented. | Never assume retry success. A retry is allowed only because the database fence is irreversible; ambiguous provider state remains `DELETE_UNKNOWN`. |
| Success/error semantics | **Unknown beyond “returns object.”** The docs do not specify `{success, deletedCount}`, HTTP status behavior, exceptions, partial success, or per-key results. | SDK fields may be observations for a pinned version, not a safety contract. Do not transition to a final state solely from undocumented fields without an owner-approved version/policy decision. |
| Missing-key behavior | **Unknown.** No statement says missing means success, error, or a particular count. | A missing response cannot be interpreted as confirmation. |
| Soft delete / recovery / retention | **Unknown.** No documented trash, undelete, grace period, or recovery promise was found. | Treat provider deletion as irreversible. Restoration must upload a new blob under a new key. |

Because these unknowns affect liveness and status reporting rather than the
database fence, they do not prevent a safe “never reattach” protocol. They do
prevent claiming that retries conclusively delete blobs or that a deleted blob
is recoverable.

## Proposed fail-safe reservation and tombstone protocol

### Owner-gated schema concept (not approved)

Names are illustrative; implementation must go through a separate additive
schema decision.

`UploadObject` (one row per provider key):

- `id` opaque reservation id; `provider = UPLOADTHING`; `providerKey` unique;
  canonical `url`; app/tenant identity; content metadata; creator/route.
- `state`: `RESERVED`, `ATTACHED`, `DELETE_FENCED`, `DELETE_IN_FLIGHT`,
  `DELETE_CONFIRMED`, or `DELETE_UNKNOWN`.
- monotonically increasing `generation`; immutable `fencedAt`; optional
  reservation expiry; deletion operation id, claim/lease metadata, attempt
  count, last outcome class, and timestamps.
- The provider key and canonical URL are immutable. No state transition leaves
  a delete state for `RESERVED`/`ATTACHED`.

`UploadReference` (one row per live product dependency):

- `uploadObjectId`; target type/id/field (or a typed relation strategy chosen
  in the schema review); unique target slot; created metadata.
- It is created/deleted in the **same transaction** as the target scalar/JSON
  field. A reference row without its product value, or vice versa, is invalid.
- Audit history does not create a live reference. Support JSON arrays require
  one reference per element, not one opaque reference per JSON column.

An opaque, single-object attach capability binds browser completion to the
reservation id, actor/scope, intended route, and generation. Domain writers
must not accept the provider key as client authority.

### Invariants

1. A managed URL can be written only while its locked `UploadObject` is
   `RESERVED` or `ATTACHED`, with a valid attach capability/generation.
2. Every live target/dependency containing a managed URL has exactly one
   matching `UploadReference` committed atomically with that target. An
   `ATTACHED` object has at least one reference and may have multiple references
   only under an approved multi-reference policy. Every reference points to the
   canonical URL/key row.
3. `DELETE_FENCED` and later states are irreversible and reject all attaches,
   including callback replays and stale browser forms.
4. Provider deletion is never called before the fence transaction commits and
   proves the reference count is zero.
5. A stale worker can only act on the same immutable provider key and deletion
   operation. A key is never restored or repurposed, so a late provider call
   cannot delete a newly attached object.
6. Ordinary external URLs never create deletion authority. An install-owned
   UploadThing URL is accepted only through its reservation; an unknown owned
   URL is rejected or left explicitly unmanaged under an owner-approved legacy
   policy.

### Ordered transitions and transaction boundaries

#### A. Upload and reservation

1. The provider upload completes and yields key + URL.
2. The server validates provenance and, in **transaction U**, inserts or
   idempotently reads `UploadObject(providerKey)` in `RESERVED`. A replay must
   match canonical URL, owner/scope, and metadata; mismatch fails closed.
3. Commit U before returning an attach capability. A uniqueness/replay conflict
   must re-read the existing row and must **never** delete the provider object.
   For any other U failure, do not expose an attachable URL and do not call the
   provider merely because the insert failed: database failure means ownership
   could not be proven. Cleanup is allowed only after a later transaction locks
   or creates the object, proves zero live references, and commits its fence.
   If that proof cannot be recorded, leak the blob and alert rather than risk
   deleting a replayed/owned key. The bootstrap recovery/retention policy is
   owner-gated.

#### B. Attach or replace

1. In **transaction A**, lock the reservation and the target row/slot.
2. Verify capability owner/scope, unexpired generation, canonical URL, and state
   `RESERVED` or `ATTACHED`. Any delete state rejects.
3. Write the target field and `UploadReference` atomically. Mark the object
   `ATTACHED`. Replaying the same object/target is a no-op; using the capability
   for another target requires an explicitly allowed multi-reference policy.
4. On replacement, attach the new object first in A, remove the old reference,
   and clear/change the old product field in the same transaction. If the old
   object's reference count reaches zero, set its irreversible fence and
   increment its generation in A. Never defer that zero-reference fence to a
   later transaction: doing so would leave an old attach capability usable in
   the gap. Never delete the old blob before the new field/reference/fence
   commit.

#### B2. Reject an uploaded file before attachment

1. Content, size, URL, authorization-redelivery, or persistence rejection does
   not authorize immediate provider deletion. In **transaction R**, create or
   idempotently read and lock the `UploadObject` for the callback key.
2. If an existing compatible object is `ATTACHED` or has any live reference,
   treat the rejection callback as a replay and do not fence or delete it. If
   the existing key's URL/owner/route metadata conflicts, fail closed and do not
   delete.
3. Only a compatible `RESERVED` object with zero references may transition to
   `DELETE_FENCED`; increment generation and create the unique deletion
   operation in R. Commit R before the provider worker runs. An existing delete
   state is idempotently left fenced and its current operation is reused.
4. If R cannot commit or ownership/reference state cannot be proven, do not call
   the provider. Record/alert an orphan when storage is available. This replaces
   the current direct `rejectUploadedFile` cleanup behavior; all 28 rejection
   branches must use the fenced transition.

#### C. Detach and fence

1. In **transaction F**, lock the target/reference and `UploadObject` in a
   consistent order. Delete/clear the product value and `UploadReference`.
2. If any live reference remains, keep `ATTACHED` and do not enqueue deletion.
3. If zero remain, set `DELETE_FENCED`, `fencedAt`, increment `generation`, and
   create a unique deletion operation/outbox row. Commit F.
4. A domain row cascade is not sufficient by itself. Cascades must either also
   remove typed references and fence objects transactionally, or deletion code
   must enumerate/lock them before the cascade.

#### D. Provider worker and outcome

1. After F commits, a worker claims one operation with a bounded database lease
   and CAS from `DELETE_FENCED`/retryable `DELETE_UNKNOWN` to
   `DELETE_IN_FLIGHT`. The claim increments an attempt number and creates a
   unique, unpredictable `claimToken`; it also identifies object id, generation,
   and operation id. It does not hold a database transaction or global lock
   across network I/O.
2. Call `deleteFiles` for **one key**. A global/advisory/database lock cannot
   make this provider call atomic and is not part of the safety argument.
3. In **transaction O**, lock the row and record the observed outcome only if
   operation id, generation, attempt, and `claimToken` all match the current
   claim. A documented, owner-approved confirmation may move to
   `DELETE_CONFIRMED`; any exception, timeout, undocumented response, short
   count, missing-key ambiguity, or lost response moves/remains
   `DELETE_UNKNOWN` with retry evidence. An expired worker's late outcome is
   retained as stale-attempt evidence but cannot overwrite current state.
4. On lease expiry, reconciliation atomically claims `DELETE_IN_FLIGHT` with a
   new attempt/token and lease before any retry. The old provider call cannot be
   cancelled and may complete late, but the irreversible fence makes a duplicate
   delete safe for database references, while the token prevents stale outcome
   writes. Retry with stable operation identity and bounded backoff. Never
   unfence. Reconciliation may re-call delete or use a documented provider
   read/list contract only after that confirmation policy is approved.
   Exhausted retries alert an operator but do not relax the fence.

### Explicit concurrent sequences

**Producer wins before deletion:** A locks an attachable reservation, creates
the field/reference, marks `ATTACHED`, and commits. F then locks it, sees a live
reference, and does not fence or delete.

**Deleter wins before producer:** F locks the reservation, removes the last
reference, commits `DELETE_FENCED`, and enqueues. A then locks it and rejects the
attach because its state/generation changed. The worker may safely delete.

**Callback replay after hard domain deletion:** the tombstone remains after the
domain row/reference is gone. Replay finds the existing provider key in a delete
state and cannot recreate the domain row. This closes the current
`ProjectTaskAttachment` resurrection window.

**Two attachers versus last detach:** row locks serialize all three operations.
Whichever attach commits before F contributes a reference F must count. Any
attach serialized after F sees the fence and fails. No “check then later
write” gap exists.

**Replacement racing deletion:** A locks both old and new objects and the target
slot, commits the new reference/value and old detach/fence together. A worker
for the old immutable key cannot affect the new key. A stale form holding the
old generation cannot point the field back.

**Stale worker after lease expiry:** another worker atomically installs a new
attempt and claim token before retrying the same immutable key. Even if the
first network call completes late, the key remains fenced and can never be
attached or restored. Outcome writes require the current operation, generation,
attempt, and claim token, so a stale worker cannot overwrite newer evidence.

## Crash-window analysis

| Window | Result and recovery | Can a live DB reference point to a ConferenceOS-deleted blob? |
|---|---|---|
| Provider upload succeeds; reservation transaction never commits | Blob may be orphaned and key may be lost. No attach capability is returned. Bootstrap recovery needs an owner policy/provider inventory; implementation must not claim complete cleanup. | No managed reference was committed. |
| Reservation commits; producer crashes before attach | `RESERVED` blob is unattached. An owner-approved expiry reconciler may fence it after capability expiry; until then it remains stored. | No. |
| Attach transaction crashes/rolls back | Product field and reference both roll back; reservation stays attachable or reserved. | No partial managed reference. |
| Fence transaction rolls back | State/references remain as before; worker has no committed outbox operation and must not call provider. | No new deletion. |
| Fence commits; process crashes before provider call | References are already gone and attaches are forbidden. Retry worker later calls provider. Blob leak is possible, broken live reference is not. | No. |
| Fence commits; provider deletion fails/times out | Record `DELETE_UNKNOWN`; retry/backoff. Blob may remain. Never unfence to “fix” liveness. | No. |
| Provider deletion succeeds; crash before local outcome | Database remains fenced/in-flight/unknown. Retry behavior is ambiguous because missing-key semantics are undocumented. Keep tombstone forever or until an owner-approved confirmation policy marks it confirmed. | No. |
| Worker crashes in `DELETE_IN_FLIGHT`; lease expires | Reconciler atomically installs a new attempt/claim token and retries. The late old call can still affect only the same permanently fenced key; its stale outcome cannot update current state. | No. |
| Provider returns partial/undocumented success | Single-key calls avoid cross-key attribution, but response is still not a documented confirmation. Record unknown. | No. |
| Retry reaches an already missing key | Missing-key behavior is unknown. Do not infer success; remain fenced/unknown. | No. |
| Attach begins while F is transitioning | Reservation lock serializes it: attach commits before F and is counted, or it observes the fence after F. | No. |
| Attach uses stale browser callback/capability | Generation/state check rejects after fence; capability cannot select a different key/target. | No. |
| Old worker runs after an attempted “restore” | Restore-in-place is forbidden. Recovery uploads a new blob/key/reservation, so the old worker can affect only the old fenced key. | No. |
| Domain cascade bypasses reference protocol | **Unsafe if permitted.** Implementation must block such deletes until reference/fence integration exists. | Yes; therefore bypass must be impossible before rollout. |
| Existing URL-only rows are treated as managed without authoritative key mapping | **Unsafe/ambiguous.** Do not delete those blobs. Backfill and legacy ownership policy are owner-gated. | Potentially; implementation is refused until policy/schema decides classification. |

The exact remaining safety boundary is therefore explicit: the guarantee holds
only for writes admitted through the reservation/reference protocol and deletes
that cannot bypass it. Existing URL-only rows cannot safely participate until a
reviewed backfill classifies them. The admissible rollout must default those
rows to **unmanaged, never delete**. Any proposal to infer keys from arbitrary
URLs and begin deletion remains HOLD.

## Family-to-protocol mapping

| Current family | Required protocol adaptation |
|---|---|
| Project task attachments | Create reservation and attach reference in the existing completion transaction. Keep tombstone after attachment/task/event deletion. Replace current hard-delete-then-provider-call flows with F/outbox. |
| `eventImage` settings (`Event`, `EventPageConfig`) | Callback must return opaque reservation capability, not merely URL. Settings writes accept capability and attach atomically. MCP uses the same service directly. |
| Generic `eventImage` logos (`Sponsor`, `EventSponsor`, `EventAttendeeOrganization`) | All four UI families must carry the capability through their distinct actions; direct/pasted external URLs remain ordinary. Shared component alone is insufficient because each domain writer must create its typed reference. |
| Bug screenshots | Report creation attaches reservation. Cancelled/abandoned report uploads remain `RESERVED` for owner-approved expiry fencing. Public anonymous path still omits uploads as today. |
| Profile avatar | Profile PUT attaches/replaces under the authenticated owner. Clearing avatar detaches/fences old object only when no other refs remain. |
| Speaker headshot / CFP | CFP create and owned-submission update attach through the same service. Shared headshot URL across submissions becomes explicit multi-reference, not duplicated deletion authority. |
| AI-agent avatar | Event settings action attaches/replaces. |
| Organization image/video | Each of seven destination fields is a separate target slot. One returned capability may attach only to the selected field unless the owner approves multi-use. |
| Testimonial upload route | It currently has no production consumer. Either remove/disable it in a later code unit or make completion create a reservation and require testimonial actions to attach it. Retention for unattached uploads is owner-gated. |
| MCP event image | Reserve immediately after upload; `apply=true` attaches in the field/audit transaction. `apply=false` remains reserved/unattached with an explicit caller-visible expiry policy. Audit key/URL are historical, not blockers to deletion. |
| External-image ingestion | Preserve the upload key and reservation. Each compare-and-swap URL rewrite must create a reference in the same transaction. Cached one-upload/many-row behavior creates multiple references. Failed CAS leaves a reserved orphan for reconciliation. |
| Support attachments | Preserve each returned key. Attach one reference per JSON element in both held and case-message payloads; promotion must transfer/create references transactionally. Decide whether held + promoted copies are two live refs. |
| Legacy URL-only rows | Mark unmanaged and never delete until owner approves authoritative app ownership/key backfill and conflict policy. Host allowlisting is insufficient. |

## Dependency-ordered implementation children (all remain HOLD)

Every child starts red and is independently reviewable. No child may enable
provider deletion until all earlier safety gates it depends on are green.

1. **475-D2 — owner decisions and additive ledger schema.**
   Red-first acceptance: schema/model tests fail because no immutable
   reservation, state/generation constraint, reference uniqueness, or durable
   deletion operation exists. Owner must choose retention, confirmation,
   legacy/backfill, multi-reference, support-promotion, and `apply=false`
   policies. Green: additive migration/model contract encodes irreversible
   fences and no production path uses it yet.
2. **475-D3 — pure transition service and concurrency tests.**
   Red-first acceptance: tests demonstrate attach-after-fence, replay
   resurrection, detach/attach races, stale generation, stale worker CAS, and
   cascade bypass. Green: transaction service enforces invariants with injected
   transaction clients; no provider call is enabled.
3. **475-D4 — reservation at all 12 producers.**
   Red-first acceptance: one test per producer proves an upload cannot return an
   attachable managed URL/capability without a committed reservation and proves
   key/URL mismatch fails. Rejection tests cover all route failure classes and
   prove no provider call occurs until a compatible zero-reference reservation
   is transactionally fenced; replay of an attached key never fences it. Green:
   all callbacks/direct uploads preserve keys; failed reservation never reaches
   a domain writer or direct provider cleanup.
4. **475-D5 — scalar domain reference adoption.**
   Red-first acceptance: one test per scalar family proves stale/fenced
   capability rejection and atomic field+reference create/replace/clear.
   Green: task, event/page, bug, profile, CFP, agent, organization, sponsor, and
   attendee-organization writers cannot bypass the service for managed URLs.
5. **475-D6 — JSON and batch adoption.**
   Red-first acceptance: support hold/promotion and ingestion CAS tests expose
   each JSON/row reference, cached multi-reference upload, failure, and rollback.
   Green: support and ingestion never lose keys and JSON elements have matching
   normalized references.
6. **475-D7 — fenced detach/outbox, still provider-disabled.**
   Red-first acceptance: attachment/task/event/cascade tests prove F commits
   zero references plus an irreversible operation before a fake provider could
   run. Green: all domain deletion/replacement paths use the fence; a feature
   flag/worker remains unable to call UploadThing.
7. **475-D8 — retry worker and reconciliation under approved provider policy.**
   Red-first acceptance: fake-provider tests cover exception, timeout, lost
   response, undocumented result, missing key, duplicate delivery, lease expiry,
   and late worker. Green: one-key attempts, durable evidence, backoff, alerts,
   and permanent tombstones work without relying on a global DB lock. This child
   is blocked until the owner approves how any provider response can confirm
   deletion.
8. **475-D9 — legacy classification/backfill and guarded rollout.**
   Red-first acceptance: fixtures for every one of the 30 columns prove unknown,
   external, other-app, ambiguous, and managed classifications default to no
   deletion except authoritatively managed rows. Green: reviewed dry-run counts,
   rollback/disable switch, and reconciliation evidence exist before deletion is
   enabled. Hosted provider inventory/backfill requires separately authorized
   access and is not part of D1.

## Owner-gated decisions blocking implementation

1. Approve the additive reservation/reference/outbox schema and typed-target
   representation.
2. Define reservation expiry/retention for abandoned browser uploads,
   `testimonialVideo`, MCP `apply=false`, failed ingestion CAS, and failed
   support ingestion.
3. Decide whether multi-reference is allowed generally or only for named flows,
   and how support held/promoted payloads count references.
4. Obtain a primary provider contract or choose a conservative local policy for
   confirmation, missing keys, retries, and permanent `DELETE_UNKNOWN` rows.
5. Decide whether soft deletion/recovery is a product requirement. UploadThing's
   public docs currently establish no recovery contract; restore-by-new-upload
   is the only safe default.
6. Approve legacy classification/backfill. Until then, all existing URL-only
   rows and keys inferred only from URLs are unmanaged and must never be deleted.
7. Define operator alerting, retry limits, tombstone retention, and evidence
   visible in admin/runbooks.

Implementation remains **HOLD**. The current code must not broaden cleanup to
URL-only families, add a global database lock, or infer that a provider blob is
gone from an undocumented response.
