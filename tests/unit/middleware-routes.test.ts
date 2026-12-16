/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { NextRequest } from "next/server";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { DEMO_SESSION_COOKIE } from "../../src/lib/demo-mode";
import { originMainMiddlewareSpecifiers, verifySurface } from "../../scripts/split-base-surface-guard.mjs";
import {
  compilePattern,
  isDemoOrganizerPreviewBypass,
  isProtectedRouteFallback,
  isPublicRouteFallback,
  PROTECTED_ROUTE_PATTERNS,
  PUBLIC_ROUTE_PATTERNS,
} from "../../src/middleware";

/**
 * Route-compiler pins for the middleware split (#373).
 *
 * Expected booleans are literals. The pattern strings below are literals too;
 * the inventory tests fail if they drift from the production arrays. Nothing
 * here synthesizes an expected match from a pattern at runtime.
 *
 * Known limits (current behavior, not changed by the split):
 * - A trailing "(.*)" with no slash is a suffix wildcard. "/sign-in(.*)"
 *   matches "/sign-invoice", and "/api/checkout(.*)" matches
 *   "/api/checkout-extra". Same-segment "(.*)" patterns in
 *   PUBLIC_ROUTE_PATTERNS do this today.
 * - isPublicRouteFallback is the inverse of the protected denylist. It does
 *   not consult PUBLIC_ROUTE_PATTERNS. Unknown paths are public.
 * - compilePattern does not strip a "?" query. Callers pass
 *   nextUrl.pathname, which already excludes the query string.
 * - No path in the curated table matches both pattern lists. If one starts
 *   to, KNOWN_BOTH_LIST_PATHS must record it; the lists are not edited here.
 */

type PatternCase = readonly [pattern: string, positive: string, nearMiss: string];

const PROTECTED_CASES: readonly PatternCase[] = [
  ["/dashboard", "/dashboard", "/dashboard-x"],
  ["/dashboard/(.*)", "/dashboard/child", "/dashboard"],
  ["/profile", "/profile", "/profile/"],
  ["/profile/(.*)", "/profile/child", "/profile"],
  ["/promoter", "/promoter", "/promoter/"],
  ["/promoter/(.*)", "/promoter/child", "/promoter"],
  ["/reviewer", "/reviewer", "/reviewer/"],
  ["/reviewer/(.*)", "/reviewer/child", "/reviewer"],
  ["/speaker", "/speaker", "/speakers"],
  ["/speaker/(.*)", "/speaker/child", "/speaker"],
  ["/checkin", "/checkin", "/checkin/"],
  ["/checkin/(.*)", "/checkin/child", "/checkin"],
  ["/sponsor", "/sponsor", "/sponsor/"],
  ["/sponsor/(.*)", "/sponsor/child", "/sponsor"],
  ["/setup", "/setup", "/setup/extra"],
  ["/organizer", "/organizer", "/organizer-x"],
  ["/organizer/(.*)", "/organizer/child", "/organizer"],
  ["/events/:eventSlug/me", "/events/acme-2027/me", "/events/acme-2027/me/extra"],
  ["/events/:eventSlug/me/(.*)", "/events/acme-2027/me/child", "/events/acme-2027/me"],
  ["/events/:eventSlug/privacy", "/events/acme-2027/privacy", "/events/acme-2027/privacy/extra"],
  ["/events/:eventSlug/privacy/(.*)", "/events/acme-2027/privacy/child", "/events/acme-2027/privacy"],
  ["/api/admin", "/api/admin", "/api/admin/"],
  ["/api/admin/(.*)", "/api/admin/child", "/api/admin"],
  ["/api/comms", "/api/comms", "/api/comms/"],
  ["/api/comms/(.*)", "/api/comms/child", "/api/comms"],
  ["/api/profile", "/api/profile", "/api/profile/"],
  ["/api/profile/(.*)", "/api/profile/child", "/api/profile"],
  ["/api/meetup", "/api/meetup", "/api/meetup/"],
  ["/api/meetup/(.*)", "/api/meetup/child", "/api/meetup"],
  ["/api/inngest", "/api/inngest", "/api/inngest/"],
  ["/api/inngest/(.*)", "/api/inngest/child", "/api/inngest"],
];

