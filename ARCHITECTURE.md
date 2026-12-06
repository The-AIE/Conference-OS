# Architecture

How this repository is put together. When this file and the code
disagree, the code is right. Paths below are repository paths.

## Stack

- Next.js App Router and React. Versions are the `next` and `react`
  entries in `package.json`. Pages, layouts, and route handlers live
  in `src/app/`.
- Postgres through Prisma 7. The schema is `prisma/schema.prisma`
  (`provider = "postgresql"`). The client used by application code is
  `prisma` exported from `src/lib/db.ts` (import path `@/lib/db`).
- Tailwind CSS 4 (`tailwindcss` in `package.json`).
- Clerk (`@clerk/nextjs`) for sign-in. Site role is the `UserRole`
  union in `src/lib/auth.ts`.
- Stripe (`stripe` in `package.json`) for ticket checkout.
- Inngest (`inngest` in `package.json`) for background jobs.
- The dev server port is 3111, from the `dev` script in `package.json`.

Other providers (transactional email, uploads, model APIs) are read
from the environment and are not required to boot. The required boot
keys are `DATABASE_URL` and `NEXT_PUBLIC_APP_URL`, both listed in
`.env.example` and checked by `scripts/bootstrap.ts`.

## Request path

`src/middleware.ts` runs before a page or route handler. It normalizes
the empty `demo` query on `/`, applies embed framing, and rewrites a
custom-domain host onto `/events/{slug}`. When Clerk is configured,
Clerk middleware then enforces the protected-route list in that file.
When Clerk is not configured, a protected route redirects to
`/setup-required`. Public routes stay reachable, and an unknown path
falls through to the App Router (a missing page is a 404, not a
sign-in redirect).

After middleware, a request is one of:

- a page or layout under `src/app/` (`page.tsx`, `layout.tsx`)
- a route handler (`route.ts`), for example `src/app/api/checkout/route.ts`
- a server action, a module whose first statement is `'use server'`

Those modules call functions in `src/lib/`. They also import `prisma`
from `src/lib/db.ts` directly. Both happen. `src/app/api/checkout/route.ts`
imports `prisma` from `@/lib/db` and calls Stripe from `src/lib/stripe.ts`.
`src/app/(public)/speaker/actions.ts` is a server action and also
imports `prisma` from `@/lib/db`. There is no check that forces a route
to go through a service module before it touches the database.

## Authorization

Three separate checks are in the tree today. They are not one matrix.

### Site roles

`UserRole` in `src/lib/auth.ts` is `admin`, `speaker`, `sponsor`,
`attendee`, `reviewer`, `promoter`, or `checkin`. The value comes from
the signed-in Clerk user. `requireAdmin` calls `requireRole("admin")`.
A missing or non-admin role redirects to `/unauthorized` (or to
`/setup-required` when Clerk is not configured).

`authorize` in `src/lib/authz.ts` is the role-to-action check.
`PERMISSION_MATRIX` lists the actions each role may perform. An unknown
role, an unknown action, or a role that does not list the action
returns false. `admin` is allowed every action in `AUTH_ACTIONS`.
`requireAuthorized` signs the caller in and then calls `authorize`.
The optional resource argument is ignored; it does not grant access.

### Event members

`src/lib/event-member.ts` loads an `ACTIVE` `EventMember` row for the
current user on one event, matched by Clerk user id or verified email.
`getEventMemberAccess` returns `global_admin` immediately when the
site role is `admin`, with no `EventMember` row required. Otherwise it
returns the membership or null. A thrown identity or database error
returns null.

Event-member roles are `OWNER`, `ADMIN`, and `REVIEWER`.
`authorizeEventMember` in `src/lib/authz.ts` uses
`EVENT_MEMBER_PERMISSION_MATRIX`. `OWNER` and `ADMIN` include
`event:manage`. `REVIEWER` includes `cfp:review` and does not include
`event:manage`. An unknown role or action returns false.

