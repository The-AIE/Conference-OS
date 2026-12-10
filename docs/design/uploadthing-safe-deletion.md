# UploadThing safe deletion: inventory and fenced protocol

Status: **design only; implementation is HOLD**
Issue unit: **#475 / 475-D1**
Source baseline: `2ea266474866fdbbd23bb9a67a7b8c421f7c8e67`
(`origin/main`, reviewed 2026-12-10)

This document inventories the current UploadThing lifecycle and specifies the
minimum protocol that could make deletion safe. It does not authorize a schema,
retention period, provider-policy assumption, or implementation. Those choices
are called out as owner decisions below.

## Conclusions first

1. ConferenceOS has **12 upload-producing completion paths**: nine FileRouter
   `onUploadComplete` callbacks and three server-side upload functions. They can
   populate or be copied/aliased into **36 durable database columns across 17
   models (37 JSON/scalar leaf paths)**. Only `ProjectTaskAttachment.fileKey`
   stores a provider key as a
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
| `bugReportScreenshot` | `src/app/api/uploadthing/core.ts:484-520` | Returns the URL and metadata; drops the key. Client hand-off: `src/components/bug-report-screenshot-field.tsx:72-101`; the durable screenshot write is `submitBugReportAction` at `src/app/(admin)/organizer/bug-reports/actions.ts:125-153`, called by `src/components/bug-reporter.tsx:278-286` and `src/components/qa-walkthrough-panel.tsx:91-109,473`. |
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

