# Design: Self-Hosted / Own-Data File Storage (replace UploadThing)

**Status:** scoped, not started — storage provider confirmed (R2), sequenced *after* bug cleanup/beta-readiness and F-4 per Mark's 2026-08-10 call
**Date:** 2026-08-10
**Backlog:** filed as F-46 (P1, `docs/BACKLOG.md`)
**Related:** `docs/design/f4-agent-native-service-layer.md` (this comes after it, not in parallel — see Sequencing)

## Why this doc exists

Mark wants file storage to be an "own your own data" play long-term, not
dependent on a third-party upload vendor. Scoped 2026-08-10 against the
actual codebase, not assumed.

## What's actually there today (surveyed, not assumed)

| Piece | Size |
|---|---|
| File router (`src/app/api/uploadthing/core.ts`) | 827 lines, **6 distinct upload endpoints**: `projectTaskAttachment`, `eventImage`, `bugReportScreenshot`, `profileAvatar`, `aiAgentAvatar`, `organizationImage` |
| Client-side consumers | 8 components use `UploadButton`/`UploadDropzone`/`useUploadThing` directly: profile form, organization branding, event details/image settings, AI-agent avatar, public-page settings, project task attachments, bug reporter |
| Server-side programmatic uploads | `UTApi` used in 2 places for a *different* pattern than the browser flow: `src/lib/uploadthing-cleanup.ts` (`deleteFiles`, orphan cleanup) and `src/lib/support/attachments.ts` (`uploadFilesFromUrl`, ingesting inbound support-desk email attachments server-side — no browser involved) |
| Security-relevant surface | `isAllowedUploadThingUrl()` in `src/lib/project-collab-core.ts` is an **SSRF/spoof guard** — only accepts URLs on `utfs.io`/`uploadthing.com`/`ufs.sh`. Duplicated/referenced in 5 files (`core.ts`, `event-image-upload.ts`, `bug-report-screenshot-upload.ts`, `project-collab-core.ts`, `security-headers.ts` — the last is likely CSP `img-src`/`connect-src` allowlisting the same hosts). This is real security logic, not boilerplate — the replacement needs an equivalent guard for whatever new host serves files. |
| Config | One env var, `UPLOADTHING_TOKEN`; two npm deps, `uploadthing` + `@uploadthing/react` |

**This is a real migration, not a config swap.** Two genuinely different
integration patterns (browser direct-upload via a Next.js API route, and
server-side programmatic upload/delete via `UTApi`) both need a
replacement, plus the SSRF allowlist, plus whatever CSP headers reference
the old hosts.

## The storage decision

"Own your own data" has two honest readings with different costs — pick one:

- **(a) Literally self-hosted (MinIO or similar) on infrastructure Mark runs.** Full data ownership including physical/VPS control, zero vendor dependency for storage itself. Cost: this repo deploys to Vercel (serverless — no persistent disk, no long-running process to host MinIO on). Self-hosting the storage layer means standing up and operating a *separate* server (a VPS) Mark owns and maintains — patching, backups, uptime, bandwidth — none of which exists in this repo's ops surface today.
- **(b) Cloudflare R2 (or S3) with a bucket Mark owns directly, no vendor-specific SDK/data model.** Real data ownership in the sense that matters for "not locked into a smaller startup vendor" — Mark owns the bucket, can export/migrate/inspect it at will via standard S3 tooling, no UploadThing-specific metadata or account dependency. Not literally self-hosted (still a cloud vendor), but R2 has zero egress fees and is a commodity, swappable API (any S3-compatible client works) rather than a bespoke upload SaaS. Fits the existing serverless/Vercel deployment model with no new infrastructure to operate.

**Recommendation: (b), specifically Cloudflare R2.** The actual risk "own your
own data" is guarding against — vendor lock-in, a smaller company's pricing
or reliability risk, no export path — is fully addressed by owning an
S3-compatible bucket directly. Running physical/VPS infrastructure adds
real ongoing ops burden (this repo has zero servers to patch today; MinIO
would be the first) for a data-ownership property R2 already delivers.
Revisit (a) later if there's a specific reason beyond "own our data" (e.g.
data residency, cost at very large scale) — not by default.