### MCP

`POST` `src/app/api/mcp/route.ts` authenticates with `resolveMcpAuth`
(`src/lib/mcp-auth.ts`) and then uses `src/lib/mcp-acl.ts`.

Mintable `ApiKey.mcpRole` values are `speaker_admin`, `event_admin`,
and `cos_admin`. `roleCanReach` treats a null role as the read tier
only. `authorizeToolCall` is the per-tool decision. `eventInScope`
returns true for every event when `eventId` is null, and otherwise
requires the entity's event id to equal the key's event id. A Clerk
session that passes the MCP admin check is assigned
`CLERK_MCP_ADMIN_ROLE`, which is `event_admin`, not `cos_admin`.

The tools a given caller can see are the `tools/list` response for
that caller. This file does not list them.

## Payments

Ticket checkout is `GET` `src/app/api/checkout/route.ts`. The handler
loads the registration with `prisma`, creates a Stripe Checkout
Session, and redirects the browser to the session URL. Group checkout
is a separate handler, `src/app/api/checkout/group/route.ts`.

Stripe notifies `POST` `src/app/api/webhooks/stripe/route.ts`. The
handler reads the raw body and the `stripe-signature` header. It
returns an error response when the signature is missing, when
`STRIPE_WEBHOOK_SECRET` is unset, or when
`stripe.webhooks.constructEvent` throws. Refund and dispute event
types are applied by `handlePaymentLifecycleEvent` in
`src/lib/registration-payment-state.ts`. `checkout.session.completed`
is not in that set; the route handles it by calling
`confirmPaidGroupOrder` or `confirmPaidRegistration` in the same file.
`checkout.session.expired` is handled later in the same `POST`.
Hosted ticket invoice events (`invoice.paid`, `invoice.voided`,
`invoice.marked_uncollectible`) go to `handleStripeInvoiceEvent` in
`src/lib/payments/stripe-invoice-webhook.ts`, which shares
`settleTicketInvoiceInTransaction` with the organizer's **Mark paid** action.

## Background jobs

Inngest functions are built in `src/inngest/` and registered on the
`functions` array in `src/inngest/functions.ts`. `src/app/api/inngest/route.ts`
serves that array with `serve` from `inngest/next` and sets
`enableUnauthedSync` to false, so every method requires a valid
Inngest signature. `src/middleware.ts` does not put that route behind
Clerk when the route's own signature check is in force.

The array includes the hourly `heartbeat`, session reminders,
broadcast delivery, refund reconciliation, and support-desk jobs.
The array itself is the list.

## Tests

`npm run test` runs Vitest. The `include` list in `vitest.config.ts`
is `tests/unit/**/*.test.ts`, `tests/unit/**/*.test.mjs`, and
`tests/spec/**/*.spec.ts`. That command does not discover
`tests/integration/`.

`npm run test:e2e` runs Playwright using `playwright.config.ts`, whose
test directory is `tests/e2e/`.

`tests/preview-deploy/` is a different Playwright project. The config
is `playwright.preview.config.ts`. `.github/workflows/preview-deploy-smoke.yml`
runs `npx playwright test -c playwright.preview.config.ts`.

Files in `tests/integration/` are not part of `npm run test`. Each
file's header gives the command that runs it. For the volunteer
program proof that command is `npx tsx` on
`tests/integration/volunteer-program.integration.ts`.

`npm run test:load` runs k6 on `tests/load/event-day-spike.js`.

`node --test scripts/*.test.mjs` runs the script tests.
`npm run typecheck:ci` is `tsc --noEmit`. `npm run lint` is ESLint.
The CI job commands are in `CONTRIBUTING.md` and
`.github/workflows/ci.yml`.

## Limits of this document

It names the checks that exist. It does not claim every page calls
`authorize`, and it does not list every route under `src/app/` or
every tool registered for MCP.