The two anonymous/public bug-report routes are deliberately not screenshot
writers. `src/app/api/public/report-problem/route.ts:27-35,157-166` has no
`screenshotUrl` input, so normalization supplies `null`; the other public route
rejects a nonempty screenshot and explicitly writes `screenshotUrl: null`
(`src/app/api/public/bug-reports/route.ts:198-204,269-282,307`).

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
| `BugReport.screenshotUrl` | URL | Screenshot callback is handed to `submitBugReportAction`, the live durable writer (`prisma/schema.prisma:2973-2992`; `src/app/(admin)/organizer/bug-reports/actions.ts:125-153`). Both anonymous/public routes omit or refuse screenshots and persist null. |
| `UserProfile.avatarUrl` | URL | Profile avatar (`prisma/schema.prisma:2083-2101`). |
| `CfpSubmission.photoUrl` | URL / managed-URL alias | Headshot route and ingestion (`prisma/schema.prisma:1040-1062`). The speaker action also accepts a pasted URL after only the broad UploadThing-host predicate (`src/app/(public)/speaker/actions.ts:19-21,55-65,83-102`), so a URL copied from another managed family is a live alias until adopted/classified. |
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
| `SessionSpeaker.imageUrl` | URL | Ingestion plus CFP/session copies and organizer/MCP synchronization (`prisma/schema.prisma:1341-1349`; `src/lib/ingest-external-images.ts:61`; `src/lib/session-speaker-service.ts:171-202,224-306,431-510`; `src/lib/session-speakers.ts:392-454`; `src/app/(admin)/organizer/events/[slug]/schedule/actions.ts:261-380,399-574`). |
| `Session.speakerPhoto` | URL | Ingestion; scheduling an accepted CFP copies `CfpSubmission.photoUrl`; organizer and MCP editors can create/replace/clear it (`prisma/schema.prisma:1269-1301`; `src/lib/ingest-external-images.ts:62`; `src/lib/schedule-service.ts:456-482`; `src/app/(admin)/organizer/events/[slug]/schedule/actions.ts:261-380,399-574`; `src/lib/mcp-tools/handlers/sessions.ts:140-178`; `src/lib/mcp-tools/handlers/speakers.ts:16-83`). |
| `Session.slidesUrl` | URL | Ingestion (same schema range; target `src/lib/ingest-external-images.ts:63`). |
| `Session.slidesBaseUrl` | URL | Ingestion (same schema range; target `src/lib/ingest-external-images.ts:64`). |
| `Session.recordingUrl` | live URL / managed-URL alias | Schedule create/update accepts a normalized, live-checked recording URL and the public virtual-session view embeds it (`prisma/schema.prisma:1269-1305`; `src/app/(admin)/organizer/events/[slug]/schedule/actions.ts:284-313,340-366,477-486,553-569`; `src/app/(public)/events/[eventSlug]/virtual/[sessionId]/virtual-session-client.tsx:123-131`). A URL copied from a task attachment or any managed family remains a live alias until adopted/classified. |
| `SupportCaseMessage.attachmentsJson[].url` | live URL in JSON | Support attachment pipeline (`prisma/schema.prisma:4426-4455`; type/write `src/lib/support/attachments.ts:18-24,93-100`). |
| `UnroutedInboundEmail.rawPayload.attachmentsJson[].url` | live URL in JSON | Held support payload may later be promoted (`prisma/schema.prisma:4574-4589`; `src/lib/support/unrouted-inbound.ts:108-115,180-190`). |
| `DirectoryProfile.photoUrl` | live URL / managed-URL alias | Directory settings normalize, upsert, and render the value (`prisma/schema.prisma:3196-3219`; `src/app/(public)/events/[eventSlug]/me/directory/actions.ts:52-137`; `src/lib/directory-profile.ts:349-394,480-506,639-681`; `src/app/(public)/events/[eventSlug]/directory/page.tsx:75-112`). Its predicate is only the broad UploadThing-host check, not configured-app ownership, so it may contain another app's URL or an install-owned URL copied from another family. Either case is unproven until adopted/classified. |
| `EventTestimonial.avatarUrl` | live URL / managed-URL alias | Organizer create/update accepts an arbitrary normalized image URL and the public testimonial card renders it (`prisma/schema.prisma:2553-2577`; `src/app/(admin)/organizer/reviews/actions.ts:67-122,126-181`; `src/components/testimonial-scroller.tsx:45-60`). A URL copied from a task attachment or another managed family is a live alias and must conservatively block deletion until adopted/classified. |
| `EventTestimonial.mediaUrl` | live URL / managed-URL alias | The organizer form and create/update actions accept, normalize, and persist an arbitrary media URL (`prisma/schema.prisma:2549-2577`; `src/app/(admin)/organizer/events/[slug]/settings/sections/reviews.tsx:67-109,220-246`; `src/app/(admin)/organizer/reviews/actions.ts:67-125,133-167`). Event/cross-event loaders map it into public cards, whose scroller/section render or link it (`src/lib/testimonials.ts:11-48,116-188`; `src/components/testimonial-scroller.tsx:38-104`; `src/components/testimonials-section.tsx:30-79`). The separate homepage loader and packet builder also select and publish it when the row is a valid video (`src/lib/homepage-testimonials.ts:32-43,82-100`; `src/lib/homepage-testimonial-packet.ts:38-62,79-101`). It may contain a `testimonialVideo`, task-attachment, or other managed URL and must block deletion until adopted/classified. |
| `EventTestimonial.captionsUrl` | live URL / managed-URL alias | The homepage query selects it and the packet builder requires it for an approved highlighted video, validates it with the same broad UploadThing-host predicate, and publishes it as `captionsSrc` (`prisma/schema.prisma:2549-2577`; `src/lib/homepage-testimonials.ts:32-43,82-100`; `src/lib/homepage-testimonial-packet.ts:38-62,79-101`). No current production application writer was discovered, but an existing/database-imported value is a live dependency and a pasted canonical managed URL must block deletion until adopted/classified. |
| `EventTestimonial.mediaPosterUrl` | live URL / managed-URL alias | The same homepage query and packet builder select, validate, and publish this optional video poster (`prisma/schema.prisma:2549-2577`; `src/lib/homepage-testimonials.ts:32-43,82-100`; `src/lib/homepage-testimonial-packet.ts:38-62,79-101`). No current production application writer was discovered, but an existing/database-imported value is a live dependency and a pasted canonical managed URL must block deletion until adopted/classified. |

