/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseMetaCapiGatewayHosts } from "@/lib/meta-capi-gateway";
import {
  buildContentSecurityPolicy,
  buildSecurityHeaders,
  createCspNonce,
  imageRemoteHostSources,
  injectScriptNonces,
  PUBLIC_EVENT_HTML_CACHE,
  PUBLIC_MARKETING_ASSET_CACHE,
  resolveClerkFrontendApiHost,
  resolveUploadThingFileHost,
  resolveSentryIngestHost,
  metaCapiGatewayHostSources,
  SENSITIVE_SURFACE_CACHE,
} from "@/lib/security-headers";

/** Encode a Clerk-style publishable key whose FAPI payload is `<host>$`. */
function clerkPublishableKeyForHost(
  host: string,
  kind: "live" | "test" = "live",
): string {
  const payload = `${host}$`;
  // Node Buffer is fine in vitest (environment: node); matches Clerk base64.
  return `pk_${kind}_${Buffer.from(payload, "utf8").toString("base64")}`;
}

function directive(csp: string, name: string): string {
  const found = csp.split(";").find((d) => d.trim().startsWith(name));
  expect(found, `missing CSP directive ${name}`).toBeDefined();
  return found!.trim();
}

/** #289: the deployment-specific host that used to be hard-coded in img-src. */
const LEGACY_IMAGE_HOST = "allthingsai-org.vercel.app";
const LEGACY_IMAGE_HOST_SOURCE = `https://${LEGACY_IMAGE_HOST}`;

/** Every environment variable src/lib/security-headers.ts reads for the CSP. */
const CSP_ENV_VARS = [
  "IMAGE_REMOTE_HOSTS",
  "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
  "UPLOADTHING_TOKEN",
  "NEXT_PUBLIC_SENTRY_DSN",
  "SENTRY_DSN",
  "META_CAPI_GATEWAY_HOSTS",
] as const;

/**
 * #289 baseline: the CSP emitted at aceb09b4 (unchanged through 9a6ac67a)
 * with nonce `fixedBaselineNonce` and every CSP_ENV_VARS entry set to "".
 * Captured once from that commit's output and checked in as a literal; do
 * not regenerate it from the current code. A later intentional CSP change
 * updates this literal in the same PR.
 */
const BASELINE_CSP_BEFORE_289: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["default-src", ["'self'"]],
  ["script-src", ["'self'", "'nonce-fixedBaselineNonce'", "'strict-dynamic'", "https://*.clerk.accounts.dev", "https://*.clerk.com", "https://clerk.com", "https://challenges.cloudflare.com", "https://js.stripe.com", "https://www.googletagmanager.com", "https://www.google-analytics.com", "https://connect.facebook.net", "https://snap.licdn.com", "https://va.vercel-scripts.com", "https://vercel.live"]],
  ["style-src", ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"]],
  ["img-src", ["'self'", "data:", "blob:", "https://api.dicebear.com", "https://img.clerk.com", "https://*.clerk.com", "https://*.clerk.accounts.dev", "https://www.facebook.com", "https://www.googletagmanager.com", "https://www.google-analytics.com", "https://*.google-analytics.com", "https://www.google.com", "https://*.public.blob.vercel-storage.com", "https://utfs.io", "https://*.ufs.sh", "https://allthingsai-org.vercel.app", "https://images.unsplash.com", "https://i.ytimg.com"]],
  ["media-src", ["'self'", "https://utfs.io", "https://*.ufs.sh", "https://*.public.blob.vercel-storage.com"]],
  ["font-src", ["'self'", "data:", "https://fonts.gstatic.com"]],
  ["connect-src", ["'self'", "https://*.clerk.accounts.dev", "https://*.clerk.com", "https://clerk-telemetry.com", "https://api.stripe.com", "https://www.google-analytics.com", "https://analytics.google.com", "https://www.googletagmanager.com", "https://region1.google-analytics.com", "https://*.google-analytics.com", "https://*.analytics.google.com", "https://www.google.com", "https://stats.g.doubleclick.net", "https://*.facebook.com", "https://www.facebook.com", "https://px.ads.linkedin.com", "https://api.dicebear.com", "https://vercel.live", "https://vitals.vercel-insights.com", "https://*.uploadthing.com", "https://utfs.io", "wss://*.clerk.accounts.dev"]],
  ["frame-src", ["'self'", "https://*.clerk.accounts.dev", "https://*.clerk.com", "https://challenges.cloudflare.com", "https://js.stripe.com", "https://hooks.stripe.com", "https://www.facebook.com", "https://vercel.live", "https://www.youtube-nocookie.com"]],
  ["worker-src", ["'self'", "blob:"]],
  ["object-src", ["'none'"]],
  ["base-uri", ["'self'"]],
  ["form-action", ["'self'", "https://www.facebook.com"]],
  ["frame-ancestors", ["'none'"]],
  ["upgrade-insecure-requests", []],
];

