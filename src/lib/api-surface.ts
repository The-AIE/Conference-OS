/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Catalog real API source paths and exported methods for drift-tested contracts and OpenAPI
 * documentation while keeping handlers authoritative for runtime behavior. User help lives under
 * docs/user/ and GET /api/docs?guide=…, while developer contracts live under docs/api/ and GET
 * /api/docs?manifest=openapi.
 */

import type { ApiScope } from "./api-auth";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";

/**
 * Who the route is for. Used to separate product/integration surfaces from
 * browser helpers and platform plumbing in docs.
 */
export type ApiAudience =
  /** Machine REST under `/api/v1` (API-key scopes). */
  | "public_v1"
  /** Unauthenticated or lightly gated public product endpoints. */
  | "public"
  /** Provider-signed inbound webhooks. */
  | "webhook"
  /** Clerk-session (or session+same-origin) organizer/admin UI helpers. */
  | "session"
  /** Infra / cron / Inngest / OAuth connect plumbing. */
  | "platform"
  /** MCP JSON-RPC surface. */
  | "mcp";

export type ApiAuthKind =
  | "none"
  | "api_key"
  | "api_key_or_checkin_session"
  | "clerk_session"
  | "clerk_admin"
  | "mcp_dual"
  | "stripe_signature"
  | "twilio_signature"
  | "resend_signature"
  | "cron_secret"
  | "cron_or_admin"
  | "invoice_token"
  | "inngest"
  | "rate_limited_public";

export interface ApiOperation {
  method: HttpMethod;
  summary: string;
  /** Required scope when auth is API-key based for this method. */
  scope?: ApiScope;
  auth: ApiAuthKind;
  /** Optional notes that must stay consistent with the handler. */
  notes?: string;
}

export interface ApiRouteEntry {
  /** OpenAPI-style path, e.g. `/api/v1/events/{slug}`. */
  path: string;
  /** Repo-relative route file. */
  source: string;
  audience: ApiAudience;
  operations: ApiOperation[];
  /**
   * When true, HTTP method exports may be re-exported rather than declared
   * with `export async function METHOD` (e.g. Inngest `serve()`).
   */
  reexportedMethods?: boolean;
}

/**
 * Complete inventory of `src/app/api/**` route handlers.
 * Keep sorted by path. Add a row whenever you add a route file.
 */
