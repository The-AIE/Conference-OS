# Migration safety checklist

**Issue:** [#460](https://github.com/The-AIE/conference-os/issues/460)  
**Epic:** [#293](https://github.com/The-AIE/conference-os/issues/293)  
**Sibling:** [Staged promotion pipeline](./staged-promotion-pipeline.md) (#462)  
**Extends:** [RELEASING.md](../RELEASING.md) (freeze / hotfix / rollback), ADR-001, #89 guards in `scripts/build.mjs`

Operator-usable pre-merge / pre-promote checklist for **any schema-touching
release** that can reach a **live event site**. Fill this (or paste the PR
snippet) before merging schema work when production traffic or a freeze window
is possible.

**Scope note (ADR-001, accepted 2026-08-03):** "Mark" below is the authority
for the canonical ConferenceOS install ConferenceOS itself operates
(Phase A — today's only production deployment). Per ADR-001, a future
Phase B customer-owned install is operated by that customer, and the
authority column below is theirs (or their delegated operator's) on their
own install — not Mark's. ConferenceOS/Mark retains authority only over
core publication (which tags exist) and repository/schema architecture, not
over a customer's own promote/freeze/rollback decisions.

---

## Reality check (do not skip)

Ground every decision in how production actually works **today** (Phase A, N = 1):

| Fact | Implication |
|---|---|
| Vercel Production Branch is **`release`** (verified 2026-08-02) | A merge to `main` deploys the Integration Preview and can apply schema only to its scoped nonproduction database. Production schema applies only when an authorized release captain fast-forwards `release`. |
| `vercel.json` → `scripts/build.mjs` on every Vercel build | Schema is applied in the build against that deployment’s scoped `DATABASE_URL`, not by a separate ops job. |
| Apply path is **additive-diff gate + `prisma migrate deploy`** (post-#89) | Committed migrations in `prisma/migrations/` are applied with history. The gate **refuses** non-additive / unknown SQL before apply. Post-deploy zero-drift verify must pass. |
| Historical docs / agents may still say `db push` | **Do not reintroduce `db push`** in the Vercel build. #89 reconciled Production `_prisma_migrations` (2026-07-22) so `migrate deploy` is the path. |
| One shared Production Neon for **all** events | Schema change is global. There is no per-event schema version. A bad migration affects every live site at once. |
| Prisma does **not** ship automatic down-migrations | “Rollback” means **code/deploy rollback**. Schema stays; old code must tolerate the newer **additive** schema. Destructive schema cannot be rolled back by re-pointing a tag. |
| Schema edits are **additive-only** by policy | New models / optional-or-defaulted columns / new enum values / new indexes. Renames, drops, and NOT NULL without default require Mark’s explicit plan — never casual. |
| Serialize schema merges | One open-PR-body schema claimant at a time (see `AGENTS.md`). Never merge two schema PRs concurrently. |

Local `npm run build` **never** applies schema. Only Vercel invoking `scripts/build.mjs` with a recognized `VERCEL_ENV` does.

---

## Who authorizes

| Decision | Authority |
|---|---|
| Additive schema PR merge during normal (non-freeze) window | Owner or delegated reviewer after green gate + schema serialization; Tier C still needs cos-review |
| Any **non-additive** schema (rename / drop / narrow / required column on existing table) | **Mark only**, with written expand/contract plan and staging rehearsal |
| Schema-touching promote **during freeze** (live event) | **Mark only**; must be HOTFIX-now and still additive |
| Prod data mutation / manual SQL on Production | Forbidden outside a claimed, logged, Mark-approved task — never as “rollback” |
| Declaring freeze window start/end | Mark / on-call operator (see freeze signal in [staged-promotion-pipeline.md](./staged-promotion-pipeline.md)) |
| Abort / rollback production after a bad promote | Mark or designated on-call; use the decision tree below |

Agents and CI **do not** authorize production schema risk. They prepare evidence.

---

## Classification: additive vs non-additive

### Allowed without special expand/contract plan (still need this checklist)

- New model / table  
- New **optional** column, or column with a **server default** safe for existing rows  
- New enum value (existing values unchanged)  
- New index or unique constraint that does not rewrite historical data unsafely  
- New foreign key only when existing data already satisfies it (or table is empty)

### Forbidden casually (Mark-approved plan + expand/contract)

Examples of **forbidden** diffs mid-stream / during freeze:

| Forbidden change | Why it breaks live traffic |
|---|---|
| `DROP TABLE` / `DROP COLUMN` | Data loss; old and new code diverge hard |
| Rename column or table | Running old code still writes/reads old names |
| `ALTER … SET NOT NULL` without default on a populated table | Fails apply or breaks writers that omit the field |
| Narrow type (`text` → `varchar(10)`, enum value removal) | Existing rows or old code paths reject |
| Change primary key / rewrite identity | High lock risk; no safe instant rollback |
| “Fix” prod by hand-editing rows to match a broken migration | Undoes auditability; not a release path |

### Expand / contract sequencing (when non-additive is eventually required)

Never combine expand + contract in one release that must be rollback-safe.

1. **Expand** — add new column/table/enum value; dual-write or dual-read in app if needed; deploy; verify.  
2. **Migrate data** — backfill job or migration SQL that only fills new structures; idempotent; re-runnable.  
3. **Contract** — only after old code is gone from prod **and** freeze is clear: drop old column, enforce NOT NULL, remove dual paths. Separate PR, separate promote, Mark-authorized.

During a **live event freeze**, stop after expand (or ship no schema at all). Contract waits for next-release.

---

## Pre-flight (before merge or promote)

Copy into the PR or an ops note and check each box.

### Event / freeze

- [ ] Is any conference/event **live or freeze-window active**? (calendar + freeze signal — see #462)  
- [ ] If freeze: is this change classified **HOTFIX-now** (breaks live event) vs **next-release** (wait)?  
- [ ] If freeze: confirm change is **additive-only** (or abort)  
- [ ] Neon **PITR / backup** recent enough for the event (#90) — confirm before event week, not after a bad deploy  

### Claim and serialization

- [ ] Open PR body claim names the **models** touched; no concurrent schema claimant
- [ ] No other open schema PR about to merge  
- [ ] schema / Tier C review completed for Tier C  

### Diff and migrations

- [ ] Schema change is represented by a **committed migration** under `prisma/migrations/` (not schema-only without migration)  
- [ ] Drift check run against the **target** DB (preview/nonprod first; prod only as read-only pre-promote):

  ```bash
  # Prefer the deployment’s scoped URL; never paste remembered hostnames.
  DATABASE_URL="$DATABASE_URL" npx prisma migrate diff \
    --from-config-datasource \
    --to-schema prisma/schema.prisma \
    --script
  ```

- [ ] Diff shows **only** intended additive operations  
- [ ] `npx prisma generate` + `npm run typecheck:ci` clean for **new** errors vs branch point
- [ ] Preview / staging deploy on **`the nonproduction resource named in the committed install map`** has run migrate deploy successfully (build logs: additive gate + zero-drift)  

### Staging rehearsal (required for schema-touching prod promote)

- [ ] Rehearsal environment = Vercel Preview (or named staging) + **nonprod** Neon — identity check proves host ≠ Production  
- [ ] Smoke: registration / checkout (or critical path for the change), organizer read path, and any feature that touches new columns  
- [ ] Backfill (if any) rehearsed on nonprod with row counts / sample verification  
- [ ] Rollback of **code** rehearsed mentally against additive schema: old build would still boot  

### Production readiness

- [ ] Compatible with mercury-fixes triage: HOTFIX-now ships from pinned tag path; next-release waits for normal promote  
- [ ] Owner authorization recorded if freeze or non-additive  
- [ ] Previous production deployment / previous tag identified for instant rollback  

---

## Prod promote steps (Phase A — single deployment)

Compatible with today’s “merge/promote advances the one live pin” model **and** with future per-site promote (#462 Phase B).

1. Complete pre-flight + staging rehearsal above.  
2. **Freeze check:** if live event + non-hotfix → **STOP**.  
3. Promote: follow the authorized RELEASING path — fast-forward `release` to
   the reviewed SHA, let the exact `release` SHA reach READY, then tag
   `vX.Y.Z`; do not force-push `release`.
4. Watch Vercel production build logs for:
   - additive gate pass  
   - `migrate deploy` success  
   - zero-drift verify  
   - Next.js build success  
5. Post-deploy verify (below).  
6. Keep previous deployment + previous tag ready for rollback.

Never “edit prod data” to finish a migration.

---

## Backfill strategy

| Situation | Approach |
|---|---|
| New optional column, app writes on read/write paths | No batch backfill required; document null semantics |
| New column needed for queries/reports soon | Expand first; run **idempotent** backfill job against nonprod, then prod **after** expand is live; do not lock the whole table in the migration if avoidable |
| Data rewrite (normalize, split table) | Expand → dual-write → backfill → switch reads → later contract |
| During freeze | Prefer **no backfill**; if required for hotfix correctness, keep it additive, short, and Mark-authorized |

Backfills are **not** a substitute for additive schema. They must tolerate retry and partial completion.

CRM kernel P1 companion-column + `sponsor_deal` seed follows this row: expand (`20260817210000_crm_kernel_p1_subject_registry`, DDL only) then run the idempotent script after the expand is live. Operator steps, dry-run, receipt query, and the `CREATE INDEX CONCURRENTLY` finding: [crm-kernel-p1-backfill.md](../runbooks/crm-kernel-p1-backfill.md).

---

## Post-deploy verify

- [ ] Production deploy **READY** for the exact merge/promote SHA  
- [ ] Build log shows migrate deploy + “database matches prisma/schema.prisma”  
- [ ] Critical paths: public registration (if live), checkout/ticket path, organizer dashboard load, auth session  
- [ ] Feature-specific smoke for the schema delta  
- [ ] Error/monitor scan for Prisma/client errors (`column does not exist`, enum out of range)  
- [ ] If freeze: confirm no non-hotfix work was pulled in  

---

## Rollback decision tree

`migrate deploy` **does not reverse**. Choose the first valid option:

```text
Something wrong after schema-touching promote?
│
├─ Build failed before migrate deploy / additive gate rejected
│     → No schema change applied. Fix forward on a branch; prod still on previous READY deploy.
│
├─ migrate deploy applied; app broken; schema was ADDITIVE only
│     → VALID: Vercel → promote previous production deployment (instant).
│     → VALID: re-point production pin to previous tag / previous release SHA
│        (when using release-branch model: FF-safe re-point only if history allows;
│         never force-push shared history casually).
│     → Old code must ignore new tables/columns/enum values.
│     → Data written into new structures may remain; do not hand-delete unless Mark-approved.
│
├─ Non-additive or data-destructive change already applied
│     → Instant code rollback may STILL break (old code expects dropped columns, etc.).
│     → VALID only with Mark: restore from Neon PITR to pre-migrate point (data loss window),
│        or emergency forward-fix. This is an incident, not a routine rollback.
│
└─ “Just run reverse SQL / edit rows until green”
      → NOT VALID as a release rollback. Claimed incident response only.
```

### Valid only if …

| Action | Valid only if … |
|---|---|
| Promote previous Vercel deployment | Schema delta since that deploy is **additive**; old code still runs against current DB |
| Re-point `release` / pin to previous tag | Same additive condition; no destructive migration between tags |
| Neon PITR | Mark-approved; accepted data-loss window understood; credentials and target verified Production |
| Forward-fix on `main` / hotfix branch | Always preferred when rollback is unsafe; still additive during freeze |

---

## Gate alignment (merge / freeze)

| Gate | Behavior |
|---|---|
| Schema review | Additive-only edits; single claimant; drift check before prod-minded merge |
| cos-review | Tier C (schema/money/auth/security) before merge |
| `scripts/build.mjs` | Hard-fail non-additive SQL; migrate deploy; zero-drift |
| Freeze window | Block non-hotfix promotes; block all non-additive schema |
| Security gate | Still required on release tags (RELEASING.md) — orthogonal but required for tagged pins |

What **blocks merge during freeze** (process, until automated):

1. Freeze signal active (issue label / ops note — #462).  
2. PR touches `prisma/schema.prisma` or `prisma/migrations/**` and is not labeled/described as HOTFIX-now + additive.  
3. Drift preview shows rejected statements.  

Optional later tooling (out of scope to close #460): CI fail on non-additive SQL when freeze label is present. Docs-first is enough.

---

## PR body snippet (attach on schema PRs)

Paste under **Schema or production-data impact** in `.github/pull_request_template.md`:

```markdown
### Migration safety (#460)

- [ ] Additive-only (or Mark-approved expand/contract plan linked)
- [ ] Freeze check: no live event / or HOTFIX-now only
- [ ] Drift preview inspected (nonprod); only intended ops
- [ ] Staging/Preview rehearsal on the nonproduction resource named in the committed install map passed
- [ ] Backfill plan: n/a / linked
- [ ] Rollback: previous deploy/tag identified; additive so old code tolerates DB
- [ ] Authorizer: <name> (required if freeze or non-additive)
- Checklist: docs/release-architecture/migration-safety-checklist.md
```

---

## Related

- [Staged promotion pipeline](./staged-promotion-pipeline.md) — rehearsal → freeze → promote → rollback stages  
- [RELEASING.md](../RELEASING.md) — cut release, hotfix, freeze, rollback  
- [ADR-001](../adr/001-core-as-versioned-dependency.md) — pin/upgrade model  
- [DEPLOYMENT.md](../DEPLOYMENT.md) — projects and DB scopes (note: some historical `db push` wording; trust `scripts/build.mjs` for apply path)  
- Issues: #293 (epic), #89 (migrate deploy), #90 (PITR), #462 (pipeline)
