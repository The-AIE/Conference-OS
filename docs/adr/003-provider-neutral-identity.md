# ADR 003: Provider-neutral identity boundary

- Status: Accepted
- Date: 2026-08-01
- Related: #742, PR #978

## Context

ConferenceOS uses Clerk for authentication, but product authorization code had
grown direct Clerk SDK imports. That coupling made policy tests require provider
mocks and made local form testing depend on real Clerk accounts. Removing auth
during product development would create a second, less-tested security model and
make it easier to ship a bypass accidentally.

## Decision

Keep Clerk as the production authentication provider and put it behind the
server-only `IdentityProvider` interface. Product authorization consumes an
`IdentityActor`; the Clerk adapter alone maps provider objects to that shape.

Use two deliberately different testing mechanisms:

1. Unit tests may inject an in-memory provider made from plain actors. The
   injection API rejects every environment except `NODE_ENV=test` and also
   rejects either production-auth environment signal.
2. Browser-level persona testing uses #742's signed Test Mode. It requires a
   real Clerk admin, is disabled in production, is bound to the activating
   admin, and affects only the explicitly approved public form flows. It never
   replaces the identity used by `requireAdmin`, `requireRole`, or the global
   authorization spine.

Event membership is not embedded in `IdentityActor`. It remains database-backed
and is resolved against the requested `eventId` on each authorization decision.
This prevents stale provider claims and cross-event privilege carryover.

## Security invariants

- Production has no synthetic fallback actor. Missing configuration fails to
  `/setup-required`; missing sessions fail to sign-in or an API 401; unknown or
  mismatched roles fail unauthorized.
- The authenticated subject and resolved actor must have the same id before a
  role gate grants access.
- Clerk production-key validation remains active in the Clerk adapter.
- Test Mode cookies remain signed, short-lived, admin-bound, audited, and
  impossible to enable in production.
- Direct Clerk imports are limited to an explicit adapter/integration allowlist.
  `npm run auth:boundary:check` is enforced in CI and local preflight. This is
  an architectural coupling sensor for literal imports, not a security control;
  authorization must remain fail-closed independently of the sensor.

## Verification strategy

- Policy and guard unit tests use plain `IdentityActor` fixtures.
- Cross-event tests prove membership for one event does not authorize another.
- PR #978's Test Mode suite covers invalid, expired, malformed, tampered, and
  wrong-admin cookies with fail-closed results.
- The protected real-Clerk authorization matrix remains the release/auth-change
  integration lane; the adapter does not replace it.

## Consequences

Provider-specific UI widgets, Clerk middleware, first-admin provisioning, raw
MCP request authentication, and user-management operations remain explicit SDK
boundaries. Remaining legacy imports are allowlisted so they can be migrated in
small, reviewable changes; new product coupling is blocked immediately.