function uploadThingToken(appId: string): string {
  return Buffer.from(
    JSON.stringify({ apiKey: "sk_test", appId, regions: ["sea1"] }),
    "utf8",
  )
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

describe("security headers", () => {
  it("emits the static header set without CSP (CSP is middleware/nonce)", () => {
    const headers = buildSecurityHeaders();
    const map = Object.fromEntries(headers.map((h) => [h.key, h.value]));

    expect(map["X-Content-Type-Options"]).toBe("nosniff");
    expect(map["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(map["Permissions-Policy"]).toContain("camera=()");
    expect(map["X-Frame-Options"]).toBe("DENY");
    expect(map["Strict-Transport-Security"]).toBe(
      "max-age=63072000; includeSubDomains; preload",
    );
    // CSP must not be dual-emitted from next.config (#505).
    expect(map["Content-Security-Policy"]).toBeUndefined();
  });

  it("includes HSTS with preload-ready directives", () => {
    const headers = buildSecurityHeaders();
    const hsts = headers.find((h) => h.key === "Strict-Transport-Security");
    expect(hsts).toBeDefined();
    expect(hsts!.value).toMatch(/max-age=63072000/);
    expect(hsts!.value).toContain("includeSubDomains");
    expect(hsts!.value).toContain("preload");
  });

  it("builds a nonce CSP without script-src unsafe-inline (#505)", () => {
    const nonce = "testNonce+/=Ab12";
    const csp = buildContentSecurityPolicy({ nonce });

    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("https://api.dicebear.com");
    expect(csp).toContain("https://*.clerk.accounts.dev");
    expect(csp).toContain("https://js.stripe.com");
    expect(csp).toContain("https://va.vercel-scripts.com");
    expect(csp).toMatch(/script-src[^;]+'self'/);
    expect(csp).toMatch(
      new RegExp(`script-src[^;]+'nonce-${nonce.replace(/[+/=]/g, "\\$&")}'`),
    );
    expect(csp).toMatch(/script-src[^;]+'strict-dynamic'/);
    // #628: product brand + seed logos are same-origin; do not widen img-src
    // for CloudFront wordmarks or Wikimedia demo sponsor assets.
    // Two-sided: every emitted token must be allowlisted, and every source the
    // product renders must still be present. Membership alone stays green if
    // img-src shrinks to 'self'. Required tokens are the integration-branch
    // list. Per-deploy hosts (IMAGE_REMOTE_HOSTS,
    // Clerk Frontend API) widen the allowlist only.
    const imgSrc = directive(csp, "img-src");
    const required = [
      "'self'",
      "data:",
      "blob:",
      "https://api.dicebear.com",
      "https://img.clerk.com",
      "https://*.clerk.com",
      "https://*.clerk.accounts.dev",
      "https://www.facebook.com",
      "https://www.googletagmanager.com",
      "https://www.google-analytics.com",
      "https://*.google-analytics.com",
      "https://www.google.com",
      "https://*.public.blob.vercel-storage.com",
      "https://utfs.io",
      "https://*.ufs.sh",
      "https://images.unsplash.com",
      "https://i.ytimg.com",
    ];
    const allowed = new Set<string>(["img-src", ...required]);
    for (const host of imageRemoteHostSources()) allowed.add(host);
    const clerkHost = resolveClerkFrontendApiHost(
      process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
    );
    if (clerkHost) allowed.add(`https://${clerkHost}`);
    const tokens = imgSrc.split(/\s+/);
    const unexpected = tokens.filter((token) => !allowed.has(token));
    expect(unexpected).toEqual([]);
    const present = new Set(tokens);
    const missing = required.filter((token) => !present.has(token));
    expect(missing, `img-src missing required sources: ${missing.join(" ")}`).toEqual(
      [],
    );
    expect(imgSrc).not.toContain("upload.wikimedia.org");
    expect(imgSrc).not.toContain("d2xsxph8kpxj0f.cloudfront.net");
    // #289 absence of any "allthingsai" host is not asserted here. This test
    // reads ambient IMAGE_REMOTE_HOSTS, and Clerk, UploadThing, and Sentry
    // hosts are fixed at module load, so a stub after this import cannot
    // clear them. The stubbed check is "hard-codes no allthingsai host".
    expect(csp).toMatch(/img-src[^;]+api\.dicebear\.com/);
    const mediaSrc = directive(csp, "media-src");
    expect(mediaSrc).toContain("'self'");
    expect(mediaSrc).toContain("https://utfs.io");
    expect(mediaSrc).toMatch(/https:\/\/(?:\*|[a-z0-9-]+)\.ufs\.sh/);
    // Sizzle reels live in Vercel Blob and play inline (#2113).
    expect(mediaSrc).toContain("https://*.public.blob.vercel-storage.com");
    expect(mediaSrc).not.toContain("data:");
    expect(mediaSrc).not.toContain("blob:");
    expect(mediaSrc.split(/\s+/)).not.toContain("https:");
    expect(mediaSrc.split(/\s+/)).not.toContain("*");
    expect(csp).toContain("object-src 'none'");

    // Critical: script-src must not reopen XSS via unsafe-inline.
    const scriptSrc = csp.split(";").find((d) => d.trim().startsWith("script-src"));
    expect(scriptSrc).toBeDefined();
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    // style-src may still use unsafe-inline (Tailwind/theme); out of #505 scope.
    expect(csp).toMatch(/style-src[^;]+'unsafe-inline'/);
  });

  it("allows only the exact privacy-enhanced YouTube origin in frame-src (#1902)", () => {
    const csp = buildContentSecurityPolicy({ nonce: "youtubeFrameNonce" });
    const frameSources = directive(csp, "frame-src").split(/\s+/).slice(1);

    expect(directive(csp, "default-src")).toBe("default-src 'self'");
    expect(frameSources).toEqual(
      expect.arrayContaining([
        "'self'",
        "https://*.clerk.accounts.dev",
        "https://*.clerk.com",
        "https://challenges.cloudflare.com",
        "https://js.stripe.com",
        "https://hooks.stripe.com",
        "https://www.facebook.com",
        "https://vercel.live",
      ]),
    );
    expect(
      frameSources.filter(
        (source) => source === "https://www.youtube-nocookie.com",
      ),
    ).toHaveLength(1);
    expect(frameSources.filter((source) => /youtube/i.test(source))).toEqual([
      "https://www.youtube-nocookie.com",
    ]);
    expect(frameSources).not.toContain("https://*.youtube-nocookie.com");
    expect(frameSources).not.toContain("https://*.youtube.com");
    expect(frameSources).not.toContain("https:");
    expect(frameSources).not.toContain("*");
    expect(frameSources).not.toContain("data:");
    expect(frameSources).not.toContain("blob:");
  });

  it("lets Meta Pixel POST to www.facebook.com and nothing broader (#2272)", () => {
    const csp = buildContentSecurityPolicy({ nonce: "formActionNonce" });

    expect(directive(csp, "form-action")).toBe(
      "form-action 'self' https://www.facebook.com",
    );
    // Meta's rotating Lambda/Cloud Run probe hosts stay blocked everywhere.
    expect(csp).not.toMatch(/on\.aws|run\.app/);
  });

  it("rejects empty nonce", () => {
    expect(() => buildContentSecurityPolicy({ nonce: "" })).toThrow(/nonce/i);
  });

  it("createCspNonce returns a non-empty base64-ish string", () => {
    const a = createCspNonce();
    const b = createCspNonce();
    expect(a.length).toBeGreaterThanOrEqual(16);
    expect(b.length).toBeGreaterThanOrEqual(16);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });

  it("injectScriptNonces stamps bare script tags only once", () => {
    const html =
      `<script src="https://example.com/a.js"></script>` +
      `<script>alert(1)</script>` +
      `<script nonce="keep-me">ok</script>` +
      `<SCRIPT type="text/javascript">x</SCRIPT>`;
    const out = injectScriptNonces(html, "abc123");
    expect(out).toContain('<script nonce="abc123" src="https://example.com/a.js">');
    expect(out).toContain('<script nonce="abc123">alert(1)</script>');
    expect(out).toContain('<script nonce="keep-me">ok</script>');
    expect(out).toContain('<script nonce="abc123" type="text/javascript">x</SCRIPT>');
    expect(out.match(/nonce="abc123"/g)?.length).toBe(3);
  });

  it("injectScriptNonces is a no-op for empty inputs", () => {
    expect(injectScriptNonces("", "abc")).toBe("");
    expect(injectScriptNonces("<script>x</script>", "")).toBe("<script>x</script>");
  });

  it("defines CDN-friendly cache policies for public assets and event HTML", () => {
    expect(PUBLIC_MARKETING_ASSET_CACHE).toContain("s-maxage=");
    expect(PUBLIC_MARKETING_ASSET_CACHE).toContain("stale-while-revalidate=");
    expect(PUBLIC_EVENT_HTML_CACHE).toContain("s-maxage=60");
    expect(PUBLIC_EVENT_HTML_CACHE).toContain("stale-while-revalidate=");
    // Sensitive surfaces (confirmation, organizer, auth) stay private.
    expect(SENSITIVE_SURFACE_CACHE).toBe("private, no-store");
    expect(SENSITIVE_SURFACE_CACHE).not.toContain("s-maxage");
  });
});

/**
 * #2185: GA4 with Google signals. connect-src and img-src gain only the
 * hosts the issue lists. Each entry is a CSP host-source, so it matches
 * every path on that origin (including /g/collect). This test checks hosts,
 * not paths.
 */
describe("GA4 Google tag hosts in CSP (#2185)", () => {
  const CONNECT_ADDED = [
    "https://*.google-analytics.com",
    "https://*.analytics.google.com",
    "https://www.google.com",
    "https://stats.g.doubleclick.net",
  ] as const;
  const IMG_ADDED = [
    "https://www.google-analytics.com",
    "https://*.google-analytics.com",
    "https://www.google.com",
  ] as const;
  // Broader Google tag hosts the issue does not allow.
  const NOT_ALLOWED = [
    "https://*.google.com",
    "https://*.g.doubleclick.net",
    "https://*.doubleclick.net",
    "https://google.com",
    "https://pagead2.googlesyndication.com",
    "https://www.googleadservices.com",
    "https://googleads.g.doubleclick.net",
    "https://ad.doubleclick.net",
    "https://www.google.co.uk",
    "http://www.google.com",
  ] as const;

  function sources(csp: string, name: string): string[] {
    return directive(csp, name).split(/\s+/).slice(1);
  }

  it("allows the issue's Google tag hosts once, and no broader Google host", () => {
    const csp = buildContentSecurityPolicy({ nonce: "ga4CspNonce" });
    const connect = sources(csp, "connect-src");
    const img = sources(csp, "img-src");
    const script = sources(csp, "script-src");
    const frame = sources(csp, "frame-src");

    for (const host of CONNECT_ADDED) {
      expect.soft(
        connect.filter((source) => source === host),
        `connect-src must list ${host} exactly once`,
      ).toHaveLength(1);
    }
    for (const host of IMG_ADDED) {
      expect.soft(
        img.filter((source) => source === host),
        `img-src must list ${host} exactly once`,
      ).toHaveLength(1);
    }

    // Hosts that were already allowlisted stay. connect-src keeps the exact
    // GA4 origins; img-src keeps the tag manager pixel host.
    for (const host of [
      "https://www.google-analytics.com",
      "https://analytics.google.com",
      "https://www.googletagmanager.com",
      "https://region1.google-analytics.com",
    ]) {
      expect(connect.filter((source) => source === host)).toHaveLength(1);
    }
    expect(img.filter((source) => source === "https://www.googletagmanager.com")).toHaveLength(1);

    // connect-only hosts stay out of img-src.
    expect(img).not.toContain("https://*.analytics.google.com");
    expect(img).not.toContain("https://analytics.google.com");
    expect(img).not.toContain("https://stats.g.doubleclick.net");
    expect(img).not.toContain("https://region1.google-analytics.com");

    // New hosts stay out of script-src and frame-src. script-src already
    // allowlists the exact https://www.google-analytics.com loader host,
    // which is why that origin is not in this list.
    for (const host of CONNECT_ADDED) {
      expect(script, `script-src must not list ${host}`).not.toContain(host);
      expect(frame, `frame-src must not list ${host}`).not.toContain(host);
    }

    for (const host of NOT_ALLOWED) {
      expect(connect, `connect-src must not list ${host}`).not.toContain(host);
      expect(img, `img-src must not list ${host}`).not.toContain(host);
      expect(script, `script-src must not list ${host}`).not.toContain(host);
      expect(frame, `frame-src must not list ${host}`).not.toContain(host);
    }

    expect(connect).not.toContain("https:");
    expect(connect).not.toContain("*");
    expect(img).not.toContain("https:");
    expect(img).not.toContain("*");
  });
});

describe("UploadThing file host in CSP (#1854 Packet A)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("resolves only a valid app id from a structurally valid token", () => {
    expect(resolveUploadThingFileHost(uploadThingToken("tenant-files"))).toBe(
      "tenant-files.ufs.sh",
    );
    for (const token of [
      undefined,
      "",
      "not-base64-json",
      Buffer.from(JSON.stringify({ appId: "tenant" })).toString("base64"),
      uploadThingToken("evil.example"),
      uploadThingToken("-bad"),
      uploadThingToken("bad-"),
      uploadThingToken("bad_host"),
    ]) {
      expect(resolveUploadThingFileHost(token)).toBeNull();
    }
  });

  it("uses the exact configured v7 app origin without exposing token fields", async () => {
    const token = uploadThingToken("tenant-files");
    vi.stubEnv("UPLOADTHING_TOKEN", token);
    vi.resetModules();
    const { buildContentSecurityPolicy: buildCsp } = await import(
      "@/lib/security-headers"
    );
    const csp = buildCsp({ nonce: "uploadthingExactHost" });
    const mediaSrc = directive(csp, "media-src");

    expect(mediaSrc).toBe(
      "media-src 'self' https://utfs.io https://tenant-files.ufs.sh https://*.public.blob.vercel-storage.com",
    );
    expect(mediaSrc).not.toContain("https://*.ufs.sh");
    expect(csp).not.toContain(token);
    expect(csp).not.toContain("sk_test");
  });

  it("falls back only to the bounded v7 provider host family", async () => {
    vi.stubEnv("UPLOADTHING_TOKEN", "malformed");
    vi.resetModules();
    const { buildContentSecurityPolicy: buildCsp } = await import(
      "@/lib/security-headers"
    );
    const csp = buildCsp({ nonce: "uploadthingBoundedFallback" });
    const mediaSrc = directive(csp, "media-src");

    expect(mediaSrc).toBe(
      "media-src 'self' https://utfs.io https://*.ufs.sh https://*.public.blob.vercel-storage.com",
    );
    expect(mediaSrc).not.toContain("data:");
    expect(mediaSrc).not.toContain("blob:");
    expect(mediaSrc.split(/\s+/)).not.toContain("https:");
    expect(mediaSrc.split(/\s+/)).not.toContain("*");
    expect(mediaSrc).not.toContain("uploadthing.com");
  });
});