export const API_SURFACE: readonly ApiRouteEntry[] = [
  // ── Admin (Clerk) ───────────────────────────────────────────────────
  {
    path: "/api/admin/reviews/{id}",
    source: "src/app/api/admin/reviews/[id]/route.ts",
    audience: "session",
    operations: [
      {
        method: "PATCH",
        summary: "Moderate a session review (approve/reject/highlight)",
        auth: "clerk_admin",
      },
      {
        method: "DELETE",
        summary: "Delete a session review",
        auth: "clerk_admin",
      },
    ],
  },
  {
    path: "/api/admin/sessions/{sessionId}/suggest-images",
    source: "src/app/api/admin/sessions/[sessionId]/suggest-images/route.ts",
    audience: "session",
    operations: [
      {
        method: "POST",
        summary: "Suggest AI images for a session",
        auth: "clerk_admin",
      },
    ],
  },

  // Describe the token-authenticated booth lead-capture endpoint.
  {
    path: "/api/booth/leads",
    source: "src/app/api/booth/leads/route.ts",
    audience: "public",
    operations: [
      {
        method: "POST",
        summary:
          "Capture a booth scan lead (device-bound booth staff token auth)",
        auth: "rate_limited_public",
        notes:
          "Bearer / X-Booth-Staff-Token (raw secret; server stores SHA-256 only) + X-Device-Fingerprint. Per-token rate limit 30/min. Offline-replay idempotent via idempotencyKey.",
      },
    ],
  },

  // ── Checkout ────────────────────────────────────────────────────────
  {
    path: "/api/checkout",
    source: "src/app/api/checkout/route.ts",
    audience: "public",
    operations: [
      {
        method: "GET",
        summary: "Create or resume a Stripe Checkout Session for a registration",
        auth: "rate_limited_public",
      },
    ],
  },
  {
    path: "/api/checkout/group",
    source: "src/app/api/checkout/group/route.ts",
    audience: "public",
    operations: [
      {
        method: "GET",
        summary: "Create or resume Stripe Checkout for a group registration",
        auth: "rate_limited_public",
      },
    ],
  },

  // ── Docs / help ─────────────────────────────────────────────────────
  {
    path: "/api/docs",
    source: "src/app/api/docs/route.ts",
    audience: "public",
    operations: [
      {
        method: "GET",
        summary:
          "Help guides, MCP capability manifest, OpenAPI, and API surface inventory",
        auth: "none",
        notes:
          "Query: guide, feature, manifest=mcp|openapi|api. End-user help vs developer manifests share this route.",
      },
    ],
  },

  // ── Event helpers (product) ─────────────────────────────────────────
  {
    path: "/api/events/{eventSlug}/banner",
    source: "src/app/api/events/[eventSlug]/banner/route.ts",
    audience: "public",
    operations: [
      {
        method: "GET",
        summary:
          "Event card banner served as a cacheable image when it is stored as an allowlisted base64 data URI. Published or completed public events only. A missing event or a non-allowlisted banner is 404. A database error is not caught.",
        auth: "none",
        notes:
          "404 when the event is missing, not public, or the stored banner is not a png/jpeg/webp/gif/avif data URI. Cache 300s. No rate limit in the handler.",
      },
    ],
  },
  {
    path: "/api/events/{eventSlug}/media/resources/{accessToken}/download",
    source:
      "src/app/api/events/[eventSlug]/media/resources/[accessToken]/download/route.ts",
    audience: "public",
    operations: [
      {
        method: "GET",
        summary:
          "Tokenized press-kit asset download (#793); re-validates access and redirects to the curated asset URL",
        auth: "rate_limited_public",
      },
    ],
  },
  {
    path: "/api/events/{eventSlug}/notify",
    source: "src/app/api/events/[eventSlug]/notify/route.ts",
    audience: "public",
    operations: [
      {
        method: "POST",
        summary: "Public notify-me / waitlist style notification request",
        auth: "rate_limited_public",
      },
    ],
  },
  {
    path: "/api/events/{eventSlug}/tickets/validate-discount",
    source: "src/app/api/events/[eventSlug]/tickets/validate-discount/route.ts",
    audience: "public",
    operations: [
      {
        method: "GET",
        summary: "Validate a discount code for public registration checkout",
        auth: "rate_limited_public",
      },
    ],
  },

  // ── Health ──────────────────────────────────────────────────────────
  {
    path: "/api/health",
    source: "src/app/api/health/route.ts",
    audience: "public",
    operations: [
      {
        method: "GET",
        summary: "Liveness probe (no DB)",
        auth: "none",
      },
      {
        method: "HEAD",
        summary: "Liveness probe (no body)",
        auth: "none",
      },
    ],
  },
  {
    path: "/api/health/rate-limit",
    source: "src/app/api/health/rate-limit/route.ts",
    audience: "public",
    operations: [
      {
        method: "GET",
        summary: "Rate limiter backend readiness probe (503 when degraded)",
        auth: "none",
      },
    ],
  },

  // Describe signed inbound email delivery into the support desk.
  {
    path: "/api/inbound-email",
    source: "src/app/api/inbound-email/route.ts",
    audience: "webhook",
    operations: [
      {
        method: "POST",
        summary:
          "Resend inbound email → SupportCase (dedupe Message-ID, thread-match, queue routing, CRM link)",
        auth: "resend_signature",
      },
      {
        method: "GET",
        summary: "Support inbound webhook health / configured flags (no secrets)",
        auth: "none",
      },
    ],
  },

  // ── Inngest ─────────────────────────────────────────────────────────
  {
    path: "/api/inngest",
    source: "src/app/api/inngest/route.ts",
    audience: "platform",
    reexportedMethods: true,
    operations: [
      {
        method: "GET",
        summary: "Inngest serve handler",
        auth: "inngest",
      },
      {
        method: "POST",
        summary: "Inngest serve handler",
        auth: "inngest",
      },
      {
        method: "PUT",
        summary: "Inngest serve handler",
        auth: "inngest",
      },
    ],
  },

  // ── Ad integrations OAuth ───────────────────────────────────────────
  {
    path: "/api/integrations/google-ads/callback",
    source: "src/app/api/integrations/google-ads/callback/route.ts",
    audience: "platform",
    operations: [
      { method: "GET", summary: "Google Ads OAuth callback", auth: "clerk_session" },
    ],
  },
  {
    path: "/api/integrations/google-ads/connect",
    source: "src/app/api/integrations/google-ads/connect/route.ts",
    audience: "platform",
    operations: [
      { method: "GET", summary: "Start Google Ads OAuth", auth: "clerk_session" },
    ],
  },
  {
    path: "/api/integrations/google-ads/disconnect",
    source: "src/app/api/integrations/google-ads/disconnect/route.ts",
    audience: "platform",
    operations: [
      { method: "POST", summary: "Disconnect Google Ads", auth: "clerk_session" },
      { method: "GET", summary: "Disconnect Google Ads (GET fallback)", auth: "clerk_session" },
    ],
  },
  {
    path: "/api/integrations/linkedin/callback",
    source: "src/app/api/integrations/linkedin/callback/route.ts",
    audience: "platform",
    operations: [
      { method: "GET", summary: "LinkedIn Ads OAuth callback", auth: "clerk_session" },
    ],
  },
  {
    path: "/api/integrations/linkedin/connect",
    source: "src/app/api/integrations/linkedin/connect/route.ts",
    audience: "platform",
    operations: [
      { method: "GET", summary: "Start LinkedIn Ads OAuth", auth: "clerk_session" },
    ],
  },
  {
    path: "/api/integrations/linkedin/disconnect",
    source: "src/app/api/integrations/linkedin/disconnect/route.ts",
    audience: "platform",
    operations: [
      { method: "POST", summary: "Disconnect LinkedIn Ads", auth: "clerk_session" },
      { method: "GET", summary: "Disconnect LinkedIn Ads (GET fallback)", auth: "clerk_session" },
    ],
  },
  {
    path: "/api/integrations/meta/callback",
    source: "src/app/api/integrations/meta/callback/route.ts",
    audience: "platform",
    operations: [
      { method: "GET", summary: "Meta Ads OAuth callback", auth: "clerk_session" },
    ],
  },
  {
    path: "/api/integrations/meta/connect",
    source: "src/app/api/integrations/meta/connect/route.ts",
    audience: "platform",
    operations: [
      { method: "GET", summary: "Start Meta Ads OAuth", auth: "clerk_session" },
    ],
  },
  {
    path: "/api/integrations/meta/disconnect",
    source: "src/app/api/integrations/meta/disconnect/route.ts",
    audience: "platform",
    operations: [
      { method: "POST", summary: "Disconnect Meta Ads", auth: "clerk_session" },
      { method: "GET", summary: "Disconnect Meta Ads (GET fallback)", auth: "clerk_session" },
    ],
  },

  // ── Invoices ────────────────────────────────────────────────────────
  {
    path: "/api/invoices/{token}/pdf",
    source: "src/app/api/invoices/[token]/pdf/route.ts",
    audience: "public",
    operations: [
      {
        method: "GET",
        summary: "Download invoice PDF by opaque token",
        auth: "invoice_token",
      },
    ],
  },

  // ── MCP ─────────────────────────────────────────────────────────────
  {
    path: "/api/mcp",
    source: "src/app/api/mcp/route.ts",
    audience: "mcp",
    operations: [
      {
        method: "POST",
        summary: "MCP JSON-RPC 2.0 (tools/list, tools/call, initialize)",
        auth: "mcp_dual",
        scope: "mcp",
      },
      {
        method: "GET",
        summary: "MCP endpoint discovery metadata",
        auth: "none",
      },
    ],
  },

  // ── Meetup sync ─────────────────────────────────────────────────────
  // Paths must stay localeCompare-sorted within the catalog.
  {
    path: "/api/meetup/member-sync",
    source: "src/app/api/meetup/member-sync/route.ts",
    audience: "platform",
    operations: [
      {
        method: "POST",
        summary: "Sync linked Meetup members and attendance karma (#279)",
        auth: "cron_or_admin",
      },
      {
        method: "GET",
        summary: "Sync linked Meetup members and attendance karma (GET)",
        auth: "cron_or_admin",
      },
    ],
  },
  {
    path: "/api/meetup/recordings-sync",
    source: "src/app/api/meetup/recordings-sync/route.ts",
    audience: "platform",
    operations: [
      {
        method: "POST",
        summary: "Add Meetup YouTube recordings as past virtual events",
        auth: "cron_or_admin",
      },
      {
        method: "GET",
        summary: "Add Meetup YouTube recordings as past virtual events (GET)",
        auth: "cron_or_admin",
      },
    ],
  },
  {
    path: "/api/meetup/sync",
    source: "src/app/api/meetup/sync/route.ts",
    audience: "platform",
    operations: [
      {
        method: "POST",
        summary: "Trigger Meetup.com sync",
        auth: "cron_or_admin",
      },
      {
        method: "GET",
        summary: "Trigger Meetup.com sync (GET)",
        auth: "cron_or_admin",
      },
    ],
  },

  // Describe MCP OAuth authorization and discovery endpoints.
  {
    path: "/api/oauth/authorize",
    source: "src/app/api/oauth/authorize/route.ts",
    audience: "platform",
    operations: [
      {
        method: "GET",
        summary: "OAuth authorization endpoint — Clerk sign-in and mcpAdmin gate, then explicit consent",
        auth: "clerk_session",
      },
      {
        method: "POST",
        summary: "Approve or deny MCP OAuth with user-bound, expiring request signature and mcpAdmin recheck",
        auth: "clerk_session",
      },
    ],
  },
  {
    path: "/api/oauth/register",
    source: "src/app/api/oauth/register/route.ts",
    audience: "platform",
    operations: [
      {
        method: "POST",
        summary: "Dynamic client registration (RFC 7591) for public PKCE MCP clients",
        auth: "none",
      },
    ],
  },
  {
    path: "/api/oauth/token",
    source: "src/app/api/oauth/token/route.ts",
    audience: "platform",
    operations: [
      {
        method: "POST",
        summary: "Exchange an authorization code + PKCE verifier for an MCP access token",
        auth: "none",
      },
    ],
  },

  // ── OG images ───────────────────────────────────────────────────────
  {
    path: "/api/og/quote-card",
    source: "src/app/api/og/quote-card/route.tsx",
    audience: "public",
    operations: [
      { method: "GET", summary: "Render Open Graph quote card image", auth: "none" },
    ],
  },
  {
    path: "/api/og/speaker-card",
    source: "src/app/api/og/speaker-card/route.tsx",
    audience: "public",
    operations: [
      { method: "GET", summary: "Render Open Graph speaker card image", auth: "none" },
    ],
  },

  // ── Profile ─────────────────────────────────────────────────────────
  {
    path: "/api/profile",
    source: "src/app/api/profile/route.ts",
    audience: "session",
    operations: [
      { method: "GET", summary: "Get current user profile", auth: "clerk_session" },
      { method: "PUT", summary: "Update current user profile", auth: "clerk_session" },
    ],
  },
  {
    path: "/api/profile/meetup",
    source: "src/app/api/profile/meetup/route.ts",
    audience: "session",
    operations: [
      {
        method: "GET",
        summary: "Get current user's Meetup link state (#279)",
        auth: "clerk_session",
      },
      {
        method: "PUT",
        summary: "Update Meetup display consent and profile URL (#279)",
        auth: "clerk_session",
      },
    ],
  },

  // ── Public product helpers ──────────────────────────────────────────
  {
    path: "/api/public/brand",
    source: "src/app/api/public/brand/route.ts",
    audience: "public",
    operations: [
      { method: "GET", summary: "Resolve public brand/theme for a host or event", auth: "none" },
    ],
  },
  {
    path: "/api/public/bug-reports",
    source: "src/app/api/public/bug-reports/route.ts",
    audience: "public",
    operations: [
      {
        method: "POST",
        summary:
          "Signed-out bug or feedback report into the organizer triage inbox (#2341). Rate limited; no screenshot; no GitHub publish.",
        auth: "rate_limited_public",
      },
    ],
  },
  {
    path: "/api/public/contact",
    source: "src/app/api/public/contact/route.ts",
    audience: "public",
    operations: [
      {
        method: "POST",
        summary:
          "Public contact form — durable featured-event support case plus best-effort organizer notification (#1123/#1216)",
        auth: "rate_limited_public",
      },
    ],
  },
  {
    path: "/api/public/custom-domain",
    source: "src/app/api/public/custom-domain/route.ts",
    audience: "public",
    operations: [
      { method: "GET", summary: "Resolve custom domain → event mapping", auth: "none" },
    ],
  },
  {
    path: "/api/public/embed-access",
    source: "src/app/api/public/embed-access/route.ts",
    audience: "public",
    operations: [
      {
        method: "GET",
        summary: "Check embed access policy for a host (not sole authorization)",
        auth: "none",
      },
    ],
  },
  {
    path: "/api/public/next-event",
    source: "src/app/api/public/next-event/route.ts",
    audience: "public",
    operations: [
      {
        method: "GET",
        summary: "Next published public event for sticky countdown",
        auth: "none",
      },
    ],
  },
  {
    path: "/api/public/not-found",
    source: "src/app/api/public/not-found/route.ts",
    audience: "public",
    operations: [
      {
        method: "POST",
        summary: "Report a smart-404 / missing route observation",
        auth: "rate_limited_public",
      },
    ],
  },
  {
    path: "/api/public/quote-card-data",
    source: "src/app/api/public/quote-card-data/route.ts",
    audience: "public",
    operations: [
      { method: "GET", summary: "JSON payload for OG quote card rendering", auth: "none" },
    ],
  },
  {
    path: "/api/public/report-problem",
    source: "src/app/api/public/report-problem/route.ts",
    audience: "public",
    operations: [
      {
        method: "POST",
        summary: "Submit a \"Report a problem\" description (#46a)",
        auth: "rate_limited_public",
      },
    ],
  },
  {
    path: "/api/public/session-card-data",
    source: "src/app/api/public/session-card-data/route.ts",
    audience: "public",
    operations: [
      { method: "GET", summary: "JSON payload for OG session/speaker card", auth: "none" },
    ],
  },

  // ── Push ────────────────────────────────────────────────────────────
  {
    path: "/api/push/subscribe",
    source: "src/app/api/push/subscribe/route.ts",
    audience: "public",
    operations: [
      {
        method: "POST",
        summary: "Register a web-push subscription",
        auth: "rate_limited_public",
      },
      {
        method: "DELETE",
        summary: "Remove a web-push subscription",
        auth: "rate_limited_public",
      },
    ],
  },
  {
    path: "/api/push/vapid-key",
    source: "src/app/api/push/vapid-key/route.ts",
    audience: "public",
    operations: [
      { method: "GET", summary: "Public VAPID key for web-push", auth: "none" },
    ],
  },
  { path: "/api/speaker/sessions/{sessionId}/slides", source: "src/app/api/speaker/sessions/[sessionId]/slides/route.ts", audience: "public", operations: [{ method: "GET", summary: "Download a session slides file", auth: "none" }] },

  // ── Status ──────────────────────────────────────────────────────────
  {
    path: "/api/status",
    source: "src/app/api/status/route.ts",
    audience: "public",
    operations: [
      {
        method: "GET",
        summary: "Readiness / system status (DB + job heartbeat + config)",
        auth: "none",
      },
      {
        method: "HEAD",
        summary: "Readiness probe (status only)",
        auth: "none",
      },
    ],
  },

  // ── Subscribe / track / support ─────────────────────────────────────
  {
    path: "/api/subscribe",
    source: "src/app/api/subscribe/route.ts",
    audience: "public",
    operations: [
      {
        method: "POST",
        summary: "Newsletter subscribe (optional event ESP list)",
        auth: "rate_limited_public",
      },
    ],
  },
  {
    path: "/api/support/chat",
    source: "src/app/api/support/chat/route.ts",
    audience: "public",
    operations: [
      {
        method: "POST",
        summary: "Public AI support chat turn",
        auth: "rate_limited_public",
      },
    ],
  },
  {
    path: "/api/support/csat/{token}",
    source: "src/app/api/support/csat/[token]/route.ts",
    audience: "public",
    operations: [
      {
        method: "GET",
        summary: "One-tap CSAT rating via emailed single-use token",
        auth: "rate_limited_public",
      },
      {
        method: "POST",
        summary: "CSAT comment submission for a rated case",
        auth: "rate_limited_public",
      },
    ],
  },
  {
    path: "/api/track",
    source: "src/app/api/track/route.ts",
    audience: "public",
    operations: [
      { method: "POST", summary: "Lightweight analytics event ingest", auth: "rate_limited_public" },
    ],
  },
  {
    path: "/api/uploadthing",
    source: "src/app/api/uploadthing/route.ts",
    audience: "session",
    operations: [
      {
        method: "GET",
        summary: "UploadThing route-handler config/manifest endpoint",
        auth: "none",
        notes:
          "#972 round 3 review (NIT): this GET is UploadThing's own " +
          "public route manifest — `createRouteHandler`'s GET never " +
          "invokes the file router's `.middleware()`, so no auth of any " +
          "kind (Clerk or otherwise) runs for it. The previous " +
          "`clerk_session` label was stale/incorrect; only POST reaches " +
          "requireEventMemberAction.",
      },
      {
        method: "POST",
        summary:
          "Presign and complete Production Hub task attachment uploads and " +
          "organizer event image uploads (banner/logo/hero)",
        auth: "clerk_session",
        notes:
          "#972 round 3 review (NIT): one POST handler serves two distinct " +
          "phases with different callers/auth. Presign (browser call before " +
          "upload) IS Clerk-gated: the file router's `.middleware()` calls " +
          "requireEventMemberAction — `tasks:manage` for project task " +
          "attachments (#972) and `event:manage` for event images (#1099) — " +
          "an ACTIVE EventMember (OWNER/ADMIN) OR global admin, not " +
          "site-admin-only. Completion (`onUploadComplete`) is a " +
          "server-to-server callback from UploadThing's own infrastructure " +
          "after the file is stored — provider-authenticated (signed by " +
          "UploadThing), not a Clerk session. `clerk_session` here describes " +
          "the presign phase only.",
      },
    ],
  },

  // ── Versioned REST API ──────────────────────────────────────────────
  {
    path: "/api/v1/events",
    source: "src/app/api/v1/events/route.ts",
    audience: "public_v1",
    operations: [
      {
        method: "GET",
        summary: "List events (event-scoped keys only see their event)",
        auth: "api_key",
        scope: "events:read",
      },
      {
        method: "POST",
        summary: "Create an event (system-wide keys only)",
        auth: "api_key",
        scope: "events:write",
        notes: "Event-scoped keys receive 403.",
      },
    ],
  },
  {
    path: "/api/v1/events/{slug}",
    source: "src/app/api/v1/events/[slug]/route.ts",
    audience: "public_v1",
    operations: [
      {
        method: "GET",
        summary:
          "Get event detail (venue, tickets, tracks, published sessions/FAQ, featured session fields)",
        auth: "api_key",
        scope: "events:read",
        notes:
          "Sessions array is empty when schedule is not published (scheduleStatus gate). Sessions include only isPublished=true rows and expose isFeatured/featuredOrder for track widgets.",
      },
      {
        method: "PATCH",
        summary: "Update selected event fields",
        auth: "api_key",
        scope: "events:write",
      },
    ],
  },
  {
    path: "/api/v1/events/{slug}/checkin",
    source: "src/app/api/v1/events/[slug]/checkin/route.ts",
    audience: "public_v1",
    operations: [
      {
        method: "POST",
        summary: "Check in one registration or a batch of scans",
        auth: "api_key_or_checkin_session",
        scope: "checkin:write",
        notes:
          "Bearer path requires checkin:write and a key authorized for the event. Browser path requires same-origin and either Clerk CHECKIN with an active assignment for the server-resolved event or global admin. Only the assignment requirement is waived for global admins.",
      },
      {
        method: "GET",
        summary: "Check-in counts for an event",
        auth: "api_key",
        scope: "checkin:write",
      },
    ],
  },
  {
    path: "/api/v1/events/{slug}/faq",
    source: "src/app/api/v1/events/[slug]/faq/route.ts",
    audience: "public_v1",
    operations: [
      {
        method: "GET",
        summary: "List FAQ items for an event",
        auth: "api_key",
        scope: "faq:read",
      },
      {
        method: "POST",
        summary: "Create a FAQ item",
        auth: "api_key",
        scope: "faq:write",
      },
    ],
  },
  {
    path: "/api/v1/events/{slug}/registrations",
    source: "src/app/api/v1/events/[slug]/registrations/route.ts",
    audience: "public_v1",
    operations: [
      {
        method: "GET",
        summary: "List registrations (filterable, paginated)",
        auth: "api_key",
        scope: "registrations:read",
      },
      {
        method: "POST",
        summary: "Create a registration (respects ticket inventory)",
        auth: "api_key",
        scope: "registrations:write",
      },
    ],
  },
  {
    path: "/api/v1/events/{slug}/rooms",
    source: "src/app/api/v1/events/[slug]/rooms/route.ts",
    audience: "public_v1",
    operations: [
      {
        method: "GET",
        summary: "List rooms for the event venue",
        auth: "api_key",
        scope: "rooms:read",
      },
      {
        method: "POST",
        summary: "Create a room on the event venue",
        auth: "api_key",
        scope: "rooms:write",
        notes: "Requires event.venueId; otherwise 400.",
      },
    ],
  },
  {
    path: "/api/v1/events/{slug}/scholarships",
    source: "src/app/api/v1/events/[slug]/scholarships/route.ts",
    audience: "public_v1",
    operations: [
      {
        method: "GET",
        summary: "List scholarship applications",
        auth: "api_key",
        scope: "scholarships:read",
      },
      {
        method: "POST",
        summary: "Submit a scholarship application",
        auth: "api_key",
        scope: "scholarships:write",
        notes: "Rate-limited; honeypot field `website` pretends success.",
      },
    ],
  },
  {
    path: "/api/v1/events/{slug}/sessions/{id}/reviews",
    source: "src/app/api/v1/events/[slug]/sessions/[id]/reviews/route.ts",
    audience: "public_v1",
    operations: [
      {
        method: "GET",
        summary: "List approved session reviews (public shape; no API key)",
        auth: "none",
        notes:
          "Does not use validateApiKey. Response shape is { reviews, averageRating, count }, not the v1 envelope.",
      },
      {
        method: "POST",
        summary: "Submit a session review (optional Clerk user; rate-limited)",
        auth: "rate_limited_public",
        notes: "Not API-key authenticated. Demo events reject mutations.",
      },
    ],
  },
  {
    path: "/api/v1/events/{slug}/stats",
    source: "src/app/api/v1/events/[slug]/stats/route.ts",
    audience: "public_v1",
    operations: [
      {
        method: "GET",
        summary: "Aggregate event stats (regs, CFP funnel, check-in, tickets)",
        auth: "api_key",
        scope: "events:read",
      },
    ],
  },

  // ── Webhooks ────────────────────────────────────────────────────────
  {
    path: "/api/webhooks/resend",
    source: "src/app/api/webhooks/resend/route.ts",
    audience: "webhook",
    operations: [
      {
        method: "POST",
        summary:
          "Resend delivery webhook (bounce/complaint/suppressed → suppress email prefs + mark BOUNCED)",
        auth: "resend_signature",
      },
      {
        method: "GET",
        summary: "Resend webhook health / configured flag (no secrets)",
        auth: "none",
      },
    ],
  },
  {
    path: "/api/webhooks/stripe",
    source: "src/app/api/webhooks/stripe/route.ts",
    audience: "webhook",
    operations: [
      {
        method: "POST",
        summary: "Stripe webhook (checkout.session.completed → confirm registration)",
        auth: "stripe_signature",
      },
    ],
  },
  {
    path: "/api/webhooks/twilio/sms",
    source: "src/app/api/webhooks/twilio/sms/route.ts",
    audience: "webhook",
    operations: [
      {
        method: "POST",
        summary: "Twilio inbound SMS (STOP → CommPreference opt-out)",
        auth: "twilio_signature",
      },
      {
        method: "GET",
        summary: "Twilio webhook health / discovery",
        auth: "none",
      },
    ],
  },
] as const;