const PUBLIC_CASES: readonly PatternCase[] = [
  ["/", "/", "/index"],
  ["/setup-required", "/setup-required", "/setup-required/"],
  ["/robots.txt", "/robots.txt", "/robotsXtxt"],
  ["/sitemap.xml", "/sitemap.xml", "/sitemapXxml"],
  ["/llms-full.txt", "/llms-full.txt", "/llms-fullXtxt"],
  ["/sign-in(.*)", "/sign-in-extra", "/sign-i"],
  ["/sign-up(.*)", "/sign-up-extra", "/sign-u"],
  ["/api/health", "/api/health", "/api/health/"],
  ["/api/status", "/api/status", "/api/status/"],
  ["/status", "/status", "/status/"],
  ["/api/webhooks/(.*)", "/api/webhooks/child", "/api/webhooks"],
  ["/api/support/chat", "/api/support/chat", "/api/support/chat/"],
  ["/api/track", "/api/track", "/api/track/"],
  ["/api/public/(.*)", "/api/public/child", "/api/public"],
  ["/api/og/speaker-card", "/api/og/speaker-card", "/api/og/speaker-card/"],
  ["/api/og/quote-card", "/api/og/quote-card", "/api/og/quote-card/"],
  ["/api/invoices/:token/pdf", "/api/invoices/tok_1/pdf", "/api/invoices/tok_1/pdf/extra"],
  ["/api/v1/(.*)", "/api/v1/child", "/api/v1"],
  ["/api/mcp", "/api/mcp", "/api/mcp/"],
  ["/api/mcp/(.*)", "/api/mcp/child", "/api/mcp"],
  ["/api/docs", "/api/docs", "/api/docs/"],
  ["/api/checkout(.*)", "/api/checkout-extra", "/api/checkou"],
  ["/api/subscribe", "/api/subscribe", "/api/subscribe/"],
  ["/api/events/:eventSlug/tickets/validate-discount", "/api/events/acme-2027/tickets/validate-discount", "/api/events/acme-2027/tickets/validate-discount/extra"],
  ["/api/events/:eventSlug/notify", "/api/events/acme-2027/notify", "/api/events/acme-2027/notify/extra"],
  ["/reports/(.*)", "/reports/child", "/reports"],
  ["/events", "/events", "/events/"],
  ["/events/:eventSlug", "/events/acme-2027", "/events/acme-2027/extra"],
  ["/events/:eventSlug/icon(.*)", "/events/acme-2027/icon-extra", "/events/acme-2027/ico"],
  ["/events/:eventSlug/apple-icon(.*)", "/events/acme-2027/apple-icon-extra", "/events/acme-2027/apple-ico"],
  ["/events/:eventSlug/tickets", "/events/acme-2027/tickets", "/events/acme-2027/tickets/extra"],
  ["/events/:eventSlug/venue", "/events/acme-2027/venue", "/events/acme-2027/venue/extra"],
  ["/events/:eventSlug/schedule(.*)", "/events/acme-2027/schedule-extra", "/events/acme-2027/schedul"],
  ["/events/:eventSlug/sessions", "/events/acme-2027/sessions", "/events/acme-2027/sessions/extra"],
  ["/speakers", "/speakers", "/speakers/"],
  ["/events/:eventSlug/tracks(.*)", "/events/acme-2027/tracks-extra", "/events/acme-2027/track"],
  ["/events/:eventSlug/recap(.*)", "/events/acme-2027/recap-extra", "/events/acme-2027/reca"],
  ["/events/:eventSlug/speakers", "/events/acme-2027/speakers", "/events/acme-2027/speakers/extra"],
  ["/events/:eventSlug/speakers/directory", "/events/acme-2027/speakers/directory", "/events/acme-2027/speakers/directory/extra"],
  ["/events/:eventSlug/speakers/:speakerId", "/events/acme-2027/speakers/spk_1", "/events/acme-2027/speakers/spk_1/extra"],
  ["/events/:eventSlug/speakers/:speakerId/share", "/events/acme-2027/speakers/spk_1/share", "/events/acme-2027/speakers/spk_1/share/extra"],
  ["/events/:eventSlug/save-the-date", "/events/acme-2027/save-the-date", "/events/acme-2027/save-the-date/extra"],
  ["/events/:eventSlug/calendar.ics", "/events/acme-2027/calendar.ics", "/events/acme-2027/calendar.ics/extra"],
  ["/events/:eventSlug/speak", "/events/acme-2027/speak", "/events/acme-2027/speak/extra"],
  ["/events/:eventSlug/cfp", "/events/acme-2027/cfp", "/events/acme-2027/cfp/extra"],
  ["/events/:eventSlug/scholarships(.*)", "/events/acme-2027/scholarships-extra", "/events/acme-2027/scholarship"],
  ["/events/:eventSlug/volunteers(.*)", "/events/acme-2027/volunteers-extra", "/events/acme-2027/volunteer"],
  ["/events/:eventSlug/policies", "/events/acme-2027/policies", "/events/acme-2027/policies/extra"],
  ["/events/:eventSlug/policies/(.*)", "/events/acme-2027/policies/child", "/events/acme-2027/policies"],
  ["/events/:eventSlug/watch(.*)", "/events/acme-2027/watch-extra", "/events/acme-2027/watc"],
  ["/events/:eventSlug/register", "/events/acme-2027/register", "/events/acme-2027/register/extra"],
  ["/events/:eventSlug/register/group(.*)", "/events/acme-2027/register/group-extra", "/events/acme-2027/register/grou"],
  ["/events/:eventSlug/register/transfer(.*)", "/events/acme-2027/register/transfer-extra", "/events/acme-2027/register/transfe"],
  ["/events/:eventSlug/c/:pageSlug", "/events/acme-2027/c/welcome", "/events/acme-2027/c/welcome/extra"],
  ["/events/:eventSlug/confirmation", "/events/acme-2027/confirmation", "/events/acme-2027/confirmation/extra"],
  ["/events/:eventSlug/sponsors(.*)", "/events/acme-2027/sponsors-extra", "/events/acme-2027/sponsor"],
  ["/events/:eventSlug/sponsor-claim(.*)", "/events/acme-2027/sponsor-claim-extra", "/events/acme-2027/sponsor-clai"],
  ["/events/:eventSlug/verify(.*)", "/events/acme-2027/verify-extra", "/events/acme-2027/verif"],
  ["/events/:eventSlug/virtual(.*)", "/events/acme-2027/virtual-extra", "/events/acme-2027/virtua"],
  ["/events/:eventSlug/review(.*)", "/events/acme-2027/review-extra", "/events/acme-2027/revie"],
  ["/help", "/help", "/help/"],
  ["/help/:guide", "/help/attendee", "/help/attendee/extra"],
  ["/search", "/search", "/search/"],
  ["/preferences", "/preferences", "/preferences/"],
  ["/preferences/(.*)", "/preferences/child", "/preferences"],
  ["/unauthorized", "/unauthorized", "/unauthorized/"],
];

