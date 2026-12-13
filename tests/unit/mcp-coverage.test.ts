/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import * as coverage from "../../scripts/mcp-coverage";
import { chmodSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { isDeniedMcpTool } from "../../src/lib/mcp-acl";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MCP_CRM_TOOLS } from "../../src/lib/mcp-crm";
import { BY_NAME } from "../../src/lib/mcp-tools/registry";
import configuredPageExtensions from "../../src/lib/page-extensions";
import { compareMcpCoverageRouteKeys, enumerateOrganizerRoutes, isInsideOrganizerRoot, REQUIRED_TOP_LEVEL_AREAS,
  REVIEWED_GAP_EVIDENCE, REVIEWED_OPEN_GAP_ISSUES, REVIEWED_TOOL_COVERAGE, validateMcpCoverage,
  renderReviewedMcpCoverageManifest } from "../../scripts/mcp-coverage";
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const organizerRoot = path.join(repositoryRoot, "src/app/(admin)/organizer");
const fixtureRoot = path.join(repositoryRoot, "tests/fixtures/mcp-coverage");
const noRequiredAreas = { requiredTopLevelAreas: [], requireAllReviewedGapIssuesUsed: false,
  requireAllReviewedRoutesUsed: false, enforceReviewedToolCoverage: false } as const;