/** Scopes that appear on minted keys / validateApiKey (from ApiScope). */
export const DOCUMENTED_API_SCOPES: readonly ApiScope[] = [
  "events:read",
  "events:write",
  "registrations:read",
  "registrations:write",
  "scholarships:read",
  "scholarships:write",
  "cfp:read",
  "cfp:write",
  "sessions:read",
  "sessions:write",
  "rooms:read",
  "rooms:write",
  "sponsors:read",
  "sponsors:write",
  "comms:read",
  "comms:write",
  "reports:read",
  "faq:read",
  "faq:write",
  "checkin:write",
  "mcp",
];

/**
 * Paths that are often assumed to exist (from stale docs) but do not.
 * Documented explicitly so docs and tests refuse to invent them.
 */
export const NONEXISTENT_V1_PATHS = [
  "/api/v1/events/{slug}/sessions",
  "/api/v1/events/{slug}/cfp",
  "/api/v1/events/{slug}/sponsors",
  "/api/v1/events/{slug}/speakers",
  "/api/v1/events/{slug}/comms",
  "/api/v1/events/{slug}/reports",
  "/api/comms/schedule",
  "/api/reports/daily",
] as const;

function listRoutesByAudience(audience: ApiAudience): ApiRouteEntry[] {
  return API_SURFACE.filter((r) => r.audience === audience);
}