describe("Sentry ingest host in CSP connect-src (#2300)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("resolves only the exact https DNS host of a DSN", () => {
    expect(resolveSentryIngestHost("https://abc123@o450.ingest.us.sentry.io/1234")).toBe(
      "o450.ingest.us.sentry.io",
    );
    for (const dsn of [
      undefined,
      "",
      "not a url",
      "http://abc@o1.ingest.sentry.io/1",
      "https://abc@127.0.0.1/1",
      "https://abc@o1.ingest.sentry.io:8443/1",
      "https://abc@localhost/1",
    ]) {
      expect(resolveSentryIngestHost(dsn)).toBeNull();
    }
  });

  it("allows exactly the configured DSN host, never a Sentry wildcard", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://abc123@o450.ingest.us.sentry.io/1234");
    vi.resetModules();
    const { buildContentSecurityPolicy: buildCsp } = await import("@/lib/security-headers");
    const connectSrc = directive(buildCsp({ nonce: "sentryIngestHost" }), "connect-src");

    expect(connectSrc.split(/\s+/)).toContain("https://o450.ingest.us.sentry.io");
    expect(connectSrc).not.toContain("*.sentry.io");
    expect(connectSrc).not.toContain("abc123");
  });

  it("leaves connect-src unchanged when no DSN is configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    vi.stubEnv("SENTRY_DSN", "");
    vi.resetModules();
    const { buildContentSecurityPolicy: buildCsp } = await import("@/lib/security-headers");
    expect(directive(buildCsp({ nonce: "sentryNoDsn" }), "connect-src")).not.toContain("sentry");
  });
});