const temporaryRoots = new Set<string>();
let realOrganizerRoutes: string[];
let realTreeWalks = 0; beforeAll(async () => {
  expect(await coverage.verifyPageExtensionsContract(repositoryRoot)).toEqual(configuredPageExtensions);
  realOrganizerRoutes = enumerateOrganizerRoutes(organizerRoot, { onTraversalStart: () => { realTreeWalks += 1; } });
});
afterEach(() => {
  const cleanupErrors: unknown[] = [];
  for (const root of temporaryRoots) {
    try { rmSync(root, { force: true, recursive: true }); }
    catch (error) { cleanupErrors.push(error); }
  }
  temporaryRoots.clear();
  if (cleanupErrors.length > 0) throw cleanupErrors[0];
});
function temporaryRoot(prefix: string): string { const root = mkdtempSync(path.join(tmpdir(), prefix)); temporaryRoots.add(root); return root; }
function readManifest(): Record<string, { gap?: number | number[]; exempt?: string; tools?: readonly string[]; justification?: string }> { return JSON.parse(readFileSync(path.join(repositoryRoot, "docs/mcp-coverage.json"), "utf8")); }
function fixture(name: string): string { return readFileSync(path.join(fixtureRoot, name), "utf8"); }
function validateFixture(name: string, routes = ["admin"]): string[] { return validateMcpCoverage(fixture(name), routes, BY_NAME, noRequiredAreas); }
function reviewedEvidenceFor(...issues: number[]) {
  return new Map(issues.map((issue) => [issue, REVIEWED_GAP_EVIDENCE.get(issue)!]));
}
function writePage(root: string, relativePath: string, source = "export default function Page() {}\n"): void {
  const file = path.join(root, relativePath); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, source);
}
function writeRoute(root: string, relativePath: string): void { writePage(root, relativePath, "export async function GET() { return new Response(); }\n"); }
function assertOutsideRootSymlinks(createLink: typeof symlinkSync = symlinkSync): Error | undefined {
  const root = temporaryRoot("mcp-coverage-safe-links-");
  const outside = temporaryRoot("mcp-coverage-outside-links-");
  writePage(root, "shared/page.tsx");
  writePage(outside, "escaped-directory/page.tsx");
  writePage(outside, "escaped-file/page.tsx");
  mkdirSync(path.join(root, "alias"), { recursive: true });
  mkdirSync(path.join(root, "outside-file"), { recursive: true });
  try {
    createLink(path.join(root, "shared/page.tsx"), path.join(root, "alias/page.tsx"), "file");
    createLink(path.join(outside, "escaped-file/page.tsx"), path.join(root, "outside-file/page.tsx"), "file");
    createLink(path.join(outside, "escaped-directory"), path.join(root, "outside-directory"), "dir");
  } catch (error) {
    if (error instanceof Error && "code" in error && ["EACCES", "EPERM", "UNKNOWN"].includes(String(error.code))) {
        return error;
      }
    throw error;
  }
  expect(() => enumerateOrganizerRoutes(root)).toThrow(/organizer route escapes root.*outside-directory/);
}
function loadGuard(source = readFileSync(path.join(repositoryRoot, "scripts/mcp-coverage.ts"), "utf8"), filesystem = {}): typeof coverage {
  const exports = {}, nativeRequire = createRequire(import.meta.url);
  runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, {
    exports, require: (name: string) => name === "node:fs" ? { ...nativeRequire(name), ...filesystem } : name.endsWith("/mcp-acl") ? { isDeniedMcpTool }
      : name.includes("/page-extensions") ? { __esModule: true, default: configuredPageExtensions } : nativeRequire(name),
  });
  return exports as typeof coverage;
}
function configFixture(literal: string, rewrite: (source: string) => string = (source) => source): string {
  const root = temporaryRoot("mcp-coverage-next-config-");
  symlinkSync(path.join(repositoryRoot, "node_modules"), path.join(root, "node_modules"), "dir");
  writePage(root, "src/lib/page-extensions.ts", literal);
  symlinkSync(path.join(repositoryRoot, "src/lib/security-headers.ts"), path.join(root, "src/lib/security-headers.ts"), "file");
  writePage(root, "next.config.ts", rewrite(readFileSync(path.join(repositoryRoot, "next.config.ts"), "utf8")));
  return root;
}
function proveComparatorConsumers(guard: typeof coverage): void {
  const keys = ["events/admin", "events/[slug]", "events/2026-recap", "events/Zebra"], ordered = ["events/2026-recap", "events/Zebra", "events/[slug]", "events/admin"];
  const tools = guard.REVIEWED_TOOL_COVERAGE as Map<string, { tools: string[]; justification: string }>;
  for (const key of keys.filter((key) => key !== "events/[slug]")) tools.set(key, { tools: ["whoami"], justification: "This fixture reads the authenticated principal for this route." });
  const comparator = vi.spyOn(guard, "compareMcpCoverageRouteKeys");
  const raw = guard.renderReviewedMcpCoverageManifest();
  expect(Object.keys(JSON.parse(raw)).filter((key) => keys.includes(key))).toEqual(ordered);
  expect(comparator.mock.calls.some(([a, b]) => keys.includes(a) && keys.includes(b))).toBe(true);
  comparator.mockClear();
  const sorted = JSON.stringify(Object.fromEntries(ordered.map((key) => [key, { exempt: "Human review of this fixture operation remains required." }])));
  expect(guard.validateMcpCoverage(sorted, keys, BY_NAME, noRequiredAreas)).toEqual([]);
  expect(comparator.mock.calls.some(([a, b]) => keys.includes(a) && keys.includes(b))).toBe(true);
  const reversed = JSON.stringify(Object.fromEntries([...ordered].reverse().map((key) => [key, { exempt: "Human review of this fixture operation remains required." }])));
  expect(guard.validateMcpCoverage(reversed, keys, BY_NAME, noRequiredAreas)).toContain("manifest route keys must be sorted");
}
describe("MCP organizer-route coverage", () => {
  it("checks independent literal evidence through the default real-manifest gate", () => {
    const evidence = REVIEWED_GAP_EVIDENCE as unknown as Map<number, Record<string, unknown>>;
    const original = new Map(evidence), raw = JSON.stringify(readManifest());
    const check = () => validateMcpCoverage(raw, realOrganizerRoutes, BY_NAME);
    for (const [mutate, expected] of [
      [() => evidence.delete(736), "#736 has no reviewed OPEN evidence"],
      [() => { evidence.delete(736); evidence.set(999, original.get(736)!); }, "#999 has no route-operation contract"],
      [() => evidence.set(736, { ...original.get(736), state: "CLOSED" }), "#736 is not recorded OPEN"],
      [() => evidence.set(736, { ...original.get(736), url: "https://github.com/The-AIE/Conference-OS/issues/999" }), "#736 has invalid reviewed metadata"],
      [() => evidence.set(736, { ...original.get(736), verifiedAt: "2026-12-05" }), "#736 has stale reviewed verification date"],
      [() => evidence.set(736, { ...original.get(736), number: 999 }), "#736 has invalid reviewed metadata"],
      [() => evidence.set(736, { ...original.get(736), verifiedAt: "2026-02-30" }), "#736 has invalid reviewed verification date"],
    ] as const) {
      try { mutate(); expect.soft(check().join("\n")).toContain(expected); }
      finally { evidence.clear(); for (const [key, value] of original) evidence.set(key, value); }
    }
  });
  it.each(["(..)(..)", "(.)", "(..)(group)"])("fails closed on malformed interception folder %s", (marker) => {
    const root = temporaryRoot("mcp-coverage-malformed-");
    writePage(root, `events/[slug]/${marker}/page.tsx`);
    expect(() => enumerateOrganizerRoutes(root)).toThrow("invalid organizer interception route");
  });
  it.each(["leading", "trailing"])("rejects %s whitespace in the manifest exemption itself", (side) => {
    const manifest = readManifest(), reason = manifest.admin.exempt!;
    manifest.admin = { exempt: side === "leading" ? ` ${reason}` : `${reason} ` };
    expect(validateMcpCoverage(JSON.stringify(manifest), realOrganizerRoutes, BY_NAME))
      .toContain("admin: exemption does not match reviewed operation rationale");
  });
  it("rejects an outside symlink hop that returns inside the organizer root", () => {
    const root = temporaryRoot("mcp-coverage-bounce-"), outside = temporaryRoot("mcp-coverage-bounce-outside-");
    writePage(root, "visible/page.tsx");
    symlinkSync(path.join(root, "visible"), path.join(outside, "bounce"), "dir");
    symlinkSync(path.join(outside, "bounce"), path.join(root, "alias"), "dir");
    expect(() => enumerateOrganizerRoutes(root)).toThrow("organizer route escapes root");
  });
  it("fails closed on an unreadable outside symlink target", () => {
    const root = temporaryRoot("mcp-coverage-denied-"), outside = temporaryRoot("mcp-coverage-denied-outside-");
    writePage(root, "visible/page.tsx"); writePage(outside, "private/page.tsx");
    symlinkSync(path.join(outside, "private/page.tsx"), path.join(root, "alias"), "file");
    chmodSync(path.join(outside, "private"), 0);
    try { expect(() => enumerateOrganizerRoutes(root)).toThrow(/organizer route (escapes root|filesystem access denied)/); }
    finally { chmodSync(path.join(outside, "private"), 0o700); }
  });
  it("keeps the generator implementation independent of the test tree", () => {
    expect(readFileSync(path.join(repositoryRoot, "scripts/generate-mcp-coverage.ts"), "utf8")).not.toContain("../tests/");
    expect(coverage).toHaveProperty("generateMcpCoverageManifest");
  });
  it("binds integration and navigation gaps to open children without the closed webhook scope", () => {
    expect(REVIEWED_OPEN_GAP_ISSUES.has(186)).toBe(false);
    expect(REVIEWED_OPEN_GAP_ISSUES.has(185)).toBe(false);
    expect(REVIEWED_OPEN_GAP_ISSUES.get(183)).toEqual({
      title: "MCP: integration, ESP and embed status reads and the event-scoped integration enable flag (no secrets)",
      bindings: [
        { route: "events/[slug]/esp", operations: ["read redacted ESP and embed status; credential setup remains human-managed"] },
        { route: "events/[slug]/integrations", operations: ["read redacted integration status and toggle event-scoped enablement; credential setup remains human-managed"] },
      ],
    });
    expect(REVIEWED_OPEN_GAP_ISSUES.get(184)).toEqual({ title: "MCP: event navigation read and edit",
      bindings: [{ route: "events/[slug]/navigation", operations: ["read and edit event header and footer navigation"] }] });
    const manifest = readManifest();
    for (const area of ["esp", "integrations"]) expect(manifest[`events/[slug]/${area}`]).toEqual({ gap: 183 });
    expect(manifest["events/[slug]/navigation"]).toEqual({ gap: 184 });
  });
  it("exercises both comparator consumers and kills independent sorting mutations", () => {
    proveComparatorConsumers(loadGuard());
    const source = readFileSync(path.join(repositoryRoot, "scripts/mcp-coverage.ts"), "utf8");
    for (const [from, replacements] of [
      [".sort(([left], [right]) => compareMcpCoverageRouteKeys(left, right))", [".sort(([a], [b]) => a.localeCompare(b))", ".sort(([a], [b]) => new Intl.Collator().compare(a, b))", ".sort()", ".sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)"]],
      ["[...manifestKeys].sort(compareMcpCoverageRouteKeys)", ["[...manifestKeys].sort((a, b) => a.localeCompare(b))", "[...manifestKeys].sort(new Intl.Collator().compare)", "[...manifestKeys].sort()", "[...manifestKeys].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)"]],
    ] as const) for (const replacement of replacements) {
      const mutated = source.replace(from, replacement); expect(mutated).not.toBe(source);
      expect(() => proveComparatorConsumers(loadGuard(mutated))).toThrow();
    }
  });
  it("rejects late pageExtensions assignment, push, mutation, and wrapper rewrites in actual Next config", async () => {
    for (const mutation of [
      'nextConfig.pageExtensions = ["mdx"];', 'nextConfig.pageExtensions!.push("mdx");',
      'nextConfig.pageExtensions![0] = "mdx";', 'Object.assign(nextConfig, { pageExtensions: ["mdx"] });',
      'Object.assign(exportedConfig, { pageExtensions: ["mdx"] });',
    ]) {
      const root = configFixture('export default ["tsx", "ts", "jsx", "js"];', (source) => `${source}\n${mutation}\n`);
      await expect(coverage.verifyPageExtensionsContract(root)).rejects.toThrow("pageExtensions contract");
    }
  });
  it("kills literal evidence mutations through the default checked-in manifest entry point", () => {
    const source = readFileSync(path.join(repositoryRoot, "scripts/mcp-coverage.ts"), "utf8");
    const literal = '  [736, { number: 736, url: "https://github.com/The-AIE/Conference-OS/issues/736", state: "OPEN", verifiedAt: "2026-12-13" }],';
    expect(source).toContain(literal);
    for (const [replacement, expected] of [
      ["", "#736 has no reviewed OPEN evidence"],
      [literal.replace("[736,", "[999,"), "#999 has no route-operation contract"],
      [literal.replace("number: 736", "number: 999"), "#736 has invalid reviewed metadata"],
      [literal.replace('state: "OPEN"', 'state: "CLOSED"'), "#736 is not recorded OPEN"],
      [literal.replace("issues/736", "issues/999"), "#736 has invalid reviewed metadata"],
      [literal.replace("2026-12-13", "2026-12-05"), "#736 has stale reviewed verification date"],
      [literal.replace('verifiedAt: "2026-12-13"', "verifiedAt: null"), "#736 verifiedAt must be a string"],
    ]) {
      const guard = loadGuard(source.replace(literal, replacement));
      expect(guard.validateMcpCoverage(JSON.stringify(readManifest()), realOrganizerRoutes, BY_NAME).join("\n")).toContain(expected);
    }
  });
  it.each(["EACCES", "EPERM"])("classifies %s during symlink traversal instead of omitting routes", (code) => {
    const root = temporaryRoot("mcp-coverage-permission-"), target = path.join(root, "target/page.tsx");
    writePage(root, "visible/page.tsx"); writePage(root, "target/page.tsx");
    symlinkSync(target, path.join(root, "alias"), "file");
    const nativeFs = createRequire(import.meta.url)("node:fs");
    const guard = loadGuard(undefined, { lstatSync: (candidate: string) => {
      if (candidate === target) throw Object.assign(new Error("fixture access denied"), { code });
      return nativeFs.lstatSync(candidate);
    } });
    expect(() => guard.enumerateOrganizerRoutes(root)).toThrow(`organizer route filesystem access denied: ${code}`);
  });
  it("retains in-root symlink chains and ignores only missing chained targets", () => {
    const root = temporaryRoot("mcp-coverage-chains-");
    writePage(root, "target/page.tsx");
    symlinkSync("target", path.join(root, "middle"), "dir");
    symlinkSync("middle", path.join(root, "alias"), "dir");
    symlinkSync("missing", path.join(root, "broken-middle"), "dir");
    symlinkSync("broken-middle", path.join(root, "broken-alias"), "dir");
    expect(enumerateOrganizerRoutes(root)).toEqual(["alias", "middle", "target"]);
  });
  it("accepts dotted route groups after validating interception syntax", () => {
    const root = temporaryRoot("mcp-coverage-dotted-group-");
    writePage(root, "(v1.2)/events/page.tsx");
    writePage(root, "(operations.v2)/reports/page.tsx");
    expect(enumerateOrganizerRoutes(root)).toEqual(["events", "reports"]);
  });
  it("keeps issue state and freshness outside route-operation contracts", () => {
    for (const contract of REVIEWED_OPEN_GAP_ISSUES.values())
      expect(Object.keys(contract).sort()).toEqual(["bindings", "title"]);
  });
  it("rejects closed and stale independent issue evidence without hosted mutation", () => {
    const base = { number: 736, state: "OPEN", url: "https://github.com/The-AIE/Conference-OS/issues/736", verifiedAt: "2026-12-13" };
    for (const [change, expected] of [[{ state: "CLOSED" }, "reviewed open-gap inventory issue #736 is not recorded OPEN"], [{ verifiedAt: "2026-12-05" }, "reviewed open-gap inventory issue #736 has stale reviewed verification date"]] as const)
      expect(validateMcpCoverage('{"admin/badges":{"gap":736}}', ["admin/badges"], BY_NAME, { ...noRequiredAreas, verificationDate: "2026-12-13", reviewedOpenGapIssues: new Map([[736, REVIEWED_OPEN_GAP_ISSUES.get(736)!]]), reviewedGapEvidence: new Map([[736, { ...base, ...change }]]) } as never)).toContain(expected);
  });
  it("matches every real organizer page to registered tools, a permanent exemption, or a gap", () => {
    const routes = realOrganizerRoutes;
    const raw = readFileSync(path.join(repositoryRoot, "docs/mcp-coverage.json"), "utf8");
    expect(validateMcpCoverage(raw, routes, BY_NAME)).toEqual([]);
    const coverage = JSON.parse(raw) as Record<string, unknown>;
    expect(coverage["admin/badges"]).toEqual({ gap: 736 });
    expect(coverage["admin/mcp-access"]).toEqual({
      exempt:
        "Agents must not administer their own OAuth credentials or connector session lifetime; these controls remain human-only.",
    });
    expect(coverage["admin/navigation"]).toEqual({ gap: 742 });
    expect(coverage["events/[slug]/crm/collisions"]).toEqual({ gap: 744 });
    expect(coverage["events/[slug]/crm/orgs"]).toEqual({ gap: 208 });
    expect(coverage["events/[slug]/segments"]).toEqual({ gap: 745 });
    expect(coverage["events/[slug]/settings"]).toEqual({ gap: 743 });
    expect(coverage["events/[slug]/speaker-cards"]).toEqual({ gap: 746 });
    expect(coverage["events/[slug]/sponsorship"]).toEqual({ gap: [161, 162, 163, 748] });
    expect(coverage["support/sponsors"]).toEqual({ gap: 747 });
    expect(coverage["events/[slug]/promotions"]).toEqual({ gap: 738 });
    expect(coverage["events/[slug]/recap"]).toEqual({ gap: 740 });
    expect(coverage.organization).toEqual({ gap: 741 });
    expect(coverage["organization/homepage/campaign"]).toEqual({ gap: 739 });
  });
  it("keeps the checked-in manifest generated from the single reviewed inventory", () => {
    expect(readFileSync(path.join(repositoryRoot, "docs/mcp-coverage.json"), "utf8")).toBe(renderReviewedMcpCoverageManifest()); });
  it("regenerates the checked-in manifest with the documented package command", () => {
    const output = path.join(temporaryRoot("mcp-coverage-generate-"), "mcp-coverage.json");
    coverage.generateMcpCoverageManifest(output);
    expect(readFileSync(output, "utf8")).toBe(renderReviewedMcpCoverageManifest());
    expect(readFileSync(path.join(repositoryRoot, "docs/MCP-RBAC.md"), "utf8"))
      .toContain("`npm run gen:mcp-coverage`");
  });
  it("keeps reviewed coverage and issue evidence in one canonical source", () => {
    expect(existsSync(path.join(fixtureRoot, "open-gap-evidence.json"))).toBe(false);
    expect(readFileSync(path.join(repositoryRoot, "scripts/mcp-coverage.ts"), "utf8"))
      .not.toContain("reviewedGapEvidenceJson");
  });
  it("keeps organization homepage sections separate from site settings", () => {
    const tools = ["add_homepage_section", "set_homepage_order", "update_homepage_section_config"], manifest = readManifest(), routes = realOrganizerRoutes;
    expect(REVIEWED_TOOL_COVERAGE.get("organization/homepage")).toEqual({ tools, justification: "These site-scoped tools cover homepage section creation, ordering, visibility, and configuration." }); expect(manifest["organization/homepage"]).toEqual({ tools, justification: "These site-scoped tools cover homepage section creation, ordering, visibility, and configuration." });
    manifest["organization/homepage"] = { ...manifest["organization/homepage"], tools: [...tools, "update_organization_homepage"] }; expect(validateMcpCoverage(JSON.stringify(manifest), routes, BY_NAME)).toContain("organization/homepage: tools do not match reviewed operation coverage");
    manifest["organization/homepage"] = { tools, justification: "These site-scoped tools cover homepage section creation, ordering, visibility, and configuration." }; manifest.organization = { tools, justification: "These homepage section tools do not cover the separate site settings route." }; expect(validateMcpCoverage(JSON.stringify(manifest), routes, BY_NAME)).toContain("organization: coverage discriminator does not match reviewed gap coverage");
  });
  it("keeps organization writer imports on their owning modules", () => {
    const source = (relative: string) => readFileSync(path.join(organizerRoot, "organization", relative), "utf8"), homepage = ["homepage/page.tsx", "homepage/homepage-add-section-form.tsx", "homepage/homepage-order-client.tsx", "homepage/actions.ts"].map(source).join("\n"), organization = ["page.tsx", "organization-client.tsx", "actions.ts"].map(source).join("\n");
    expect(homepage).toContain("addHomepageSection"); expect(homepage).toContain("saveHomepageOrder"); expect(homepage).toContain("saveHomepageConfig"); expect(homepage).not.toContain("saveOrganization"); expect(organization).toContain("saveOrganization"); for (const writer of ["addHomepageSection", "saveHomepageOrder", "saveHomepageConfig"]) expect(organization).not.toContain(writer);
  });
  it("keeps the required top-level inventory areas in the traversal denominator", () => {
    const routes = realOrganizerRoutes;
    for (const area of REQUIRED_TOP_LEVEL_AREAS) {
      expect(routes.some((route) => route === area || route.startsWith(`${area}/`)), area).toBe(true);
    }
  });
  it("walks the unchanged real organizer tree exactly once for the suite", () => {
    expect(realTreeWalks).toBe(1);
  });
  it("follows directory symlinks, ignores non-directory and broken symlinks, and sorts routes", () => {
    const root = temporaryRoot("mcp-coverage-");
    const target = path.join(root, "target");
    mkdirSync(target);
    writeFileSync(path.join(target, "page.tsx"), "export default function Page() {}\n");
    writeFileSync(path.join(root, "plain-file"), "not a directory\n");
    try {
      symlinkSync(target, path.join(root, "alias"), "dir");
      symlinkSync(path.join(root, "plain-file"), path.join(root, "file-link"), "file");
      symlinkSync(path.join(root, "missing"), path.join(root, "broken"), "dir");
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        ["EACCES", "EPERM", "UNKNOWN"].includes(String(error.code))
      ) {
        for (const name of ["alias", "file-link", "broken"]) {
          rmSync(path.join(root, name), { force: true });
        }
        expect(enumerateOrganizerRoutes(root)).toEqual(["target"]);
        return;
      }
      throw error;
    }
    expect(enumerateOrganizerRoutes(root)).toEqual(["alias", "target"]);
  });
  it("enumerates every configured page extension and rejects unsupported lookalikes", () => {
    const root = temporaryRoot("mcp-coverage-extensions-");
    for (const relativePath of [
      "javascript/page.js",
      "javascript-jsx/page.jsx",
      "typescript/page.ts",
      "typescript-jsx/page.tsx",
      "markdown/page.mdx",
      "backup/page.tsx.bak",
      "lookalike/webpage.tsx",
    ]) {
      writePage(root, relativePath);
    }
    expect(enumerateOrganizerRoutes(root)).toEqual([
      "javascript",
      "javascript-jsx",
      "typescript",
      "typescript-jsx",
    ]);
    expect(enumerateOrganizerRoutes(root, { pageExtensions: ["tsx", "mdx"] })).toEqual([
      "markdown", "typescript-jsx",
    ]);
    expect(configuredPageExtensions).toEqual(["tsx", "ts", "jsx", "js"]);

  });
  it("uses URL route keys for private folders, route groups, parallel slots, and nested routes", () => {
    const root = temporaryRoot("mcp-coverage-segments-");
    writePage(root, "_nav/hidden/page.tsx");
    writePage(root, "(operations)/reports/page.tsx");
    writePage(root, "@analytics/insights/page.tsx");
    writePage(root, "(operations)/@main/orders/page.tsx");
    writePage(root, "events/schedule/page.tsx");
    expect(enumerateOrganizerRoutes(root)).toEqual([
      "events/schedule",
      "insights",
      "orders",
      "reports",
    ]);
  });
  it("resolves every Next.js intercepting-folder marker to its URL route", () => {
    const root = temporaryRoot("mcp-coverage-intercepts-");
    writePage(root, "feed/@modal/(.)compose/page.tsx");
    writePage(root, "feed/@modal/(..)photo/[id]/page.tsx");
    writePage(root, "dashboard/reports/@modal/(..)(..)settings/page.tsx");
    writePage(root, "deep/nested/@modal/(...)organizer/help/[topic]/page.tsx");
    expect(enumerateOrganizerRoutes(root)).toEqual([
      "feed/compose",
      "help/[topic]",
      "photo/[id]",
      "settings",
    ]);
  });
  it("includes in-root page symlinks and rejects file and directory links outside the root", () => {
    const unsupported = assertOutsideRootSymlinks();
    if (unsupported) expect(["EACCES", "EPERM", "UNKNOWN"]).toContain((unsupported as NodeJS.ErrnoException).code);
  });
  it.each(["EACCES", "EPERM", "UNKNOWN"])("handles unsupported symlink creation privilege for %s", (code) => {
    const error = Object.assign(new Error("fixture link creation denied"), { code });
    let calls = 0;
    expect(assertOutsideRootSymlinks((...args) => { if (++calls === 2) throw error; return symlinkSync(...args); })).toBe(error);
  });
  it("always exercises the walker's portable filesystem boundary predicate", () => {
    const root = path.resolve("organizer");
    expect(isInsideOrganizerRoot(root, root)).toBe(true);
    expect(isInsideOrganizerRoot(root, path.join(root, "nested/page.tsx"))).toBe(true);
    for (const outside of [path.dirname(root), `${root}-outside`, path.resolve(root, "../escaped/page.tsx")])
      expect(isInsideOrganizerRoot(root, outside)).toBe(false);
    expect(isInsideOrganizerRoot(root, path.join(root, "..beta/page.tsx"))).toBe(true);
    const fixtureRoot = temporaryRoot("mcp-coverage-dotdot-child-");
    writePage(fixtureRoot, "..beta/page.tsx");
    expect(enumerateOrganizerRoutes(fixtureRoot)).toEqual(["..beta"]);
  });
  it("keeps route keys stable across URL-neutral group and slot reorganizations", () => {
    const directRoot = temporaryRoot("mcp-coverage-direct-");
    const wrappedRoot = temporaryRoot("mcp-coverage-wrapped-");
    writePage(directRoot, "reports/page.tsx");
    writePage(wrappedRoot, "(operations)/@main/reports/page.tsx");
    expect(enumerateOrganizerRoutes(wrappedRoot)).toEqual(enumerateOrganizerRoutes(directRoot));
    expect(enumerateOrganizerRoutes(wrappedRoot)).toEqual(["reports"]);
  });
  it("rejects empty and broken traversal instead of passing vacuously", () => {
    const emptyRoot = temporaryRoot("mcp-coverage-empty-");
    expect(validateMcpCoverage("{}", enumerateOrganizerRoutes(emptyRoot), BY_NAME, noRequiredAreas)).toContain(
      "route traversal found zero organizer pages",
    );
    expect(() => enumerateOrganizerRoutes(path.join(emptyRoot, "missing"))).toThrow();
  });
  it.each([
    ["invalid-json.json", "manifest must be valid JSON"], ["duplicate-route-key.json", "duplicate route key: admin"],
    ["missing-route.json", "missing route key: admin"], ["stale-route.json", "stale route key: stale"],
    ["misspelled-tool.json", "unknown BY_NAME tool"], ["gap-zero.json", "gap must be a positive integer"],
    ["gap-negative.json", "gap must be a positive integer"], ["gap-fractional.json", "gap must be a positive integer"],
    ["gap-string.json", "gap must be a positive integer"], ["tools-empty.json", "tools must be a non-empty array"],
    ["tools-duplicate.json", "tool names must be unique"], ["zero-discriminator.json", "exactly one of tools, exempt, or gap"],
    ["multiple-discriminators.json", "exactly one of tools, exempt, or gap"], ["exempt-empty.json", "at least 15 characters"],
    ["exempt-short.json", "at least 15 characters"], ["exempt-n-a.json", "must not be a placeholder"],
    ["exempt-na.json", "must not be a placeholder"], ["exempt-todo.json", "must not be a placeholder"],
    ["exempt-tbd.json", "must not be a placeholder"], ["exempt-later.json", "must not be a placeholder"],
    ["exempt-future.json", "must not be a placeholder"], ["exempt-not-yet.json", "must not be a placeholder"],
    ["exempt-not-currently-exposed.json", "must not be a placeholder"],
  ])("rejects negative fixture %s", (name, expectedError) => {
    expect(validateFixture(name).join("\n")).toContain(expectedError);
  });
  it.each([
    "Not currently exposed.", "Not applicable.", "To be determined", "Will add later.",
    "Not exposed yet.", "TODO: decide later on this", "N/A - not yet exposed here",
    "Not applicable for now, revisit later", "To be determined after launch",
    "Will add later when the provider is ready", "Later, after the event launch", "N.A. this route",
    "n.a. human only", "T.B.D. after launch window", "N . A . for this route", "T-B-D after launch window",
  ])("rejects placeholder-intent exemption %s", (reason) => {
    const raw = JSON.stringify({ admin: { exempt: reason } });
    expect(validateMcpCoverage(raw, ["admin"], BY_NAME, noRequiredAreas)).toContain(
      "admin: exempt reason must not be a placeholder",
    );
  });
  it("accepts a specific durable exemption explanation", () => {
    const raw = JSON.stringify({
      admin: {
        exempt: "This page only displays local diagnostic metadata for human troubleshooting.",
      },
    });
    expect(validateMcpCoverage(raw, ["admin"], BY_NAME, noRequiredAreas)).toEqual([]);
  });
  it("rejects dotted placeholders replacing reviewed tool coverage in the full manifest", () => {
    const manifest = readManifest();
    manifest.legal = { exempt: "T.B.D. after launch window" };
    expect(validateMcpCoverage(JSON.stringify(manifest), realOrganizerRoutes, BY_NAME))
      .toContain("legal: exempt reason must not be a placeholder");
  });
  it.each([
    "Named administrator review of deployment identity remains human-only.",
    "This page presents N.A. regional diagnostic metadata for human troubleshooting.",
  ])("accepts concrete rationale without confusing prose with placeholder tokens: %s", (exempt) => {
    expect(validateMcpCoverage(JSON.stringify({ admin: { exempt } }), ["admin"], BY_NAME, noRequiredAreas)).toEqual([]);
  });
  it.each([
    ["events/[slug]/settings", ["whoami"]],
    ["events/[slug]/segments", ["list_saved_segments", "evaluate_saved_segment"]],
    ["events/[slug]/projects", ["list_projects", "list_project_templates"]],
    ["events/[slug]/crm/collisions", ["crm_search_contacts", "crm_get_contact_history"]],
    ["events/[slug]/crm/orgs", ["crm_search_contacts", "crm_get_subject"]],
    ["events/[slug]/sponsorship", ["list_sponsors", "crm_unrenewed_sponsors"]],
    ["support/sponsors", ["crm_list_support_cases", "list_sponsors"]],
    ["events/[slug]/support", ["crm_list_support_cases"]],
    ["admin/system", ["whoami", "get_design_contract", "install_status"]],
  ])("rejects registered but operation-incomplete tools for %s", (route, tools) => {
    const raw = JSON.stringify({
      [route]: {
        tools,
        justification:
          "This plausible and deliberately long prose claims complete coverage for every operation on the route.",
      },
    });
    expect(
      validateMcpCoverage(raw, [route], BY_NAME, {
        ...noRequiredAreas,
        enforceReviewedToolCoverage: true,
      }),
    ).toContain(`${route}: tools do not match reviewed operation coverage`);
  });
  it("pins speaker-card QA and download behavior instead of upload behavior", () => {
    const route = "events/[slug]/speaker-cards";
    const falseUploadClaim = JSON.stringify({
      [route]: {
        tools: ["list_speakers", "update_speaker", "upload_event_image"],
        justification:
          "These tools supposedly cover speaker card QA filters and existing-card downloads.",
      },
    });
    expect(
      validateMcpCoverage(falseUploadClaim, [route], BY_NAME, {
        ...noRequiredAreas,
        enforceReviewedToolCoverage: true,
      }),
    ).toContain(`${route}: tools do not match reviewed operation coverage`);
  });
  it("binds support queue seeding and saved-view writes to the support route", () => {
    const route = "events/[slug]/support";
    const bindings = REVIEWED_OPEN_GAP_ISSUES.get(757)!.bindings;
    expect.soft(bindings).toContainEqual({ route, operations: [
      "seed default support queues", "create saved support views", "delete saved support views",
    ] });
    expect(validateMcpCoverage(JSON.stringify({ [route]: { gap: [168, 757] } }), [route], BY_NAME, noRequiredAreas)).toEqual([]);
    const metadata = REVIEWED_OPEN_GAP_ISSUES.get(757)!;
    for (const replacement of [
      bindings.filter((item) => item.route !== route),
      bindings.map((item) => item.route === route ? { ...item, operations: ["list support cases"] } : item),
    ]) {
      expect(validateMcpCoverage(JSON.stringify({ [route]: { gap: [168, 757] } }), [route], BY_NAME, {
        ...noRequiredAreas, reviewedOpenGapIssues: new Map([[168, REVIEWED_OPEN_GAP_ISSUES.get(168)!], [757, { ...metadata, bindings: replacement }]]),
        reviewedGapEvidence: reviewedEvidenceFor(168, 757),
      })).toContain("reviewed open-gap inventory issue #757 does not match reviewed route-operation bindings");
    }
    expect(readManifest()[route]).toEqual({ gap: [168, 757] });
  });
  it("requires a concrete reviewable justification for registered tool coverage", () => {
    const raw = JSON.stringify({ admin: { tools: ["whoami"] } });
    expect(validateMcpCoverage(raw, ["admin"], BY_NAME, noRequiredAreas)).toContain(
      "admin: tools coverage requires a concrete justification",
    );
  });
  it.each([
    {
      route: "admin/system",
      tools: ["whoami", "get_design_contract", "install_status"],
      justification:
        "These registered tools exercise structural validation with operation review explicitly disabled for this fixture.",
    },
    {
      route: "legal",
      tools: ["list_legal_documents", "upsert_legal_document"],
      justification:
        "These system-scoped read and write tools cover the route's legal-document operations.",
    },
  ])("accepts reviewed mixed-capability coverage for $route", ({ route, tools, justification }) => {
    const raw = JSON.stringify({ [route]: { tools, justification } });
    expect(validateMcpCoverage(raw, [route], BY_NAME, noRequiredAreas)).toEqual([]);
  });
  it("rejects unsorted manifest route keys", () => {
    const raw = '{"venues":{"gap":190},"admin":{"gap":190}}';
    expect(validateMcpCoverage(raw, ["admin", "venues"], BY_NAME, noRequiredAreas)).toContain(
      "manifest route keys must be sorted",
    );
  });
  it("pins the deployment-identity exemption to the actual human diagnostic read", () => {
    const route = "admin/system";
    const exempt = "Reads this deployment's version, commit SHA, environment, and git ref for direct human troubleshooting; deployment identity inspection remains a site-admin diagnostic workflow.";
    const manifest = readManifest();
    expect(manifest[route]).toEqual({ exempt });
    expect(validateMcpCoverage(JSON.stringify({ [route]: { exempt } }), [route], BY_NAME, { ...noRequiredAreas, enforceReviewedToolCoverage: true })).toEqual([]);
    expect(validateMcpCoverage(JSON.stringify({ [route]: { exempt: "No independent organizer operation exists here." } }), [route], BY_NAME, { ...noRequiredAreas, enforceReviewedToolCoverage: true }))
      .toContain(`${route}: exemption does not match reviewed operation rationale`);
  });
  it("requires the event-search exemption to acknowledge record reads and human review", () => {
    const route = "events/[slug]/search";
    const exempt = "Searches this event's sessions, registrations, sponsors, CFP submissions, expenses, and vendors, including registration data; this cross-record navigation read remains human-only so an organizer reviews potentially personal results in the authenticated event UI.";
    const manifest = readManifest();
    expect.soft(manifest[route]).toEqual({ exempt });
    expect(validateMcpCoverage(JSON.stringify({ [route]: { exempt } }), [route], BY_NAME, { ...noRequiredAreas, enforceReviewedToolCoverage: true })).toEqual([]);
    manifest[route] = { exempt: "Interactive UI navigation search has no independent organizer operation." };
    expect(validateMcpCoverage(JSON.stringify(manifest), realOrganizerRoutes, BY_NAME))
      .toContain(`${route}: exemption does not match reviewed operation rationale`);
  });
  it("uses source order for numeric-looking route keys", () => {
    const sorted = '{"10":{"exempt":"A durable human-only route reason."},"2":{"exempt":"A second durable human-only reason."}}';
    const unsorted = '{"2":{"exempt":"A second durable human-only reason."},"10":{"exempt":"A durable human-only route reason."}}';
    expect(validateMcpCoverage(sorted, ["10", "2"], BY_NAME, noRequiredAreas)).toEqual([]);
    expect(validateMcpCoverage(unsorted, ["10", "2"], BY_NAME, noRequiredAreas)).toContain(
      "manifest route keys must be sorted",
    );
  });
  it("uses code-unit ordering for digits, punctuation, brackets, and case", () => {
    const keys = ["events/admin", "events/[slug]", "events/2026-recap", "events/Zebra"];
    expect(compareMcpCoverageRouteKeys).toBeTypeOf("function");
    const ordered = [...keys].sort(compareMcpCoverageRouteKeys);
    expect(ordered).toEqual([
      "events/2026-recap",
      "events/Zebra",
      "events/[slug]",
      "events/admin",
    ]);
    const raw = `{${ordered.map((key) => `${JSON.stringify(key)}:${JSON.stringify({
      exempt: `Concrete human-only operation for route ${key} remains in the authenticated UI.`,
    })}`).join(",")}}`;
    expect(validateMcpCoverage(raw, ordered, BY_NAME, noRequiredAreas)).toEqual([]);
    for (let index = 0; index < ordered.length - 1; index += 1) {
      const mutated = [...ordered];
      [mutated[index], mutated[index + 1]] = [mutated[index + 1], mutated[index]];
      const unsortedRaw = `{${mutated.map((key) => `${JSON.stringify(key)}:${JSON.stringify({
        exempt: `Concrete human-only operation for route ${key} remains in the authenticated UI.`,
      })}`).join(",")}}`;
      expect(validateMcpCoverage(unsortedRaw, ordered, BY_NAME, noRequiredAreas)).toContain(
        "manifest route keys must be sorted",
      );
    }
    proveComparatorConsumers(loadGuard());
  });
  it.each([
    ['{"admin":{"tools":["get_event_info"],"tools":["bogus"]}}', "tools"],
    ['{"admin":{"gap":1,"gap":0}}', "gap"],
    [
      '{"admin":{"exempt":"A durable human-only reason.","exempt":"Another durable reason."}}',
      "exempt",
    ],
  ])("rejects duplicate route discriminator keys in %s", (raw, key) => {
    expect(validateMcpCoverage(raw, ["admin"], BY_NAME, noRequiredAreas)).toContain(
      `admin: duplicate coverage key: ${key}`,
    );
  });
  it("accepts reviewed open gap #736 and rejects stale or unlisted issue numbers", () => {
    expect(
      validateMcpCoverage('{"admin/badges":{"gap":736}}', ["admin/badges"], BY_NAME, noRequiredAreas),
    ).toEqual([]);
    expect(
      validateMcpCoverage('{"admin":{"gap":734}}', ["admin"], BY_NAME, noRequiredAreas),
    ).toContain("admin: gap issue #734 is not in the reviewed open-gap inventory");
    expect(
      validateMcpCoverage('{"admin":{"gap":763}}', ["admin"], BY_NAME, noRequiredAreas),
    ).toContain("admin: gap issue #763 is not in the reviewed open-gap inventory");
  });
  it("rejects closed and unused reviewed gap metadata without a network lookup", () => {
    const reviewedOpenGapIssues = new Map([
      [736, REVIEWED_OPEN_GAP_ISSUES.get(736)!],
      [999, { title: "A deliberately unused open gap", bindings: [{ route: "unused", operations: ["unused operation"] }] }],
    ]);
    const reviewedGapEvidence = new Map([[736, { ...REVIEWED_GAP_EVIDENCE.get(736)!, state: "CLOSED" as const }],
      [999, { number: 999, state: "OPEN" as const, url: "https://github.com/The-AIE/Conference-OS/issues/999", verifiedAt: "2026-12-13" }]]);
    const errors = validateMcpCoverage(
      '{"admin":{"gap":736}}',
      ["admin"],
      BY_NAME,
      {
        ...noRequiredAreas,
        reviewedOpenGapIssues, reviewedGapEvidence,
        requireAllReviewedGapIssuesUsed: true,
      } as never,
    );
    expect(errors).toContain("admin: gap issue #736 is not recorded OPEN in reviewed metadata");
    expect(errors).toContain("reviewed open-gap inventory issue #999 is unused");
  });
  it.each([
    ["9999-99-99", "invalid reviewed verification date"],
    ["2026-12-14", "future reviewed verification date"],
    ["2026-11-01", "stale reviewed verification date"],
  ])("rejects %s gap verification metadata", (verifiedAt, expected) => {
    const reviewedGapEvidence = new Map([[736, { ...REVIEWED_GAP_EVIDENCE.get(736)!, verifiedAt }]]);
    const errors = validateMcpCoverage(
      '{"admin/badges":{"gap":736}}',
      ["admin/badges"],
      BY_NAME,
      {
        ...noRequiredAreas,
        reviewedOpenGapIssues: new Map([[736, REVIEWED_OPEN_GAP_ISSUES.get(736)!]]), reviewedGapEvidence,
        verificationDate: "2026-12-13",
      } as never,
    );
    expect(errors.join("\n")).toContain(expected);
  });
  it("rejects closed state, title substitution, and route-operation substitution", () => {
    const reviewedOpenGapIssues = new Map([
      [
        736,
        {
          ...REVIEWED_OPEN_GAP_ISSUES.get(736)!,
          bindings: [{ route: "admin/navigation", operations: ["edit site navigation"] }],
        },
      ],
      [
        742,
        {
          ...REVIEWED_OPEN_GAP_ISSUES.get(742)!,
          title: "A plausible paraphrase of the real issue title",
          bindings: [{ route: "custom/route", operations: ["manage badge catalog"] }],
        },
      ],
    ]);
    const errors = validateMcpCoverage(
      '{"admin/badges":{"gap":742},"admin/navigation":{"gap":736}}',
      ["admin/badges", "admin/navigation"],
      BY_NAME,
      {
        ...noRequiredAreas,
        reviewedOpenGapIssues,
        reviewedGapEvidence: new Map([[736, { ...REVIEWED_GAP_EVIDENCE.get(736)!, state: "CLOSED" }], [742, REVIEWED_GAP_EVIDENCE.get(742)!]]),
        verificationDate: "2026-12-13",
      } as never,
    );
    expect(errors.join("\n")).toContain("does not match exact reviewed title");
    expect(errors.join("\n")).toContain("is not bound to this route");
    expect(errors.join("\n")).toContain("not recorded OPEN");
  });
  it("expires reviewed evidence after seven days without silently renewing offline metadata", () => {
    const raw = '{"admin/badges":{"gap":736}}';
    const options = { ...noRequiredAreas, reviewedOpenGapIssues: new Map([[736, REVIEWED_OPEN_GAP_ISSUES.get(736)!]]), reviewedGapEvidence: new Map([[736, REVIEWED_GAP_EVIDENCE.get(736)!]]) };
    expect(validateMcpCoverage(raw, ["admin/badges"], BY_NAME, { ...options, verificationDate: "2026-12-20" })).toEqual([]);
    expect(validateMcpCoverage(raw, ["admin/badges"], BY_NAME, { ...options, verificationDate: "2026-12-21" }))
      .toContain("reviewed open-gap inventory issue #736 has stale reviewed verification date");
  });
  it("does not age unchanged reviewed evidence against the wall clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2099-12-31T23:59:59.000Z"));
    try {
      expect(validateMcpCoverage(readFileSync(path.join(repositoryRoot, "docs/mcp-coverage.json"), "utf8"),
        realOrganizerRoutes, BY_NAME)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
  it("validates every reviewed evidence field before parsing dates", () => {
    const issue = REVIEWED_OPEN_GAP_ISSUES.get(736)!;
    const base = REVIEWED_GAP_EVIDENCE.get(736)!;
    for (const [evidence, expected] of [
      [{ ...base, verifiedAt: 20261213 }, "verifiedAt must be a string"],
      [{ ...base, state: true }, "state must be a string"],
      [{ state: "OPEN", url: base.url }, "must have exactly number, state, url, and verifiedAt"],
      [{ ...base, unexpected: "field" }, "must have exactly number, state, url, and verifiedAt"],
    ] as const) {
      const errors = validateMcpCoverage('{"admin/badges":{"gap":736}}', ["admin/badges"], BY_NAME, {
        ...noRequiredAreas,
        reviewedOpenGapIssues: new Map([[736, issue]]),
        reviewedGapEvidence: new Map([[736, evidence]]) as never,
        verificationDate: "2026-12-13",
      });
      expect(errors.join("\n")).toContain(`reviewed open-gap evidence issue #736 ${expected}`);
      if (expected.includes("verifiedAt")) expect(errors.join("\n")).not.toContain("invalid reviewed verification date");
    }
  });
  it("rejects a partial reviewed gap contract instead of filtering evidence", () => {
    const raw = '{"admin/badges":{"gap":736}}';
    expect(validateMcpCoverage(raw, ["admin/badges"], BY_NAME, {
      ...noRequiredAreas, reviewedOpenGapIssues: new Map([[736, REVIEWED_OPEN_GAP_ISSUES.get(736)!]]),
    })).toEqual(["reviewed gap inventory and evidence must be injected together"]);
    expect(validateMcpCoverage(raw, ["admin/badges"], BY_NAME, {
      ...noRequiredAreas, reviewedGapEvidence: new Map([[736, REVIEWED_GAP_EVIDENCE.get(736)!]]),
    })).toEqual(["reviewed gap inventory and evidence must be injected together"]);
  });
  it("rejects duplicate route-operation gap bindings", () => {
    const reviewedOpenGapIssues = new Map([
      [736, {
        ...REVIEWED_OPEN_GAP_ISSUES.get(736)!,
        bindings: [{ route: "admin/badges", operations: ["manage badge catalog", "manage badge catalog"] }],
      }],
    ]);
    expect(validateMcpCoverage('{"admin/badges":{"gap":736}}', ["admin/badges"], BY_NAME, {
      ...noRequiredAreas, reviewedOpenGapIssues, reviewedGapEvidence: reviewedEvidenceFor(736), requireAllReviewedGapIssuesUsed: false,
      verificationDate: "2026-12-13",
    } as never).join("\n")).toContain("duplicate route-operation binding");
  });
  it("keeps unused-gap rejection enabled when required areas are overridden", () => {
    const errors = validateMcpCoverage('{"admin":{"exempt":"A durable human-only diagnostic route."}}', ["admin"], BY_NAME, {
      requiredTopLevelAreas: ["admin"],
    });
    expect(errors.some((error) => error.includes("reviewed open-gap inventory issue #"))).toBe(true);
    expect(validateMcpCoverage('{"admin":{"exempt":"A durable human-only diagnostic route."}}', ["admin"], BY_NAME, {
      requiredTopLevelAreas: ["admin"], requireAllReviewedGapIssuesUsed: false,
    }).some((error) => error.includes("reviewed open-gap inventory issue #"))).toBe(false);
  });
  it("rejects unused reviewed exemptions and tool coverage after route deletion or reuse", () => {
    const manifest = readManifest();
    delete manifest.legal; delete manifest.search;
    const routes = realOrganizerRoutes.filter((route) => route !== "legal" && route !== "search");
    const errors = validateMcpCoverage(JSON.stringify(manifest), routes, BY_NAME);
    expect(errors).toContain("reviewed tool coverage route legal is unused"); expect(errors).toContain("reviewed exemption route search is unused");
    const reduced = validateMcpCoverage('{"admin":{"exempt":"Navigation hub with no independent organizer operation."}}', ["admin"], BY_NAME,
      { requiredTopLevelAreas: [], requireAllReviewedGapIssuesUsed: false, requireAllReviewedRoutesUsed: true, enforceReviewedToolCoverage: true });
    expect(reduced).toContain("reviewed tool coverage route legal is unused"); expect(reduced).toContain("reviewed exemption route search is unused");
    expect(validateMcpCoverage(JSON.stringify({ reused: { ...readManifest().legal } }), ["reused"], BY_NAME,
      { ...noRequiredAreas, enforceReviewedToolCoverage: true })).toContain("reused: tools do not match reviewed operation coverage");
  });
  it("requires every route binding even when another route still cites the omitted issue", () => {
    const manifest = readManifest();
    const routes = realOrganizerRoutes;
    expect(validateMcpCoverage(JSON.stringify(manifest), routes, BY_NAME)).toEqual([]);
    expect(manifest["events/[slug]/projects"].gap).toContain(749);
    manifest["events/[slug]/projects/[projectId]"] = { gap: 182 };
    const errors = validateMcpCoverage(JSON.stringify(manifest), routes, BY_NAME);
    expect(errors).toContain("events/[slug]/projects/[projectId]: missing reviewed gap issue #749");
    expect(errors).not.toContain("reviewed open-gap inventory issue #749 is unused");
    manifest["events/[slug]/projects/[projectId]"] = { gap: [182, 749] };
    expect(validateMcpCoverage(JSON.stringify(manifest), routes, BY_NAME)).toEqual([]);
  });
  it("reports a duplicated stale route only once in addition to its duplicate-key error", () => {
    const errors = validateMcpCoverage('{"admin":{"gap":736},"stale":{"gap":736},"stale":{"gap":736}}', ["admin"], BY_NAME, noRequiredAreas);
    expect(errors.filter((error) => error === "stale route key: stale")).toHaveLength(1);
    expect(errors).toContain("duplicate route key: stale");
  });
  it("reports nested duplicate fields in every repeated route object", () => {
    const raw = '{"admin":{"tools":["whoami"],"tools":["install_status"]},"admin":{"gap":736,"gap":742}}';
    const errors = validateMcpCoverage(raw, ["admin"], BY_NAME, noRequiredAreas);
    expect(errors).toContain("duplicate route key: admin");
    expect(errors).toContain("admin[1]: duplicate coverage key: tools");
    expect(errors).toContain("admin[2]: duplicate coverage key: gap");
  });
  it("rejects a non-object manifest top level", () => {
    expect(validateMcpCoverage("[]", ["admin"], BY_NAME, noRequiredAreas)).toEqual([
      "manifest must be one top-level JSON object",
    ]);
  });
  it("rejects a non-object route value", () => {
    expect(
      validateMcpCoverage('{"admin":null}', ["admin"], BY_NAME, noRequiredAreas),
    ).toContain("admin: coverage value must be an object");
  });
  it("rejects a non-string exemption", () => {
    expect(
      validateMcpCoverage('{"admin":{"exempt":190}}', ["admin"], BY_NAME, noRequiredAreas),
    ).toContain("admin: exempt must be a string");
  });
  it("rejects duplicate routes returned by traversal", () => {
    expect(
      validateMcpCoverage('{"admin":{"gap":190}}', ["admin", "admin"], BY_NAME, noRequiredAreas),
    ).toContain("route traversal returned duplicate organizer routes");
  });
  it("rejects traversal that misses a required top-level area", () => {
    expect(
      validateMcpCoverage('{"admin":{"gap":736}}', ["admin"], BY_NAME, {
        requiredTopLevelAreas: ["events"],
      }),
    ).toContain("route traversal missed required top-level area: events");
  });
  it("documents both maintenance points for the required top-level area invariant", () => {
    const documentation = readFileSync(path.join(repositoryRoot, "docs/MCP-RBAC.md"), "utf8");
    expect(documentation).toContain("REQUIRED_TOP_LEVEL_AREAS");
    expect(documentation).toContain("scripts/mcp-coverage.ts");
    expect(documentation).toContain("(`BY_NAME` / `MCP_TOOLS` / `toolsForRole()` / `toolsForPrincipal()`)");
    expect(documentation).not.toContain("(`REGISTRY` /");
  });
  it("rejects non-string and empty tool names", () => {
    expect(validateFixture("tools-non-string.json").join("\n")).toContain(
      "every tool name must be a non-empty string",
    );
    expect(validateFixture("tools-empty-name.json").join("\n")).toContain(
      "every tool name must be a non-empty string",
    );
  });
  it("rejects a tool present in a fragment but absent from the supplied BY_NAME registry", () => {
    const fragmentOnly = fixture("fragment-only-tool.json");
    expect(MCP_CRM_TOOLS.some((tool) => tool.name === "crm_search_contacts")).toBe(true);
    const registryWithoutFragmentTool = new Map(BY_NAME);
    registryWithoutFragmentTool.delete("crm_search_contacts");
    expect(
      validateMcpCoverage(
        fragmentOnly,
        ["admin"],
        registryWithoutFragmentTool,
        noRequiredAreas,
      ),
    ).toContain("admin: unknown BY_NAME tool: crm_search_contacts");
  });
  it.each(["manage_api_keys", "set_user_role"])(
    "rejects denylisted tool %s even when it is present in BY_NAME",
    (toolName) => {
      const registryWithDeniedTool = {
        has: (name: string) => name === toolName || BY_NAME.has(name),
      };
      const raw = JSON.stringify({ admin: { tools: [toolName] } });
      expect(
        validateMcpCoverage(raw, ["admin"], registryWithDeniedTool, noRequiredAreas),
      ).toContain(`admin: BY_NAME tool is not exposed by MCP policy: ${toolName}`);
    },
  );
  it("accepts an exposed fragment tool that is present in BY_NAME", () => {
    expect(MCP_CRM_TOOLS.some((tool) => tool.name === "crm_search_contacts")).toBe(true);
    expect(validateFixture("fragment-only-tool.json")).toEqual([]);
  });
  it("preserves route provenance and rejects group and interceptor collisions", () => {
    const root = temporaryRoot("mcp-coverage-collisions-");
    writePage(root, "feed/compose/page.tsx");
    writePage(root, "feed/@modal/(.)compose/page.tsx");
    expect(enumerateOrganizerRoutes(root)).toEqual(["feed/compose"]);
    const grouped = temporaryRoot("mcp-coverage-group-collisions-");
    writePage(grouped, "(ops)/reports/page.tsx");
    writePage(grouped, "reports/page.tsx");
    expect(() => enumerateOrganizerRoutes(grouped)).toThrow(/route collision.*reports/);
  });
  it("uses app-root semantics for absolute interceptors and excludes outside organizer targets", () => {
    const appRoot = temporaryRoot("mcp-coverage-app-root-");
    const root = path.join(appRoot, "(admin)/organizer");
    writePage(root, "events/[slug]/@modal/(...)organizer/events/[slug]/schedule/page.tsx");
    writePage(root, "events/[slug]/@modal/(...)help/page.tsx");
    writePage(root, "(...)admin/page.tsx");
    writePage(root, "help/page.tsx");
    expect(enumerateOrganizerRoutes(root, { appRoot, organizerUrlPrefix: "organizer" })).toEqual([
      "events/[slug]/schedule",
      "help",
    ]);
  });
  it("strips app-root parallel slots from the organizer prefix and deduplicates modal targets", () => {
    const appRoot = temporaryRoot("mcp-coverage-app-slot-"), root = path.join(appRoot, "@main/organizer");
    writePage(root, "events/page.tsx"); writePage(root, "events/@modal/(...)organizer/events/page.tsx");
    writePage(root, "events/@modal/(...)outside/page.tsx");
    expect(enumerateOrganizerRoutes(root, { appRoot })).toEqual(["events"]);
  });
  it("retains relative interceptor semantics without collapsing distinct paths", () => {
    const root = temporaryRoot("mcp-coverage-relative-intercepts-");
    writePage(root, "feed/@modal/(..)photo/[id]/page.tsx");
    writePage(root, "dashboard/reports/@modal/(..)(..)settings/page.tsx");
    writePage(root, "feed/settings/page.tsx");
    expect(enumerateOrganizerRoutes(root)).toEqual(["feed/settings", "photo/[id]", "settings"]);
  });
  it("normalizes every nested interception marker and preserves collision detection", () => {
    const root = temporaryRoot("mcp-coverage-nested-intercepts-");
    writePage(root, "events/[slug]/(.)photo/(..)detail/page.tsx");
    expect(enumerateOrganizerRoutes(root)).toEqual(["events/[slug]/detail"]);
    writePage(root, "events/[slug]/detail/page.tsx");
    expect(enumerateOrganizerRoutes(root)).toEqual(["events/[slug]/detail"]);
    writePage(root, "(ops)/events/[slug]/detail/page.tsx");
    expect(() => enumerateOrganizerRoutes(root)).toThrow(/organizer route collision.*events\/\[slug\]\/detail/);
  });
  it("enumerates organizer route handlers and rejects page-handler collisions", () => {
    const root = temporaryRoot("mcp-coverage-handlers-");
    writeRoute(root, "attendance/export/route.ts");
    writeRoute(root, "reports/export/route.js");
    writeRoute(root, "segments/export/route.tsx.bak");
    const routes = enumerateOrganizerRoutes(root);
    expect(routes).toEqual(["attendance/export", "reports/export"]);
    expect(validateMcpCoverage("{}", routes, BY_NAME, noRequiredAreas)).toContain(
      "missing route key: attendance/export",
    );
    expect(validateMcpCoverage('{"stale/export":{"exempt":"A durable route rationale."}}', routes, BY_NAME, noRequiredAreas)).toContain("stale route key: stale/export");
    writePage(root, "attendance/export/page.tsx");
    expect(() => enumerateOrganizerRoutes(root)).toThrow(/route collision.*attendance\/export/);
  });
  it.each(["tsx", "jsx"])("inventories route.%s mutations and rejects manifest omissions", (extension) => {
    const root = temporaryRoot("mcp-coverage-handler-extensions-");
    writePage(root, "page.tsx");
    writeRoute(root, `write/route.${extension}`);
    writeFileSync(path.join(root, `write/route.${extension}`),
      "export async function POST() { return Response.json({ written: true }); }\n");
    const routes = enumerateOrganizerRoutes(root);
    expect.soft(routes).toEqual([".", "write"]);
    expect(validateMcpCoverage('{".":{"exempt":"Human navigation landing page."}}', routes, BY_NAME, noRequiredAreas))
      .toContain("missing route key: write");
  });
  it("rejects reviewed routes switched to another coverage discriminator", () => {
    const routes = realOrganizerRoutes;
    for (const [route, replacement, expected] of [
      ["events/[slug]/support", { exempt: "Human organizers review support cases in the authenticated event UI." }, "reviewed gap coverage"],
      ["legal", { exempt: "Human organizers manage legal documents in the authenticated event UI." }, "reviewed tool coverage"],
      ["events/[slug]/search", { gap: 168 }, "reviewed exemption"],
      ["events/[slug]/search", { tools: ["get_event_info"], justification: "This event read supplies concrete information for the organizer route." }, "reviewed exemption"],
    ] as const) {
      const manifest = readManifest();
      manifest[route] = replacement;
      expect(validateMcpCoverage(JSON.stringify(manifest), routes, BY_NAME).join("\n")).toContain(`${route}: coverage discriminator does not match ${expected}`);
    }
  });
  it("uses an advancing gate date and rejects malformed overrides", () => {
    const raw = readFileSync(path.join(repositoryRoot, "docs/mcp-coverage.json"), "utf8");
    const routes = realOrganizerRoutes;
    expect(validateMcpCoverage(raw, routes, BY_NAME)).toEqual([]);
    const base = REVIEWED_OPEN_GAP_ISSUES.get(736)!;
    for (const [verificationDate, expected] of [
      ["2026-12-12", "future reviewed verification date"],
      ["2026-12-20", undefined],
      ["2026-12-21", "stale reviewed verification date"],
    ]) {
      const errors = validateMcpCoverage('{"admin/badges":{"gap":736}}', ["admin/badges"], BY_NAME, {
        ...noRequiredAreas, reviewedOpenGapIssues: new Map([[736, base]]), reviewedGapEvidence: reviewedEvidenceFor(736), verificationDate,
      });
      if (expected) expect(errors.join("\n")).toContain(expected); else expect(errors).toEqual([]);
    }
    expect(validateMcpCoverage('{"admin/badges":{"gap":736}}', ["admin/badges"], BY_NAME, {
      ...noRequiredAreas, reviewedOpenGapIssues: new Map([[736, base]]), reviewedGapEvidence: reviewedEvidenceFor(736), verificationDate: "2026/12/13",
    })).toEqual(["verificationDate must be a valid YYYY-MM-DD date"]);
    expect(validateMcpCoverage('{"admin/badges":{"gap":736}}', ["admin/badges"], BY_NAME, {
      ...noRequiredAreas, reviewedOpenGapIssues: new Map([[736, base]]), reviewedGapEvidence: reviewedEvidenceFor(736), verificationDate: "2026-12-13",
    })).toEqual([]);
  });
  it("keeps reviewed issue facts independent from every supplied metadata field", () => {
    const base = REVIEWED_OPEN_GAP_ISSUES.get(736)!, evidence = REVIEWED_GAP_EVIDENCE.get(736)!;
    const raw = '{"admin/badges":{"gap":736}}';
    expect(validateMcpCoverage(raw, ["admin/badges"], BY_NAME, {
      ...noRequiredAreas, verificationDate: "2026-12-21",
    })).toContain("reviewed open-gap inventory issue #736 has stale reviewed verification date");
    for (const [change, expected] of [[{ title: `${base.title} changed` }, "does not match exact reviewed title"],
      [{ bindings: [{ route: "admin/navigation", operations: ["manage badge catalog"] }] }, "does not match reviewed route-operation bindings"]] as const) {
      const reviewedOpenGapIssues = new Map([[736, { ...base, ...change }]]);
      expect(validateMcpCoverage(raw, ["admin/badges"], BY_NAME, {
        ...noRequiredAreas, reviewedOpenGapIssues, reviewedGapEvidence: reviewedEvidenceFor(736),
      }).join("\n")).toContain(expected);
    }
    for (const [change, expected] of [[{ verifiedAt: "2026-12-05" }, "stale reviewed verification date"], [{ state: "CLOSED" }, "is not recorded OPEN"], [{ url: `${evidence.url}/changed` }, "has invalid reviewed metadata"]] as const)
      expect(validateMcpCoverage(raw, ["admin/badges"], BY_NAME, { ...noRequiredAreas, verificationDate: "2026-12-13", reviewedOpenGapIssues: new Map([[736, base]]), reviewedGapEvidence: new Map([[736, { ...evidence, ...change }]]) } as never).join("\n")).toContain(expected);
  });
  it("uses the injected gap inventory for every route and binding lookup", () => {
    const base = REVIEWED_OPEN_GAP_ISSUES.get(736)!;
    const reviewedOpenGapIssues = new Map([[736, { ...base, bindings: [{ route: "custom/route", operations: ["manage custom route"] }] }]]);
    const options = { ...noRequiredAreas, reviewedOpenGapIssues, reviewedGapEvidence: reviewedEvidenceFor(736), enforceReviewedToolCoverage: true };
    const customErrors = validateMcpCoverage('{"custom/route":{"gap":736}}', ["custom/route"], BY_NAME, options);
    expect(customErrors).toContain("reviewed open-gap inventory issue #736 does not match reviewed route-operation bindings");
    expect(customErrors).not.toContain("custom/route: gap issue #736 is not bound to this route");
    expect(validateMcpCoverage('{"admin/badges":{"gap":736}}', ["admin/badges"], BY_NAME, options))
      .toContain("admin/badges: gap issue #736 is not bound to this route");
  });
  it("pins redirect exemptions and keeps list and create event tools separated", () => {
    const manifest = readManifest() as Record<string, unknown>;
    expect(manifest["."]).toEqual({ exempt: "Redirects to /organizer/events and has no independent organizer operation." });
    expect(manifest["events/[slug]"]).toEqual({ exempt: "Redirects to /organizer/events/[slug]/analytics and has no independent organizer operation." });
    expect(manifest.events).toEqual({ tools: ["list_all_events"], justification: "This system-scoped read lists the event catalog displayed by this route." });
    expect(manifest["events/new"]).toEqual({ tools: ["create_event"], justification: "This system-scoped write creates the event record submitted through the new-event route." });
    const routes = realOrganizerRoutes;
    for (const [route, replacement] of [
      [".", { tools: ["list_all_events"], justification: "This route lists the available organizer events for the authenticated principal." }],
      ["events/[slug]", { tools: ["get_event_info"], justification: "This route displays the selected event overview for the authenticated organizer." }],
      [".", { exempt: "This organizer landing route lists the available events." }],
      ["events/[slug]", { exempt: "This route displays the selected event overview." }],
    ] as const) {
      const changed = readManifest();
      changed[route] = replacement;
      expect(validateMcpCoverage(JSON.stringify(changed), routes, BY_NAME).join("\n")).toContain(route);
    }
    expect(validateMcpCoverage(JSON.stringify({ events: { tools: ["list_all_events", "create_event"], justification: "These tools list and create event records for this organizer route." } }), ["events"], BY_NAME, {
      ...noRequiredAreas, enforceReviewedToolCoverage: true,
    })).toContain("events: tools do not match reviewed operation coverage");
    expect(validateMcpCoverage(JSON.stringify({ "events/new": { tools: ["list_all_events"], justification: "This tool lists event records for the new-event organizer route." } }), ["events/new"], BY_NAME, {
      ...noRequiredAreas, enforceReviewedToolCoverage: true,
    })).toContain("events/new: tools do not match reviewed operation coverage");
  });
  it("binds every messaging, support, report, revenue, and CE write to truthful issues", () => {
    const operations = (issue: number, route: string) => REVIEWED_OPEN_GAP_ISSUES.get(issue)!.bindings.find((item) => item.route === route)!.operations;
    expect(operations(756, "events/[slug]/messaging")).toEqual(["send broadcasts immediately", "send test broadcasts"]);
    expect(operations(757, "events/[slug]/support")).toEqual(["seed default support queues", "create saved support views", "delete saved support views"]);
    expect(operations(757, "events/[slug]/support/settings")).toEqual([
      "seed default support queues", "create support queues", "update support queues", "delete support queues",
      "update CSAT-on-resolve", "update auto-ack settings", "create routing rules", "update routing rules", "delete routing rules",
    ]);
    expect(operations(758, "events/[slug]/reports")).toEqual(["generate reports", "send reports"]);
    expect(operations(758, "events/[slug]/revenue")).toEqual(["set revenue targets"]);
    expect(operations(758, "events/[slug]/ce-readiness")).toEqual(["create CE programs", "update CE programs", "delete CE programs", "create and update CE approvals", "delete CE approvals", "create and update CE roles", "delete CE roles"]);
    const manifest = readManifest();
    expect(manifest["events/[slug]/messaging"].gap).toEqual([167, 756]);
    expect(manifest["events/[slug]/support"].gap).toEqual([168, 757]);
    expect(manifest["events/[slug]/support/settings"].gap).toBe(757);
    for (const route of ["events/[slug]/ce-readiness", "events/[slug]/reports", "events/[slug]/revenue"])
      expect(manifest[route].gap).toEqual([175, 758]);
    manifest["events/[slug]/messaging"] = { gap: 167 };
    expect(validateMcpCoverage(JSON.stringify(manifest), realOrganizerRoutes, BY_NAME))
      .toContain("events/[slug]/messaging: missing reviewed gap issue #756");
  });
  it("rejects omitted and reduced operation bindings", () => {
    for (const [issue, route, operations] of [
      [756, "events/[slug]/messaging", ["draft, preview, and schedule broadcasts"]],
      [757, "events/[slug]/support/settings", ["manage support routing"]],
      [758, "events/[slug]/reports", ["read reports"]],
      [758, "events/[slug]/revenue", ["read revenue"]],
      [758, "events/[slug]/ce-readiness", ["read ce-readiness"]],
    ] as const) {
      const metadata = REVIEWED_OPEN_GAP_ISSUES.get(issue)!;
      const bindings = metadata.bindings.map((item) => item.route === route ? { route, operations } : item);
      const errors = validateMcpCoverage(JSON.stringify({ [route]: { gap: issue } }), [route], BY_NAME, {
        ...noRequiredAreas, reviewedOpenGapIssues: new Map([[issue, { ...metadata, bindings }]]),
        reviewedGapEvidence: reviewedEvidenceFor(issue),
      });
      expect(errors).toContain(`reviewed open-gap inventory issue #${issue} does not match reviewed route-operation bindings`);
    }
  });
  it.each([
    "to-be-determined after launch window", "to.be.determined after launch window", "to_be_determined after launch window",
    "not-yet-exposed any agent workflow here", "will-add-later when an agent tool exists", "pending future MCP work",
    "none until an owner decides", "coming soon after launch", "not yet implemented agents here",
  ])("rejects normalized placeholder bypass in the full manifest: %s", (exempt) => {
    const manifest = readManifest();
    manifest.admin = { exempt };
    expect(validateMcpCoverage(JSON.stringify(manifest), realOrganizerRoutes, BY_NAME))
      .toContain("admin: exempt reason must not be a placeholder");
  });
  it.each(["Pending invoices require a finance administrator's approval.", "None of the automated tools may approve privacy erasure requests.", "Pendington review remains a named human workflow.", "Nonetheless the legal owner must review this route."])(
    "accepts concrete prose that does not consist of a placeholder phrase: %s",
    (exempt) => expect(validateMcpCoverage(JSON.stringify({ admin: { exempt } }), ["admin"], BY_NAME, noRequiredAreas)).toEqual([]),
  );
  it("accepts concrete prose without a broad placeholder prefix blacklist", () => {
    expect(validateMcpCoverage(JSON.stringify({ admin: { exempt: "Later-stage refund approvals require finance sign-off." } }), ["admin"], BY_NAME, noRequiredAreas)).toEqual([]);
  });
  it("requires an exact reviewed exemption for new and formerly-gapped routes", () => {
    expect(validateMcpCoverage(JSON.stringify({ "events/[slug]/payouts": { exempt: "Human-only workflow now." } }), ["events/[slug]/payouts"], BY_NAME, { ...noRequiredAreas, enforceReviewedToolCoverage: true }))
      .toContain("events/[slug]/payouts: exemption is not in the reviewed route inventory");
    const manifest = readManifest();
    manifest["events/[slug]/promotions"] = { exempt: "Human organizers manage paid promotions in the authenticated UI." };
    expect(validateMcpCoverage(JSON.stringify(manifest), realOrganizerRoutes, BY_NAME))
      .toContain("events/[slug]/promotions: coverage discriminator does not match reviewed gap coverage");
  });
  it("excludes relative interceptors that over-climb the organizer root", () => {
    const root = temporaryRoot("mcp-coverage-over-climb-");
    writePage(root, "(..)login/page.tsx");
    writePage(root, "events/(..)(..)outside/page.tsx");
    writePage(root, "events/deep/(..)inside/page.tsx");
    writePage(root, "events/deep/more/(..)(..)also-inside/page.tsx");
    expect(enumerateOrganizerRoutes(root)).toEqual(["events/also-inside", "events/inside"]);
  });
  it("matches all segments in a multi-segment absolute organizer prefix", () => {
    const appRoot = temporaryRoot("mcp-coverage-multi-prefix-");
    const root = path.join(appRoot, "portal/organizer");
    writePage(root, "@modal/(...)portal/organizer/events/page.tsx");
    writePage(root, "@modal/(...)portal/outside/page.tsx");
    expect(enumerateOrganizerRoutes(root, { appRoot, organizerUrlPrefix: "portal/organizer" })).toEqual(["events"]);
    const chained = path.join(appRoot, "portal/organizer-two");
    writePage(chained, "@modal/(...)portal/(.)organizer-two/events/page.tsx");
    writePage(chained, "@modal/(...)portal/(..)escape/page.tsx");
    expect(enumerateOrganizerRoutes(chained, { appRoot, organizerUrlPrefix: "portal/organizer-two" })).toEqual(["events"]);
    writePage(chained, "@modal/(...)portal/(.)/malformed/page.tsx");
    expect(() => enumerateOrganizerRoutes(chained, { appRoot, organizerUrlPrefix: "portal/organizer-two" })).toThrow("invalid organizer interception route");
  });
  it("keeps duplicate and order scans correct for escaped keys and nested values", () => {
    const raw = '{"a":{"exempt":"A durable human-only reason with { nested-looking } text."},"a\\u002fb":{"exempt":"Another durable human-only route reason."},"a/b":{"exempt":"A duplicate escaped route reason."}}';
    const errors = validateMcpCoverage(raw, ["a", "a/b"], BY_NAME, noRequiredAreas);
    expect(errors).toContain("duplicate route key: a/b");
    const large = Object.fromEntries(Array.from({ length: 250 }, (_, index) => [`route-${String(index).padStart(3, "0")}`, { exempt: `Concrete human-only operation ${index} stays in the authenticated UI.` }]));
    expect(validateMcpCoverage(JSON.stringify(large), Object.keys(large), BY_NAME, noRequiredAreas)).toEqual([]);
  });
  it("rejects exact issue metadata URL mutation from the canonical offline source", () => {
    const changed = new Map([[736, { ...REVIEWED_GAP_EVIDENCE.get(736)!, url: "https://github.com/The-AIE/Conference-OS/issues/999" }]]);
    expect(validateMcpCoverage('{"admin/badges":{"gap":736}}', ["admin/badges"], BY_NAME, {
      ...noRequiredAreas, reviewedOpenGapIssues: new Map([[736, REVIEWED_OPEN_GAP_ISSUES.get(736)!]]), reviewedGapEvidence: changed,
    })).toContain("reviewed open-gap inventory issue #736 has invalid reviewed metadata");
  });
  it("normalizes later interception markers with Next.js nested-marker semantics", () => {
    const root = temporaryRoot("mcp-coverage-first-marker-");
    writePage(root, "events/settings/page.tsx");
    for (const source of ["events/@modal/(...)organizer/events/(.)settings", "@modal/(...)organizer/(..)secret"]) {
      writePage(root, `${source}/page.tsx`);
    }
    expect(enumerateOrganizerRoutes(root)).toEqual(["events/settings"]);
  });
  it("changing the literal changes route discovery and the value imported by Next config", async () => {
    const source = readFileSync(path.join(repositoryRoot, "src/lib/page-extensions.ts"), "utf8");
    const root = configFixture(source.replace('"js"]', '"js", "mdx"]'));
    writePage(root, "src/app/(admin)/organizer/markdown/page.mdx");
    const extensions = await coverage.verifyPageExtensionsContract(root);
    expect(extensions).toEqual([...configuredPageExtensions, "mdx"]);
    expect(await coverage.enumerateConfiguredOrganizerRoutes(root)).toEqual(["markdown"]);
  });
  it("requires exact reviewed justification as well as exact reviewed tool names", () => {
    const manifest = readManifest();
    const legal = manifest.legal;
    const replacement = "X".repeat(legal.justification!.length);
    manifest.legal = { ...legal, justification: replacement };
    expect(validateMcpCoverage(JSON.stringify(manifest), realOrganizerRoutes, BY_NAME))
      .toContain("legal: tools do not match reviewed operation coverage");
  });
  it.each([
    'const extensions = ["tsx", "mdx"]; export default extensions;',
    'export default makeExtensions();',
    'export default ["tsx", extension];',
    'export default [];',
    'export default ["tsx", "tsx"];',
    'export default [""];',
    'let pageExtensions = ["tsx"]; export default pageExtensions;',
    'const pageExtensions = ["tsx"]; export default pageExtensions;',
  ])("rejects a non-literal or ambiguous pageExtensions source: %s", async (source) => {
    await expect(coverage.verifyPageExtensionsContract(configFixture(source))).rejects.toThrow("literal pageExtensions module");
  });
  it("rejects effectful alternatives to the literal pageExtensions source", async () => {
    for (const source of [
      'const value = ["tsx"]; Object.defineProperty(value, "0", { value: "mdx" }); export default value;',
      'const value = ["tsx"]; Reflect.set(value, 0, "mdx"); export default value;',
      'const value = ["tsx"]; Object.assign(value, ["mdx"]); export default value;',
      'const value = ["tsx"]; value[0] = "mdx"; export default value;',
      'let value = ["tsx"]; value = ["mdx"]; export default value;',
    ]) await expect(coverage.verifyPageExtensionsContract(configFixture(source))).rejects.toThrow("literal pageExtensions module");
  });
  it("rejects a reassigned alias before the real exported config is consumed", async () => {
    const source = 'let alias = ["tsx"]; alias = ["mdx"]; Object.defineProperty(alias, "0", { value: "js" }); export default alias;';
    await expect(coverage.verifyPageExtensionsContract(configFixture(source))).rejects.toThrow("literal pageExtensions module");
  });
  it.each(["NA route is human only", "N/A route is human only", "to-do after security review", "to do after security review"])(
    "rejects separator variants in both coverage rationales: %s", (reason) => {
      expect.soft(validateMcpCoverage(JSON.stringify({ admin: { exempt: reason } }), ["admin"], BY_NAME, noRequiredAreas))
        .toContain("admin: exempt reason must not be a placeholder");
      expect.soft(validateMcpCoverage(JSON.stringify({ admin: { tools: ["whoami"], justification: `${reason} after the owner meeting.` } }), ["admin"], BY_NAME, noRequiredAreas))
        .toContain("admin: tools coverage requires a concrete justification");
    });
  it("deduplicates parallel page companions while retaining slot-only and nested routes", () => {
    const root = temporaryRoot("mcp-coverage-slot-companions-");
    writePage(root, "feed/page.tsx");
    writePage(root, "feed/@modal/page.tsx");
    writePage(root, "feed/@aside/page.tsx");
    expect(enumerateOrganizerRoutes(root)).toEqual(["feed"]);
    writePage(root, "feed/@modal/photo/page.tsx");
    writePage(root, "only/@modal/page.tsx");
    writePage(root, "only/@aside/page.tsx");
    expect(() => enumerateOrganizerRoutes(root)).toThrow(/route collision.*only/);
    writePage(root, "only/page.tsx");
    expect(enumerateOrganizerRoutes(root)).toEqual(["feed", "feed/photo", "only"]);
    writePage(root, "(ops)/feed/page.tsx");
    expect(() => enumerateOrganizerRoutes(root)).toThrow(/route collision.*feed/);
  });
  it("treats @children as canonical while retaining ordinary slot companions", () => {
    const collision = temporaryRoot("mcp-coverage-children-collision-");
    writePage(collision, "admin/page.tsx"); writePage(collision, "admin/@children/page.tsx");
    expect(() => enumerateOrganizerRoutes(collision)).toThrow(/organizer route collision.*admin/);
    const lone = temporaryRoot("mcp-coverage-children-lone-"); writePage(lone, "admin/@children/page.tsx");
    expect(enumerateOrganizerRoutes(lone)).toEqual(["admin"]);
    writePage(lone, "admin/@modal/page.tsx"); expect(enumerateOrganizerRoutes(lone)).toEqual(["admin"]);
  });
  it("does not shadow route-binding helpers while reading imported wrappers", () => {
    expect(readFileSync(path.join(repositoryRoot, "scripts/mcp-coverage.ts"), "utf8")).not.toContain("for (const binding of bindings.elements)");
  });
});
