/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { parseMetaCapiGatewayHosts } from "./meta-capi-gateway";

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
export const SCRIPT_SRC_HOSTS = [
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

const UPLOADTHING_APP_ID_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Resolve this install's exact public UploadThing file host without exposing
 * its token. UploadThing v7 serves files from `<appId>.ufs.sh`; only that
 * public app id is returned and the credential is never logged or emitted.
 */
export function resolveUploadThingFileHost(
  token: string | undefined,
): string | null {
  if (typeof token !== "string") return null;
  const trimmed = token.trim();
  if (!trimmed) return null;

  try {
    const base64 = trimmed.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
    const parsed: unknown = JSON.parse(atob(padded));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    if (typeof record.apiKey !== "string" || !record.apiKey.trim()) return null;
    if (
      !Array.isArray(record.regions) ||
      record.regions.length === 0 ||
      !record.regions.every(
        (region) => typeof region === "string" && region.trim().length > 0,
      )
    ) {
      return null;
    }
    if (typeof record.appId !== "string") return null;
    const appId = record.appId.trim().toLowerCase();
    if (!UPLOADTHING_APP_ID_RE.test(appId)) return null;
    return `${appId}.ufs.sh`;
  } catch {
    return null;
  }
}

const UPLOADTHING_FILE_HOST = resolveUploadThingFileHost(
  process.env.UPLOADTHING_TOKEN,
);

const SENTRY_INGEST_HOSTNAME_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * Host the browser Sentry SDK posts envelopes to, from this install's DSN
 * (#2300). Only the exact DSN host is allowed in connect-src, never a
 * wildcard. Null when no DSN is configured or it is not a plain https URL
 * with a DNS hostname, so an unconfigured install's policy is unchanged.
 */
export function resolveSentryIngestHost(dsn: string | undefined): string | null {
  if (typeof dsn !== "string" || !dsn.trim()) return null;
  try {
    const url = new URL(dsn.trim());
    if (url.protocol !== "https:" || url.port) return null;
    const host = url.hostname.toLowerCase();
    if (!SENTRY_INGEST_HOSTNAME_RE.test(host) || isIPv4Literal(host)) return null;
    return host;
  } catch {
    return null;
  }
}

const SENTRY_INGEST_HOST = resolveSentryIngestHost(
  process.env.NEXT_PUBLIC_SENTRY_DSN || process.env.SENTRY_DSN,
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

/**
 * Organizer-facing rejection when customHeadScripts is not an allowlisted
 * `<script src>` list. Render-time sanitizing is the security boundary;
 * this string is save-path UX only.
 */
export const CUSTOM_HEAD_SCRIPTS_VALIDATION_ERROR =
  "Custom snippets must be <script src> tags from an approved host. Contact support to add a new provider.";

const ALLOWED_CUSTOM_SCRIPT_ATTRS = new Set(["src", "async", "defer"]);

type AllowedExternalScript = {
  src: string;
  async: boolean;
  defer: boolean;
};

const GENERIC_TAG_RE =
  /^<[a-zA-Z][a-zA-Z0-9:-]*(?:\s+[^\s"'>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]*))?)*\s*\/?>/;
const CLOSING_TAG_RE = /^<\/[a-zA-Z][a-zA-Z0-9:-]*\s*>/;

// Elements whose content a real browser never parses as markup at all — raw
// text (textarea, title, style) or RCDATA/inert-by-mode (noscript, when
// scripting is enabled; template, always). Anything that looks like a
// "<script>" tag inside one of these is just text, never a sibling element.
const RAWTEXT_INERT_TAGS = ["template", "textarea", "title", "style", "noscript"];
const RAWTEXT_OPEN_RES = RAWTEXT_INERT_TAGS.map(
  (tag) => new RegExp(`^<${tag}\\b`, "i"),
);
const RAWTEXT_CLOSE_RES = RAWTEXT_INERT_TAGS.map(
  (tag) => new RegExp(`<\\/${tag}\\s*>`, "i"),
);

/**
 * Top-level `<script…>` fragments only, closed or not — never one found
 * inside an HTML comment, inside another tag's attribute value, or inside
 * a raw-text/inert element's content. A naive substring scan for "<script"
 * would reconstruct executable script tags out of text that was never a
 * real element in the source: an organizer's descriptive attribute value
 * (`data-note="<script src=...>"`), a comment they wrote assuming it was
 * inert, or a legacy value inside `<textarea>`/`<title>`/`<style>`/
 * `<noscript>`/`<plaintext>` all contain the literal text without ever
 * being a script element a browser would execute.
 * Used so droppedCount is not silently swallowed for unmatched junk.
 */
function collectScriptFragments(html: string): string[] {
  const fragments: string[] = [];
  let i = 0;
  const n = html.length;
  while (i < n) {
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    // No closing tag reactivates parsing after this — everything remaining
    // is inert text to a real browser.
    if (/^<plaintext\b/i.test(html.slice(i))) break;
    if (/^<script\b/i.test(html.slice(i))) {
      const fromStart = html.slice(i);
      const closed = /^<script\b[^>]*>([\s\S]*?)<\/script\s*>/i.exec(fromStart);
      if (closed) {
        fragments.push(closed[0]);
        i += closed[0].length;
        continue;
      }
      const selfClosing = /^<script\b[^>]*\/>/i.exec(fromStart);
      if (selfClosing) {
        fragments.push(selfClosing[0]);
        i += selfClosing[0].length;
        continue;
      }
      const openOnly = /^<script\b[^>]*>/i.exec(fromStart);
      const taken = openOnly ? openOnly[0] : "<script";
      fragments.push(taken);
      i += taken.length;
      continue;
    }
    const rawtextIdx = RAWTEXT_OPEN_RES.findIndex((re) => re.test(html.slice(i)));
    if (rawtextIdx !== -1) {
      const fromStart = html.slice(i);
      const closeMatch = RAWTEXT_CLOSE_RES[rawtextIdx]!.exec(fromStart);
      i += closeMatch ? closeMatch.index + closeMatch[0].length : fromStart.length;
      continue;
    }
    if (html[i] === "<") {
      const fromStart = html.slice(i);
      const generic = GENERIC_TAG_RE.exec(fromStart) ?? CLOSING_TAG_RE.exec(fromStart);
      if (generic) {
        // Consume the whole tag, including any quoted attribute value, so
        // literal "<script" text inside one is never reached as if it
        // were a sibling element.
        i += generic[0].length;
        continue;
      }
    }
    i += 1;
  }
  return fragments;
}

function parseScriptAttributes(attrStr: string): Record<string, string> | null {
  const attrs: Record<string, string> = {};
  let i = 0;
  const isSpace = (c: string | undefined) => !!c && /\s/.test(c);

  while (i < attrStr.length) {
    while (isSpace(attrStr[i])) i++;
    if (i >= attrStr.length) break;

    const nameStart = i;
    while (i < attrStr.length && /[A-Za-z0-9:_-]/.test(attrStr[i]!)) i++;
    if (i === nameStart) return null;
    const name = attrStr.slice(nameStart, i).toLowerCase();
    if (Object.hasOwn(attrs, name)) return null;

    while (isSpace(attrStr[i])) i++;
    if (attrStr[i] === "=") {
      i++;
      while (isSpace(attrStr[i])) i++;
      if (i >= attrStr.length) return null;
      const quote = attrStr[i];
      if (quote === '"' || quote === "'") {
        i++;
        const valueEnd = attrStr.indexOf(quote, i);
        if (valueEnd === -1) return null;
        attrs[name] = attrStr.slice(i, valueEnd);
        i = valueEnd + 1;
      } else {
        // Unquoted src is an evasion surface; only boolean async/defer.
        if (name === "src") return null;
        const valueStart = i;
        while (i < attrStr.length && !isSpace(attrStr[i])) i++;
        attrs[name] = attrStr.slice(valueStart, i);
      }
    } else {
      attrs[name] = "";
    }
  }
  return attrs;
}

function hostPatternMatches(hostname: string, entry: string): boolean {
  const prefix = "https://";
  if (!entry.startsWith(prefix)) return false;
  const pattern = entry.slice(prefix.length).toLowerCase();
  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(1);
    return hostname.endsWith(suffix) && hostname.length > suffix.length;
  }
  return hostname === pattern;
}

function isAllowedHttpsSrc(
  src: string,
  allowedHosts: readonly string[],
): boolean {
  if (!src || /[\s<>"'\\]/.test(src) || /[\u0000-\u001F]/.test(src)) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  if (url.port !== "" && url.port !== "443") return false;
  const hostname = url.hostname.toLowerCase();
  if (!hostname || isIPv4Literal(hostname) || hostname.includes(":")) {
    return false;
  }
  return allowedHosts.some((entry) => hostPatternMatches(hostname, entry));
}

function parseAllowedExternalScript(
  fragment: string,
  allowedHosts: readonly string[],
): AllowedExternalScript | null {
  const closed =
    /^<script(\s[^>]*)?>([\s\S]*)<\/script\s*>$/i.exec(fragment.trim());
  if (!closed) return null;
  const body = closed[2] ?? "";
  if (body.trim() !== "") return null;

  const attrs = parseScriptAttributes(closed[1] ?? "");
  if (!attrs) return null;

  for (const name of Object.keys(attrs)) {
    if (!ALLOWED_CUSTOM_SCRIPT_ATTRS.has(name)) return null;
  }

  const src = attrs.src;
  if (!src) return null;

  if ("async" in attrs) {
    const value = attrs.async!.trim().toLowerCase();
    if (value !== "" && value !== "async") return null;
  }
  if ("defer" in attrs) {
    const value = attrs.defer!.trim().toLowerCase();
    if (value !== "" && value !== "defer") return null;
  }

  if (!isAllowedHttpsSrc(src, allowedHosts)) return null;
  return {
    src,
    async: Object.hasOwn(attrs, "async"),
    defer: Object.hasOwn(attrs, "defer"),
  };
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

function renderAllowedScript(
  parsed: AllowedExternalScript,
  nonce: string,
): string {
  const asyncAttr = parsed.async ? " async" : "";
  const deferAttr = parsed.defer ? " defer" : "";
  const nonceAttr = nonce ? ` nonce="${nonce}"` : "";
  return `<script src="${escapeAttr(parsed.src)}"${asyncAttr}${deferAttr}${nonceAttr}></script>`;
}

/**
 * Allowlist reconstruction for organizer-provided custom head HTML.
 *
 * Only `<script src="https://ALLOWED-HOST/…" async? defer?></script>`
 * (empty body) from `allowedHosts` (default: SCRIPT_SRC_HOSTS) is kept and
 * stamped with the page nonce. Inline bodies, extra attributes (including
 * a pre-existing nonce=), event handlers, javascript: URLs, unknown hosts,
 * and any other tags are dropped — not passed through unnonced.
 *
 * `injectScriptNonces` is intentionally unchanged (other callers / tests).
 */
export function sanitizeAndNonceCustomHeadScripts(
  html: string,
  nonce: string,
  allowedHosts: readonly string[] = SCRIPT_SRC_HOSTS,
): { safe: string; droppedCount: number } {
  if (!html) return { safe: "", droppedCount: 0 };
  const safeNonce = nonce.replace(/[^A-Za-z0-9+/=_-]/g, "");
  const fragments = collectScriptFragments(html);
  const kept: string[] = [];
  let droppedCount = 0;
  for (const fragment of fragments) {
    const parsed = parseAllowedExternalScript(fragment, allowedHosts);
    if (!parsed) {
      droppedCount += 1;
      continue;
    }
    kept.push(renderAllowedScript(parsed, safeNonce));
  }
  return { safe: kept.join("\n"), droppedCount };
}

/**
 * Save-path check: the whole string must be allowlisted `<script src>`
 * tags (plus whitespace). Mixed or unsafe content is rejected outright —
 * never silently truncated. Null/empty is allowed (clears the field).
 */
export function validateCustomHeadScripts(
  html: string | null | undefined,
  allowedHosts: readonly string[] = SCRIPT_SRC_HOSTS,
): { ok: true } | { ok: false; error: string } {
  if (html == null || html.trim() === "") return { ok: true };
  const fail = {
    ok: false as const,
    error: CUSTOM_HEAD_SCRIPTS_VALIDATION_ERROR,
  };
  if (/javascript\s*:/i.test(html)) return fail;
  if (/\son[a-z]+\s*=/i.test(html)) return fail;

  const fragments = collectScriptFragments(html);
  let remainder = html;
  for (const fragment of fragments) {
    if (!parseAllowedExternalScript(fragment, allowedHosts)) return fail;
    remainder = remainder.replace(fragment, " ");
  }
  if (/<[a-z!/?]/i.test(remainder)) return fail;
  if (remainder.trim() !== "") return fail;
  return { ok: true };
}

/**
 * Remote host sources for CSP `media-src` (after `'self'`). Exported so
 * server components can decide whether a video can play inline without the
 * browser blocking it; see `mediaSrcAllowsUrl`.
 */
export function mediaSrcHostSources(): string[] {
  return [
    // Legacy UploadThing URLs remain supported and already exist in product
    // data. V7 uses one app-specific host; derive that exact origin when the
    // server has valid configuration. The provider-scoped fallback is only
    // for installs whose runtime cannot expose the app id separately.
    "https://utfs.io",
    UPLOADTHING_FILE_HOST
      ? `https://${UPLOADTHING_FILE_HOST}`
      : "https://*.ufs.sh",
    // Sizzle reels are stored in Vercel Blob and play inline in the page
    // (SizzleReelPlayer). Same public-blob host family img-src already trusts.
    "https://*.public.blob.vercel-storage.com",
  ];
}

/**
 * True when the page's CSP `media-src` would let a <video>/<audio> load this
 * URL: a same-origin root-relative path, or an HTTPS URL on a host from
 * `mediaSrcHostSources()`. Anything else (another CDN, another UploadThing
 * tenant when the host is pinned, http, protocol-relative) is false.
 */
export function mediaSrcAllowsUrl(url: string): boolean {
  if (url.startsWith("/") && !url.startsWith("//") && !url.startsWith("/\\")) {
    return true;
  }
  return isAllowedHttpsSrc(url, mediaSrcHostSources());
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
      // #2185: GA4 / Google signals image beacons (g/collect and tag pixels).
      "https://www.google-analytics.com",
      "https://*.google-analytics.com",
      "https://www.google.com",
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
      // Compact YouTube thumbnails in SessionRecordingEmbed (#1911).
      "https://i.ytimg.com",
      ...imageRemoteHostSources(),
      // Clerk serves user avatars from the Frontend API host on custom domains.
      ...withOptionalHost([], clerkFapi, "https"),
    ].join(" "),
    ["media-src", "'self'", ...mediaSrcHostSources()].join(" "),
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
      // #2185: GA4 / Google signals. Regional analytics hosts, www.google.com
      // (g/collect), and the exact DoubleClick stats host. Not *.google.com
      // and not *.doubleclick.net.
      "https://*.google-analytics.com",
      "https://*.analytics.google.com",
      "https://www.google.com",
      "https://stats.g.doubleclick.net",
      "https://*.facebook.com",
      "https://www.facebook.com",
      "https://px.ads.linkedin.com",
      "https://api.dicebear.com",
      "https://vercel.live",
      "https://vitals.vercel-insights.com",
      "https://*.uploadthing.com",
      "https://utfs.io",
      // Browser Sentry envelopes (#2300): this install's exact DSN host only.
      ...withOptionalHost([], SENTRY_INGEST_HOST, "https"),
      // Meta Pixel Conversions API Gateway (#2293): exact env-listed hosts only.
      ...metaCapiGatewayHostSources(),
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
      "https://www.youtube-nocookie.com",
      // Hosted Clerk components (captcha / UI) load from the FAPI origin.
      ...withOptionalHost([], clerkFapi, "https"),
    ].join(" "),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    // #2272: Meta Pixel falls back to a hidden-form POST to /tr/ when an
    // event is too large for its GET beacon. Exact origin only.
    "form-action 'self' https://www.facebook.com",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ];

  return directives.join("; ");
}

/** Permissions-Policy: disable powerful features the app does not need. */
const PERMISSIONS_POLICY =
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
 * Meta Pixel Conversions API Gateway endpoints (#2293). A pixel with a CAPI
 * Gateway posts events from the browser to the gateway host Meta lists in the
 * pixel's signals config (customer-hosted, e.g. `*.run.app`, `*.on.aws`). They
 * are per install, so they come from env, not code: META_CAPI_GATEWAY_HOSTS is
 * a comma-separated list of exact hostnames. Wildcards, IPs, schemes, ports
 * and paths are dropped, so nothing broader than the named hosts is allowed.
 */
export function metaCapiGatewayHostSources(
  raw: string | undefined = process.env.META_CAPI_GATEWAY_HOSTS
): string[] {
  return parseMetaCapiGatewayHosts(raw).hosts.map((h) => `https://${h}`);
}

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