describe("Meta Conversions API Gateway hosts in CSP connect-src (#2293)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("keeps only exact DNS hostnames", () => {
    expect(
      metaCapiGatewayHostSources(
        " GW-1.us-central1.run.app ,fh-abc.ecs.us-west-2.on.aws,*.run.app,https://x.example.com,10.0.0.1,host:8443,,bad_host.example",
      ),
    ).toEqual(["https://gw-1.us-central1.run.app", "https://fh-abc.ecs.us-west-2.on.aws"]);
    expect(metaCapiGatewayHostSources(undefined)).toEqual([]);
  });

  it("rejects every IP form, and bootstrap rejects exactly what runtime drops", () => {
    for (const ip of ["10.0.0.1", "127.1", "0x7f000001", "2130706433", "[::1]", "::1"]) {
      expect(metaCapiGatewayHostSources(ip)).toEqual([]);
      expect(parseMetaCapiGatewayHosts(ip).rejected).toEqual([ip]);
    }
    const mixed = "gw.example.run.app, 10.0.0.1 ,*.on.aws";
    const parsed = parseMetaCapiGatewayHosts(mixed);
    expect(parsed.hosts).toEqual(["gw.example.run.app"]);
    expect(parsed.rejected).toEqual(["10.0.0.1", "*.on.aws"]);
    expect(metaCapiGatewayHostSources(mixed)).toEqual(["https://gw.example.run.app"]);
  });

  it("cannot inject a new CSP directive or token", () => {
    expect(metaCapiGatewayHostSources("a.example.com; script-src *")).toEqual([]);
    expect(metaCapiGatewayHostSources("a.example.com b.example.com")).toEqual([]);
  });

  it("adds exactly the configured gateway hosts and nothing broader", async () => {
    vi.stubEnv("META_CAPI_GATEWAY_HOSTS", "gw-1.us-central1.run.app,fh-abc.ecs.us-west-2.on.aws");
    vi.resetModules();
    const { buildContentSecurityPolicy: buildCsp } = await import("@/lib/security-headers");
    const tokens = directive(buildCsp({ nonce: "metaCapiHosts" }), "connect-src").split(/\s+/);
    expect(tokens).toContain("https://gw-1.us-central1.run.app");
    expect(tokens).toContain("https://fh-abc.ecs.us-west-2.on.aws");
    expect(tokens.some((t) => t.includes("*.run.app") || t.includes("*.on.aws"))).toBe(false);
  });

  it("leaves connect-src unchanged when unset", async () => {
    vi.stubEnv("META_CAPI_GATEWAY_HOSTS", "");
    vi.resetModules();
    const { buildContentSecurityPolicy: buildCsp } = await import("@/lib/security-headers");
    const connectSrc = directive(buildCsp({ nonce: "metaCapiUnset" }), "connect-src");
    expect(connectSrc).not.toContain("run.app");
    expect(connectSrc).not.toContain("on.aws");
  });
});

