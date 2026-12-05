# ConferenceOS

ConferenceOS is an open-source system for running a conference. One
deployment hosts an organization's events: the public site, registration
and ticketing, the program, sponsor operations, and an HTTP API that
authorized AI clients call with the Model Context Protocol (MCP).

## Features

### Organizers

The organizer workspace is `/organizer`, implemented under
`src/app/(admin)/organizer/`. It includes the event list, schedule,
ticketing, people and sponsor records, the call-for-proposals review
queue, support cases, venues, and reports.

### Attendees

Public pages live under `src/app/(public)/`. An attendee can open an
event site, read the schedule and speaker directory, register, and use
the signed-in profile at `/profile`.

### Sponsors

The sponsor portal is `/sponsor`, implemented under
`src/app/(public)/sponsor/`. It includes sponsor onboarding and the
lead list for a sponsor assignment.

### AI agents via MCP

Clients send JSON-RPC to `POST /api/mcp`, handled by
`src/app/api/mcp/route.ts`. `resolveMcpAuth` in `src/lib/mcp-auth.ts`
accepts an API key or a Clerk session. Tool access is decided in
`src/lib/mcp-acl.ts`. A key whose `mcpRole` is null can call read-tier
tools. The mintable roles are `speaker_admin`, `event_admin`, and
`cos_admin`. `eventInScope` in that file allows any event when the
key's `eventId` is null, and otherwise requires the entity's event to
match. A Clerk caller with `mcpAdmin` is capped at the `event_admin`
role (`CLERK_MCP_ADMIN_ROLE`). The `tools/list` result for that caller
is the tool list that applies. Access rules are written up in
[MCP access](docs/MCP-RBAC.md) and
[using agents](docs/user/using-agents.md).

## Screenshot

![Public ConferenceOS event home](public/help/images/1.0/public-event-home.jpg)

Captured public event page, reused from `public/help/images/1.0/`.

## Run it locally

Use Node.js 22, the version pinned in `.github/workflows/ci.yml`, npm,
and a non-production Postgres database. `npm run dev` starts Next.js
on port 3111 (`package.json`).

```bash
npm ci
cp .env.example .env
npx prisma generate
npx prisma migrate deploy
npm run dev
```

In `.env`, set the two keys the app requires in order to boot. Both
are in `.env.example`:

- `DATABASE_URL` — Postgres connection string (`sslmode=require` on Neon)
- `NEXT_PUBLIC_APP_URL` — `http://localhost:3111` for this dev server

Signed-in pages also need Clerk. Without
`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`, protected
routes redirect to `/setup-required` (`src/middleware.ts`).

`npx prisma migrate deploy` applies the committed files in
`prisma/migrations/`. `npm run bootstrap` checks the env catalog in
`scripts/bootstrap.ts`.

Open http://localhost:3111.

## Deploy

[Getting started](GETTING_STARTED.md) covers a local first event. For an
installation you operate yourself, including upgrades and restores, use the
[self-hosting guide](docs/user/self-hosting.md).

[Deployment](docs/DEPLOYMENT.md) is the operator document. A push to
`main` deploys the Integration Preview on Vercel. Production tracks
the `release` branch. Setup steps, including environment keys, are in
[production setup](docs/runbooks/production-setup.md).

## Project docs

- [Getting started](GETTING_STARTED.md)
- [Self-hosting](docs/user/self-hosting.md)
- [Architecture](ARCHITECTURE.md) — stack, request path, authorization, payments, jobs, tests
- [Contributing](CONTRIBUTING.md)
- [Security](SECURITY.md)
- [License](LICENSE) — GNU AGPL-3.0-or-later
- [Trademarks](TRADEMARKS.md)

Copyright (c) 2026 Mark R. Hinkle.
