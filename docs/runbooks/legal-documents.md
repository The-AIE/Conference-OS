# Runbook: legal documents and consent evidence

## The two models and why they're separate

- **`OrganizationLegalDocument`** (`LegalDocType`: `TERMS`, `PRIVACY`, `COOKIE`,
  `CODE_OF_CONDUCT`, `ACCESSIBILITY`, `REFUNDS`) — one **mutable** row per
  `(organizationId, docType)`. This is the *current, live* document: what an
  organizer edits via the admin legal editor
  (`src/app/(admin)/organizer/legal/`), and what `/terms`, `/refunds`, etc.
  render publicly right now. It has no version history — editing it changes
  what every future visitor sees, permanently overwriting what was there.

- **`TermsAcceptance`** (added 2026-08-10, issue #20) — one **immutable** row
  per registration's consent, storing a full **content snapshot** of the
  exact text the registrant saw and accepted, not a reference to
  `OrganizationLegalDocument`.

## Why snapshot instead of adding version history to `OrganizationLegalDocument`

The obvious-looking alternative — add a `version` column and a history table
to `OrganizationLegalDocument`, then have `TermsAcceptance` reference
`(documentId, version)` — was considered and rejected. Reasoning, so it
doesn't get "simplified" back into this shape later:

- **Snapshotting is simpler and still fully provable.** The whole legal
  requirement is "prove what the registrant agreed to." A permanent copy of
  the actual text in the acceptance row satisfies that completely — you never
  need to reconstruct historical document state from a version table, because
  the accepted text is sitting right there.
- **A version-history redesign of `OrganizationLegalDocument` is a bigger,
  riskier schema change** for a guarantee snapshotting already delivers with
  zero changes to the existing (already-shipped, already-in-production-for-
  `/terms`-and-`/refunds`) document model.
- **The real bug this design prevents:** the initial implementation of
  `TermsAcceptance` read the *currently published* document at accept time
  with no binding to what the registrant's page actually displayed. Caught by
  Tier C review (2026-08-10): if an organizer publishes revised terms while a
  buyer's registration tab is open, the naive version would silently record
  the buyer having accepted text they never saw. The fix: the registration
  form carries the displayed document's `updatedAt` (or the literal string
  `"template"` when no published override exists), and the accept-time
  resolver **rejects with a re-prompt error** if the current document has
  changed since the form loaded, rather than silently storing either version.
  See `src/lib/terms-acceptance.ts` (`resolveTermsSnapshot`) and PR #1291.

## Rules for touching either model

- Never read `OrganizationLegalDocument` for evidentiary purposes (chargeback
  defense, compliance audit) — always read the `TermsAcceptance` snapshot for
  a specific registration instead. The live document can have changed since.
- Any new consent-gated purchase path (a fourth registration flow, an API
  endpoint that creates paid registrations, etc.) must: (a) thread the
  displayed document's version token through to the server action, (b) reject
  on mismatch rather than silently accepting a stale or newer version, (c)
  write the acceptance row **atomically** with the registration (same
  transaction) — see `createRegistration` / `createGroupOrder` in
  `src/app/(public)/events/[eventSlug]/register/` for the reference
  implementation, including the batched `createMany` pattern group orders use
  to avoid one row-per-seat sequential inserts inside a SERIALIZABLE
  transaction.
- `OrganizationLegalDocument` remains organization-scoped and mutable by
  design — that's correct for "what does the site show today." Don't add
  versioning to it to solve a `TermsAcceptance` problem; solve it in the
  snapshot layer instead, per the above.

## Related

- Issue/PR #20, #1288, #1291 — the legal-entity-fields and
  TermsAcceptance/clickwrap lanes.
- `docs/process/fleet-doctrine-2026-08-10.md` — the review doctrine that
  caught the version-binding gap before merge.