/** Paths the overlap table must include beyond each pattern's own pair. */
const EXTRA_CURATED_PATHS = [
  "/organizer-x",
  "/speakers",
  "/speaker",
  "/Organizer",
  "/DASHBOARD",
  "/setup/extra",
  "/dashboard?next=/admin",
  "/sign-invoice",
  "/sign-upgrades",
  "/api/checkout-not-a-route",
] as const;

/**
 * Curated paths that today's compiler matches in BOTH lists. Empty: the
 * pairs above plus EXTRA_CURATED_PATHS are disjoint. A future overlap is a
 * known limit only after it is written here; the lists themselves stay.
 */
const KNOWN_BOTH_LIST_PATHS: readonly string[] = [];

function curatedPaths(): string[] {
  const paths = new Set<string>();
  for (const [, positive, nearMiss] of PROTECTED_CASES) {
    paths.add(positive);
    paths.add(nearMiss);
  }
  for (const [, positive, nearMiss] of PUBLIC_CASES) {
    paths.add(positive);
    paths.add(nearMiss);
  }
  for (const path of EXTRA_CURATED_PATHS) paths.add(path);
  return [...paths].sort();
}

function matchesList(patterns: readonly string[], path: string): boolean {
  return patterns.some((pattern) => compilePattern(pattern).test(path));
}

