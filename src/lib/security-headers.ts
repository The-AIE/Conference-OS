/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { parseFragment } from "parse5";
import type { DefaultTreeAdapterTypes, ParserError } from "parse5";
import { parseMetaCapiGatewayHosts } from "./meta-capi-gateway";
import { trackerCspSources } from "./tracker-hosts";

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

/**
 * Hosts allowed to load scripts (fallback for browsers without strict-dynamic).
 * Tracker hosts are not in this list. They are added by effectiveScriptSrcHosts
 * only for vendors the install has configured.
 */
const SCRIPT_SRC_BEFORE_TRACKERS = [
  "https://*.clerk.accounts.dev",
  "https://*.clerk.com",
  "https://clerk.com",
  "https://challenges.cloudflare.com",
  "https://js.stripe.com",
] as const;

const SCRIPT_SRC_AFTER_TRACKERS = [
  "https://va.vercel-scripts.com",
  "https://vercel.live",
] as const;

export const SCRIPT_SRC_HOSTS = [
  ...SCRIPT_SRC_BEFORE_TRACKERS,
  ...SCRIPT_SRC_AFTER_TRACKERS,
] as const;

/** Base script hosts plus tracker hosts for vendors enabled in `env`. */
export function effectiveScriptSrcHosts(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return [
    ...SCRIPT_SRC_BEFORE_TRACKERS,
    ...trackerCspSources(env).script,
    ...SCRIPT_SRC_AFTER_TRACKERS,
  ];
}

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

/** An accepted script plus the source offset used to restore source order. */
type KeptScript = {
  script: AllowedExternalScript;
  startOffset: number;
};

/** HTML namespace. SVG and MathML `<script>` elements are not this. */
const HTML_NS = "http://www.w3.org/1999/xhtml";

type HtmlNode = DefaultTreeAdapterTypes.ChildNode;
type HtmlElement = DefaultTreeAdapterTypes.Element;
type HtmlParent = DefaultTreeAdapterTypes.ParentNode;

/**
 * NUL and NUL character references are erased or rewritten to U+FFFD before
 * they remain visible on the tree, and `new URL` strips U+0000. A missing
 * error here would accept a script the raw bytes did not spell. Both codes
 * reject the whole fragment.
 */
const NUL_PARSE_ERROR_CODES = new Set([
  "unexpected-null-character",
  "null-character-reference",
]);

