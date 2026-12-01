# Runbook: Break-glass credential export and instance recovery

**Audience:** Mark, a successor operator, or an agent acting for either.
**Purpose:** make ConferenceOS recoverable by someone who is not Mark.

This runbook exists because of a specific question: *can we export all keys for
the Vercel instance and database as a JSON file, so we can recover the instance
if someone is gone?* The answer is **yes for most keys, no for some, and the
JSON is not the hard part.** Read [§0](#0-what-a-key-export-cannot-fix) before
trusting the export.

Related: [production-setup.md](./production-setup.md) (standing the instance up),
[issue-229 Neon Marketplace runbook](./issue-229-neon-marketplace-restrict-and-rotate.md),
[DEPLOYMENT.md](../DEPLOYMENT.md), [RISKS.md](../RISKS.md).

---

## 0. What a key export cannot fix

A file full of secrets does not equal a recoverable business. Three gaps are
larger than the export itself, and only the first is cheap to close.

### 0.1 Account ownership is the actual bus factor

Every credential in the export is *derived from* accounts controlled by one
person. A successor holding `STRIPE_SECRET_KEY` still cannot deploy, change
DNS, rotate a leaked key, or pay the bill. Those need account access.

| Service | What breaks without a second owner | Status |
| --- | --- | --- |
| Vercel team that owns the install (slug is not stored in this file) | Deploys, env vars, domains, **and Neon** (see 0.2) | ☐ needs 2nd Owner |
| GitHub `The-AIE/conference-os` | Source, CI, branch protection | ☐ needs 2nd admin |
| Neon | Nothing independently — gated by Vercel (0.2) | ⚠ no standalone path |
| Stripe | Payouts, refunds, key rotation, dispute handling | ☐ needs 2nd member |
| Clerk | Auth for every user; locked-out tenants | ☐ needs 2nd member |
| Resend | Transactional email, domain verification | ☐ needs 2nd member |
| Anthropic | Chatbot features degrade | ☐ needs 2nd member |
| Domain registrar | DNS — the one that makes everything else moot | ☐ verify owner + renewal |

Adding a second Owner to the Vercel team and the GitHub repo is the single
highest-value recovery action available, and it takes minutes. Do that before
relying on any export.

### 0.2 Neon has no independent login

Verified 2026-07-26:

```
neonctl orgs list  →  one org, Vercel-Marketplace-managed (id not stored here)
neonctl me         →  Projects Limit: 0
```

Re-run both commands. An empty or unparseable org list does not mean there
is a standalone Neon login. The org id observed on 2026-07-26 is not stored
in this file.

The Neon organization is **Vercel-Marketplace-managed**. There is no separate
Neon account that owns the database, and Mark's personal Neon login has no
self-serve project quota. Consequences:

- Losing the Vercel team means losing the database, not just the deploys.
- A successor cannot log into Neon to retrieve connection strings. The export
  must therefore **carry the connection strings itself** — which it does.
- Billing for Postgres runs through Vercel, so a lapsed Vercel payment method
  takes production data offline.

### 0.3 Keys are not data, and the schema is not replayable

Recovery also needs:

- **Neon PITR window** — confirm the retention period on the current plan and
  record it here: `☐ ____ days`. Beyond that window there is no restore point.
- **Migration history.** Production migration history was reconciled with
  `prisma/migrations/` on 2026-07-22 (issue #89, closed). That date is not
  the current migration count; count the directory. The Vercel build does
  not apply migrations to an install production host (#1290, #1420). A
  missing or unparseable `DATABASE_URL` does not apply. A successor rebuilds
  schema by replaying `prisma/migrations/` through `production-migrate`
  against an empty database, not by assuming the Vercel build did it.
  `prisma/schema.prisma` plus that directory are the schema of record.

---

## 1. What the export does capture

`scripts/export-credentials.mjs` writes one age-encrypted JSON to
`~/.conference-os/break-glass/cos-break-glass-<timestamp>.json.age` containing:

- Every readable Vercel environment variable, per environment **and** per
  branch-scoped Preview override (the branch overrides are easy to miss and are
  where nonprod DB isolation lives).
- The full Vercel inventory as metadata: name, type, targets, git branch.
- A Neon snapshot: orgs, projects, branches, and pooled + direct connection
  strings for each branch.
- Vercel `projectId` / `orgId`, the git remote, and the commit at export time.
- A `coverage.unrecoverable` list — see below. **This list is the most
  important field in the file.**

Alongside it, `manifest.json` is written in **plaintext**: variable names,
types, targets, and the recipient list. No values and nothing derived from
values, so it is safe to read, diff, and paste. Use it to answer "is the export
stale?" without decrypting anything.

### 1.1 Vercel `sensitive` variables do NOT round-trip — measured

Confirmed empirically on 2026-07-26 against the live project:

```
inventory : 50 variable declarations
scopes    : 7 (environment x git-branch)
recovered : 48 declarations
UNRECOVERABLE: 19 declarations  (all 19 are 'sensitive'-typed)
```

This is not a caveat, it is the result: **Vercel `sensitive`-typed variables
cannot be read back by any export.** The `sensitive` set is, unhelpfully, the
entire production database credential set plus `SECRETS_ENCRYPTION_KEY` and
`ALLOW_CLERK_TEST_KEYS`.

Re-verify on any account with:

```bash
node scripts/export-credentials.mjs --check
```

It prints which declarations did not round-trip, exits `2` if any did, and
writes nothing.

**The count overstates the damage.** Of the 19, 18 are recoverable by other
means and exactly one is not:

| Group | Recoverable? | How |
| --- | --- | --- |
| `PGHOST`, `PGHOST_UNPOOLED`, `PGUSER`, `PGDATABASE`, `POSTGRES_HOST`, `POSTGRES_USER`, `POSTGRES_DATABASE`, `NEON_PROJECT_ID` | ✅ | Not secrets — identifiers. Present in the export's Neon snapshot. |
| `PGPASSWORD`, `POSTGRES_PASSWORD`, and the five `*_URL*` strings that embed it | ✅ | Neon snapshot captures live connection strings from `neonctl`; or reset the role password in Neon. Needs Vercel team access (0.2). |
| `ALLOW_CLERK_TEST_KEYS` | ✅ | A boolean flag. Reconstructable from intent — production should not allow test keys. |
| `SECRETS_ENCRYPTION_KEY` | ❌ | Recoverable from nowhere. See §2. |

So the export **is** sufficient for database recovery, despite Vercel refusing
to hand over the DB credentials, because it sources them from Neon instead.
Verify the snapshot actually populated before trusting that:

```bash
node scripts/read-credential.mjs --neon
```

An empty `projects` array means `neonctl` was unauthenticated at export time and
the export has no independent path to the database. Re-authenticate and re-run.

## 2. `SECRETS_ENCRYPTION_KEY` is the true single point of failure

Every other secret in this system can be rotated. A Stripe key can be revoked
and reissued; a database password can be reset. `SECRETS_ENCRYPTION_KEY` cannot,
because it is not an access credential — it is the key material that existing
ciphertext in the database was encrypted *with*. Lose it and every value
encrypted under it is permanently unreadable, with a valid database and valid
Vercel access. Rotating it does not recover the old data; it orphans it.

It is `sensitive`-typed, and §1.1 confirms that means **it cannot be exported
from Vercel, and cannot be read from the Vercel dashboard either.** If it was
not recorded in recoverable secret storage when created, the deployment value
is not a recovery source an operator can read back.

### 2.1 The key is active — do not replace it

The application now uses `SECRETS_ENCRYPTION_KEY` for AES-256-GCM field
encryption, including integration credentials and sensitive registration
answers. Production boot validates the key, and existing ciphertext can be
opened only with the exact key that sealed it. The bootstrap catalog classifies
it as `required-secrets`; that label does not make rotation safe.

**Do not generate and install a replacement as an ordinary rotation.** Replacing
the key without first decrypting and deliberately re-encrypting every dependent
row makes those rows permanently unreadable. This repository does not ship a
general key-rotation operation.

If the current production key has no recoverable out-of-band copy, treat that as
an active continuity risk. Do not remove or overwrite the Vercel value. Escalate
to an owner and establish a reviewed recovery or migration plan before changing
the deployment. New installations must record the generated key in approved
recoverable secret storage before encrypting data.

`☐ current key recorded in approved recoverable storage on ____________`

### 2.2 Related: encrypted and legacy plaintext rows can coexist

Wired writers seal integration secrets and sensitive fields when the key is
configured, while their readers continue to accept legacy plaintext for staged
deployment and backfill. A database leak can therefore expose any legacy
plaintext rows directly. Sealed rows require both the database contents and the
encryption key; losing the key makes them unreadable. See
[`field-encryption.md`](./field-encryption.md) for the current field inventory
and [`pii-field-encryption-backfill.md`](./pii-field-encryption-backfill.md) for
the supported backfill targets.

---

## 3. Setup (once)

```bash
brew install age
node scripts/export-credentials.mjs --init
```

`--init` generates an age identity, stores the private key in the **macOS
Keychain** (service `conference-os-break-glass-age`), and prints only the public
key. The private key is never written to disk and never printed, so it cannot
leak through an agent transcript. Any local operator or agent with an unlocked
login session can decrypt; nothing else can. No third-party vault, no network
dependency.

**That alone is not enough.** A Keychain identity dies with the Mac, which
defeats the purpose. Add a second recipient that survives both the Mac and Mark:

```bash
age-keygen -o successor.key     # run by the SUCCESSOR, not by an agent
age-keygen -y successor.key     # public key → paste into break-glass-recipients.txt
```

Store `successor.key` off this machine — a safe, a lawyer's file, a co-owner's
password manager. Then add the public key to
[break-glass-recipients.txt](./break-glass-recipients.txt) and re-run the export
so the new recipient is included. age encrypts to all recipients at once; any
one of them can decrypt independently.

The export warns you on every run while it has only one recipient.

## 4. Running the export

```bash
node scripts/export-credentials.mjs --check     # coverage only, writes nothing
node scripts/export-credentials.mjs             # write the encrypted export
```

Plaintext never persists. `vercel env pull` must write to a file, so pulls go to
a `0700` temp directory that is overwritten with random bytes and unlinked in a
`finally` block; the assembled JSON goes to `age` over a stdin pipe and only
ciphertext is written to `~/.conference-os/break-glass/` (`0700` dir, `0600`
file). Nothing lands in the repo, and `.gitignore` blocks `*.age` / `*.key` as
a backstop.

Run it **yourself** rather than delegating to an agent session. Not because an
agent would mishandle it, but because there is no reason for 50 production
secrets to exist in a transcript — and many coding agents' own safety checks will
block the pull anyway.

## 5. Reading a value back

```bash
node scripts/read-credential.mjs --list
node scripts/read-credential.mjs --get DATABASE_URL --env production
node scripts/read-credential.mjs --get DATABASE_URL --env preview --branch staging
node scripts/read-credential.mjs --neon
node scripts/read-credential.mjs --all --i-mean-it
```

`--get` is the normal path so routine use returns one value instead of dumping
everything. `--all` requires `--i-mean-it`. If a key is in the unrecoverable
list, the error says so and points back here instead of printing nothing.

Without the Keychain identity (a successor, on a different machine):

```bash
age -d -i successor.key cos-break-glass-<timestamp>.json.age > recovered.json
```

## 6. Recovery order

Do not start at the code. Start at the accounts.

1. **Take control of the accounts** (0.1). Vercel team and domain registrar
   first — without those, nothing else is reachable. Neon comes with Vercel.
2. **Rotate everything reachable.** If recovery was triggered by a departure,
   assume every exported credential is compromised: Stripe, Clerk, Resend,
   Anthropic, and the Neon role password. Do **not** rotate
   `SECRETS_ENCRYPTION_KEY` — read §2 first; rotating it orphans existing
   encrypted rows.
3. **Confirm the data exists** before touching schema: Neon branch list,
   row counts on core tables, and the PITR window (0.3).
4. **Restore or re-point.** Re-create Vercel env vars from the export, verify
   with `npm run bootstrap -- --prod`, then deploy from `main`.
5. **Do not run `prisma migrate deploy` by hand against production** — even
   though Production migration history is reconciled (issue #89, closed
   2026-07-22), a manual invocation bypasses the additive-only drift gate
   `scripts/build.mjs` enforces before every guarded apply. Let the normal
   Vercel build apply schema. Also do not run `npm run seed` anywhere near
   production — the seed deletes data.
6. **Re-run the export** once the dust settles; every rotation above made it
   stale.

## 7. Staleness

The export is a photograph, and every rotation makes it a lie. It has no
expiry mechanism and nothing will remind you.

Re-run it after: any credential rotation, adding or removing an env var, a Neon
branch change that touches production, and a Vercel project or team change.
Otherwise quarterly.

To check staleness without decrypting anything, diff the plaintext manifest
against live Vercel:

```bash
node scripts/export-credentials.mjs --check
```

Variable names appearing live but not in `manifest.json` mean the export
predates a change.

### 7.1 Known gaps in this repo

- ~~`.env.example` does not exist~~ — created 2026-07-26. It is now the
  canonical variable reference production-setup.md cites, tiered by what local
  development actually needs vs what only production requires, and it flags the
  31 app-runtime variables that are absent from the `scripts/bootstrap.ts`
  registry (so `npm run bootstrap` cannot warn when they are missing).
- `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` is `required-prod` in the bootstrap
  registry, but no application code reads it and `@stripe/stripe-js` is not a
  dependency — checkout is server-side. A fresh production bootstrap demands a
  key that does nothing. ☐ either wire it up or drop it to `feature`.
- `NEXT_PUBLIC_POSTHOG_KEY` is registered as a feature but `posthog-js` is not
  installed, so it is inert.
- production-setup.md lists Twilio, Inngest, UploadThing, Umami, Monday.com and
  HubSpot as prerequisites; none are set in Vercel. The export captures current
  state, not required state — so it cannot tell you what is missing.
- Neon PITR retention is unrecorded (0.3).
- Confirm that the active `SECRETS_ENCRYPTION_KEY` has a recoverable out-of-band
  copy (§2.1). Do not replace it merely to create one: at-rest encryption is live,
  and changing the key without a reviewed migration orphans existing ciphertext.
- Legacy plaintext integration credentials may coexist with sealed rows until
  the relevant supported backfills have been completed and verified (§2.2).