describe("compilePattern", () => {
  it("AC4 exact anchor: an exact path does not match an extra segment", () => {
    expect(compilePattern("/setup").test("/setup")).toBe(true);
    expect(compilePattern("/setup").test("/setup/extra")).toBe(false);
    expect(compilePattern("/setup").test("/setup/")).toBe(false);
    expect(compilePattern("/setup").test("/prefix/setup")).toBe(false);
    expect(isProtectedRouteFallback("/setup")).toBe(true);
    expect(isProtectedRouteFallback("/setup/extra")).toBe(false);
    expect(isPublicRouteFallback("/setup")).toBe(false);
    expect(isPublicRouteFallback("/setup/extra")).toBe(true);
  });

  it("AC4 param segment: :name is one non-empty segment", () => {
    const re = compilePattern("/events/:eventSlug/me");
    expect(re.test("/events/acme-2027/me")).toBe(true);
    expect(re.test("/events/acme-2027/me/extra")).toBe(false);
    expect(re.test("/events/acme/2027/me")).toBe(false);
    expect(re.test("/events//me")).toBe(false);
    expect(re.test("/events/acme-2027/Me")).toBe(false);
    expect(isProtectedRouteFallback("/events/acme-2027/me")).toBe(true);
    expect(isProtectedRouteFallback("/events/acme/2027/me")).toBe(false);
  });

  it("AC4 trailing (.*) wildcard matches a tail and not the bare parent", () => {
    const re = compilePattern("/dashboard/(.*)");
    expect(re.test("/dashboard/settings")).toBe(true);
    expect(re.test("/dashboard/a/b")).toBe(true);
    expect(re.test("/dashboard/")).toBe(true);
    expect(re.test("/dashboard")).toBe(false);
    expect(re.test("/dashboards/settings")).toBe(false);
    expect(isProtectedRouteFallback("/dashboard/a/b")).toBe(true);
  });

  it("AC4 same-segment (.*) escapes the literal prefix", () => {
    const re = compilePattern("/file.txt(.*)");
    expect(re.test("/file.txt")).toBe(true);
    expect(re.test("/file.txt/more")).toBe(true);
    expect(re.test("/fileXtxt")).toBe(false);
    expect(re.test("/fileXtxt/more")).toBe(false);
  });

  it("AC4 literal metacharacters are escaped", () => {
    expect(compilePattern("/robots.txt").test("/robots.txt")).toBe(true);
    expect(compilePattern("/robots.txt").test("/robotsXtxt")).toBe(false);
    expect(compilePattern("/sitemap.xml").test("/sitemapXxml")).toBe(false);
    expect(compilePattern("/llms-full.txt").test("/llms-fullXtxt")).toBe(false);
  });

  it("AC4 sibling prefix: /organizer does not match /organizer-x or /speakers", () => {
    expect(compilePattern("/organizer").test("/organizer")).toBe(true);
    expect(compilePattern("/organizer").test("/organizer-x")).toBe(false);
    expect(compilePattern("/organizer/(.*)").test("/organizer-x")).toBe(false);
    expect(compilePattern("/speaker").test("/speakers")).toBe(false);
    expect(compilePattern("/speaker/(.*)").test("/speakers")).toBe(false);
    expect(isProtectedRouteFallback("/organizer")).toBe(true);
    expect(isProtectedRouteFallback("/organizer-x")).toBe(false);
    expect(isProtectedRouteFallback("/speakers")).toBe(false);
    expect(isPublicRouteFallback("/organizer-x")).toBe(true);
    expect(isPublicRouteFallback("/speakers")).toBe(true);
  });

  it("AC4 case sensitive paths", () => {
    expect(compilePattern("/organizer").test("/organizer")).toBe(true);
    expect(compilePattern("/organizer").test("/Organizer")).toBe(false);
    expect(compilePattern("/organizer").test("/ORGANIZER")).toBe(false);
    expect(compilePattern("/speakers").test("/Speakers")).toBe(false);
    expect(isProtectedRouteFallback("/Organizer")).toBe(false);
    expect(isProtectedRouteFallback("/DASHBOARD")).toBe(false);
    expect(isProtectedRouteFallback("/organizer")).toBe(true);
  });

  it("AC4 query strings stay outside the matched pathname", () => {
    const req = new NextRequest("http://localhost/dashboard?next=/admin&utm_source=x");
    expect(req.nextUrl.pathname).toBe("/dashboard");
    expect(compilePattern("/dashboard").test(req.nextUrl.pathname)).toBe(true);
    expect(isProtectedRouteFallback(req.nextUrl.pathname)).toBe(true);
    expect(compilePattern("/dashboard").test("/dashboard?next=/admin")).toBe(false);
    expect(isProtectedRouteFallback("/dashboard?next=/admin")).toBe(false);
    expect(isPublicRouteFallback("/dashboard?next=/admin")).toBe(true);
  });

  it("records same-segment (.*) over-match as a known limit", () => {
    expect(compilePattern("/sign-in(.*)").test("/sign-in")).toBe(true);
    expect(compilePattern("/sign-in(.*)").test("/sign-in/sso")).toBe(true);
    expect(compilePattern("/sign-in(.*)").test("/sign-invoice")).toBe(true);
    expect(compilePattern("/sign-up(.*)").test("/sign-upgrades")).toBe(true);
    expect(compilePattern("/api/checkout(.*)").test("/api/checkout-not-a-route")).toBe(true);
    expect(isProtectedRouteFallback("/sign-invoice")).toBe(false);
    expect(isPublicRouteFallback("/sign-invoice")).toBe(true);
  });
});