describe("resolveClerkFrontendApiHost (#1161)", () => {
  it("decodes a live key whose payload is the FAPI host plus trailing $", () => {
    expect(
      resolveClerkFrontendApiHost(
        clerkPublishableKeyForHost("clerk.example.org", "live"),
      ),
    ).toBe("clerk.example.org");
  });

  it("decodes a test key the same way", () => {
    expect(
      resolveClerkFrontendApiHost(
        clerkPublishableKeyForHost("clerk.example.com", "test"),
      ),
    ).toBe("clerk.example.com");
  });

  it("returns null for absent, empty, or whitespace keys without throwing", () => {
    expect(resolveClerkFrontendApiHost(undefined)).toBeNull();
    expect(resolveClerkFrontendApiHost("")).toBeNull();
    expect(resolveClerkFrontendApiHost("   ")).toBeNull();
  });

  it("returns null for malformed or non-hostname payloads without throwing", () => {
    expect(resolveClerkFrontendApiHost("garbage")).toBeNull();
    expect(resolveClerkFrontendApiHost("pk_live_!!!")).toBeNull();
    expect(resolveClerkFrontendApiHost("pk_live_not-valid-base64@@@")).toBeNull();
    // Valid base64 but not a hostname after strip.
    expect(
      resolveClerkFrontendApiHost(
        `pk_live_${Buffer.from("not a host$", "utf8").toString("base64")}`,
      ),
    ).toBeNull();
    expect(
      resolveClerkFrontendApiHost(
        `pk_live_${Buffer.from("http://evil.example$", "utf8").toString("base64")}`,
      ),
    ).toBeNull();
    expect(
      resolveClerkFrontendApiHost(
        `pk_live_${Buffer.from("1.2.3.4$", "utf8").toString("base64")}`,
      ),
    ).toBeNull();
  });

  it("returns null when the decoded payload lacks the trailing $ delimiter", () => {
    // Valid base64 hostname with no `$` — must not be accepted into CSP.
    const key = `pk_live_${Buffer.from("attacker.example", "utf8").toString("base64")}`;
    expect(resolveClerkFrontendApiHost(key)).toBeNull();
  });

  it("tolerates trailing whitespace after the $ delimiter", () => {
    const key = `pk_live_${Buffer.from("clerk.example.org$\n", "utf8").toString("base64")}`;
    expect(resolveClerkFrontendApiHost(key)).toBe("clerk.example.org");
  });

  it("resolves a synthetic live key to the host encoded in its payload", () => {
    const host = "clerk.example.org";
    expect(
      resolveClerkFrontendApiHost(clerkPublishableKeyForHost(host, "live")),
    ).toBe(host);
  });
});