That is 36 Prisma columns. `AuditLog.diff` contributes two leaf paths, producing
37 scalar/JSON leaf paths. A missing application writer does not make an
existing live URL safe to ignore: all three testimonial media slots are read by
public surfaces and are therefore in the alias inventory.

The headshot write graph is broader than ingestion. CFP create and owned
headshot replacement write `CfpSubmission.photoUrl`
(`src/app/(public)/events/[eventSlug]/cfp/actions.ts:213-225` and
`src/app/(public)/speaker/actions.ts:87-101`). Scheduling copies that value to
`Session.speakerPhoto` (`src/lib/schedule-service.ts:456-482`), and adding a CFP
speaker copies it to `SessionSpeaker.imageUrl`
(`src/lib/session-speaker-service.ts:171-202,224-306`). Organizer session create
and update can write both flat and lineup values and synchronize the primary
row (`src/app/(admin)/organizer/events/[slug]/schedule/actions.ts:261-380,399-574`;
`src/lib/session-speakers.ts:392-454`); MCP session/speaker editors synchronize
the same columns through `writeSessionPrimaryWithLineupSync`
(`src/lib/mcp-tools/handlers/sessions.ts:140-178`;
`src/lib/mcp-tools/handlers/speakers.ts:16-83`;
`src/lib/session-speaker-service.ts:431-530`). Replacing the source CFP headshot
does not make an older copied session value dead: each surviving copy remains a
separate live reference until a transaction changes or clears that target.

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
   (`src/lib/project-collab-core.ts:156-171`). It accepts `utfs.io` and its
   subdomains, `uploadthing.com` and its subdomains, and every `*.ufs.sh` app
   host. It is used by router and URL validators; it neither identifies the
   configured install/app nor proves the install owns a key or that a URL is
   live.
   Ingestion adds an app-id/key-shape check
   (`src/lib/ingest-external-images.ts:559-599`), but still stores no key.
5. There is no query spanning the 36 storage columns, no normalized reference
   registry, no fence check in any URL writer, and no database constraint that
   couples a stored managed URL to a provider key. The coverage searches above
   find no other key-based reference check.
6. URL reuse creates aliases outside the originating producer family. In
   particular, all four `EventTestimonial` URL slots (`avatarUrl`, `mediaUrl`,
   `captionsUrl`, and `mediaPosterUrl`), `CfpSubmission.photoUrl`,
   `DirectoryProfile.photoUrl`, and `Session.recordingUrl` can hold and render
   an install-owned URL without its key. Calling such a value “manual” or
   “unmanaged” does not make deletion safe: until its ownership is
   authoritatively classified and its reference adopted, a matching canonical
   URL is a conservative deletion blocker, even when another field already
   has a normalized reference to the same blob.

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
- `state`: `RESERVED`, `ATTACHED`, `ATTACH_FENCED`, `DELETE_FENCED`,
  `DELETE_IN_FLIGHT`, `DELETE_CONFIRMED`, or `DELETE_UNKNOWN`.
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

1. A new or changed managed URL can be written only while its locked
   `UploadObject` is `RESERVED` or `ATTACHED`, with a valid attach capability
   or an authorized server-internal copy transition. An unchanged-value save
   follows B0 and needs neither a fresh browser capability nor a new reference.
2. Every newly admitted or authoritatively adopted live target/dependency
   containing a managed URL has exactly one matching `UploadReference` committed
   atomically with that target. An `ATTACHED` object has at least one reference
   and may have multiple references only under an approved accounting policy.
   Every reference points to the canonical URL/key row. The only interim
   exception is an unadopted legacy alias: it has no normalized reference yet,
   forces `ATTACH_FENCED`, and blocks deletion until adoption/classification.
3. `ATTACH_FENCED` and every delete state reject all browser-capability
   attaches, including callback replays and stale forms. `ATTACH_FENCED` is not
   deletion authority: it records zero normalized references plus a live alias
   blocker. `DELETE_FENCED` and later states are irreversible.
4. Provider deletion is never called before `DELETE_FENCED` and its operation
   commit, proving the normalized reference count is zero and no authoritatively
   known or conservatively classified live alias remains. `ATTACH_FENCED` never
   authorizes a provider call.