describe("route pattern inventory", () => {
  it("AC4 protected inventory matches every production pattern in order", () => {
    expect(PROTECTED_CASES.map(([pattern]) => pattern)).toEqual([
      ...PROTECTED_ROUTE_PATTERNS,
    ]);
  });

  it("AC4 public inventory matches every production pattern in order", () => {
    expect(PUBLIC_CASES.map(([pattern]) => pattern)).toEqual([
      ...PUBLIC_ROUTE_PATTERNS,
    ]);
  });

  it.each(PROTECTED_CASES)(
    "AC4 protected %s matches %s and not %s",
    (pattern, positive, nearMiss) => {
      expect(compilePattern(pattern).test(positive)).toBe(true);
      expect(compilePattern(pattern).test(nearMiss)).toBe(false);
      expect(isProtectedRouteFallback(positive)).toBe(true);
      expect(isPublicRouteFallback(positive)).toBe(false);
    },
  );

  it.each(PUBLIC_CASES)(
    "AC4 public %s matches %s and not %s",
    (pattern, positive, nearMiss) => {
      expect(compilePattern(pattern).test(positive)).toBe(true);
      expect(compilePattern(pattern).test(nearMiss)).toBe(false);
      expect(isProtectedRouteFallback(positive)).toBe(false);
      expect(isPublicRouteFallback(positive)).toBe(true);
    },
  );

  it("AC4 both-list overlap is only the recorded known limit", () => {
    const both = curatedPaths().filter(
      (path) =>
        matchesList(PROTECTED_ROUTE_PATTERNS, path) &&
        matchesList(PUBLIC_ROUTE_PATTERNS, path),
    );
    expect(both).toEqual([...KNOWN_BOTH_LIST_PATHS]);
    for (const path of KNOWN_BOTH_LIST_PATHS) {
      expect(matchesList(PROTECTED_ROUTE_PATTERNS, path)).toBe(true);
      expect(matchesList(PUBLIC_ROUTE_PATTERNS, path)).toBe(true);
    }
  });

  it("isPublicRouteFallback is the inverse of isProtectedRouteFallback", () => {
    for (const path of curatedPaths()) {
      expect(isPublicRouteFallback(path)).toBe(!isProtectedRouteFallback(path));
    }
  });
});