describe("Clerk custom Frontend API host in CSP (#1161)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("injects the derived host into script-src, img-src, frame-src, and connect-src (https + wss)", async () => {
    const host = "clerk.example.org";
    vi.stubEnv(
      "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
      clerkPublishableKeyForHost(host, "live"),
    );
    vi.resetModules();
    const { buildContentSecurityPolicy: buildCsp } = await import(
      "@/lib/security-headers"
    );
    const nonce = "customDomainNonce+/=";
    const csp = buildCsp({ nonce });

    const httpsHost = `https://${host}`;
    const wssHost = `wss://${host}`;

    expect(directive(csp, "script-src")).toContain(httpsHost);
    expect(directive(csp, "img-src")).toContain(httpsHost);
    expect(directive(csp, "frame-src")).toContain(httpsHost);
    const connect = directive(csp, "connect-src");
    expect(connect).toContain(httpsHost);
    expect(connect).toContain(wssHost);

    // Existing Clerk shared hosts must remain.
    expect(csp).toContain("https://*.clerk.accounts.dev");
    expect(csp).toContain("https://*.clerk.com");
    // Must not reopen XSS surfaces.
    expect(directive(csp, "script-src")).not.toContain("'unsafe-inline'");
    expect(directive(csp, "script-src")).not.toContain("'unsafe-eval'");
  });

  it("is a no-op when the publishable key env var is unset (byte-identical baseline)", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "");
    vi.resetModules();
    const { buildContentSecurityPolicy: buildCsp } = await import(
      "@/lib/security-headers"
    );
    const nonce = "baselineNonce+/=";
    const csp = buildCsp({ nonce });

    // Regression lock: no custom FAPI host tokens and no stray scheme-only tokens.
    expect(csp).not.toContain("clerk.example.org");
    expect(csp).not.toContain("https://undefined");
    expect(csp).not.toMatch(/(?:^|[\s;])https:\/\/(?=[\s;]|$)/);
    expect(csp).not.toMatch(/(?:^|[\s;])wss:\/\/(?=[\s;]|$)/);

    // Shared Clerk allowlist still present (pre-#1161 behavior).
    expect(csp).toContain("https://*.clerk.accounts.dev");
    expect(csp).toContain("https://*.clerk.com");
    expect(csp).toContain("wss://*.clerk.accounts.dev");
    expect(csp).toContain("https://img.clerk.com");

    // Two builds with the same nonce must be byte-identical when env is empty.
    expect(buildCsp({ nonce })).toBe(csp);
  });

  it("does not throw or inject a host when the key is malformed garbage", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "not-a-clerk-key-at-all");
    vi.resetModules();
    const { buildContentSecurityPolicy: buildCsp } = await import(
      "@/lib/security-headers"
    );
    const nonce = "garbageKeyNonce";
    expect(() => buildCsp({ nonce })).not.toThrow();
    const csp = buildCsp({ nonce });
    expect(csp).not.toContain("https://undefined");
    expect(csp).not.toMatch(/(?:^|[\s;])https:\/\/(?=[\s;]|$)/);
    // Shared allowlist unchanged.
    expect(csp).toContain("https://*.clerk.accounts.dev");
  });

  it("does not inject a host when the key payload is a bare hostname without $", async () => {
    const bareHost = "attacker.example";
    vi.stubEnv(
      "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
      `pk_live_${Buffer.from(bareHost, "utf8").toString("base64")}`,
    );
    vi.resetModules();
    const { buildContentSecurityPolicy: buildCsp } = await import(
      "@/lib/security-headers"
    );
    const csp = buildCsp({ nonce: "noDelimiterNonce" });
    expect(csp).not.toContain(bareHost);
    expect(csp).not.toContain(`https://${bareHost}`);
    expect(csp).not.toContain(`wss://${bareHost}`);
    // Shared allowlist still present.
    expect(csp).toContain("https://*.clerk.accounts.dev");
    expect(csp).toContain("https://*.clerk.com");
  });
});

