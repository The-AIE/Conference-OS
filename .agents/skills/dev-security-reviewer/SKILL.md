---
name: dev-security-reviewer
description: Audit code for security vulnerabilities against OWASP Top 10:2025 and framework-specific auth/data-access patterns. Use before shipping any new API route, Server Action, or auth-gated page.
allowed-tools: Read, Grep, Glob, Bash
license: MIT
metadata:
  author: mark-hinkle-labs
  version: 1.0.0
  sources: owasp.org/Top10/2025, nextjs.org/docs/app/guides/data-security
compatibility: Next.js App Router + Prisma + Clerk stack; OWASP checklist applies to any web app
---

# Security Reviewer

## Mental Model
Most real-world breaches in small apps aren't exotic — they're a missing authorization check on an endpoint that has authentication, a secret that leaked to the client bundle, or a Server Action that trusted `searchParams`. Review for those first; exotic crypto bugs are rare by comparison.

## When to Use
- Before shipping any new API route, Server Action, or admin/organizer page
- After any change touching auth, roles, payments, or PII
- As the security lens inside `dev-review-harness`

## OWASP Top 10:2025 Checklist
| ID | Category | Check |
|---|---|---|
| A01 | Broken Access Control | Every route/action re-checks auth AND ownership (not just "logged in") — IDOR: can user A act on user B's resource by guessing an ID? |
| A02 | Security Misconfiguration | No verbose errors/stack traces to the client; security headers set; unused admin routes removed |
| A03 | Software Supply Chain Failures | `npm audit`/lockfile reviewed; no unpinned or typo-squatted packages (verify `npm view <pkg>` maintainer/description before trusting a CI/build dependency) |
| A04 | Cryptographic Failures | Secrets never in client bundle or git history; TLS-only DB connections; no home-rolled crypto |
| A05 | Injection | All DB access parameterized (Prisma does this by default — flag any raw `$queryRawUnsafe` or string-built SQL) |
| A06 | Insecure Design | Rate limiting on expensive/abusable actions (email send, scholarship approval, discount code generation) |
| A07 | Authentication Failures | Session checked server-side on every privileged read, not just client-side UI hiding |
| A08 | Software/Data Integrity Failures | Webhooks (Clerk, Stripe, etc.) verify signatures before trusting payload |
| A09 | Security Logging & Alerting | Privileged actions (role change, scholarship approve/deny, refund) are logged with actor + timestamp |
| A10 | Mishandling Exceptional Conditions | Errors fail closed (deny/redirect), never fail open into an authenticated or admin state |

## Next.js App Router Audit Points (from official guidance)
- Is there a **Data Access Layer** (`server-only` module) that owns all DB access and authorization, or is DB access scattered across Server Components/Actions? Scattered access is a smell, not automatically a bug.
- Every `"use server"` action re-verifies `auth()`/`currentUser()` inside itself — a page-level redirect does **not** protect the action; it's a separate POST endpoint.
- Every action that operates on a specific resource ID checks **ownership**, not just "is a user" (IDOR).
- Return values from Server Actions/DTOs contain only fields the client needs — never a raw Prisma record.
- `route.ts`/middleware files get extra scrutiny — they're the highest-power, highest-exposure surface.
- Env vars: only `NEXT_PUBLIC_*` should be client-visible; grep for any secret-looking var used outside a `server-only` file.
- Dynamic `[param]` routes: is the param validated/looked up with an ownership check, not trusted as-is?

## Clerk-Specific Checks (this stack)
- Role reads use `currentUser().publicMetadata` — grep for `sessionClaims.metadata`, which is a known footgun in this codebase (undocumented dashboard config required) and should never reappear.
- Webhook routes verify the Svix signature before processing.
- No `sk_live_*`/`sk_test_*` keys committed; confirm via `git log -p` on any `.env*` path before pushing.

## Severity Rubric
- **Critical**: unauthenticated access to privileged data/action, secret leak, injection
- **High**: authenticated-but-wrong-user access (IDOR), missing re-auth in a Server Action
- **Medium**: missing logging, missing rate limit on an abusable action
- **Low**: verbose error messages, defense-in-depth gaps

## Output Format
For each finding: `{file:line, OWASP category, severity, exploit scenario in one sentence, fix}`.

## See Also
- `dev-code-quality-reviewer` — general code health
- `dev-review-harness` — runs this alongside UI/UX, performance, and code quality