function demoRequest(pathname: string, cookie: string | null): NextRequest {
  const headers = new Headers();
  if (cookie !== null) {
    headers.set("cookie", `${DEMO_SESSION_COOKIE}=${cookie}`);
  }
  return new NextRequest(new URL(pathname, "http://localhost"), { headers });
}

describe("isDemoOrganizerPreviewBypass", () => {
  it.each([
    ["/organizer", null, false, "missing cookie"],
    ["/organizer", "", false, "empty cookie"],
    ["/organizer", "0", false, "cookie 0"],
    ["/organizer", "false", false, "cookie false is inactive"],
    ["/organizer", "no", false, "cookie no"],
    ["/organizer", "1", true, "cookie 1"],
    ["/organizer", "true", true, "cookie true"],
    ["/organizer", "yes", true, "cookie yes"],
    ["/organizer", "YES", true, "cookie YES"],
    ["/organizer", " 1 ", true, "cookie value is trimmed"],
    ["/organizer/", "1", true, "organizer trailing slash"],
    ["/organizer/events", "1", true, "events list"],
    ["/organizer/events/", "1", true, "events list trailing slash"],
    ["/organizer/events", null, false, "events list without cookie"],
    ["/organizer/venues", "1", false, "venues is outside the list"],
    ["/organizer/events/new", "1", false, "new is not an event slug"],
    ["/organizer/events/Not-Valid", "1", false, "uppercase slug is rejected"],
    ["/organizer/events/ai-space-jam", "1", true, "event workspace"],
    ["/organizer/events/ai-space-jam/", "1", true, "event workspace trailing slash"],
    ["/organizer/events/ai-space-jam/revenue", "1", true, "event workspace child"],
    ["/organizer/events/ai-space-jam", null, false, "event workspace without cookie"],
    ["/organizer/events/ai-space-jam", "no", false, "event workspace inactive cookie"],
    ["/checkin", "1", true, "checkin home"],
    ["/checkin/", "1", true, "checkin trailing slash"],
    ["/checkin/ai-space-jam", "1", true, "checkin event"],
    ["/checkin/ai-space-jam/desk", "1", true, "checkin child"],
    ["/checkin", null, false, "checkin without cookie"],
    ["/checkin-x", "1", false, "checkin sibling prefix"],
    ["/checking", "1", false, "checkin prefix"],
    ["/sponsor", "1", true, "sponsor home"],
    ["/sponsor/", "1", true, "sponsor trailing slash"],
    ["/sponsor/co_1", "1", true, "sponsor id"],
    ["/sponsor/co_1/deliverables", "1", true, "sponsor child"],
    ["/sponsor", null, false, "sponsor without cookie"],
    ["/sponsor-x", "1", false, "sponsor sibling prefix"],
    ["/dashboard", "1", false, "dashboard is not bypassed"],
    ["/profile", "1", false, "profile is not bypassed"],
    ["/", "1", false, "home is not bypassed"],
    ["/organizer?next=/dashboard", "1", true, "query is not part of the pathname"],
  ] as const)(
    "R5 %s cookie %s → %s (%s)",
    (pathname, cookie, expected, label) => {
      expect(isDemoOrganizerPreviewBypass(demoRequest(pathname, cookie)), label).toBe(
        expected,
      );
    },
  );
});

const NODE_BUILTINS = new Set(
  builtinModules.flatMap((name) =>
    name.startsWith("node:") ? [name] : [name, `node:${name}`],
  ),
);

function syntacticDiagnostics(sf: ts.SourceFile): readonly ts.Diagnostic[] {
  // parseDiagnostics is set by the parser but is not on the public SourceFile type.
  // A missing list means we cannot tell a broken file from a clean one.
  const parsed = sf as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] };
  if (!parsed.parseDiagnostics) {
    throw new Error("parser did not report diagnostics — cannot evaluate");
  }
  return parsed.parseDiagnostics;
}

