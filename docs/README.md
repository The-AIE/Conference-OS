# ConferenceOS documentation

Start here. This file is the index and the tiebreaker for everything under
`docs/` and the root `*.md` files.

## Precedence — how to resolve a conflict

When two sources disagree, believe them in this order:

1. **Executable code.** `scripts/`, `.github/workflows/`, `package.json`,
   `prisma/`, `src/`. If a doc contradicts the code, the doc is wrong.
2. **Generated artifacts.** `docs/STATUS.md` (`npm run status`), the organizer
   nav registry, the report registry. These are derived from code and are
   regenerated; do not hand-edit them.
3. **`.env.example`** for the environment contract, backed by the registry in
   `scripts/bootstrap.ts`.
4. **Hand-written prose** — everything else in this directory.

**Do not fix a contradiction by editing prose to match other prose.** Read the
code, fix the doc to match it, and cite the `file:line` that proves it. If the
code does not settle the question, say so in the doc and open an issue rather
than picking an answer.

Docs decay here in days, not months — this repo took ~1,000 commits in its first
eleven days. Treat any undated claim older than the code it describes as
suspect.

## Issue numbers in this tree

ConferenceOS was developed in a private tracker before this repository was
published. Issue and pull request numbers written in docs, code comments,
commit messages, and test names before November 12, 2026 (for example
"issue #89" or "#1348") refer to that pre-publication tracker. They are
historical provenance, not links: the same numbers in this repository's
tracker are unrelated items. New references point at this repository.

## Where to go

### If you are a person setting this up
| Goal | Read |
|---|---|
| Run it locally, first event | [`../GETTING_STARTED.md`](../GETTING_STARTED.md) |
| How the code is structured | [`../ARCHITECTURE.md`](../ARCHITECTURE.md) |
| What the product does | [`../FEATURES.md`](../FEATURES.md) |
| How ConferenceOS was designed and built with AI | [`BUILDING-CONFERENCEOS-CASE-STUDY.md`](./BUILDING-CONFERENCEOS-CASE-STUDY.md) |
| Operate a live event | [`user/`](./user/) |
| Walk one feature end to end | [`feature-walkthroughs/`](./feature-walkthroughs/) |
| Integrate with the HTTP/API surface | [`api/`](./api/) (OpenAPI: `GET /api/docs?manifest=openapi`) |

### If you are an agent about to change the repo
| Goal | Read |
|---|---|
| Setup, gates, conventions, license rules, PR expectations | [`../AGENTS.md`](../AGENTS.md) |
| Deploy + schema apply path | [`DEPLOYMENT.md`](./DEPLOYMENT.md), [`runbooks/production-setup.md`](./runbooks/production-setup.md) |
| Install content pack (prospectus, chrome, homepage, assets) | [`content-pack.md`](./content-pack.md) |
| Changing `prisma/schema.prisma` | [`runbooks/query-indexes.md`](./runbooks/query-indexes.md), and the schema rules in [`../AGENTS.md`](../AGENTS.md) |
| Test gates | [`testing-strategy.md`](./testing-strategy.md) |
| Shipping an organizer/attendee-facing change | Update the relevant [`user/`](./user/) guide before the issue closes. Convention (issue #989), not a hard CI gate like the API catalog's — a feature still churning through review rounds shouldn't get user-facing prose written against behavior that's still moving. |

### If something is on fire
| Goal | Read |
|---|---|
| Break glass | [`runbooks/break-glass.md`](./runbooks/break-glass.md) |
| Known risks | [`RISKS.md`](./RISKS.md) |
| Everything else operational | [`runbooks/`](./runbooks/) |

### Planning
`docs/BACKLOG.md` and GitHub issues are the live plan. `docs/STATUS.md` is
generated. `docs/MILESTONES.md` is the historical phase view from the
pre-publication tracker. Triage open issues by
**decision** (build / park / decline / needs-decision), not only by
implementation: [`runbooks/backlog-triage.md`](./runbooks/backlog-triage.md)
(#777).

**Owner-gated launch configuration** — keys, DNS, env vars, workflow dispatches,
and the decisions behind them — is not an issue queue (Mark, 2026-08-17).
Those tasks cannot be merged and are blocked on the owner rather than on review
capacity, so keeping them in the issue queue overstated the milestone. Code work
stays on GitHub issues and PRs. A single customer's launch checklist is not
kept in this tree.

## Facts that are settled, so nothing should contradict them

These are the conflicts this corpus has actually produced. Each is resolved
against code; if you find prose disagreeing with a row here, the prose is wrong.

| Question | Answer | Proof |
|---|---|---|
| How does schema reach Production? | Reviewed `production-migrate` workflow applies committed `prisma/migrations/` | `.github/workflows/production-migrate.yml` |
| Is `prisma db push` ever correct here? | **No.** Never reintroduce it | `scripts/build.mjs` (comment above the apply call) |
| How do nonproduction deployments apply schema changes? | Eligible builds apply committed migrations only when the target host is not protected | `scripts/build.mjs` |
| Which database? | Neon Postgres, pooled, `sslmode=require`. Not Supabase | `.env.example` |
| What port does `npm run dev` use? | **3111** | `package.json` |
| What is the admin route prefix? | `/organizer`. `/admin` 308-redirects | `next.config.ts` |
| What is required to boot? | `DATABASE_URL` + `NEXT_PUBLIC_APP_URL`, nothing else | `scripts/bootstrap.ts` |
| Does `API_SECRET_KEY` exist? | **No.** It appears in zero source files | `grep` |
| What breaks production if unset? | `SECRETS_ENCRYPTION_KEY` — hard-throws at boot | `src/lib/secrets-encryption-key-guard.ts` |
| Is the MCP surface read-only? | **No.** Write tools are live; the key's `mcpRole` bounds it | `src/lib/mcp-server.ts`, [`MCP-RBAC.md`](./MCP-RBAC.md) |
| Is PII encrypted at rest? | **Selected fields only:** integration tokens, sponsor contract URLs, lead-capture contacts, and sensitive registration answers. Core attendee names and emails are not encrypted at rest | `src/lib/field-encryption.ts`, `src/lib/registration-answer-encryption.ts`, [`runbooks/field-encryption.md`](./runbooks/field-encryption.md) |
| Does `npm audit` block on high? | No — **critical only**, by dated owner decision | `scripts/audit-check.mjs` |
| How is scheduled work run? | Inngest. `vercel.json` has no `crons` key | `src/app/api/inngest/route.ts` |
| Where is the developer API contract? | `docs/api/` + `src/lib/api-surface.ts` + `GET /api/docs?manifest=openapi` | issue #724 |
| Where is the canonical checkout? | Machine-local; run `git rev-parse --show-toplevel` | — |

Install-map and canonical production databases are never migrated during Vercel builds. Eligible nonproduction builds apply pending committed migrations only when the target host is not protected. Missing pending migration alone is logged and does not fail a protected production build. Non-additive drift and destructive SQL still fail. A Preview or Development build pointed at a protected host refuses. Production apply runs through the reviewed `production-migrate` workflow.

## Archive

Superseded product docs move to `docs/archive/<date>/` with their content intact.
They are not authoritative — nothing outside the archive should link to them
for a current fact. A note whose content is one customer's production operations
is removed from this tree rather than rewritten as if it were another tenant.
