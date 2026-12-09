# ConferenceOS Code Conventions

**Status:** Adopted 2026-08-12 (#1321). Retrofit batches in the appendix dispatch as separate issues; Batch B is #1322.
**Audience:** Every agent and human writing code in this repo. Written to be executable by a smaller model: each rule states the requirement, the canonical example to copy, and how it is enforced.
**Origin:** 2026-08-12 three-lens quality review (architecture, code smells, tests/safety-critical). The repo's core finding: good patterns exist (`/api/v1`, `errors.ts`, `authz.ts`, `logger.ts`, `ticket-price.ts`) but each sits below 20% adoption. These conventions make the existing good pattern the required pattern.

**Prime directive:** Do not invent a new helper, error shape, guard, or formatter when this document names a canonical one. If the canonical one can't do the job, stop and flag it — don't work around it.

---

## 1. API routes (`src/app/api/**/route.ts`)

### 1.1 Input validation — zod at the boundary, always

Every handler that reads a request body or query params MUST validate with a zod schema via the shared helper. No `typeof` chains, no bare `parseInt`.

```ts
import { z } from "zod";
import { parseBody } from "@/lib/api-validation"; // helper to be added in Batch A

const CreateReviewInput = z.object({
  sessionId: z.string().min(1),
  score: z.coerce.number().int().min(1).max(5),
  comment: z.string().max(2000).optional(),
});

export async function POST(request: Request) {
  const parsed = await parseBody(CreateReviewInput, request);
  if (parsed instanceof Response) return parsed; // 422 via errorResponse("ERR_API_001")
  const { sessionId, score, comment } = parsed;
  // ...
}
```

- `parseBody` returns the typed value or a ready `Response` (422, error-code shape from §1.2). The `instanceof Response` early-return mirrors the existing `validateApiKey` idiom in `/api/v1`.
- Query params: `parseQuery(schema, request)` with the same contract. Pagination uses the shared schema (positive ints, defaults, hard caps) — `parseInt("abc") → NaN` must be impossible.
- When retrofitting an existing route, the current hand-rolled checks ARE the spec: translate each `typeof`/length check into the schema 1:1. Do not add or drop validations without flagging it.
- Common field validators live in `src/lib/schemas.ts` (Batch A): `shortText` (`min(1).max(200)`), `mediumText` (`max(2000).optional().nullable()`), `slugParam`, pagination. Compose these instead of re-declaring `z.string().min(1).max(200)` per file.
- Free-text and AI-bound input additionally goes through `src/lib/input-security.ts` (`validateSafeFreeText`, `detectPromptInjection`) — this module is already well-adopted on the sensitive paths; keep it that way.

### 1.2 Error responses — one shape, from the registry

All error responses in `route.ts` files come from `errorResponse(code, opts)` / `errorResponseFromUnknown(err)` in `src/lib/errors.ts`. Raw `NextResponse.json({ error: ... })` is banned in route files (lint-enforced).

- `ERROR_CODES` in `errors.ts` owns the HTTP status per code. Need a new code? Add it to the registry first.
- The `/api/v1` machine API keeps its `{success, data, meta, error}` envelope via `apiResponse`/`apiError` — that pair is scoped to `src/app/api/v1/**` only and must internally carry registry codes.
- Never return `err.message` from anything except a ZodError → 422.

### 1.3 Status codes

| Situation | Status |
|---|---|
| Not signed in / bad or missing credential or signature | 401 |
| Signed in, wrong role or scope | 403 |
| Doesn't exist — or exists but isn't yours (don't reveal which) | 404 |
| Valid request, conflicting state (duplicate, already-processed) | 409 |
| Body/query failed validation | 422 |
| Rate limited | 429 |
| Unexpected server failure | 500 |

Never use 400 for missing auth. When in doubt between 403 and 404 for cross-tenant access, choose 404.

### 1.4 Every handler wraps in try/catch

Every exported handler's body is wrapped:

```ts
export async function GET(request: Request) {
  try {
    // ...
  } catch (err) {
    return errorResponseFromUnknown(err); // scrubs Prisma/SQL details, logs, 500s
  }
}
```

No uncaught Prisma errors surfacing as Next's raw 500 page.

### 1.5 Route inventory — default-deny by test

`src/lib/route-auth-inventory.ts` maps every `src/app/api/**/route.ts` path to a declared guard: `clerk_admin | clerk_session | api_key | stripe_signature | svix_signature | twilio_signature | cron_secret | capability_token | event_password | public`. A drift test enumerates route files and fails on any route missing from the inventory, and (per §8.4) verifies the declared guard actually appears in the handler source. **A new route that isn't consciously classified does not merge.** This is the compensating control for the default-allow middleware until the default-deny flip (a separate, non-delegable project) lands.

### 1.6 Misc route rules

- `NextResponse.json`, not bare `Response.json`.
- No test-only exports from production route modules (move `__resetXForTests` hooks into the lib module under test).
- Declare `export const dynamic` / `runtime` only when needed, with a one-line comment saying why.

---

## 2. Auth & authorization

Consolidating the guard families is judgment work and out of scope here. Until then, **new code** picks from this table and nothing else:

| Surface | Guard |
|---|---|
| Admin page (RSC) | `requireAdmin()` from `@/lib/auth` — or `requireAuthorized(permission)` from `@/lib/authz` where a matrix permission already exists (preferred) |
| Admin API route | `requireAdminApi()` |
| Server action, event-scoped | `requireEventMemberAction(...)` from `@/lib/event-member` |
| Machine API (`/api/v1`) | `validateApiKey(request, "resource:read"\|"resource:write")` — per-verb scopes, copy the existing v1 idiom exactly |
| Webhook | Provider signature verification **before any read of the payload or any mutation** (Stripe `constructEvent`, Svix, Twilio validator, `timingSafeEqual` cron secret) |

Do not write a new guard, a new role check, a new cookie gate, or a new rate limiter. If none of the above fits, stop and flag.

**Object-level scoping:** any lookup of a row by a client-supplied id inside a server action or route must carry its scope in the query — `findFirst({ where: { id, eventId } })` — or perform an explicit ownership assertion within the same function. Bare `findUnique({ where: { id } })` on client-supplied ids is banned in `src/app/**/actions.ts` and `route.ts` (lint + review checklist).

---

## 3. Money

- **All cents↔dollars conversion goes through `src/lib/ticket-price.ts`** (`dollarsToCents`, `centsToDollars`, `formatCentsUsd`). Inline `* 100` / `/ 100` / `.toFixed(2)` on any price/amount/total variable is banned. (This helper exists because of incident #289 — dollars written into a cents column priced tickets 100× low.)
- **One discount function.** `applyDiscountCents(priceCents, discount)` in `ticket-price.ts` is the single implementation (rounding: `Math.floor`, matching the charge path). The register action, checkout route, group registration, validate-discount quote, register client display, and confirmation receipt all import it. Quote, charge, and receipt must be the same integer.
- Money is integer cents end-to-end. If a non-integer reaches a display layer, that's a bug upstream — fix it there, don't `Math.round` at the view.
- Amount-relevant tests must assert the amount: any test creating a Stripe checkout session asserts `unit_amount`, including at least one discounted fixture.

---

## 4. Logging & error plumbing

- `console.error` / `console.log` / `console.warn` are banned in `src/` (lint: `no-console`; the only exemptions are inside `src/lib/logger.ts` and `src/lib/client-errors.ts`). Use `log.error(msg, { error, ...context })` / `log.info` / `log.warn` from `@/lib/logger`.
- Standard transform when retrofitting: `console.error("Msg:", err)` → `log.error("Msg", { error: err })`. Keep the message text; move everything else into the context object.
- Catch blocks that intentionally swallow must say why: `catch { /* fail closed: <reason> */ }`. A bare `// ignore` doesn't pass review.
- Server actions return generic errors to clients (`{ error: "Failed to create ticket type" }`) and log the real one. Never return raw error messages from a catch.
- Operator-visible failures (money, inventory) additionally call `captureException` from `@/lib/sentry/capture`.

---

## 5. Server/client component boundaries

This is the repo's best-held convention. It is now enforced, not just observed:

- `page.tsx` and `layout.tsx` are server components. Never `'use client'`. (Two legacy exceptions exist; do not add more.)
- A `'use client'` file must not import `@/lib/db`, `@/lib/auth`, `@/lib/authz`, or any `-server` module (lint: `no-restricted-imports`).
- Data flow: server `page.tsx` queries Prisma → props → leaf client component → co-located server action for mutations. No new `useEffect` + `fetch` to internal API routes; internal data never goes through `/api` (API routes are for external consumers: v1, webhooks, MCP, OG, embeds).
- Modules that must never reach a client bundle import `server-only`.

---

## 6. File size & structure

- **One exported React component per file.** Sibling sub-components live in `./components/`.
- **Source files under `src/` cap at 600 non-blank, non-comment lines.** ESLint enforces the cap as an error across supported JavaScript and TypeScript source extensions. The 87 existing over-limit files are grandfathered at the exact effective-line counts in `scripts/source-line-cap.baseline.json`; the baseline ratchet forbids new entries or higher counts, and each entry must be lowered when its file shrinks or removed when its file reaches 600 effective lines or fewer. Split approaching modules by responsibility instead of adding a baseline entry, following [`CONTRIBUTING.md`'s “Source file size” guidance](../CONTRIBUTING.md#source-file-size). For `actions.ts`, use domain modules such as `actions/tickets.ts` and `actions/branding.ts`, then re-export from `actions.ts` so import sites don't churn.
- **`src/lib` foldering rule:** a concern with ≥3 files becomes a directory with an `index.ts`. Suffix meanings, used consistently: `-core` = pure logic, no I/O; `-server` = server-only (imports `server-only`); `-pure` = deterministic, no Date/env access.
- Don't create a new top-level flat file in `src/lib` for a concern that already has a directory.

---

## 7. Shared utilities — no second implementations

Before writing a utility, grep for it. Canonical homes:

| Concern | Home |
|---|---|
| Money | `src/lib/ticket-price.ts` |
| Email normalize/validate | `src/lib/input-security.ts` |
| Phone normalize | `src/lib/input-security.ts` |
| Date/time formatting | `src/lib/format-time.ts` (extend it; no new one-off formatters, no raw `toLocaleDateString` in features) |
| Client IP | `src/lib/rate-limit.ts` |
| Pagination math | `src/lib/list-pagination.ts` |
| HMAC/signature compare | one shared `verifySignature` helper (Batch D) — never hand-roll `timingSafeEqual` + length check again |
| Error banner UI | `<ErrorBanner>` in `src/components/ui/` (Batch C) — no inline red-banner JSX |

Known duplicates are being consolidated (Appendix, Batch C/D). Same-name-different-behavior pairs (`normalizeEmail` ×3, `dollarsToCents` string-vs-number, `clientIpFromHeaders` sync-vs-async) are **not** mechanical merges — flag, don't unify.

---

## 8. Testing

- **8.1 Webhook negative tests.** Every signature-verified webhook route has three tests: missing signature header, invalid signature, unset secret. `tests/unit/resend-webhook-route.test.ts` is the template. A mocked `constructEvent` that always succeeds is not signature coverage.
- **8.2 Mock the seam, keep the module real.** Use the `importOriginal` spread pattern; don't mock whole modules wholesale.
- **8.3 No source-regex fixtures.** Tests import exported constants; they never `readFileSync` + regex a script to derive fixtures. (Drift tests over declared contracts like `api-surface.ts` are the sanctioned exception.)
- **8.4 The `auth` column is enforced.** `api-surface.test.ts` verifies each operation's declared auth kind against handler source (`clerk_admin` ⇒ `requireAdminApi`, `api_key` ⇒ `validateApiKey`, `stripe_signature` ⇒ `constructEvent`, …).
- **8.5 `test.todo` is a debt marker, not a coverage claim.** New security-relevant todos need an issue reference.
- Anti-gaming rules (no deleted tests, no new `.only`/`.skip`) remain enforced by `agent-test-integrity.mjs` — unchanged.

---

## 9. Formatting & naming

- Prettier is the formatter; config checked in at repo root. Double quotes (matches the majority and shadcn output). No hand-formatting debates in review.
- Component files: kebab-case (`speaker-card.tsx`). The two PascalCase legacy files get renamed in Batch E.
- `import type { X }` for type-only imports (lint: `consistent-type-imports`, auto-fixable).
- No commented-out code. TODO only with an issue reference: `TODO(#123): ...`.

---

## 10. Lint ratchet (target state)

Additions to `eslint.config.mjs`, in order:

1. `consistent-type-imports` — fix via `--fix`, keep at `error`.
2. `no-floating-promises`, `no-misused-promises`, `await-thenable` — fix the ~11 outstanding sites, promote `warn` → `error` (this completes the ratchet the config already documents).
3. `no-console` (`warn` → `error` after the Batch B sweep), exempting `logger.ts`/`client-errors.ts`.
4. `no-restricted-imports` — server-only modules from `'use client'` files (§5).
5. `no-restricted-syntax` — raw `NextResponse.json({ error … })` in `route.ts` (§1.2); inline money math (§3); bare-id `findUnique` in actions (§2).
6. `max-lines` errors above 600 effective lines across `src/**`, with exact-count grandfather baselines and a no-growth ratchet per §6.
7. Remove unused `eslint-disable` directives; keep `reportUnusedDisableDirectives` on.

Rule of thumb: a convention that isn't lint-enforced or drift-tested doesn't exist. Every section above names its enforcement.

---

## Appendix: Retrofit batches (lane briefs)

Each batch = one worktree-isolated branch, disjoint file scope, independent review, and the normal gates in `AGENTS.md`. Acceptance criteria are the oracle — if `tsc --noEmit`, `eslint`, and the full test suite pass and the criteria are met, the batch is done.

**Batch A — API boundary** (§1): add `src/lib/api-validation.ts` (`parseBody`/`parseQuery`) and `src/lib/schemas.ts` (shared field validators, consolidating the 12 existing zod files' repeated shapes — pure consolidation, typecheck is the oracle); convert all 55 routes to zod validation + registry error responses + try/catch; fix the 401/403/400 drift; add `route-auth-inventory.ts` + drift test; move the one test-only export out of `invoices/[token]/pdf`. *Criteria: 0 `typeof` validation chains in route files; 0 raw error `NextResponse.json` in routes; inventory test green and covering 55/55.* **Scope note:** routes only — the 60 non-zod `actions.ts` files are NOT in scope; whether server actions get a schema boundary is a judgment call bundled with the `requireEventForAction` design below.

**Batch B — logging & lint ratchet** (§4, §10): `eslint --fix` sweep; delete 11 stale disable directives; fix 11 floating/misused promises; enable `no-console` and codemod 376 `console.error` sites; promote async rules to `error`. *Criteria: `eslint` reports 0 warnings; 0 `console.*` in `src/` outside exempt files.*

**Batch C — dedupe & UI** (§7): extract `<ErrorBanner>` and replace 17 inline copies; consolidate byte-identical utilities (`toDateTimeLocalValue`, `pageCount`, `presentText`, `hasUsableEnvValue`, `formatCentsUsd`, `toCredentialError`); de-export the ~105 over-exported functions (typecheck is the oracle). **Excluded:** the same-name-different-behavior merges — flag only.

**Batch D — money & webhook tests** (§3, §8): `applyDiscountCents` + migrate all six call sites; codemod ~25 inline money-math sites; table-driven discount test incl. half-cent boundaries; three negative signature tests each for Stripe and Twilio; `unit_amount` assertions + discounted fixture; extend `api-surface.test.ts` per §8.4. The shared HMAC helper is written here but reviewed as crypto (single reviewer, single PR).

**Batch E — file splits & naming** (§6, §9): split `sponsorship-manager.tsx` (one file per tab), `event-landing-sections.tsx`, `virtual-manager.tsx`, `mcp-server.ts` (registry → `mcp-tools/`), and the four ≥1,200-line `actions.ts` by domain; Prettier config; rename 2 PascalCase files; enforce the error-level 600-effective-line cap across `src/**`, with existing over-limit files held to exact baseline counts that may not grow. *Purely positional refactors — no behavior change; criteria: identical exports, suite green.*

**Not in any batch (judgment-tier, separate planning):** refund/chargeback lifecycle; auth-family consolidation; default-deny middleware flip; tenant-scoping primitive; the 21 IDOR todos; `tests/integration` with real Postgres; dead-letter/alerting for the two throw-forever Stripe branches; product calls on `listApiKeys`/`revokeApiKey`/`listMessageReports` (unfinished features, not dead code); the server-action boundary design — one decision covering both `requireEventForAction(slug, select)` (kills the 139 hand-copied `'Event not found'` guards) and whether the 60 hand-validated `actions.ts` files get zod schemas at the action edge. These two are the same architectural call; deciding them separately would churn the same 64 files twice.