function importSpecifiers(fileName: string, source: string): Set<string> {
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const diagnostics = syntacticDiagnostics(sf);
  if (diagnostics.length > 0) {
    const first = diagnostics[0];
    const message =
      typeof first.messageText === "string"
        ? first.messageText
        : first.messageText.messageText;
    throw new Error(`cannot parse ${fileName}: ${message}`);
  }
  const specs = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specs.add(node.moduleSpecifier.text);
    }
    if (
      ts.isCallExpression(node) &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const callee = node.expression;
      const dynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const required = ts.isIdentifier(callee) && callee.text === "require";
      if (dynamicImport || required) specs.add(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specs;
}

function baseMiddlewareSpecifiers(): Set<string> {
  const specs = new Set(originMainMiddlewareSpecifiers());
  if (specs.size === 0) {
    throw new Error("base middleware import fixture is empty — cannot evaluate");
  }
  return specs;
}

function isSiblingRelative(spec: string): boolean {
  return spec.startsWith("./") && !spec.includes("..");
}

// Node middleware now checks the current event/password before rendering (#528).
// These are exact file/import pairs, not a general expansion for other modules.
const EVENT_ACCESS_IMPORTS = new Set(["@/lib/event-access", "@/lib/public-event-access"]);
// #529: the pure consent contract is shared by the browser and server.
const APPROVED_EDGE_IMPORTS = new Map([
  ["src/lib/middleware/attribution.ts", new Set(["@/lib/marketing-consent-contract"])],
]);

function middlewareEdgeImportProblems(
  files: readonly { name: string; source: string }[],
  allowed: ReadonlySet<string>,
): string[] {
  if (allowed.size === 0) {
    throw new Error("base import allowlist is empty — cannot evaluate");
  }
  if (files.length === 0) {
    throw new Error("no middleware modules — cannot evaluate");
  }
  const problems: string[] = [];
  for (const file of files) {
    for (const spec of importSpecifiers(file.name, file.source)) {
      if (spec.startsWith("node:") || NODE_BUILTINS.has(spec)) {
        problems.push(`${file.name} imports Node built-in ${spec}`);
        continue;
      }
      if (isSiblingRelative(spec)) continue;
      if (EVENT_ACCESS_IMPORTS.has(spec)) {
        if (file.name !== "src/lib/middleware/event-access.ts") problems.push(`${file.name} imports ${spec}, which only src/lib/middleware/event-access.ts may import`);
        continue;
      }
      if (!allowed.has(spec) && !APPROVED_EDGE_IMPORTS.get(file.name)?.has(spec)) {
        problems.push(
          `${file.name} imports ${spec}, which the base middleware modules do not`,
        );
      }
    }
  }
  return problems;
}

describe("middleware module imports", () => {
  const allowed = new Set(["next/server", "@/lib/security-headers"]);

  it("limits event-access imports to the exact module and dependencies (#528)", () => {
    const name = "src/lib/middleware/event-access.ts";
    const source = 'import "@/lib/event-access"; import "@/lib/public-event-access";';
    expect(middlewareEdgeImportProblems([{ name, source }], allowed)).toEqual([]);
    expect(middlewareEdgeImportProblems([{ name: "src/lib/middleware/other.ts", source }], allowed)).toHaveLength(2);
    expect(middlewareEdgeImportProblems([{ name: "src/lib/middleware/other.ts", source }], new Set([...allowed, ...EVENT_ACCESS_IMPORTS]))).toHaveLength(2);
    expect(middlewareEdgeImportProblems([{ name, source: 'import "@/lib/db";' }], allowed)).toEqual([
      `${name} imports @/lib/db, which the base middleware modules do not`,
    ]);
  });

  it("rejects node builtins, new packages, parent imports, and require()", () => {
    expect(
      middlewareEdgeImportProblems(
        [
          { name: "a.ts", source: 'import "node:fs";\n' },
          { name: "b.ts", source: 'import fs from "fs";\n' },
          { name: "c.ts", source: 'import "lodash";\n' },
          { name: "d.ts", source: 'import { x } from "../outside";\n' },
          { name: "e.ts", source: 'const x = require("node:path");\n' },
          { name: "f.ts", source: 'export { x } from "left-pad";\n' },
        ],
        allowed,
      ),
    ).toEqual([
      "a.ts imports Node built-in node:fs",
      "b.ts imports Node built-in fs",
      "c.ts imports lodash, which the base middleware modules do not",
      "d.ts imports ../outside, which the base middleware modules do not",
      "e.ts imports Node built-in node:path",
      "f.ts imports left-pad, which the base middleware modules do not",
    ]);
  });

  it("allows packages the base middleware imported and sibling relative imports", () => {
    expect(
      middlewareEdgeImportProblems(
        [
          {
            name: "embed.ts",
            source:
              'import type { NextRequest } from "next/server";\nimport { nextWithCsp } from "./request-id";\n',
          },
        ],
        allowed,
      ),
    ).toEqual([]);
  });

  it("allows only the exact extracted consent contract import (#529)", () => {
    const exact = { name: "src/lib/middleware/attribution.ts", source: 'import "@/lib/marketing-consent-contract";' };
    expect(middlewareEdgeImportProblems([exact], allowed)).toEqual([]);
    for (const file of [
      { ...exact, name: "src/lib/middleware/other.ts" },
      { ...exact, source: 'import "@/lib/marketing-consent-contract-extra";' },
      { ...exact, source: 'import "@/lib/marketing-consent";' },
    ]) expect(middlewareEdgeImportProblems([file], allowed)).toHaveLength(1);
  });

  it("cannot self-authorize a widened baseline and accepts an honest main advance", () => {
    const surface = { fixture: "tests/fixtures/split-base-surfaces/middleware-imports.json", source: "src/middleware.ts", kind: "middleware", sha: "pr-controlled" };
    const original = 'import "next/server";';
    const widened = `${original}\nimport "new-package";`;
    const coordinated = { sha: "pr-controlled", specifiers: ["new-package", "next/server"] };
    expect(() => verifySurface(surface, coordinated, () => original, () => "")).toThrow(/origin\/main/);
    expect(middlewareEdgeImportProblems([{ name: "mutated.ts", source: widened }], new Set(["next/server"]))).toHaveLength(1);
    expect(() => verifySurface(surface, coordinated, () => widened, () => "")).not.toThrow();
    expect(middlewareEdgeImportProblems([{ name: "advanced.ts", source: widened }], new Set(coordinated.specifiers))).toEqual([]);
  });

  it("fails closed when it cannot evaluate", () => {
    expect(() => middlewareEdgeImportProblems([], allowed)).toThrow(/cannot evaluate/);
    expect(() =>
      middlewareEdgeImportProblems(
        [{ name: "a.ts", source: "export const x = 1;\n" }],
        new Set(),
      ),
    ).toThrow(/cannot evaluate/);
    expect(() =>
      middlewareEdgeImportProblems([{ name: "a.ts", source: "function {\n" }], allowed),
    ).toThrow(/cannot parse/);
  });

  it("R4 src/lib/middleware uses base imports plus the exact consent exception", () => {
    const baseAllowed = baseMiddlewareSpecifiers();
    const dir = path.join(process.cwd(), "src/lib/middleware");
    let names: string[];
    try {
      names = readdirSync(dir)
        .filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts"))
        .sort();
    } catch (err) {
      throw new Error(
        `cannot read src/lib/middleware: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (names.length === 0) {
      throw new Error("src/lib/middleware has no modules — cannot evaluate");
    }
    const files = names.map((name) => ({
      name: `src/lib/middleware/${name}`,
      source: readFileSync(path.join(dir, name), "utf8"),
    }));
    expect(middlewareEdgeImportProblems(files, baseAllowed)).toEqual([]);
  });
});