## What the migration actually involves

1. **Reservation + finalize upload routes — not bare presigned URLs.**
   UploadThing's file router does more than hand out an upload URL: its
   `middleware()`/`onUploadComplete()` callbacks perform authorization,
   validation, transactional per-task caps, idempotent persistence, and
   rejection cleanup as part of the managed flow. A raw R2 presigned PUT
   URL is *only* a reusable bearer credential for one write — it enforces
   none of that. The replacement needs an explicit two-step flow per
   endpoint: (a) an authenticated **reservation** call that re-runs the
   same authorization/content-type/size/cap checks this repo's existing
   validators already do (`event-image-upload.ts`,
   `bug-report-screenshot-upload.ts`, `project-collab-core.ts` — logic is
   reusable, only the transport changes) and returns a scoped presigned
   PUT URL; (b) an authenticated **finalize** call after the browser PUT
   completes, which re-verifies the object actually landed (size/content-
   type match what was reserved), persists the DB row idempotently, and
   is the only path that can mark an upload complete. Never treat "the
   browser said the PUT succeeded" as sufficient — the finalize call is
   the source of truth, matching UploadThing's `onUploadComplete()` role
   today.
2. **Client-side upload calls.** Replace `UploadButton`/`UploadDropzone`/
   `useUploadThing` in the 8 consuming components with a small custom
   hook that calls reserve → PUT → finalize per (1). **CORS and header
   signing must match exactly**: configure the R2 bucket's CORS policy to
   allow `PUT` from production and preview origins with every header the
   browser actually sends, and if the presigned URL signs `Content-Type`
   or a checksum header, the browser's PUT must send those exact signed
   values — a mismatch fails the browser's preflight or the PUT itself,
   not a soft degradation.
3. **Server-side programmatic path — preserve the existing inbound SSRF
   guard, don't just add an output-side one.** Replace `UTApi.deleteFiles`
   (cleanup) with `DeleteObjectsCommand`. Replace
   `UTApi.uploadFilesFromUrl` (support-desk inbound email attachments,
   `src/lib/support/attachments.ts`) with fetch-then-`PutObjectCommand` —
   but `isAllowedResendDownloadUrl()` (same file, line ~38) already
   guards the *source* URL before that fetch runs today, preventing SSRF
   via a malicious inbound email pointing the fetch at an internal
   address. That guard must be preserved as-is in the replacement; it is
   independent of and in addition to whatever R2 host-allowlist covers
   the *output* side (step 4). **The guard alone is not sufficient once
   this repo's own code does the fetch directly** (today `UTApi` does the
   fetch internally; the replacement's `fetch()` call is this repo's own
   and follows redirects by default) — set `redirect: "error"` or
   validate every redirect hop against the same allowlist and reject
   private/link-local destinations, not just the initial URL. Also carry
   over bounded request timeouts and a response-size limit on the fetch,
   and keep per-attachment failures isolated (one bad attachment must not
   fail the whole inbound batch).
4. **SSRF/spoof guard on the output side.** Replace
   `isAllowedUploadThingUrl()`'s hostname allowlist with the **exact
   configured R2 custom domain** — not a `*.r2.dev` wildcard, which is a
   shared multi-tenant domain across every Cloudflare R2 customer, not
   just this bucket, and so is not a meaningful allowlist boundary for a
   security check. Note R2 presigned PUT URLs are only issued against the
   R2 S3 API endpoint, not the custom domain — custom domains don't
   support presigned URLs — so the reservation step (1) and the public
   read/serving path use different hosts by design; the allowlist is for
   the latter. Update the 5 referencing files, including CSP headers in
   `security-headers.ts`. **CSP needs both R2 origins, not one**: the
   custom domain in `img-src` (and `media-src` if applicable) for public
   reads, and `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` in
   `connect-src` for the browser's presigned PUT — CORS configures what
   the *server* allows, CSP configures what the *browser* is allowed to
   talk to, and they don't substitute for each other; missing either one
   breaks its half of the flow.
