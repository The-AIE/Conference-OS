/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Standard security headers for ConferenceOS responses.
 *
 * CSP is intentionally allowlist-based for known third parties (Clerk, Stripe,
 * analytics pixels, Dicebear demo avatars, Google Fonts, Vercel, UploadThing)
 * so public pages keep working without `'unsafe-eval'` in production.
 *
 * script-src uses a per-request nonce (set in middleware) instead of
 * `'unsafe-inline'` so Next.js boot scripts and `next/script` tags can run
 * while blocking untrusted inline XSS (#505).
 */

export type SecurityHeader = { key: string; value: string };

/** Request header middleware sets so Server Components can read the nonce. */
export const CSP_NONCE_HEADER = "x-nonce";

export type ContentSecurityPolicyOptions = {
  /**
   * Per-request script nonce (base64). Required for HTML document responses.
   * When present, script-src uses `'nonce-…'` + `'strict-dynamic'` and never
   * `'unsafe-inline'`.
   */
  nonce: string;
};

/**
 * Edge-safe IPv4 literal check (no `node:net`). Defined early so the Clerk
 * Frontend API host resolver can use it at module load (#1161).
 *
 * Deliberately treats leading-zero octets ("01.02.03.04") as IP-like too:
 * different URL/fetch implementations disagree on decimal vs. octal
 * interpretation, so the safe default is to exclude the ambiguous form
 * rather than risk one of them resolving it as a real IP.
 */
function isIPv4Literal(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

/** Hosts allowed to load scripts (fallback for browsers without strict-dynamic). */
const SCRIPT_SRC_HOSTS = [
  "https://*.clerk.accounts.dev",
  "https://*.clerk.com",
  "https://clerk.com",
  "https://challenges.cloudflare.com",
  "https://js.stripe.com",
  "https://www.googletagmanager.com",
  "https://www.google-analytics.com",
  "https://connect.facebook.net",
  "https://snap.licdn.com",
  "https://va.vercel-scripts.com",
  "https://vercel.live",
] as const;

/**
 * Hostname shape for Clerk Frontend API hosts derived from the publishable key
 * (#1161). Same character class as imageRemoteHostSources — labels + dots only.
 */
const CLERK_FAPI_HOSTNAME_RE =
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/**
 * Decode the Clerk Frontend API hostname from a publishable key.
 *
 * Clerk keys are `pk_live_<base64>` / `pk_test_<base64>`; the decoded payload is
 * the FAPI host plus a trailing `$` (e.g. `clerk.allthingsai.org$`). Returns
 * null when the key is absent, empty, or malformed — never throws.
 *
 * Used so install-specific custom domains (not covered by `*.clerk.com` /
 * `*.clerk.accounts.dev`) are allowlisted in CSP without hardcoding one org.
 */
export function resolveClerkFrontendApiHost(
  publishableKey: string | undefined,
): string | null {
  if (typeof publishableKey !== "string") return null;
  const trimmed = publishableKey.trim();
  if (!trimmed) return null;

  const match = /^pk_(?:live|test)_(.+)$/.exec(trimmed);
  if (!match?.[1]) return null;

  let decoded: string;
  try {
    // Edge-safe: atob is available on Vercel Edge and modern Node.
    decoded = atob(match[1]);
  } catch {
    return null;
  }

  // Payload is `<hostname>$` (or occasionally with whitespace). Require the
  // trailing `$` delimiter so a bare hostname cannot be injected into CSP;
  // trim first so trailing whitespace after the marker still works, then strip.
  const trimmedPayload = decoded.trim();
  if (!trimmedPayload.endsWith("$")) return null;
  const host = trimmedPayload.slice(0, -1).trim().toLowerCase();
  if (!host || host.includes("/") || host.includes(":") || host.includes(" ")) {
    return null;
  }
  if (!CLERK_FAPI_HOSTNAME_RE.test(host)) return null;
  if (isIPv4Literal(host)) return null;
  return host;
}

/**
 * Install Clerk FAPI host from the publishable key, resolved once at module
 * load. No-op (null) when the env var is absent or unusable — never emits
 * `https://undefined` or a bare `https://`.
 */
const CLERK_FRONTEND_API_HOST = resolveClerkFrontendApiHost(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
);

/** Append `scheme://host` when host is set and not already present. */
function withOptionalHost(
  sources: readonly string[],
  host: string | null,
  scheme: "https" | "wss",
): string[] {
  if (!host) return [...sources];
  const entry = `${scheme}://${host}`;
  if (sources.includes(entry)) return [...sources];
  return [...sources, entry];
}

/**
 * Cryptographically random CSP nonce for one request.
 * Edge-safe (no Node `Buffer`).
 */
export function createCspNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

/**
 * Best-effort: stamp `nonce="…"` on bare `<script>` tags in organizer-provided
 * custom head HTML so first-party snippets still execute under nonce CSP.
 *
 * Residual gaps (document in #505 PR, not silent):
 * - Does not rewrite event-handler attributes (`onclick=…`) or javascript: URLs.
 * - Scripts that the organizer injects later without inheriting the nonce chain
 *   (and without `strict-dynamic` parentage) will be blocked.
 * - Non-script third-party widgets may need host allowlist updates separately.
 */
export function injectScriptNonces(html: string, nonce: string): string {
  if (!html || !nonce) return html;
  // Nonces are base64 from createCspNonce(); still strip attribute-breaking chars.
  const safe = nonce.replace(/[^A-Za-z0-9+/=_-]/g, "");
  if (!safe) return html;
  // Skip tags that already declare a nonce.
  return html.replace(
    /<script(?![^>]*\bnonce\s*=)(\s|>)/gi,
    (_match, tail: string) =>
      tail.startsWith(">")
        ? `<script nonce="${safe}">`
        : `<script nonce="${safe}" `,
  );
}

/** Content-Security-Policy value for HTML/document responses (nonce required). */
export function buildContentSecurityPolicy(
  options: ContentSecurityPolicyOptions,
): string {
  const { nonce } = options;
  if (!nonce) {
    throw new Error("buildContentSecurityPolicy requires a non-empty nonce");
  }

  // Custom Clerk Frontend API domain (#1161): derived once at module load from
  // NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY. Null when unset/malformed — no-op.
  const clerkFapi = CLERK_FRONTEND_API_HOST;

  const directives: string[] = [
    "default-src 'self'",
    // Nonce + strict-dynamic: Next boot scripts and next/script get the nonce
    // from middleware; trusted scripts may load further script children.
    // Host allowlist remains for older browsers that ignore strict-dynamic.
    [
      "script-src",
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...withOptionalHost(SCRIPT_SRC_HOSTS, clerkFapi, "https"),
    ].join(" "),
    // Tailwind + runtime theme style tags need 'unsafe-inline'.
    // (style-src is out of scope for #505; script-src is the XSS priority.)
    [
      "style-src",
      "'self'",
      "'unsafe-inline'",
      "https://fonts.googleapis.com",
    ].join(" "),
    [
      "img-src",
      "'self'",
      "data:",
      "blob:",
      "https://api.dicebear.com",
      "https://img.clerk.com",
      "https://*.clerk.com",
      "https://*.clerk.accounts.dev",
      "https://www.facebook.com",
      "https://www.googletagmanager.com",
      "https://*.public.blob.vercel-storage.com",
      "https://utfs.io",
      "https://*.ufs.sh",
      // All Things AI's legacy static asset host (sponsor logos, event
      // feature images migrated from the pre-ConferenceOS site). Never
      // allowlisted, so every image served from it — sponsor grid, past-event
      // thumbnails — silently failed to load. One org's own asset host, not a
      // general *.vercel.app pattern (that would allow images from any
      // Vercel-hosted app).
      "https://allthingsai-org.vercel.app",
      "https://images.unsplash.com",
      ...imageRemoteHostSources(),
      // Clerk serves user avatars from the Frontend API host on custom domains.
      ...withOptionalHost([], clerkFapi, "https"),
    ].join(" "),
    [
      "font-src",
      "'self'",
      "data:",
      "https://fonts.gstatic.com",
    ].join(" "),
    [
      "connect-src",
      "'self'",
      "https://*.clerk.accounts.dev",
      "https://*.clerk.com",
      "https://clerk-telemetry.com",
      "https://api.stripe.com",
      "https://www.google-analytics.com",
      "https://analytics.google.com",
      "https://www.googletagmanager.com",
      "https://region1.google-analytics.com",
      "https://*.facebook.com",
      "https://www.facebook.com",
      "https://px.ads.linkedin.com",
      "https://api.dicebear.com",
      "https://vercel.live",
      "https://vitals.vercel-insights.com",
      "https://*.uploadthing.com",
      "https://utfs.io",
      "wss://*.clerk.accounts.dev",
      // Custom FAPI: HTTPS API calls + Clerk client websocket.
      ...withOptionalHost([], clerkFapi, "https"),
      ...withOptionalHost([], clerkFapi, "wss"),
    ].join(" "),
    [
      "frame-src",
      "'self'",
      "https://*.clerk.accounts.dev",
      "https://*.clerk.com",
      "https://challenges.cloudflare.com",
      "https://js.stripe.com",
      "https://hooks.stripe.com",
      "https://www.facebook.com",
      "https://vercel.live",
      // Hosted Clerk components (captcha / UI) load from the FAPI origin.
      ...withOptionalHost([], clerkFapi, "https"),
    ].join(" "),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ];

  return directives.join("; ");
}

/** Permissions-Policy: disable powerful features the app does not need. */
export const PERMISSIONS_POLICY =
  "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=(), interest-cohort=()";

/**
 * Static security headers applied via next.config `headers()`.
 *
 * Content-Security-Policy is intentionally omitted here: a second CSP from
 * next.config would combine with the middleware CSP (browsers enforce every
 * policy), which would break nonce-only script-src. CSP is set per-request in
 * middleware (#505). HSTS and other transport headers stay here (#501).
 */
/**
 * Per-install image asset hosts (#1100, #1116).
 *
 * The same `IMAGE_REMOTE_HOSTS` list that widens next/image's
 * `remotePatterns` must also widen CSP `img-src`, because they are two
 * independent allowlists: remotePatterns decides what the optimizer will
 * fetch server-side, while img-src decides what the browser will render.
 * Satisfying only the first produces a page that serves HTTP 200 for every
 * image and still shows none of them — which is exactly what shipped to
 * events.allthingsai.org, where 174 speaker headshots and 84 sponsor logos
 * were blocked client-side.
 *
 * Validation mirrors next.config.ts deliberately: lowercase, hostname shape
 * only, and no bare IP literals.
 *
 * Deliberately does NOT import `isIP` from `node:net` — this module is
 * pulled in by src/middleware.ts, which runs on the Vercel Edge runtime,
 * where Node's `net` module is unavailable. next.config.ts runs in Node at
 * build time and can use the real `isIP`; this Edge-safe check only needs
 * to catch IPv4 dotted-quad literals, since the hostname regex above already
 * rejects IPv6 (colons aren't in the allowed character set).
 *
 * `isIPv4Literal` is defined near the top of this module (shared with the
 * Clerk FAPI host resolver).
 */
export function imageRemoteHostSources(
  raw: string | undefined = process.env.IMAGE_REMOTE_HOSTS
): string[] {
  return (raw ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) =>
      /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h)
    )
    .filter((h) => !isIPv4Literal(h))
    .map((h) => `https://${h}`);
}

