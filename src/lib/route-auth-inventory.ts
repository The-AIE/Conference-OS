/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Default-deny route-auth inventory (CONVENTIONS.md §1.5).
 *
 * Every API route handler under src/app/api must appear here with an explicit
 * guard. The drift test fails if a route file exists but is missing from this
 * map (or the other way around). A new route that is not consciously
 * classified does not merge.
 */

export const ROUTE_AUTH_GUARD_TYPES = [
  "clerk_admin",
  "clerk_session",
  "api_key",
  "stripe_signature",
  "svix_signature",
  "twilio_signature",
  "cron_secret",
  "capability_token",
  "event_password",
  "public",
] as const;

export type RouteAuthGuardType = (typeof ROUTE_AUTH_GUARD_TYPES)[number];

export type RouteAuthMarker = {
  /** Substring to search for after string/template statics, then comments, are stripped. */
  text: string;
  /** When true, require a real call (`name(`) rather than a mention. */
  call?: boolean;
};

/**
 * Source markers the drift test looks for so a declared guard is not just
 * a label. `public` has no required marker.
 */
export const ROUTE_AUTH_GUARD_MARKERS: Record<
  Exclude<RouteAuthGuardType, "public">,
  readonly RouteAuthMarker[]
> = {
  clerk_admin: [
    { text: "requireAdminApi", call: true },
    { text: "requireAdmin", call: true },
  ],
  clerk_session: [
    { text: "getCurrentUser", call: true },
    { text: "getCurrentSubject", call: true },
    { text: "currentUser", call: true },
    { text: "requireEventMemberAction", call: true },
    { text: "requireAuthenticatedActorApi", call: true },
    { text: "auth", call: true },
  ],
  api_key: [
    { text: "validateApiKey", call: true },
    { text: "resolveMcpAuth", call: true },
  ],
  stripe_signature: [{ text: "constructEvent", call: true }],
  svix_signature: [
    { text: "svix-signature" },
    { text: "verifyResendWebhookPayload", call: true },
  ],
  twilio_signature: [
    { text: "validateTwilioSignature", call: true },
    { text: "x-twilio-signature" },
  ],
  cron_secret: [
    { text: "verifyCronSecret", call: true },
    { text: "CRON_SECRET" },
  ],
  capability_token: [
    { text: "isBoothStaffTokenShape", call: true },
    { text: "recordCsatResponse", call: true },
    // Real privileged access in the classified routes is a Prisma
    // member call (`prisma.embedConfig.findUnique(` /
    // `prisma.ticketInvoice.findUnique(`), not a bare identifier or
    // `embedConfig(`/`ticketInvoice(` function call.
    { text: "embedConfig.findUnique", call: true },
    { text: "ticketInvoice.findUnique", call: true },
    { text: "groupOrder.findUnique", call: true },
    // #793: the real check lives in resolveMediaResourcesAccess (token
    // shape + existence + event match + APPROVED + not revoked), called
    // directly in the route file, not inlined as a raw Prisma call here.
    { text: "resolveMediaResourcesAccess", call: true },
  ],
  event_password: [{ text: "requirePublicEventAccess", call: true }],
};

/**
 * Privileged guards that a `public` classification must not actually call.
 * A comment or unused import is not a call.
 */
export const PUBLIC_FORBIDDEN_CALLS = [
  "requireAdminApi",
  "requireAdmin",
  "validateApiKey",
  "resolveMcpAuth",
  "getCurrentUser",
  "getCurrentSubject",
  "currentUser",
  "requireEventMemberAction",
  "requireAuthenticatedActorApi",
  "constructEvent",
  "verifyResendWebhookPayload",
  "validateTwilioSignature",
  "verifyCronSecret",
  "requirePublicEventAccess",
  "requireCheckinOrAdminApi",
  "isBoothStaffTokenShape",
  "recordCsatResponse",
  "embedConfig.findUnique",
  "ticketInvoice.findUnique",
  "groupOrder.findUnique",
] as const;

/**
 * Repo-relative API route path → declared guard.
 * Keep keys sorted. Mixed-method routes use the stricter / more specific
 * guard that actually appears in the handler (e.g. cron+admin → cron_secret).
 */
