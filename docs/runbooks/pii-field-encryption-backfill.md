# Runbook: backfill field-level PII encryption (#638 / #630 / #95)

**Risk: CRITICAL.** Sealing under the wrong key or wrong AAD makes values
**permanently unrecoverable**. There is no decrypt path for a wrongly-sealed
blob. Read this entire runbook before touching a real database.

The implementing agent **never** runs this script against production, preview,
or nonprod. Only Mark (or an operator Mark designates) runs it deliberately.

## What this does

After PR #630, writers seal OAuth marketing-connection tokens with AES-256-GCM
(`enc:v1:…`) under per-field AAD from `FIELD_AAD` in
`src/lib/field-encryption.ts`. Dual-read keeps legacy plaintext readable, but
plaintext rows are only sealed on the next write.

`scripts/backfill-field-encryption.ts` seals remaining **legacy plaintext**
cells **in place**, with:

| Rail | Behavior |
|---|---|
| Dry-run default | No `--apply` → report only; mutate nothing |
| Idempotent | `enc:v1:` values are skipped; never re-sealed |
| Round-trip | Encrypt then open under the same AAD before any write |
| Key required | Unset/invalid `SECRETS_ENCRYPTION_KEY` → exit 1 |
| Batched | Cursor pages (default 50); progress per batch |
| Verify mode | `--verify` opens sealed values under expected AAD |
| Target guard | Accepts loopback or a matching disposable stamp; protected or unstamped remote targets require `BACKFILL_FORCE=1` |

### Columns covered (wired only)

| Table | Column | AAD (`FIELD_AAD`) |
|---|---|---|
| `LinkedInMarketingConnection` | `accessToken` | `LINKEDIN_ACCESS_TOKEN` |
| `LinkedInMarketingConnection` | `refreshToken` | `LINKEDIN_REFRESH_TOKEN` |
| `MetaMarketingConnection` | `accessToken` | `META_ACCESS_TOKEN` |
| `GoogleAdsConnection` | `accessToken` | `GOOGLE_ADS_ACCESS_TOKEN` |
| `GoogleAdsConnection` | `refreshToken` | `GOOGLE_ADS_REFRESH_TOKEN` |
| `EventSponsor` | `contractUrl` | `EVENT_SPONSOR_CONTRACT_URL` |
| `Lead` | `firstName` | sponsor-bound `${FIELD_AAD.LEAD_FIRST_NAME}:${eventSponsorId}` |
| `Lead` | `lastName` | sponsor-bound `${FIELD_AAD.LEAD_LAST_NAME}:${eventSponsorId}` |
| `Lead` | `email` | sponsor-bound `${FIELD_AAD.LEAD_EMAIL}:${eventSponsorId}` |
| `Lead` | `companyName` | sponsor-bound `${FIELD_AAD.LEAD_COMPANY_NAME}:${eventSponsorId}` |
| `Lead` | `jobTitle` | sponsor-bound `${FIELD_AAD.LEAD_JOB_TITLE}:${eventSponsorId}` |