describe("mediaSrcAllowsUrl (#2113)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("allows only URLs the fallback media-src would load", async () => {
    vi.stubEnv("UPLOADTHING_TOKEN", "malformed");
    vi.resetModules();
    const { mediaSrcAllowsUrl } = await import("@/lib/security-headers");
    expect(mediaSrcAllowsUrl("https://abc.public.blob.vercel-storage.com/a.mp4")).toBe(true);
    expect(mediaSrcAllowsUrl("https://utfs.io/f/a.mp4")).toBe(true);
    expect(mediaSrcAllowsUrl("https://any-tenant.ufs.sh/f/a.mp4")).toBe(true);
    expect(mediaSrcAllowsUrl("/media/a.mp4")).toBe(true);
    expect(mediaSrcAllowsUrl("https://cdn.example.com/a.mp4")).toBe(false);
    expect(mediaSrcAllowsUrl("http://abc.public.blob.vercel-storage.com/a.mp4")).toBe(false);
    expect(mediaSrcAllowsUrl("https://abc.public.blob.vercel-storage.com:8443/a.mp4")).toBe(false);
    expect(mediaSrcAllowsUrl("https://evil.com/.ufs.sh/a.mp4")).toBe(false);
    expect(mediaSrcAllowsUrl("https://ufs.sh.evil.com/a.mp4")).toBe(false);
    expect(mediaSrcAllowsUrl("//cdn.example.com/a.mp4")).toBe(false);
    expect(mediaSrcAllowsUrl("/\\cdn.example.com/a.mp4")).toBe(false);
    expect(mediaSrcAllowsUrl("not a url")).toBe(false);
  });

  it("rejects other UploadThing tenants when media-src pins the app host", async () => {
    vi.stubEnv("UPLOADTHING_TOKEN", uploadThingToken("tenant-files"));
    vi.resetModules();
    const { mediaSrcAllowsUrl, buildContentSecurityPolicy: buildCsp } = await import(
      "@/lib/security-headers"
    );
    expect(directive(buildCsp({ nonce: "pinned" }), "media-src")).not.toContain("*.ufs.sh");
    expect(mediaSrcAllowsUrl("https://tenant-files.ufs.sh/f/reel.mp4")).toBe(true);
    expect(mediaSrcAllowsUrl("https://other-tenant.ufs.sh/f/reel.mp4")).toBe(false);
  });
});

