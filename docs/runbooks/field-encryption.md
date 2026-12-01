# Field-level encryption at rest (#95 / I-14)

> **Scope, as of 2026-08-18:** OAuth tokens, webhook URLs, dietary /
> accessibility registration answers, EventSponsor.contractUrl,
> SiteIntegrationSettings.webinarApiKey, **and Lead contact fields**
> (`firstName`, `lastName`, `email`, `companyName`, `jobTitle`) are wired.
> CE license maps remain catalogued-but-unwired (no write consumer yet).
> Booth staff scanning credentials (#1249 / F-39) use **one-way SHA-256**
> (`BoothStaffToken.tokenHash`), not sealField — reversible storage would let a
> leaked `SECRETS_ENCRYPTION_KEY` recover every live scanner secret. Issue #95 is
> partially complete — do not claim full PII encryption until the remaining
> catalog rows are wired.

Credentials wired into this slice are sealed with AES-256-GCM before write so a
database dump or backup alone is not enough to recover them. Neon disk
encryption remains in place for everything else; this is defense in depth
(**minimal-access** unlock via the deployment key) applied field by field as
each write path is converted.

## Key material

| Env var | Format | Notes |
|---|---|---|
| `SECRETS_ENCRYPTION_KEY` | base64 of 32 random bytes | Same key as Slack/Discord webhook encryption (#502). **Never hardcode or commit.** |

Generate (do not paste the output into git):

```bash
openssl rand -base64 32
```

Required in production via `scripts/bootstrap.ts`. Optional in local/dev for
OAuth tokens / webhooks / contract URLs: those writers store plaintext when
the key is unset or malformed. **Lead contact PII writes fail closed** (throw) when the
key is missing, unless the explicit local/dev flag
`ALLOW_PLAINTEXT_PII_DEV=1` is set and the production predicate below is false. Do not reuse
`ALLOW_MISSING_SECRETS_ENCRYPTION_KEY`; it no longer bypasses production validation. Never set `ALLOW_PLAINTEXT_PII_DEV` in any production config; the
flag is ignored when a production predicate holds.

Production builds and boot hard-assert the key via
`scripts/secrets-encryption-key-guard.mjs` (and its TypeScript twin wired into
`instrumentation.ts`) so encryption cannot silently fall back to plaintext
when `VERCEL_ENV` or `NEXT_PUBLIC_APP_ENV` is `production`, or when
`NODE_ENV=production` outside the exact Vercel `preview` and `development`
environments (#534). Those Vercel environments retain optional keys even with
`NODE_ENV=production`, unless `NEXT_PUBLIC_APP_ENV=production`.
There is no production missing-key bypass. For local development only,
`NODE_ENV=development npm run dev` may omit the key when neither deployment
environment is marked production.

## Wire format

```
enc:v1:<base64url(iv || ciphertext || authTag)>
```

- Algorithm: AES-256-GCM
- IV: 12 bytes (random per encrypt)
- Auth tag: 16 bytes
- Optional AAD binds ciphertext to a field path (e.g.
  `LinkedInMarketingConnection.accessToken`) so blobs cannot be swapped across
  columns

Shared with `src/lib/secrets-encryption.ts`. Field catalog and JSON helpers
live in `src/lib/field-encryption.ts`.

## Reads and plaintext writes

The generic field helpers treat non-empty write arguments as plaintext:

| Value | Read with `openField` | Write with `sealField` (key set) |
|---|---|---|
| `enc:v1:…` | Decrypt with AAD | Encrypt the literal string; do not pass stored ciphertext |
| Legacy plaintext | Pass through | Encrypt plaintext |
| `''` / `null` | As-is | As-is (never sealed) |

To re-seal trusted stored ciphertext, use `resealSecret` with its existing AAD.
Registration answers use their specialized helpers: native answer writes reject
`enc:v1:` input, and trusted maintenance uses `resealRegistrationAnswerValue`
with the persisted question classification and row IDs (see below).

`sealField` leaves empty strings unsealed so disconnect paths that clear
`accessToken` keep working with simple truthiness checks.

## Field inventory

### Wired in this slice (app-layer, no schema change)

| Field | AAD constant | Module |
|---|---|---|
| `LinkedInMarketingConnection.accessToken` | `FIELD_AAD.LINKEDIN_ACCESS_TOKEN` | `promotions/channels/linkedin/connection.ts` |
| `LinkedInMarketingConnection.refreshToken` | `FIELD_AAD.LINKEDIN_REFRESH_TOKEN` | same |
| `MetaMarketingConnection.accessToken` | `FIELD_AAD.META_ACCESS_TOKEN` | `promotions/channels/meta/connection.ts` |
| `GoogleAdsConnection.accessToken` | `FIELD_AAD.GOOGLE_ADS_ACCESS_TOKEN` | `promotions/channels/google/connection.ts` |
| `GoogleAdsConnection.refreshToken` | `FIELD_AAD.GOOGLE_ADS_REFRESH_TOKEN` | same |
| `SlackIntegration.webhookUrl` | `SECRET_AAD.SLACK_WEBHOOK_URL` | #502 (`secrets-encryption`) |
| `DiscordIntegration.webhookUrl` | `SECRET_AAD.DISCORD_WEBHOOK_URL` | #502 / Discord integration |
| `RegistrationAnswer.value` (dietary / accessibility labels) | `FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE` | `registration-answer-encryption.ts` seals/opens (`sealRegistrationAnswerValue` / `openRegistrationAnswerValue`); `registration-questions.ts` classifies labels; dual-read in reports, special-needs roster, ESP sync, and DSR export |
| `EventSponsor.contractUrl` | `FIELD_AAD.EVENT_SPONSOR_CONTRACT_URL` | `event-sponsor-contract-encryption.ts` + sponsorship service choke-points (`setEventSponsorContractUrl` / `getEventSponsorWithContractUrl`); public booth strips the field |
| `SiteIntegrationSettings.webinarApiKey` | `FIELD_AAD.SITE_WEBINAR_API_KEY` | `site-integration-settings-encryption.ts` + `site-integration-settings.ts` choke-points; site-admin ESP form shows last-4 only |
| `Lead.firstName` | `FIELD_AAD.LEAD_FIRST_NAME` bound as `` `${LEAD_FIRST_NAME}:${eventSponsorId}` `` | `lead-contact-encryption.ts` + `booth-lead-capture.ts` write choke-point (`encryptField` after normalize; never `sealSecret` re-encrypt). Capture API rejects submitted `enc:v1:` contact fields. Dual-read in `leadPublicFields`, `getLeadForEventSponsor`. |
| `Lead.lastName` | `FIELD_AAD.LEAD_LAST_NAME` + eventSponsorId | same |
| `Lead.email` | `FIELD_AAD.LEAD_EMAIL` + eventSponsorId | same — not a lookup key; `CrmContact.email` stays plaintext |
| `Lead.companyName` | `FIELD_AAD.LEAD_COMPANY_NAME` + eventSponsorId | same |
| `Lead.jobTitle` | `FIELD_AAD.LEAD_JOB_TITLE` + eventSponsorId | same |

Schema comments on LinkedIn/Meta marketing connections already pointed at #95
for these OAuth tokens. Existing plaintext rows dual-read; the next OAuth
connect/refresh seals them. Dietary/accessibility answers seal when the
question **label** matches the special-needs classifiers (t-shirt sizes stay
plaintext — lower sensitivity). Contract URLs seal via the sponsorship service
write path; legacy plaintext dual-reads until operator backfill. Lead contact
fields seal at the booth capture write path after normalization (email
lowercased first) with `encryptField` under AAD
`${FIELD_AAD.LEAD_*}:${eventSponsorId}` so ciphertext cannot cross sponsors. Submitted
contact values matching `/^enc:v1:/` are rejected at the capture route and
lib. `CrmContact.email` is a separate lookup key and stays plaintext. Legacy
Lead plaintext dual-reads until operator backfill. **No production rows were
sealed under field-only AAD** — this feature's backfill has not run, so open
does not fall back to the unbound catalog string.

### Catalogued, not yet wired (helpers ready)

| Field | AAD constant | Why deferred |
|---|---|---|
| `CeParticipantProfile.licenseIdsJson` | `FIELD_AAD.CE_LICENSE_IDS_JSON` | No CE profile write consumer yet; use sealJsonField when it lands |
| `BoothStaffToken` / lead-capture tokens | `FIELD_AAD.BOOTH_STAFF_TOKEN` / `LEAD_CAPTURE_TOKEN` | #1249 stores `tokenHash` (SHA-256) instead of sealField; AAD reserved for a future reversible secret in this area |

## Application API

```ts
import {
  FIELD_AAD,
  sealField,
  openField,
} from '@/lib/field-encryption';

// String columns
const atRest = sealField(plaintextToken, FIELD_AAD.META_ACCESS_TOKEN);
const live = openField(row.accessToken, FIELD_AAD.META_ACCESS_TOKEN);

// Sponsor contract document URL (prefer sponsorship service choke-points)
import {
  sealEventSponsorContractUrl,
  openEventSponsorContractUrl,
} from '@/lib/event-sponsor-contract-encryption';
const sealedUrl = sealEventSponsorContractUrl(plaintextUrl);
const liveUrl = openEventSponsorContractUrl(row.contractUrl);

// Lead contact PII (normalize first; prefer booth-lead-capture choke-points)
import {
  sealLeadContactFields,
  withOpenedLeadContactFields,
} from '@/lib/lead-contact-encryption';
const sealedContact = sealLeadContactFields(normalizedContact, eventSponsorId);
const liveLead = withOpenedLeadContactFields(row, eventSponsorId);

// Registration answers in a Json column
import { sealRegistrationAnswerValue, openRegistrationAnswerValue } from '@/lib/registration-answer-encryption';

// Registration answers require row binding; use their dedicated helper.
const sealedJson = sealRegistrationAnswerValue(answerValue, question.label, {
  registrationId, questionId: question.id,
});
const opened = openRegistrationAnswerValue(row.value, row);
```

Rules:

1. **Never** put key material in source, fixtures, or docs.
2. Always pass the field-specific AAD from `FIELD_AAD` (do not invent free-form
   strings for the same column).
3. Prefer `sealField` / `openField` over raw encrypt/decrypt so dual-read and
   empty-string behavior stay consistent.
4. Do not log opened secrets or sealed blobs in application logs.

## Backfill

Wired OAuth token columns: use the dry-run-default operator script

`scripts/backfill-field-encryption.ts`

and the ordered procedure in
`docs/runbooks/pii-field-encryption-backfill.md` (#638). Never run against a
live database without backup + dry-run review. Agents do not execute it.

Slack/Discord webhooks: `scripts/backfill-slack-webhook-encryption.ts` (#502).

Site integration settings: `scripts/backfill-site-integration-settings.ts`
(#658). Dry-run is the default; `--apply` writes. The script refuses to run
against a protected production host unless `BACKFILL_FORCE=1` is set after an
explicit ops decision. It refuses to auto-pick when event configs diverge.
Agents do not execute it.

Dietary/accessibility answers seal on the next write; legacy plaintext rows
are not bulk-backfilled here (operator procedure for answers, agents do not
run it). `EventSponsor.contractUrl` and the five `Lead` contact columns are
included in `scripts/backfill-field-encryption.ts` once the dual-read
choke-points are deployed. Deploy readers first, then backfill — `openField`
passes legacy plaintext through, so mixed rows stay readable. CE license map
backfill waits until that write path is wired.

## Tests

```bash
npx vitest run tests/unit/field-encryption.test.ts
npx vitest run tests/unit/secrets-encryption.test.ts
npx vitest run tests/unit/registration-answer-encryption.test.ts
npx vitest run tests/unit/event-sponsor-contract-encryption.test.ts
npx vitest run tests/unit/site-integration-settings-encryption.test.ts
npx vitest run tests/unit/lead-contact-encryption.test.ts
```

Coverage includes round-trip encrypt/decrypt, random IV, AAD mismatch, tamper
detection, empty/null handling, dual-read plaintext, missing/invalid key, and
JSON field seal/open.

## Out of scope (this PR)

- Schema changes / new columns for ciphertext
- Separate per-tenant or per-field key hierarchy (KMS, envelope encryption)
- Querying sealed columns (equality search on ciphertext is intentionally broken)
- BoothStaffToken.tokenHash is one-way (F-39 / #1249); not a sealField field
- `CeParticipantProfile.licenseIdsJson` (no CE write consumer yet)
- Production data backfill job for legacy plaintext dietary/accessibility rows


## Registration answer row binding (#534)

New sensitive answers use `enc:v1:row:<payload>`; the AES-GCM AAD includes
`RegistrationAnswer.value.sensitive` and a JSON tuple of registration and question
IDs. Reads of this format never retry with the old field-only AAD. Existing
`enc:v1:<payload>` answers remain readable under the old AAD. Only questions
classified sensitive are decrypted. Changing a sensitive question's label to a
non-sensitive label stops decryption and makes sealed values unreadable; missing
labels also fail closed. Preserve the sensitive classification during maintenance.
Ciphertext is never passed through as an answer merely because its label changed.
Malformed sensitive cells appear blank in answer reports and are omitted from the
special-needs roster; other rows still work. Data-subject exports fail closed on
unreadable ciphertext, including sealed answers whose labels are no longer sensitive.
Each omitted report cell emits only the fixed warning
`Registration answer unreadable; report cell omitted.` with no answer, identifier,
or exception detail. ESP mapping drops inactive questions' answers before building
source data; custom-question mappings remain disabled by consent policy.
New normalized answers beginning with `enc:v1:` are rejected by shared field
validation with `Registration answers must not begin with enc:v1:.`; persistence
also checks the prefix as defense in depth.

`sealSecret` now treats every input as literal plaintext. Maintenance code that
intentionally opens trusted ciphertext must use `resealSecret(stored, oldAad, newAad)`
explicitly. It uses the currently configured key; it does not rotate keys by itself.

### Re-seal existing registration answers without a schema change

An operator must retain a recoverable backup and the existing encryption key,
then run a maintenance job with that key. Do not change the key for this operation.
Read answers with `registrationId`, `questionId`, and `question.label`; select only
sensitive questions using `isSensitiveRegistrationQuestionLabel`. For each answer:

1. Call `resealRegistrationAnswerValue(row.value, row)` from
   `src/lib/registration-answer-encryption.ts` (server-only; a standalone TS job
   needs the `react-server` Node condition).
2. Check that `openRegistrationAnswerValue(newValue, row)` equals the opened old
   value before writing. Process bounded batches and verify a dry run first.
3. Inside a transaction, use that transaction's `registrationAnswer.updateMany`
   with `where: { id: row.id, value: { equals: row.value } }` and
   `data: { value: newValue }`. A zero count means the row changed; re-read it.
4. Stop and investigate any decrypt or shape failure without logging answers,
   ciphertext, keys, or subject identifiers. Check completion by aggregate counts.

The helper accepts legacy plaintext, field-bound ciphertext, and already row-bound
ciphertext. It rejects reserved-prefix plaintext and unexpected value shapes.
Until the old ciphertext is re-sealed, it still has its original field-only binding;
the new write path rejects its submission as an answer. No data backfill is run by
the application at boot, and this change does not require a Prisma migration.