5. A stale worker can only act on the same immutable provider key and deletion
   operation. A key is never restored or repurposed, so a late provider call
   cannot delete a newly attached object.
6. Ordinary external URLs never create deletion authority. An install-owned
   UploadThing URL is accepted only through its reservation; an unknown owned
   URL is rejected or left explicitly unmanaged under an owner-approved legacy
   policy.
7. A canonical URL found in an unadopted live alias slot, including any of
   `EventTestimonial.avatarUrl`, `mediaUrl`, `captionsUrl`, or `mediaPosterUrl`,
   `CfpSubmission.photoUrl`, `DirectoryProfile.photoUrl`, or
   `Session.recordingUrl`, blocks `DELETE_FENCED` and provider deletion. The
   object moves to or remains `ATTACH_FENCED` when it otherwise has zero
   normalized references. This remains true when the same blob has a normalized
   reference through another field. A point-in-time URL scan alone cannot close
   a race with a writer: provider deletion stays disabled until every such writer
   is reservation-aware or rejects install-owned URLs without a reservation, and
   legacy rows have authoritative classification/reference adoption.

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
   object's normalized reference count reaches zero, invalidate its old attach
   capability by incrementing its generation in A. Then apply the same alias
   decision as F: with no live alias blocker, commit `DELETE_FENCED` plus the
   generation-bound unique deletion operation; with a live alias blocker,
   commit `ATTACH_FENCED` and no deletion operation. In either case the product
   replacement and old-target detach commit; A does not abort merely because an
   alias blocks deletion. An idempotent replay reuses the resulting state and,
   when present, operation; conflicting identity fails closed. Never leave the
   old object `ATTACHED` with zero references, never make the old capability
   usable again, and never delete the old blob before A commits. The later
   provider call is not part of transaction A and is never database-atomic.

#### B0. Unchanged-value pass-through

1. A full-object save that submits the exact stored managed URL to the exact
   same target slot is not a new attach. In the writer's transaction, lock/read
   that slot and its reference, verify the stored value still equals the
   object's canonical URL and the reference is consistent, then preserve both.
   It must not demand a fresh browser capability, silently clear the value, or
   reject the otherwise valid save.
2. If the submitted URL differs, the stored value/reference is missing or
   inconsistent, or the target is new, B0 does not apply. Use capability attach,
   authorized server-side copy, or the legacy fail-closed classification path.
   `saveOrganization` rewrites all seven media fields on every save
   (`src/app/(admin)/organizer/organization/actions.ts:34-78`), and profile PUT
   upserts the entire parsed object (`src/app/api/profile/route.ts:69-87`), so
   both require this rule before managed-reference enforcement is activated.

#### B1. Authorized server-side reference copy

1. A named server-side domain transition may copy an already attached managed
   object without a browser attach capability only after authenticating the actor
   and authorizing both the source dependency and destination field/scope. It
   accepts source and destination identities, not a client-supplied URL or key.
2. In one transaction, lock the source `UploadReference`, its `UploadObject`,
   and the destination row/slot in the protocol's consistent order. Verify the
   source product value still equals the object's canonical URL, the source
   reference is live, the object is `ATTACHED` at the expected generation, and
   the named copy transition is allowed for those target types.
3. Write the canonical URL to the destination and create its distinct
   `UploadReference` atomically; retain the source reference. A source detach or
   fence races through the same locks, so no unreferenced interval is exposed.
   The copy is a second live reference, not new deletion authority.
4. This transition is required for accepted-CFP scheduling, CFP-to-lineup
   addition, lineup/primary synchronization, ingestion cache reuse, and support
   hold-to-case promotion. It is also the only permitted managed-object path for
   any future server-side copy; ordinary external URLs remain outside managed
   deletion. Which named shared-reference flows and accounting model are
   approved remains owner-gated, but these existing legitimate shared families
   cannot be implemented as blanket single-reference.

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
3. Before rollout, every URL alias writer must be reservation-aware or reject
   an install-owned URL without a reservation. If authoritative legacy
   classification finds any unadopted live column equal to the canonical URL,
   F commits the requested target detach, increments the generation so every
   old attach capability is unusable, sets `ATTACH_FENCED`, and creates no
   deletion operation. The blob remains provider-live. Do not use a best-effort
   scan as the concurrency boundary.