**Not covered here** (use existing script): Slack/Discord webhooks →
`scripts/backfill-slack-webhook-encryption.ts` (#502).

**Not covered by design** (catalogued, write path not fully dual-read yet):
`CeParticipantProfile.licenseIdsJson`, sensitive `RegistrationAnswer.value`
(seals on write; no bulk backfill here). Booth staff tokens are SHA-256
hashes (`tokenHash`), not sealField. Do not seal those until consumers
always open via `openField` / `openJsonField`.

## Prerequisites

1. App code from #630 (or later) is **deployed** to the target environment so
   readers use dual-read / openField for these columns.
2. `SECRETS_ENCRYPTION_KEY` is set in that environment and you will use the
   **exact same** key for the backfill (base64 of 32 bytes).
3. You have a **backup** of the target database (Neon snapshot / branch / PITR
   window confirmed) **before** any `--apply`.
4. Prefer rehearsing on a **Neon branch** forked from the target, not on live
   production first.

## Ordered procedure

### 0. Confirm key identity

```bash
# In the shell that will run the script — do NOT paste the key into chat/logs.
export SECRETS_ENCRYPTION_KEY='…same value as Vercel for this env…'
# Sanity: app helper must report configured (local check only)
node -e "require('dotenv').config(); /* or export manually */"
```

If the key used for backfill differs from the app's key, every sealed row will
be unreadable in production. Stop if you are unsure.

### 1. Backup first

- Neon: create a branch or confirm point-in-time restore is available for the
  retention window that covers the whole maintenance.
- Record the branch name / snapshot time in the ops log for this change.

### 2. Dry-run (required first)

Point `DATABASE_URL` at the target (or rehearsal branch). **Do not pass
`--apply`.**

```bash
export DATABASE_URL='postgresql://…'   # target or Neon branch
export SECRETS_ENCRYPTION_KEY='…'      # must match app

npx tsx scripts/backfill-field-encryption.ts

# Protected or unstamped remote target, after explicit ops approval
BACKFILL_FORCE=1 npx tsx scripts/backfill-field-encryption.ts
```

Optional smaller pages:

```bash
npx tsx scripts/backfill-field-encryption.ts --batch-size=25
```

### 3. Review counts

For each column, the dry-run prints:

- `seal=N` — plaintext cells that would be encrypted
- `already-sealed=N` — skipped (safe re-run)
- `empty` / `null` — skipped (never sealed)

Also review sample seal target ids (ids only; no secrets logged).

If counts look wrong (e.g. huge unexpected seal volume on a DB that should
already be mostly sealed), **stop** and investigate before apply.

### 4. Apply (explicit opt-in)

Only after dry-run review and backup:

```bash
npx tsx scripts/backfill-field-encryption.ts --apply
```

Loopback targets are accepted. A non-protected remote target must carry a
matching disposable stamp; any protected or unstamped remote target is refused
unless this single-run override is passed:

```bash
BACKFILL_FORCE=1 npx tsx scripts/backfill-field-encryption.ts --apply
```

Use `BACKFILL_FORCE=1` only after an explicit ops decision that the key matches
production and the backup is confirmed.

### 5. Verify

```bash
npx tsx scripts/backfill-field-encryption.ts --verify

# Protected or unstamped remote target, after explicit ops approval
BACKFILL_FORCE=1 npx tsx scripts/backfill-field-encryption.ts --verify
```

Expect `verifyFail=0` and `ok` counts matching previously sealed + newly sealed
cells. Remaining `plaintext` counts should be zero for columns that had
`seal>0` on apply (re-run dry-run to confirm `seal=0`).

**Lead contact columns:** a non-empty plaintext cell is a **verification
failure** (not `skip-plaintext`). `--verify` exits non-zero if any Lead value
is still plaintext. OAuth/contract columns still skip leftover plaintext.

Lead AAD is sponsor-bound (`${FIELD_AAD.LEAD_*}:${eventSponsorId}`). There
are no production rows sealed under field-only or event-id AAD — this
feature's backfill has not run, so the script does not attempt a decrypt
fallback.

### 6. Spot-check the app

In the target environment:

- Open an organizer promotions / marketing-connection path that uses LinkedIn,
  Meta, or Google Ads connections (if any exist).
- Confirm connected accounts still show status and can refresh tokens.

### 7. Idempotent re-run (optional)

Dry-run again; expect `seal=0` and high `already-sealed`. Safe to re-run
`--apply` (no-ops on sealed cells).

## If something goes wrong

| Symptom | Action |
|---|---|
| Dry-run / apply exits: key not set | Export `SECRETS_ENCRYPTION_KEY`; do **not** invent a new key |
| Apply aborts mid-run on round-trip error | Script stops before that write. Fix key/environment. Re-run dry-run; already-written sealed rows stay sealed; remaining plaintext can be applied later |
| `--verify` reports decrypt failures | **Stop.** Do not re-apply. Likely wrong key or wrong AAD in a custom change. Restore from backup for affected rows if the app cannot open them |
| App cannot use OAuth tokens after apply | Confirm Vercel env has the same `SECRETS_ENCRYPTION_KEY`. Confirm deployed code includes #630 dual-read openers |
| Accidentally sealed with a throwaway local key | Restore from Neon backup/branch taken in step 1. There is no crypto recovery without the sealing key |

**Do not** "fix" by re-sealing under a different AAD or by stripping
`enc:v1:` prefixes. Ciphertext is not recoverable that way.

## What the agent must not do

- Run this script with a real `DATABASE_URL` (any environment).
- Change `FIELD_AAD` strings or dual-read behavior in `field-encryption.ts`.
- Modify `prisma/schema.prisma` as part of this backfill.
- Commit key material, ciphertext dumps, or plaintext token fixtures that look
  like live credentials (tests use obvious fake fixture strings).

## Related

- `docs/runbooks/field-encryption.md` — field catalog and dual-read rules
- `scripts/backfill-slack-webhook-encryption.ts` — webhook pattern this mirrors
- Issues #95, #630, #638