5. **Data migration — idempotent, resumable, verified, not just a count.**
   Complete provider-reference inventory (verified against the schema
   2026-08-10, not assumed): `ProjectTaskAttachment.url` +
   `.fileKey` is the only pair with a separate provider key — cleanup
   deletes by `fileKey`, so both fields must migrate together or a
   mapping table must substitute, exactly as before. Every other
   reference is **URL-only, no separate key column** —
   `Event.bannerUrl`, `Event.agentAvatarUrl`, `EventPageConfig.logoUrl`,
   `EventPageConfig.heroImageUrl`, `UserProfile.avatarUrl`,
   `Organization.logoUrl`, `Organization.faviconUrl`,
   `BugReport.screenshotUrl`, and `SupportCaseMessage.attachmentsJson[].url`
   (JSON array field, not a plain column — needs its own JSON-path
   migration logic, not a simple column UPDATE). Do not assume any
   URL-only record secretly has a provider key to migrate; there isn't
   one for these nine. Drive the backfill from a manifest listing, per
   record type, the exact field or JSON path, source URL, destination
   key, and cleanup behavior — resumable if partial, not restarted;
   verify each copy by checksum/size and content-type, record failures
   for retry rather than failing the whole run, and retain the old
   UploadThing objects until every record's migration is verified — a
   before/after row count is not sufficient verification on its own.
6. **Config.** New env vars for R2 (account id, access key, secret,
   bucket name, public URL/custom domain) in place of `UPLOADTHING_TOKEN`;
   remove the two `uploadthing`/`@uploadthing/react` deps once cut over.

## Estimate

- **~1.5–2 weeks** for a competent implementation pass covering all 6
  endpoints, the reservation+finalize flow (not a naive presigned-URL
  swap — that's the piece that grew this estimate from the original ~1
  week once the review above caught what UploadThing's managed flow was
  actually doing), both server-side integration patterns (cleanup +
  inbound-attachment ingestion with its existing SSRF guard preserved),
  CORS/header-signing, and CSP updates. The per-endpoint validation logic
  itself doesn't need to be rewritten — only the transport and the new
  finalize step — and the pattern repeats across all 6 endpoints once the
  first one is built and reviewed.
- **Data migration (step 5) is the real variable**, not the code. Depends
  on how many files currently live in UploadThing (unknown without
  querying — a fast first step when this starts), whether a brief
  dual-write/fallback period is wanted during cutover (safer, adds a few
  days) versus a single cutover window (faster, higher risk), and the
  manifest-driven verified-backfill approach above taking longer up front
  than a naive URL rewrite in exchange for being safe to resume/retry.
- **Not Tier C** under the current (2026-08-10, until-1.0) policy — this
  is infrastructure/storage plumbing, not money/consent/auth logic, so it
  was never gated by the suspended rule either way. Normal fleet flow
  (Grok implements, cross-vendor review, Claude merges) applies without
  any policy change needed.

## Sequencing

After F-4, per Mark's 2026-08-10 call — not blocking, just ordered behind
it. Also, per the same-day follow-up call, behind a bug-cleanup pass and
getting the existing feature set into beta-testable shape (beta feedback
mechanism, #292). No technical dependency between F-46 and F-4 (F-4 is the
mutation/service layer; this is upload transport), so if priorities shift
this could move earlier without conflict.

## Storage provider — confirmed

Confirmed 2026-08-10 (Mark): (b) Cloudflare R2, per the recommendation
above. Self-hosted MinIO is not being pursued — no reason surfaced to take
on new VPS ops burden this repo doesn't have today.

## Readiness

Not fully dispatch-ready yet — this doc's own review process (2026-08-10,
four rounds) surfaced real open contracts that need to be nailed down
before implementation starts, not just the storage-provider choice above:
the exact reservation/finalize request-response shape, the redirect-
handling rule for the inbound-attachment fetch, the two CSP origins, and
the per-record migration manifest (now enumerated above, but the actual
manifest-generation script still needs writing). Treat this doc as scoped
and estimated, not as a spec ready for a single Grok dispatch — the
implementer's first task should be turning §"What the migration actually
involves" into that concrete manifest and request/response contract
before writing the upload routes themselves. Keep the dependency
removal (step 6) gated on manifest validation, rollback/fallback-period
completion, and confirmed source-object cleanup — don't drop the
`uploadthing`/`@uploadthing/react` packages until migration is fully
verified.
