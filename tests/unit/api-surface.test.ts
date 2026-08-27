/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { NextRequest } from "next/server";
import {
  API_SURFACE,
  DOCUMENTED_API_SCOPES,
  NONEXISTENT_V1_PATHS,
  getApiSurfaceManifest,
  type ApiAuthKind,
} from "../../src/lib/api-surface";
import { buildOpenApiDocument } from "../../src/lib/openapi";
import { GET as docsGet } from "../../src/app/api/docs/route";
import type { ApiScope } from "../../src/lib/api-auth";
import {
  sourceHasMarker,
  type RouteAuthMarker,
} from "../../src/lib/route-auth-inventory";

const ROOT = join(__dirname, "../..");
const API_ROOT = join(ROOT, "src/app/api");

const METHOD_RE =
  /export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE|HEAD)\b/g;
const REEXPORT_RE =
  /export\s+const\s+\{\s*([^}]+)\s*\}\s*=\s*serve\s*\(/;

function walkRouteFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkRouteFiles(full));
      continue;
    }
    if (name === "route.ts" || name === "route.tsx") {
      out.push(full);
    }
  }
  return out;
}

function fileToOpenApiPath(abs: string): string {
  const rel = relative(join(ROOT, "src/app"), abs).replace(/\\/g, "/");
  return (
    "/" +
    rel
      .replace(/\/route\.tsx?$/, "")
      .replace(/\[([^\]]+)\]/g, "{$1}")
  );
}

function methodsInSource(source: string, reexported: boolean | undefined): Set<string> {
  const found = new Set<string>();
  let m: RegExpExecArray | null;
  const re = new RegExp(METHOD_RE.source, "g");
  while ((m = re.exec(source)) !== null) {
    found.add(m[1]);
  }
  if (reexported || found.size === 0) {
    const reexport = source.match(REEXPORT_RE);
    if (reexport) {
      for (const part of reexport[1].split(",")) {
        const name = part.trim();
        if (name) found.add(name);
      }
    }
  }
  return found;
}