export const ROUTE_AUTH_INVENTORY: Record<string, RouteAuthGuardType> = {
  "src/app/api/admin/reviews/[id]/route.ts": "clerk_admin",
  "src/app/api/admin/sessions/[sessionId]/suggest-images/route.ts":
    "clerk_admin",
  "src/app/api/booth/leads/route.ts": "capability_token",
  "src/app/api/checkout/group/route.ts": "capability_token",
  "src/app/api/checkout/route.ts": "public",
  "src/app/api/docs/route.ts": "public",
  // Published/completed public events only. No session, key, or token.
  "src/app/api/events/[eventSlug]/banner/route.ts": "public",
  "src/app/api/events/[eventSlug]/media/resources/[accessToken]/download/route.ts":
    "capability_token",
  "src/app/api/events/[eventSlug]/notify/route.ts": "public",
  "src/app/api/events/[eventSlug]/tickets/validate-discount/route.ts":
    "public",
  "src/app/api/health/rate-limit/route.ts": "public",
  "src/app/api/health/route.ts": "public",
  "src/app/api/inbound-email/route.ts": "svix_signature",
  "src/app/api/inngest/route.ts": "public",
  "src/app/api/integrations/google-ads/callback/route.ts": "public",
  "src/app/api/integrations/google-ads/connect/route.ts": "clerk_admin",
  "src/app/api/integrations/google-ads/disconnect/route.ts": "clerk_admin",
  "src/app/api/integrations/linkedin/callback/route.ts": "public",
  "src/app/api/integrations/linkedin/connect/route.ts": "clerk_admin",
  "src/app/api/integrations/linkedin/disconnect/route.ts": "clerk_admin",
  "src/app/api/integrations/meta/callback/route.ts": "public",
  "src/app/api/integrations/meta/connect/route.ts": "clerk_admin",
  "src/app/api/integrations/meta/disconnect/route.ts": "clerk_admin",
  "src/app/api/invoices/[token]/pdf/route.ts": "capability_token",
  "src/app/api/mcp/route.ts": "api_key",
  "src/app/api/meetup/member-sync/route.ts": "cron_secret",
  "src/app/api/meetup/recordings-sync/route.ts": "cron_secret",
  "src/app/api/meetup/sync/route.ts": "cron_secret",
  "src/app/api/oauth/authorize/route.ts": "clerk_session",
  "src/app/api/oauth/register/route.ts": "public",
  "src/app/api/oauth/token/route.ts": "public",
  "src/app/api/og/quote-card/route.tsx": "public",
  "src/app/api/og/speaker-card/route.tsx": "public",
  "src/app/api/profile/meetup/route.ts": "clerk_session",
  "src/app/api/profile/route.ts": "clerk_session",
  "src/app/api/public/brand/route.ts": "public",
  "src/app/api/public/bug-reports/route.ts": "public",
  "src/app/api/public/contact/route.ts": "public",
  "src/app/api/public/custom-domain/route.ts": "public",
  "src/app/api/public/embed-access/route.ts": "capability_token",
  "src/app/api/public/next-event/route.ts": "public",
  "src/app/api/public/not-found/route.ts": "public",
  "src/app/api/public/quote-card-data/route.ts": "public",
  "src/app/api/public/report-problem/route.ts": "public",
  "src/app/api/public/session-card-data/route.ts": "event_password",
  "src/app/api/push/subscribe/route.ts": "clerk_session",
  "src/app/api/push/vapid-key/route.ts": "public",
  "src/app/api/status/route.ts": "public",
  "src/app/api/subscribe/route.ts": "public",
  "src/app/api/support/chat/route.ts": "event_password",
  "src/app/api/support/csat/[token]/route.ts": "capability_token",
  "src/app/api/track/route.ts": "public",
  "src/app/api/uploadthing/route.ts": "public",
  "src/app/api/v1/events/[slug]/checkin/route.ts": "api_key",
  "src/app/api/v1/events/[slug]/faq/route.ts": "api_key",
  "src/app/api/v1/events/[slug]/registrations/route.ts": "api_key",
  "src/app/api/v1/events/[slug]/rooms/route.ts": "api_key",
  "src/app/api/v1/events/[slug]/route.ts": "api_key",
  "src/app/api/v1/events/[slug]/scholarships/route.ts": "api_key",
  "src/app/api/v1/events/[slug]/sessions/[id]/reviews/route.ts":
    "event_password",
  "src/app/api/v1/events/[slug]/stats/route.ts": "api_key",
  "src/app/api/v1/events/route.ts": "api_key",
  "src/app/api/webhooks/resend/route.ts": "svix_signature",
  "src/app/api/webhooks/stripe/route.ts": "stripe_signature",
  "src/app/api/webhooks/twilio/sms/route.ts": "twilio_signature",
};

export function listInventoriedRouteFiles(): string[] {
  return Object.keys(ROUTE_AUTH_INVENTORY).sort((a, b) => a.localeCompare(b));
}

/** Strip // and block comments so a comment is not treated as a guard. */
export function stripJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/**
 * Blank string-literal contents and template-literal *static* text so
 * quoted text is not a call. `${...}` interpolation expressions stay
 * intact — they are executable code the guard-detection regex must see.
 *
 * Quote stripping stays regex-based (a match requires a closer) so a
 * lone `"` inside a regex literal like `/"/` cannot swallow the rest of
 * the file. Template statics are walked separately so interpolations
 * survive.
 */