/** `src="…"`, `src='…'`, or `SRC = "…"` from the raw attribute span. */
const QUOTED_SRC_RE = /^src\s*=\s*(["'])[\s\S]*\1$/i;

function isTextNode(
  node: HtmlNode,
): node is DefaultTreeAdapterTypes.TextNode {
  return node.nodeName === "#text";
}

function isHtmlElement(node: HtmlNode): node is HtmlElement {
  return (
    node.nodeName !== "#text" &&
    node.nodeName !== "#comment" &&
    node.nodeName !== "#documentType"
  );
}

function spanIsUsable(
  loc: { startOffset: number; endOffset: number },
  length: number,
): boolean {
  return (
    Number.isInteger(loc.startOffset) &&
    Number.isInteger(loc.endOffset) &&
    loc.startOffset >= 0 &&
    loc.endOffset <= length &&
    loc.endOffset > loc.startOffset
  );
}

/**
 * Point errors (start === end) count as inside when the point is in
 * [spanStart, spanEnd). A non-finite offset cannot be placed, so it rejects.
 */
function parserErrorInside(
  error: ParserError,
  span: { startOffset: number; endOffset: number },
): boolean {
  const start = error.startOffset;
  const end = error.endOffset;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return true;
  if (end <= start) {
    return start >= span.startOffset && start < span.endOffset;
  }
  return start < span.endOffset && end > span.startOffset;
}

function rawSrcIsQuoted(
  html: string,
  loc: { startOffset: number; endOffset: number } | undefined,
): boolean {
  if (!loc || !spanIsUsable(loc, html.length)) return false;
  return QUOTED_SRC_RE.test(html.slice(loc.startOffset, loc.endOffset));
}

function scriptBodyIsEmpty(element: HtmlElement): boolean {
  for (const child of element.childNodes) {
    if (!isTextNode(child)) return false;
    if (child.value.trim() !== "") return false;
  }
  return true;
}

function isBooleanFlag(name: "async" | "defer", value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized === "" || normalized === name;
}

function parseCustomHeadFragment(html: string): {
  fragment: DefaultTreeAdapterTypes.DocumentFragment;
  errors: ParserError[];
} {
  const errors: ParserError[] = [];
  const fragment = parseFragment(html, {
    sourceCodeLocationInfo: true,
    // Scripting on: <noscript> content is text, not nested elements.
    scriptingEnabled: true,
    onParseError(error) {
      errors.push(error);
    },
  });
  return { fragment, errors };
}

function fragmentHasDisallowedNul(
  html: string,
  errors: readonly ParserError[],
): boolean {
  if (html.includes("\0")) return true;
  return errors.some((error) => NUL_PARSE_ERROR_CODES.has(error.code));
}

/**
 * Facts the element tree does not keep: parse errors inside the script's
 * source span (duplicate attributes, bad unquoted characters, NUL references)
 * and whether the raw `src` was quoted with `"` or `'`. Missing location
 * info fails closed — an unclosed or self-closing script has no end tag, and
 * a collapsed span cannot prove which errors belong to it.
 */
function scriptRejectedByParserFacts(
  html: string,
  element: HtmlElement,
  errors: readonly ParserError[],
): boolean {
  const loc = element.sourceCodeLocation;
  if (!loc?.endTag || !spanIsUsable(loc, html.length)) return true;
  if (errors.some((error) => parserErrorInside(error, loc))) return true;
  return !rawSrcIsQuoted(html, loc.attrs?.src);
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

function acceptAllowedScript(
  element: HtmlElement,
  html: string,
  errors: readonly ParserError[],
  allowedHosts: readonly string[],
): AllowedExternalScript | null {
  // tagName is already lowercased. Namespace stays SVG/MathML for foreign
  // scripts, which must not be rebuilt as HTML scripts.
  if (element.namespaceURI !== HTML_NS || element.tagName !== "script") {
    return null;
  }
  if (scriptRejectedByParserFacts(html, element, errors)) return null;
  if (!scriptBodyIsEmpty(element)) return null;

  const seen = new Set<string>();
  for (const attr of element.attrs) {
    if (seen.has(attr.name)) return null;
    seen.add(attr.name);
    if (!ALLOWED_CUSTOM_SCRIPT_ATTRS.has(attr.name)) return null;
  }

  const srcAttr = element.attrs.find((attr) => attr.name === "src");
  if (!srcAttr?.value) return null;
  const asyncAttr = element.attrs.find((attr) => attr.name === "async");
  const deferAttr = element.attrs.find((attr) => attr.name === "defer");
  if (asyncAttr && !isBooleanFlag("async", asyncAttr.value)) return null;
  if (deferAttr && !isBooleanFlag("defer", deferAttr.value)) return null;
  if (!isAllowedHttpsSrc(srcAttr.value, allowedHosts)) return null;
  return {
    src: srcAttr.value,
    async: asyncAttr !== undefined,
    defer: deferAttr !== undefined,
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
 * Walk every element. HTML `<script>` candidates are kept or counted as
 * dropped. Other elements are not emitted. Their children are visited so a
 * script inside an ordinary element is still judged — a browser would run
 * it. `<template>` content is a separate fragment on `.content` and is not
 * walked; with scripting enabled, `<noscript>` / textarea / title / style /
 * plaintext children are text, not elements.
 *
 * `kept` is tree order. Foster parenting can move a later element before an
 * earlier one, so the caller sorts by `startOffset` before rendering.
 */
function walkCustomHeadScripts(
  parent: HtmlParent,
  html: string,
  errors: readonly ParserError[],
  allowedHosts: readonly string[],
  kept: KeptScript[],
  state: { droppedCount: number },
  blockAll: boolean,
): void {
  for (const child of parent.childNodes) {
    if (!isHtmlElement(child)) continue;
    if (child.tagName === "script") {
      const parsed = blockAll
        ? null
        : acceptAllowedScript(child, html, errors, allowedHosts);
      const startOffset = child.sourceCodeLocation?.startOffset;
      if (
        parsed &&
        typeof startOffset === "number" &&
        Number.isInteger(startOffset)
      ) {
        kept.push({ script: parsed, startOffset });
      } else {
        state.droppedCount += 1;
      }
      continue;
    }
    if (child.childNodes.length > 0) {
      walkCustomHeadScripts(
        child,
        html,
        errors,
        allowedHosts,
        kept,
        state,
        blockAll,
      );
    }
  }
}

function nodeSourceSpan(
  node: HtmlNode,
  length: number,
): { startOffset: number; endOffset: number } | null {
  const loc = node.sourceCodeLocation;
  if (!loc || !spanIsUsable(loc, length)) return null;
  return loc;
}

/**
 * True when raw bytes sit outside the covered spans. Callers pass accepted
 * script elements only. The fragment parser drops unmatched end tags and
 * `<html>` / `<head>` / `<body>` wrappers without a node and without a parse
 * error, so a tree-only check treats `</script>` as empty and therefore valid.
 */
function rawHasDisallowedRemainder(
  html: string,
  spans: readonly { startOffset: number; endOffset: number }[],
): boolean {
  const covered = new Uint8Array(html.length);
  for (const span of spans) {
    for (let index = span.startOffset; index < span.endOffset; index += 1) {
      covered[index] = 1;
    }
  }
  for (let index = 0; index < html.length; index += 1) {
    if (covered[index]) continue;
    if (html[index]!.trim() !== "") return true;
  }
  return false;
}

function fragmentIsOnlyAllowedScripts(
  parent: HtmlParent,
  html: string,
  errors: readonly ParserError[],
  allowedHosts: readonly string[],
): boolean {
  if (fragmentHasDisallowedNul(html, errors)) return false;
  const spans: { startOffset: number; endOffset: number }[] = [];
  for (const child of parent.childNodes) {
    if (isTextNode(child)) {
      // Decoded whitespace is allowed. Do not cover the raw span: parse5
      // folds a stray end tag into that text node, and the span would hide
      // `</script>` from the remainder check.
      if (child.value.trim() !== "") return false;
      continue;
    }
    if (
      !isHtmlElement(child) ||
      !acceptAllowedScript(child, html, errors, allowedHosts)
    ) {
      return false;
    }
    // A script we would accept but cannot locate cannot prove the raw bytes
    // are only that script.
    const span = nodeSourceSpan(child, html.length);
    if (!span) return false;
    spans.push(span);
  }
  return !rawHasDisallowedRemainder(html, spans);
}

/**
 * Allowlist reconstruction for organizer-provided custom head HTML.
 *
 * The input is parsed with parse5's `parseFragment` (`scriptingEnabled`,
 * source locations, and parse errors). Only an HTML-namespace `<script>`
 * whose attributes are exactly `src` plus boolean `async`/`defer`, whose
 * raw `src` is quoted, whose decoded `src` passes `isAllowedHttpsSrc`, and
 * whose body is empty or whitespace is kept. Output is `renderAllowedScript`
 * from those parsed fields, in source order (`sourceCodeLocation.startOffset`),
 * not tree-walk order. No input text is copied, and the tree is not
 * serialized back to HTML. A parse or walk that throws returns empty output
 * and `droppedCount` 1; a partial keep list is discarded.
 *
 * Known limits:
 * - A raw NUL, or a parse error `unexpected-null-character` /
 *   `null-character-reference` anywhere in the fragment, drops every script.
 *   parse5 removes NUL from the tree, so a tree-only check would keep a
 *   script that had a NUL after it.
 * - Parse errors are enforced per script span. An error outside every script
 *   (other than the NUL class) does not by itself blank a sibling script
 *   that still passes. Validate rejects the sibling's non-script node.
 * - `javascript:` / `on*=` raw scans run on validate only. Entity forms such
 *   as `javascript&#58;` are caught by the decoded URL check, not that scan.
 * - Whitespace-only script bodies are allowed. Nested HTML scripts are
 *   extracted here and rejected by validate because the wrapper remains.
 * - SVG/MathML scripts are not re-emitted. `<template>` content is not walked.
 * - Validate rejects raw non-whitespace that no accepted script span covers.
 *   Text-node spans are not coverage. That includes unmatched end tags folded
 *   into whitespace and `<html>` / `<head>` / `<body>` wrappers, which this
 *   fragment parser drops with no node and no error. Sanitize still rebuilds
 *   an allowlisted script those wrappers contained, and emits nothing for a
 *   bare end tag.
 */
export function sanitizeAndNonceCustomHeadScripts(
  html: string,
  nonce: string,
  allowedHosts: readonly string[] = effectiveScriptSrcHosts(),
): { safe: string; droppedCount: number } {
  if (!html) return { safe: "", droppedCount: 0 };
  const safeNonce = nonce.replace(/[^A-Za-z0-9+/=_-]/g, "");
  try {
    const parsed = parseCustomHeadFragment(html);
    const kept: KeptScript[] = [];
    const state = { droppedCount: 0 };
    walkCustomHeadScripts(
      parsed.fragment,
      html,
      parsed.errors,
      allowedHosts,
      kept,
      state,
      fragmentHasDisallowedNul(html, parsed.errors),
    );
    kept.sort((a, b) => a.startOffset - b.startOffset);
    return {
      safe: kept
        .map((item) => renderAllowedScript(item.script, safeNonce))
        .join("\n"),
      droppedCount: state.droppedCount,
    };
  } catch {
    return { safe: "", droppedCount: 1 };
  }
}

/**
 * Save-path check: the whole string must be allowlisted `<script src>`
 * tags (plus whitespace). Mixed or unsafe content is rejected outright —
 * never silently truncated. Null/empty is allowed (clears the field).
 * A parse or walk that throws cannot be shown safe, so it rejects.
 */
export function validateCustomHeadScripts(
  html: string | null | undefined,
  allowedHosts: readonly string[] = effectiveScriptSrcHosts(),
): { ok: true } | { ok: false; error: string } {
  if (html == null || html.trim() === "") return { ok: true };
  const fail = {
    ok: false as const,
    error: CUSTOM_HEAD_SCRIPTS_VALIDATION_ERROR,
  };
  if (/javascript\s*:/i.test(html)) return fail;
  if (/\son[a-z]+\s*=/i.test(html)) return fail;

  try {
    const parsed = parseCustomHeadFragment(html);
    if (
      !fragmentIsOnlyAllowedScripts(
        parsed.fragment,
        html,
        parsed.errors,
        allowedHosts,
      )
    ) {
      return fail;
    }
  } catch {
    return fail;
  }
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

  const trackers = trackerCspSources();
  const directives: string[] = [
    "default-src 'self'",
    // Nonce + strict-dynamic: Next boot scripts and next/script get the nonce
    // from middleware; trusted scripts may load further script children.
    // Host allowlist remains for older browsers that ignore strict-dynamic.
    // Tracker hosts are included only for vendors this install configured.
    [
      "script-src",
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...withOptionalHost(effectiveScriptSrcHosts(), clerkFapi, "https"),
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
      // Tracker image hosts: only the configured vendors (#389).
      ...trackers.img,
      "https://*.public.blob.vercel-storage.com",
      "https://utfs.io",
      "https://*.ufs.sh",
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
      // Tracker connect hosts: only the configured vendors (#389).
      // GA includes the #2185 signals hosts (regional analytics, www.google.com
      // g/collect, and the exact DoubleClick stats host). Not *.google.com
      // and not *.doubleclick.net.
      ...trackers.connect,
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
      ...trackers.frame,
      "https://vercel.live",
      "https://www.youtube-nocookie.com",
      // Hosted Clerk components (captcha / UI) load from the FAPI origin.
      ...withOptionalHost([], clerkFapi, "https"),
    ].join(" "),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    // #2272: Meta Pixel falls back to a hidden-form POST to /tr/ when an
    // event is too large for its GET beacon. Exact origin, and only when
    // this install enabled Meta.
    ["form-action", "'self'", ...trackers.formAction].join(" "),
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