export function buildSecurityHeaders(): SecurityHeader[] {
  return [
    {
      key: "X-Content-Type-Options",
      value: "nosniff",
    },
    {
      key: "Referrer-Policy",
      value: "strict-origin-when-cross-origin",
    },
    {
      key: "Permissions-Policy",
      value: PERMISSIONS_POLICY,
    },
    {
      key: "X-Frame-Options",
      value: "DENY",
    },
    {
      key: "Strict-Transport-Security",
      value: "max-age=63072000; includeSubDomains; preload",
    },
  ];
}

/** CDN-friendly cache for public marketing static files under /public. */
export const PUBLIC_MARKETING_ASSET_CACHE =
  "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400";

/**
 * CDN cache for public, signed-out event HTML.
 * Browsers may revalidate; shared caches keep a short fresh window.
 *
 * Sensitive surfaces (confirmation, /me, register, organizer, auth APIs)
 * are excluded from next.config path rules and get private,no-store from
 * middleware when personalization cookies (cos_evt_access_*, cos-demo-session)
 * or transactional query params are present.
 */
export const PUBLIC_EVENT_HTML_CACHE =
  "public, s-maxage=60, stale-while-revalidate=300";

/** Explicit private no-store for confirmation / organizer / auth surfaces. */
export const SENSITIVE_SURFACE_CACHE = "private, no-store";