describe("CSP img-src without a hard-coded deployment host (#289)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function freshCsp(env: Partial<Record<(typeof CSP_ENV_VARS)[number], string>>, nonce: string) {
    for (const name of CSP_ENV_VARS) vi.stubEnv(name, env[name] ?? "");
    vi.resetModules();
    const mod = await import("@/lib/security-headers");
    return { csp: mod.buildContentSecurityPolicy({ nonce }), mod };
  }

  it("hard-codes no allthingsai host in any directive when CSP env is empty", async () => {
    // freshCsp stubs all six CSP variables to "", resets the module graph,
    // and dynamic-imports the builder. A vi.stubEnv after the static import
    // does not affect hosts computed at module load.
    const { csp } = await freshCsp({}, "noLegacyHostNonce");
    expect(csp).not.toMatch(/allthingsai/i);
  });

  it("removes exactly the legacy host from the baseline and changes nothing else", async () => {
    const { csp } = await freshCsp({}, "fixedBaselineNonce");
    const expected = BASELINE_CSP_BEFORE_289.map(([name, tokens]) => [
      name,
      name === "img-src" ? tokens.filter((t) => t !== LEGACY_IMAGE_HOST_SOURCE) : [...tokens],
    ]);
    // The baseline really contained the legacy host exactly once.
    const baselineImg = BASELINE_CSP_BEFORE_289.find(([name]) => name === "img-src")![1];
    expect(baselineImg.filter((t) => t === LEGACY_IMAGE_HOST_SOURCE)).toHaveLength(1);
    // Compare the whole emitted policy with the literal baseline serialized the
    // same way the module joins it ("; " between directives, " " between
    // tokens). No second CSP parser: a missing, extra or reordered directive or
    // token fails this exact string comparison.
    const serialize = (d: ReadonlyArray<readonly [string, readonly string[]]>) =>
      d.map(([name, tokens]) => [name, ...tokens].join(" ")).join("; ");
    expect(csp).toBe(serialize(expected as Array<[string, string[]]>));
    // And through the existing seam, per directive.
    for (const [name, tokens] of expected) {
      expect(directive(csp, name as string)).toBe([name, ...(tokens as string[])].join(" "));
    }
  });

  it("adds no wildcard source to img-src", async () => {
    const { csp } = await freshCsp({}, "fixedBaselineNonce");
    const wildcards = (tokens: readonly string[]) => tokens.filter((t) => t.includes("*")).sort();
    const baselineImg = BASELINE_CSP_BEFORE_289.find(([name]) => name === "img-src")![1];
    expect(wildcards(directive(csp, "img-src").split(/\s+/).slice(1))).toEqual(
      wildcards(baselineImg),
    );
    expect(directive(csp, "img-src").split(/\s+/)).not.toContain("*");
    expect(directive(csp, "img-src").split(/\s+/)).not.toContain("https://*.vercel.app");
  });

  it("keeps the legacy host's images when a deployment configures IMAGE_REMOTE_HOSTS", async () => {
    const { csp } = await freshCsp({ IMAGE_REMOTE_HOSTS: LEGACY_IMAGE_HOST }, "legacyHostNonce");
    const tokens = directive(csp, "img-src").split(/\s+/);
    expect(tokens.filter((t) => t === LEGACY_IMAGE_HOST_SOURCE)).toHaveLength(1);
  });

  it("normalizes IMAGE_REMOTE_HOSTS edge cases exactly as before", async () => {
    const { mod } = await freshCsp({}, "edgeNonce");
    expect(mod.imageRemoteHostSources("")).toEqual([]);
    expect(
      mod.imageRemoteHostSources(
        `  Cdn.Example.COM , not_a_host, 192.168.1.10, ${LEGACY_IMAGE_HOST.toUpperCase()} ,, images.example.org`,
      ),
    ).toEqual([
      "https://cdn.example.com",
      LEGACY_IMAGE_HOST_SOURCE,
      "https://images.example.org",
    ]);
    // A host listed twice yields one token per entry (no de-duplication).
    expect(mod.imageRemoteHostSources("cdn.example.com,cdn.example.com")).toEqual([
      "https://cdn.example.com",
      "https://cdn.example.com",
    ]);
  });
});