4. Alias adoption/backfill and a periodic reconciler explicitly re-evaluate
   each `ATTACH_FENCED` object under the same object/alias-writer locks. If a
   live alias is adopted, create its typed reference atomically and return the
   object to `ATTACHED` without restoring any old capability. If every blocker
   is authoritatively gone, atomically advance to `DELETE_FENCED` and create the
   unique operation. Ambiguity leaves `ATTACH_FENCED` and alerts; it never
   authorizes deletion.
5. If zero normalized or conservatively classified references remain, set
   `DELETE_FENCED`, `fencedAt`, increment `generation`, and
   create a unique deletion operation/outbox row. Commit F.
6. A domain row cascade is not sufficient by itself. Cascades must either also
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
slot, commits the new reference/value and old detach/fence/generation-bound
deletion operation together. Only that committed operation is claimable. A
worker for the old immutable key cannot affect the new key. A stale form
holding the old generation cannot point the field back.
**Server-side copy racing source detach:** the copy transition and F lock the
same source reference/object. The copy commits first and F counts the new
destination reference, or F fences first and the copy rejects. There is no
committed destination value without its reference and no zero-reference gap.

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
| A task attachment URL was also pasted into a testimonial avatar/media field, directory photo, session recording, or another field | Every alias is a live reference. Refuse to fence/delete until each alias writer is gated and every matching row is authoritatively adopted/classified; “unmanaged” is not permission to delete the keyed object even when another field already has a normalized reference. | No, while the conservative blocker remains mandatory. |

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
| Bug screenshots | The real writer, `submitBugReportAction`, must attach the reservation in the BugReport create transaction. Its UI callers must carry the capability; tests must exercise that action, not either null-only anonymous/public route. Cancelled/abandoned report uploads remain `RESERVED` for owner-approved expiry fencing. |
| Profile avatar | Profile PUT attaches/replaces under the authenticated owner. Because PUT upserts the full parsed profile, an unchanged avatar uses B0 pass-through. Clearing avatar detaches/fences the old object only when no other references or alias blockers remain. |
| Directory profile photo | `saveDirectoryProfileAction`/`upsertDirectoryProfile` must create, transfer, or clear the reference with `DirectoryProfile.photoUrl`; until that writer accepts a reservation, it must reject an install-owned URL rather than create an untracked alias. Provider deletion cannot be enabled while either behavior can be bypassed. |
| Speaker headshot / CFP / session copies | CFP create/replacement (including the `updateSubmissionPhoto` pasted-URL path), accepted-CFP scheduling, CFP-to-lineup addition, organizer flat/lineup editors, primary-row synchronization, MCP editors, and ingestion must create, transfer, preserve, or clear the corresponding reference in the same transaction as every `CfpSubmission.photoUrl`, `Session.speakerPhoto`, and `SessionSpeaker.imageUrl` write. Replacing the CFP source detaches only that slot; unchanged session copies keep their references. Shared/copy URLs require explicit multi-reference accounting, not duplicated deletion authority. |
| Session recording alias | Schedule create/update can save and the public virtual-session view can embed an install-owned URL copied from another family. Until authoritative classification/reference adoption is complete, any `Session.recordingUrl` equal to an object's canonical URL blocks fencing/provider deletion. The writer must ultimately attach/copy through an authorized reservation transition or reject install-owned URLs without one. |
| AI-agent avatar | Event settings action attaches/replaces. |
| Organization image/video | Each of seven destination fields is a separate target slot. One returned capability may attach only to the selected field unless the owner approves multi-use. Because `saveOrganization` rewrites all seven fields on every save, each unchanged value uses B0 pass-through. |
| Testimonial upload route | It currently has no production consumer. Either remove/disable it in a later code unit or make completion create a reservation and require testimonial actions to attach it. Retention for unattached uploads is owner-gated. |
| Testimonial aliases | `createEventTestimonial` and `updateEventTestimonial` can save a managed URL copied from another family into `avatarUrl` or `mediaUrl`. The homepage also reads `mediaUrl`, `captionsUrl`, and `mediaPosterUrl`; no current application writer for the latter two was discovered, but existing/imported values remain live. Until authoritative alias classification plus reference adoption is complete, any of the four URL fields matching an object's canonical URL blocks `DELETE_FENCED` and leaves it `ATTACH_FENCED`. Every writer/importer must ultimately attach/copy through an authorized transition or reject install-owned URLs without one. |
| MCP event image | Reserve immediately after upload; `apply=true` attaches in the field/audit transaction. `apply=false` remains reserved/unattached with an explicit caller-visible expiry policy. Audit key/URL are historical, not blockers to deletion. |
| External-image ingestion | Preserve the upload key and reservation. Each compare-and-swap URL rewrite must create a reference in the same transaction. Cached one-upload/many-row behavior creates multiple references. Failed CAS leaves a reserved orphan for reconciliation. |
| Support attachments | Preserve each returned key. Attach one reference per JSON element in both held and case-message payloads; promotion must transfer/create references transactionally. Decide whether held + promoted copies are two live refs. |
| Data-subject erasure and bulk nulling | The erasure catalog currently nulls `BugReport.screenshotUrl`, `CfpSubmission.photoUrl`, `DirectoryProfile.photoUrl`, `UserProfile.avatarUrl`, `Session.speakerPhoto`, and `SessionSpeaker.imageUrl` (`src/lib/data-subject-rights/coverage-models.ts:131-138,257-267,280-287,351-359`) through the closed `updateMany` dispatcher (`src/lib/data-subject-rights/erasure-adapters.ts:91-150`). Each managed value must detach its reference and enter the F state decision atomically with the protected erasure write. Registration transfer also bulk-clears `Registration.avatarUrl` (`src/app/(public)/events/[eventSlug]/register/transfer/actions.ts:261-289`); if that slot is ever authoritatively managed/adopted, the same detach rule applies. The UploadThing integration must preserve the erasure catalog's ownership, serializable-pass, idempotency, row-count, and post-commit verification contracts; it must not broaden subject selection or weaken a protected erasure guard. Whether erasure completion requires confirmed provider deletion, how a legitimately shared blob is replaced for other subjects, and how an ambiguous provider outcome is reported are schema/product/provider owner decisions, not decided here. Until then, the safe interim result is the value/reference detached, old attaches fenced, provider deletion attempted only after zero references and aliases, and no false claim that an unknown provider outcome completed blob erasure. |
| Legacy URL-only rows | Mark unmanaged and never delete until owner approves authoritative app ownership/key backfill and conflict policy. Host allowlisting is insufficient. |