describe("API surface catalog (issue #724)", () => {
  it("lists every route file under src/app/api exactly once", () => {
    const files = walkRouteFiles(API_ROOT).map((f) =>
      relative(ROOT, f).replace(/\\/g, "/")
    );
    const catalogSources = API_SURFACE.map((r) => r.source).sort();
    const disk = [...files].sort();
    expect(catalogSources).toEqual(disk);
  });

  it("resolves every catalog source path and matches methods", () => {
    for (const route of API_SURFACE) {
      const abs = join(ROOT, route.source);
      expect(existsSync(abs), `missing ${route.source}`).toBe(true);
      const text = readFileSync(abs, "utf8");
      const onDisk = methodsInSource(text, route.reexportedMethods);
      const catalog = new Set(route.operations.map((op) => op.method));
      expect(
        [...catalog].sort(),
        `methods for ${route.path}`
      ).toEqual([...onDisk].sort());
      expect(fileToOpenApiPath(abs)).toBe(route.path);
    }
  });

  it("keeps paths sorted and unique", () => {
    const paths = API_SURFACE.map((r) => r.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect([...paths].sort((a, b) => a.localeCompare(b))).toEqual(paths);
  });

  it("does not claim nonexistent v1 endpoints", () => {
    const paths = new Set(API_SURFACE.map((r) => r.path));
    for (const ghost of NONEXISTENT_V1_PATHS) {
      expect(paths.has(ghost), ghost).toBe(false);
    }
  });

  it("documents every ApiScope string used by validateApiKey", () => {
    // Importing the type is compile-time; runtime list must stay in sync with
    // the union in api-auth.ts — checked by including known scopes.
    const required: ApiScope[] = [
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
    expect([...DOCUMENTED_API_SCOPES].sort()).toEqual([...required].sort());
  });

  it("OpenAPI paths are exactly the catalog paths", () => {
    const doc = buildOpenApiDocument();
    expect(doc.openapi).toBe("3.1.0");
    const openapiPaths = Object.keys(doc.paths).sort();
    const catalogPaths = API_SURFACE.map((r) => r.path).sort();
    expect(openapiPaths).toEqual(catalogPaths);
    for (const route of API_SURFACE) {
      const item = doc.paths[route.path];
      for (const op of route.operations) {
        expect(item[op.method.toLowerCase()]).toBeDefined();
      }
    }
    for (const ghost of NONEXISTENT_V1_PATHS) {
      expect(doc.paths[ghost]).toBeUndefined();
    }
  });

  it("GET /api/docs serves openapi + api manifests", async () => {
    const openapiRes = await docsGet(
      new NextRequest("http://localhost/api/docs?manifest=openapi")
    );
    expect(openapiRes.status).toBe(200);
    const openapi = await openapiRes.json();
    expect(openapi.openapi).toBe("3.1.0");
    expect(openapi.paths["/api/v1/events"]).toBeDefined();
    expect(openapi.paths["/api/v1/events/{slug}/cfp"]).toBeUndefined();

    const apiRes = await docsGet(
      new NextRequest("http://localhost/api/docs?manifest=api")
    );
    expect(apiRes.status).toBe(200);
    const surface = await apiRes.json();
    expect(surface.counts.routes).toBe(API_SURFACE.length);
    expect(surface.routes.length).toBe(API_SURFACE.length);

    const indexRes = await docsGet(new NextRequest("http://localhost/api/docs"));
    const index = await indexRes.json();
    expect(index.developerApi?.openapiHref).toBe("/api/docs?manifest=openapi");
    expect(index.developerApi?.surfaceHref).toBe("/api/docs?manifest=api");
  });

  it("manifest helper matches catalog counts", () => {
    const m = getApiSurfaceManifest();
    expect(m.counts.routes).toBe(API_SURFACE.length);
    expect(m.counts.operations).toBe(
      API_SURFACE.reduce((n, r) => n + r.operations.length, 0)
    );
  });
});

/**
 * CONVENTIONS.md §8.4: "The `auth` column is enforced. api-surface.test.ts
 * verifies each operation's declared auth kind against handler source
 * (clerk_admin ⇒ requireAdminApi, api_key ⇒ validateApiKey,
 * stripe_signature ⇒ constructEvent, …)."
 *
 * This is a drift-CATCHER that keeps the declared `ApiAuthKind` column from
 * silently diverging from what the handler actually does (a route declared
 * `stripe_signature` while verifying nothing, or `api_key` on a handler that
 * never validates a key). It reuses the string/comment-stripping
 * `sourceHasMarker` from route-auth-inventory so a marker that appears only in
 * a string or comment does NOT count as a real guard. It COMPLEMENTS — does not
 * replace — the per-file route-auth-inventory drift test.
 *
 * SCOPE / SOUNDNESS. Enforcement is deliberately restricted to auth kinds whose
 * presence is provable by a SINGLE, SOUND marker — the marker's presence implies
 * the auth mechanism is actually wired in, and its absence is real drift:
 *   - the three webhook-signature kinds (Batch D core),
 *   - `clerk_admin` / `api_key`  (the marker IS the guard entry point; the two
 *     listed markers per kind are synonyms, so `.some` is correct — either alone
 *     soundly implies the guard, it is not an "any of N different guards" OR),
 *   - `mcp_dual`  (the dedicated dual-auth resolver `resolveMcpAuth`; api-key-only
 *     drift removes it and is caught).
 *
 * Intentionally NOT enforced here (each would admit a false pass this lens cannot
 * soundly rule out — they stay covered by the route-auth-inventory drift test):
 *   - `none` / `rate_limited_public`  — no positive guard to look for.
 *   - `clerk_session`  — OAuth-callback session handling (google-ads / linkedin)
 *     establishes a session through too many call shapes to pin without false
 *     positives.
 *   - `cron_or_admin` / `api_key_or_checkin_session`  — genuine OR of two DIFFERENT
 *     mechanisms; one marker present cannot prove the declared pair still holds.
 *   - `invoice_token`  — a `ticketInvoice.findUnique(` call does not prove the
 *     lookup is gated by the token (it could key on `id`).
 *   - `inngest`  — `serve()` is the framework handler, not an auth guard.
 *
 * KNOWN RESIDUAL (accepted, mirroring route-auth-inventory's documented limits):
 * this is a route/file-level presence check, not per-method AST analysis. On a
 * multi-method route where two methods share an enforced kind and only one loses
 * its guard, the file still contains the marker, so partial per-method drift is
 * not caught here. Closing that needs real CallExpression analysis, out of scope
 * for this batch; the route-auth-inventory file-level test carries the same
 * accepted residual.
 */
const AUTH_KIND_HANDLER_MARKERS: Partial<
  Record<ApiAuthKind, RouteAuthMarker[]>
> = {
  api_key: [
    { text: "validateApiKey", call: true },
    { text: "resolveMcpAuth", call: true },
  ],
  clerk_admin: [
    { text: "requireAdminApi", call: true },
    { text: "requireAdmin", call: true },
  ],
  mcp_dual: [{ text: "resolveMcpAuth", call: true }],
  resend_signature: [{ text: "verifyResendWebhookPayload", call: true }],
  stripe_signature: [{ text: "constructEvent", call: true }],
  twilio_signature: [{ text: "validateTwilioSignature", call: true }],
};

/** True when `kind` is marker-enforced and NO marker appears in `source`. */
function authKindMarkerMissing(kind: ApiAuthKind, source: string): boolean {
  const markers = AUTH_KIND_HANDLER_MARKERS[kind];
  if (!markers) return false; // not marker-enforced
  return !markers.some((marker) => sourceHasMarker(source, marker));
}

describe("API surface §8.4: declared auth kind matches handler source", () => {
  it("every marker-enforced operation's auth kind is actually implemented in its handler", () => {
    const violations: string[] = [];
    let checkedPairs = 0;

    for (const route of API_SURFACE) {
      const abs = join(ROOT, route.source);
      const source = readFileSync(abs, "utf8");
      // The guard lives in the route file shared by its methods, so check each
      // DISTINCT enforced kind declared across the route's operations once.
      const enforcedKinds = new Set<ApiAuthKind>(
        route.operations
          .map((op) => op.auth)
          .filter((kind) => AUTH_KIND_HANDLER_MARKERS[kind])
      );
      for (const kind of enforcedKinds) {
        checkedPairs++;
        if (authKindMarkerMissing(kind, source)) {
          violations.push(`${route.source} declares ${kind} but no marker found`);
        }
      }
    }

    expect(violations).toEqual([]);
    // Guard against a vacuous pass: the sweep must actually have run.
    expect(checkedPairs).toBeGreaterThan(0);
  });

  it("actually exercises the security-critical webhook-signature column", () => {
    // If a refactor ever dropped these declarations from the catalog the sweep
    // above would pass vacuously for them; assert each is present at least once.
    const declaredKinds = new Set<ApiAuthKind>(
      API_SURFACE.flatMap((r) => r.operations.map((op) => op.auth))
    );
    for (const kind of [
      "stripe_signature",
      "twilio_signature",
      "resend_signature",
    ] as const) {
      expect(declaredKinds.has(kind), `no operation declares ${kind}`).toBe(
        true
      );
    }
  });

  // Non-vacuous proof: the sensor genuinely fails on drift. Planted sources,
  // mirroring the route-auth-inventory mutation fixtures.
  it("flags a handler that declares stripe_signature but never calls constructEvent", () => {
    const source = `
export async function POST(request: Request) {
  const body = await request.text();
  return new Response(body);
}
`;
    expect(authKindMarkerMissing("stripe_signature", source)).toBe(true);
  });

  it("does NOT flag a handler that really calls the declared guard", () => {
    const source = `
import { stripe } from "@/lib/stripe";
export async function POST(request: Request) {
  const event = stripe.webhooks.constructEvent(body, sig, secret);
  return Response.json({ received: true, id: event.id });
}
`;
    expect(authKindMarkerMissing("stripe_signature", source)).toBe(false);
  });

  it("does not count a guard that appears only in a comment or string as real", () => {
    const commentOnly = `
export async function POST() {
  // constructEvent() is intentionally not called here
  const note = "constructEvent(";
  return new Response(note);
}
`;
    expect(authKindMarkerMissing("stripe_signature", commentOnly)).toBe(true);
  });

  it("flags mcp_dual drift when dual auth is replaced by API-key-only validation", () => {
    // mcp_dual is pinned to the dedicated dual-auth resolver, so dropping it in
    // favour of a plain validateApiKey call is caught (guards against the
    // composite-kind false pass a broader OR marker set would allow).
    const apiKeyOnly = `
import { validateApiKey } from "@/lib/api-auth";
export async function POST(request: Request) {
  const key = await validateApiKey(request, "mcp");
  return Response.json({ ok: key.ok });
}
`;
    expect(authKindMarkerMissing("mcp_dual", apiKeyOnly)).toBe(true);

    const dualAuth = `
import { resolveMcpAuth } from "@/lib/mcp-auth";
export async function POST(req: Request) {
  const authResult = await resolveMcpAuth(req);
  return Response.json({ ok: authResult.ok });
}
`;
    expect(authKindMarkerMissing("mcp_dual", dualAuth)).toBe(false);
  });

  it("returns no violation for auth kinds that are not marker-enforced", () => {
    // `none` / `rate_limited_public` / `clerk_session` carry no positive marker
    // and must never be reported as drift by this lens.
    expect(authKindMarkerMissing("none", "export async function GET() {}")).toBe(
      false
    );
    expect(
      authKindMarkerMissing(
        "rate_limited_public",
        "export async function GET() {}"
      )
    ).toBe(false);
    expect(
      authKindMarkerMissing("clerk_session", "export async function GET() {}")
    ).toBe(false);
  });
});
