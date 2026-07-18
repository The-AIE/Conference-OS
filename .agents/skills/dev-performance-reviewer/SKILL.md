---
name: dev-performance-reviewer
description: Audit a page or change for Core Web Vitals and database query performance. Use before shipping any new page, list view, or query-heavy feature.
allowed-tools: Read, Grep, Glob, Bash
license: MIT
metadata:
  author: mark-hinkle-labs
  version: 1.0.0
  sources: web.dev/articles/inp, prisma.io/docs/orm/prisma-client/queries/advanced/query-optimization-performance
compatibility: Next.js App Router + Prisma/Postgres stack; Core Web Vitals section applies to any web app
---

# Performance Reviewer

## Mental Model
Performance problems in this stack come from two places almost every time: shipping too much JS/blocking the main thread (hurts INP), and querying the database once per row instead of once per page (N+1). Check both; neither shows up in a quick manual click-through.

## When to Use
- Before shipping any new page, list/table view, or dashboard
- After any change to a Prisma query, especially inside a loop or `.map()`
- As the performance lens inside `dev-review-harness`

## Core Web Vitals — "Good" Thresholds (2026)
| Metric | Good | Needs Improvement | Poor |
|---|---|---|---|
| LCP (Largest Contentful Paint) | ≤2.5s | ≤4.0s | >4.0s |
| INP (Interaction to Next Paint) | ≤200ms | ≤500ms | >500ms |
| CLS (Cumulative Layout Shift) | ≤0.1 | ≤0.25 | >0.25 |

INP fails most often in practice — check it explicitly, don't assume LCP-passing means the page is fast.

## Checklist — Frontend
- Images use `next/image` with explicit `width`/`height` (prevents CLS) and `priority` only on the actual LCP element
- Fonts use `next/font` (avoids FOUT/FOIT reflow)
- Heavy client components (charts, editors) are code-split with `dynamic()`/`React.lazy`, not in the initial bundle
- Expensive state updates on interaction wrapped in `useTransition` so the click itself stays responsive
- Static/rarely-changing pages use ISR (`revalidate`), not `force-dynamic`, unless there's a real reason for per-request freshness
- No unbounded list rendering — paginate or virtualize anything that can grow past ~50 rows

## Checklist — Database (Prisma/Postgres)
- Any `.map()`/loop that calls `prisma.X.findUnique/findMany` per iteration is an N+1 — replace with one `include`/`select` (2 queries total) or `relationLoadStrategy: "join"` (1 query)
- One shared `PrismaClient` instance, never instantiated per-request (exhausts the connection pool, especially serverless)
- Bulk writes use `createMany`/`updateMany`/`deleteMany`, not a loop of single writes
- Queries select only the fields the page needs, not full-record fetches feeding into a small UI
- Foreign keys and any column used in a `WHERE`/`ORDER BY` on a large table have an index
- No full-table scan on a public-facing page (check `EXPLAIN` on anything suspicious)

## Workflow
1. `npm run build` and check the route's bundle size in the output.
2. Grep the changed files for `.map(` immediately followed by an `await prisma`/`await db` call — the single highest-yield N+1 check.
3. Run Lighthouse (`npm run test:lh` if configured) or manually inspect Network/Performance tabs for the changed route.
4. File findings using the Output Format below.

## Severity Rubric
- **High**: N+1 that scales with user-visible data (sessions, attendees), or INP/LCP failure on a primary user flow
- **Medium**: missing ISR on a cacheable page, missing index on a frequently-queried column
- **Low**: unoptimized image on a below-the-fold/rarely-viewed page

## Output Format
For each finding: `{file:line or route, metric/pattern violated, severity, measured or estimated impact, fix}`.

## See Also
- `dev-ui-ux-reviewer` — perceived-speed is also a UX issue (loading states)
- `dev-review-harness` — runs this alongside UI/UX, security, and code quality