## Dependency-ordered implementation children (all remain HOLD)

Every child starts red and is independently reviewable. The current
best-effort provider cleanup remains live through D2-D8; those children build
and test the replacement behind a dark activation gate. D9 is the only live
cutover, and it may route a family to the outbox only when that family's
reservations/references or authoritative backfill exist and the worker can
claim its operations. Thus no intermediate phase strands rejected uploads or
user-deleted attachments in public storage solely because the new worker is
disabled. The activation contract fails closed if a managed capability can be
exposed while a legacy direct-delete path can race it. Database locking protects
ledger transitions; it does not make a provider network call atomic and is not
used to justify this order.

1. **475-D2 — owner decisions and additive ledger schema.**
   Red-first acceptance: schema/model tests fail because no immutable
   reservation, state/generation constraint, reference uniqueness, or durable
   deletion operation exists. Owner must choose retention, confirmation,
   legacy/backfill, named shared-reference accounting, support-promotion, and
   `apply=false` policies. Green: additive migration/model contract encodes
   `ATTACH_FENCED`, irreversible deletion fences, and durable operations; no
   production path uses it yet.
2. **475-D3 — pure transition service and concurrency tests.**
   Red-first acceptance: tests demonstrate attach-after-fence, replay
   resurrection, detach/attach races, stale generation, stale worker CAS, and
   cascade bypass. Green: transaction service enforces invariants with injected
   transaction clients; no provider call is enabled.