export function getApiSurfaceManifest() {
  const byAudience = {
    public_v1: listRoutesByAudience("public_v1").length,
    public: listRoutesByAudience("public").length,
    webhook: listRoutesByAudience("webhook").length,
    session: listRoutesByAudience("session").length,
    platform: listRoutesByAudience("platform").length,
    mcp: listRoutesByAudience("mcp").length,
  };

  return {
    name: "ConferenceOS HTTP API surface",
    version: "1.0.0",
    generatedFrom: "src/lib/api-surface.ts",
    openapi: "/api/docs?manifest=openapi",
    docs: {
      developer: "docs/api/README.md",
      endUserHelp: "docs/user/",
      mcp: "docs/MCP-RBAC.md",
    },
    counts: {
      routes: API_SURFACE.length,
      operations: API_SURFACE.reduce((n, r) => n + r.operations.length, 0),
      byAudience,
    },
    scopes: DOCUMENTED_API_SCOPES,
    nonexistentPaths: NONEXISTENT_V1_PATHS,
    routes: API_SURFACE.map((route) => ({
      path: route.path,
      source: route.source,
      audience: route.audience,
      methods: route.operations.map((op) => op.method),
      operations: route.operations.map((op) => ({
        method: op.method,
        summary: op.summary,
        auth: op.auth,
        scope: op.scope ?? null,
        notes: op.notes ?? null,
      })),
    })),
  };
}