export function stripJsStringLiterals(source: string): string {
  // A quote immediately after an identifier char is an apostrophe
  // (`Stripe's`, `what's`, `it's`), not a string opener. Matching those
  // as strings before comments are stripped would swallow real code.
  const withoutQuotes = source
    .replace(/(?<![A-Za-z0-9_$])"(?:\\.|[^"\\])*"/g, '""')
    .replace(/(?<![A-Za-z0-9_$])'(?:\\.|[^'\\])*'/g, "''");
  return stripTemplateLiteralStatics(withoutQuotes);
}

function stripTemplateLiteralStatics(source: string): string {
  const n = source.length;
  let out = "";
  let i = 0;

  const stripTemplate = (): void => {
    out += "`";
    i += 1;
    while (i < n) {
      if (source[i] === "\\") {
        i += 2;
        continue;
      }
      if (source[i] === "`") {
        out += "`";
        i += 1;
        return;
      }
      if (source[i] === "$" && source[i + 1] === "{") {
        out += "${";
        i += 2;
        copyInterpolation();
        continue;
      }
      i += 1;
    }
  };

  const copyInterpolation = (): void => {
    let depth = 1;
    while (i < n && depth > 0) {
      const c = source[i];
      if (c === "`") {
        stripTemplate();
        continue;
      }
      if (c === "{") {
        out += c;
        i += 1;
        depth += 1;
        continue;
      }
      if (c === "}") {
        depth -= 1;
        out += "}";
        i += 1;
        continue;
      }
      out += c;
      i += 1;
    }
  };

  while (i < n) {
    if (source[i] === "`") {
      stripTemplate();
      continue;
    }
    out += source[i];
    i += 1;
  }
  return out;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// SCOPE: this is a drift-catcher for accidental route misclassification via
// regex-based guard detection, not a full static analyzer. It strips
// string-literal / template-literal *static* text first, then comments,
// before matching (interpolation expressions stay intact) and knows the
// guard-call vocabulary listed in PUBLIC_FORBIDDEN_CALLS above. A
// sufficiently adversarial rename, re-export, or call-through-a-variable
// could still evade it -- closing that completely requires real AST
// CallExpression analysis, which is out of scope for this batch. Known
// residual gaps, accepted 2026-08-13 (#1327 rounds 3-5): call-expression
// aliasing (e.g. `const guard = requireAdminApi; guard()`); optional-
// chaining calls (`requireAdminApi?.()`); regex literals; computed
// member access (`prisma["embedConfig"].findUnique()`); unmatched quotes
// inside comments pairing with a later string; identifier-adjacent quotes
// treated as non-string (e.g. `void"requireAdminApi("`) and non-ASCII
// possessives (e.g. `José's`) escaping the possessive-apostrophe check.
// Cross-vendor review confirmed no live route currently exploits any of
// these (all protected routes have real matching calls; all public routes
// have no forbidden calls) -- closed as a documented residual, not a bug.
export function sourceHasMarker(
  source: string,
  marker: RouteAuthMarker
): boolean {
  const stripped = stripJsComments(stripJsStringLiterals(source));
  if (marker.call) {
    return new RegExp(
      String.raw`\b${escapeRegExp(marker.text)}\s*\(`
    ).test(stripped);
  }
  return stripped.includes(marker.text);
}

export type InventoryViolation = {
  path: string;
  reason: string;
};

/**
 * Sensor used by the drift test. Accepts an arbitrary inventory + source
 * map so planted fixtures can prove the check actually fails.
 */
export function collectInventoryViolations(
  inventory: Record<string, RouteAuthGuardType>,
  sources: Record<string, string>
): InventoryViolation[] {
  const violations: InventoryViolation[] = [];
  const allowed = new Set<string>(ROUTE_AUTH_GUARD_TYPES);

  for (const [path, guard] of Object.entries(inventory)) {
    if (!allowed.has(guard)) {
      violations.push({ path, reason: `unknown guard ${guard}` });
      continue;
    }
    const source = sources[path];
    if (source === undefined) {
      violations.push({ path, reason: "missing source for inventoried path" });
      continue;
    }
    if (guard === "public") {
      for (const name of PUBLIC_FORBIDDEN_CALLS) {
        if (sourceHasMarker(source, { text: name, call: true })) {
          violations.push({
            path,
            reason: `classified public but calls ${name}(`,
          });
        }
      }
      continue;
    }
    const markers = ROUTE_AUTH_GUARD_MARKERS[guard];
    const hit = markers.some((marker) => sourceHasMarker(source, marker));
    if (!hit) {
      const labels = markers
        .map((marker) => (marker.call ? `${marker.text}(` : marker.text))
        .join(", ");
      violations.push({
        path,
        reason: `declared ${guard} but none of ${labels} appear as a real guard`,
      });
    }
  }
  return violations;
}