3. **475-D4 — keyed-attachment adoption and dark outbox scaffold.**
   Red-first acceptance: fixtures for existing `ProjectTaskAttachment.fileKey`
   rows fail until each can be deterministically represented by an
   `UploadObject` plus typed reference or is classified ambiguous/unmanaged and
   blocked from deletion. Attachment/task/event/cascade tests prove F commits
   zero references plus an irreversible operation before a fake provider could
   run. Replacement tests cover both old-object outcomes: `DELETE_FENCED` plus
   operation when no alias exists, and `ATTACH_FENCED` with no operation and an
   unusable old capability when an alias blocks deletion. Green: the backfill,
   transition, and outbox paths are testable but not live; all current
   best-effort cleanup callers remain unchanged and active. No test treats a
   database lock as atomic with the provider call.
4. **475-D5 — reservation at all 12 producers, still dark.**
   Red-first acceptance: one test per producer proves an upload cannot return an
   attachable managed URL/capability without a committed reservation and proves
   key/URL mismatch fails. Rejection tests cover all route failure classes and
   prove no provider call occurs until a compatible zero-reference reservation
   is transactionally fenced; replay of an attached key never fences it. A
   rollout-order test proves no D5 reservation/capability or rejection-outbox
   path can be exposed before D9. Green: all callbacks/direct uploads can
   preserve keys and reserve under the dark gate; production continues using
   today's best-effort rejection cleanup until the worker-backed D9 cutover.
5. **475-D6 — scalar domain and alias reference adoption.**
   Red-first acceptance: one test per scalar family proves stale/fenced
   capability rejection and atomic field+reference create/replace/clear. Tests
   exercise `submitBugReportAction` itself and fail if either
   `Session.speakerPhoto` or `SessionSpeaker.imageUrl` can contain a managed URL
   without its reference through accepted-CFP scheduling, CFP-to-lineup copy,
   organizer/MCP synchronization, ingestion, or replacement of the source CFP
   headshot. A red-first accepted-CFP scheduling test proves a managed headshot
   cannot be copied server-side unless the authorized copy transition locks the
   source reference/reservation and creates the destination reference with the
   destination value atomically; it must expose neither an unreferenced interval
   nor a copy when the owner-approved multi-reference policy is absent. The
   source-replacement case must preserve references for unchanged session copies.
   Red-first tests for accepted-CFP scheduling, CFP-to-lineup addition,
   lineup/primary synchronization, ingestion cache reuse, and support promotion
   require the named server-copy transition rather than a browser capability.
   Full-object save tests prove `saveOrganization` and profile PUT accept an
   unchanged valid managed value without a fresh capability and preserve its
   reference; changed or inconsistent values still fail closed.
   A directory-action test proves `DirectoryProfile.photoUrl`
   either creates/transfers/clears its reference or rejects an install-owned URL
   without a reservation. A regression fixture that saves one blob as both a
   task attachment and each of `EventTestimonial.avatarUrl`,
   `EventTestimonial.mediaUrl`, `EventTestimonial.captionsUrl`,
   `EventTestimonial.mediaPosterUrl`, `CfpSubmission.photoUrl`,
   `DirectoryProfile.photoUrl`, and
   `Session.recordingUrl` must keep provider deletion blocked until every
   matching alias is authoritatively adopted/classified and detached. Fixtures
   also cover the same blob referenced through more than one of those fields.
   Erasure acceptance cases cover atomic field/reference detach for
   `BugReport.screenshotUrl`, `CfpSubmission.photoUrl`,
   `DirectoryProfile.photoUrl`, `UserProfile.avatarUrl`,
   `Session.speakerPhoto`, and `SessionSpeaker.imageUrl`; they preserve all
   existing erasure ownership, row-count, retry/idempotency, and verification
   assertions and prove no dangling reference can retain the blob indefinitely.
   A registration-transfer case covers an adopted `Registration.avatarUrl`
   bulk clear without changing whether that field is eligible for adoption.
   Green: task, event/page, bug, user profile, directory profile,
   CFP/session speaker, agent, organization, sponsor, attendee-organization, and
   testimonial/session-recording alias writers cannot bypass the service for
   managed URLs.
6. **475-D7 — JSON and batch adoption.**
   Red-first acceptance: support hold/promotion and ingestion CAS tests expose
   each JSON/row reference, cached multi-reference upload, failure, and rollback;
   cache reuse and hold-to-case promotion use the authorized server-copy/
   transfer transition without a browser capability.
   Green: support and ingestion never lose keys and JSON elements have matching
   normalized references.
7. **475-D8 — retry worker and reconciliation under approved provider policy.**
   Red-first acceptance: fake-provider tests cover exception, timeout, lost
   response, undocumented result, missing key, duplicate delivery, lease expiry,
   and late worker. Green: one-key attempts, durable evidence, backoff, alerts,
   and permanent tombstones work without relying on a global DB lock. This child
   is blocked until the owner approves how any provider response can confirm
   deletion. Green means the worker is ready to claim operations but no
   production cleanup caller is routed to the outbox before D9.
8. **475-D9 — legacy classification/backfill and guarded rollout.**
   Red-first acceptance: fixtures for every one of the 36 columns prove unknown,
   external, other-app, ambiguous, and managed classifications default to no
   deletion except authoritatively managed rows; the alias fixtures include all
   four testimonial URL fields and the pasted CFP headshot path. Green requires
   reviewed dry-run counts, keyed-attachment adoption/backfill, reservations and
   reference writers for every activated family, worker readiness, rollback/
   disable switch, and reconciliation evidence. Only then does one guarded
   cutover activate capability exposure and atomically reroute router/MCP
   rejection plus attachment/task/event deletion from current best-effort calls
   to the fenced outbox while enabling the worker. If any prerequisite is false,
   current best-effort cleanup stays active and the new path stays dark. Hosted
   provider inventory/backfill requires separately authorized access and is not
   part of D1.

## Owner-gated decisions blocking implementation

1. Approve the additive reservation/reference/outbox schema and typed-target
   representation.
2. Define reservation expiry/retention for abandoned browser uploads,
   `testimonialVideo`, MCP `apply=false`, failed ingestion CAS, and failed
   support ingestion.
3. Choose which existing shared-reference flows the ledger supports and how
   each is accounted: accepted-CFP/session/lineup copies and ingestion's cached
   one-upload/many-row behavior already require multiple legitimate references,
   so a blanket single-reference answer is not viable for those families. The
   remaining product choice is whether other named flows may share an object,
   whether support held + promoted payloads are one transferred reference or
   two live references, and whether organization/testimonial capabilities may
   be reused across target slots.
4. Obtain a primary provider contract or choose a conservative local policy for
   confirmation, missing keys, retries, and permanent `DELETE_UNKNOWN` rows.
5. Decide whether soft deletion/recovery is a product requirement. UploadThing's
   public docs currently establish no recovery contract; restore-by-new-upload
   is the only safe default.
6. Approve legacy classification/backfill. Until then, all existing URL-only
   rows and keys inferred only from URLs are unmanaged and must never be deleted.
   For a known keyed object, any matching unmanaged canonical URL in any field is
   a conservative blocker, not permission to delete that object; this includes a
   blob also referenced through an already adopted field.
7. Define operator alerting, retry limits, tombstone retention, and evidence
   visible in admin/runbooks.
8. Define the erasure completion contract for shared blobs and ambiguous
   provider outcomes: whether completion waits for confirmed provider deletion,
   how remaining legitimate references are replaced if blob deletion is
   required, and what evidence/status is exposed while deletion is unknown.

Implementation remains **HOLD**. The current code must not broaden cleanup to
URL-only families, add a global database lock, or infer that a provider blob is
gone from an undocumented response.
