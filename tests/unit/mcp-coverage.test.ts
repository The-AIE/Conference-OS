/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractInterceptionRouteInformation } from "next/dist/shared/lib/router/utils/interception-routes";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { MCP_CRM_TOOLS } from "../../src/lib/mcp-crm";
import { BY_NAME } from "../../src/lib/mcp-tools/registry";
import { enumerateOrganizerRoutes, isInsideOrganizerRoot, REQUIRED_TOP_LEVEL_AREAS,
  REVIEWED_OPEN_GAP_ISSUES, REVIEWED_TOOL_COVERAGE, validateMcpCoverage,
  pageExtensionsFromConfig, renderReviewedMcpCoverageManifest, validatePageExtensionsConfig } from "./mcp-coverage";
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const organizerRoot = path.join(repositoryRoot, "src/app/(admin)/organizer");
const fixtureRoot = path.join(repositoryRoot, "tests/fixtures/mcp-coverage");
const noRequiredAreas = { requiredTopLevelAreas: [], requireAllReviewedGapIssuesUsed: false,
  enforceReviewedToolCoverage: false } as const;
const REVIEWED_PAGE_EXTENSIONS = ["js", "jsx", "ts", "tsx"] as const;
const PINNED_ISSUE_CONTRACTS = [
[139,"MCP: add a read-only list_admins tool (install-wide roles, event members and API-key principals in one view)",[{"route":"admin/users","operations":["list privileged principals"]}]],[152,"MCP: read and manage ticket types and discount codes",[{"route":"events/[slug]/discount-codes","operations":["manage discount codes"]},{"route":"events/[slug]/tickets","operations":["manage ticket types"]}]],[155,"MCP: read registrations, attendees, orders and check-in; guarded check-in and confirmation writes",[{"route":"events/[slug]/attendance","operations":["read attendance"]},{"route":"events/[slug]/attendance/export","operations":["export attendance"]},{"route":"events/[slug]/checkin","operations":["check in attendees"]},{"route":"events/[slug]/invites","operations":["manage invite lists"]},{"route":"events/[slug]/invites/[listId]","operations":["manage invite-list members"]},{"route":"events/[slug]/registrations","operations":["manage registrations"]},{"route":"events/[slug]/scholarships","operations":["manage scholarship applications"]}]],
[161,"MCP: sponsorship read tools (tiers, sponsor detail, booth spaces, benefit status)",[{"route":"events/[slug]/sponsorship","operations":["read sponsorship inventory and status"]}]],[162,"MCP: sponsorship tier, sponsor attachment and benefit-status writes with a dedicated pricing scope",[{"route":"events/[slug]/sponsorship","operations":["write tiers, sponsor attachments, and benefit status"]}]],[163,"MCP: booth assignment and sponsor comp-ticket issuance",[{"route":"events/[slug]/sponsorship","operations":["assign booths and issue comp tickets"]}]],
[167,"MCP: draft and preview broadcasts, and schedule them once scheduled sending exists (no immediate send)",[{"route":"events/[slug]/messaging","operations":["draft, preview, and schedule broadcasts"]}]],[168,"MCP: support desk tools beyond listing cases (read thread, assign, status, note, draft reply, route)",[{"route":"events/[slug]/support","operations":["list support queues"]},{"route":"events/[slug]/support/cases/[caseId]","operations":["manage support case"]}]],[171,"MCP: tools for volunteers, vendors, offsite events, community and media partners, media resources and virtual sessions",[{"route":"events/[slug]/community-partners","operations":["manage community-partners"]},{"route":"events/[slug]/media","operations":["manage media"]},{"route":"events/[slug]/media-partners","operations":["manage media-partners"]},{"route":"events/[slug]/offsite-events","operations":["manage offsite-events"]},{"route":"events/[slug]/vendors","operations":["manage vendors"]},{"route":"events/[slug]/virtual","operations":["manage virtual"]},{"route":"events/[slug]/volunteers","operations":["manage volunteers"]}]],
[175,"MCP: read-only reports, revenue, traffic, activity and CE-readiness tools",[{"route":"events/[slug]/activity","operations":["read activity"]},{"route":"events/[slug]/analytics","operations":["read analytics"]},{"route":"events/[slug]/ce-readiness","operations":["read ce-readiness"]},{"route":"events/[slug]/reports","operations":["read reports"]},{"route":"events/[slug]/revenue","operations":["read revenue"]},{"route":"events/[slug]/traffic","operations":["read traffic"]},{"route":"events/[slug]/reports/export","operations":["export reports"]}]],[178,"MCP: reviews, testimonials, pull-quotes and session feedback moderation",[{"route":"events/[slug]/moderation","operations":["manage moderation"]},{"route":"events/[slug]/pull-quotes","operations":["manage pull-quotes"]},{"route":"events/[slug]/reviews","operations":["manage reviews"]},{"route":"reviews","operations":["manage site reviews"]}]],[182,"MCP: projects, tasks and event-plan tools",[{"route":"events/[slug]/projects","operations":["manage projects, tasks, milestones, and event plan"]},{"route":"events/[slug]/projects/[projectId]","operations":["manage project detail, tasks, and milestones"]},{"route":"events/[slug]/projects/team","operations":["manage project team"]}]],
[186,"MCP: integration status, event navigation and webhook subscriptions (tracking; no secrets over MCP)",[{"route":"events/[slug]/esp","operations":["manage event esp"]},{"route":"events/[slug]/integrations","operations":["manage event integrations"]},{"route":"events/[slug]/navigation","operations":["manage event navigation"]}]],[208,"CRM MCP: write tools for create, update, link, import and archive, plus list reads",[{"route":"events/[slug]/crm","operations":["list and manage CRM people"]},{"route":"events/[slug]/crm/import","operations":["import CRM records"]},{"route":"events/[slug]/crm/orgs","operations":["list CRM organizations and deals"]},{"route":"events/[slug]/crm/people/[kind]/[id]","operations":["manage CRM subject detail"]},{"route":"events/[slug]/crm/pipeline","operations":["manage sponsorship pipeline"]},{"route":"events/[slug]/crm/pipeline/deals/[eventSponsorId]","operations":["manage sponsorship deal detail"]}]],[736,"MCP coverage gap: admin/badges catalog operations",[{"route":"admin/badges","operations":["manage badge catalog"]}]],
[738,"MCP coverage gap: paid promotions operations",[{"route":"events/[slug]/promotions","operations":["manage paid promotions"]}]],[739,"MCP coverage gap: organization homepage campaign phases",[{"route":"organization/homepage/campaign","operations":["manage campaign phases"]}]],[740,"MCP coverage gap: session recap generate, edit, publish, and export",[{"route":"events/[slug]/recap","operations":["generate, edit, publish, and export recaps"]}]],
[741,"MCP coverage gap: organization site-profile settings",[{"route":"organization","operations":["manage site profile settings"]}]],[742,"MCP coverage gap: site navigation editor operations",[{"route":"admin/navigation","operations":["manage site navigation rows"]}]],[743,"MCP coverage gap: event settings surfaces",[{"route":"events/[slug]/settings","operations":["manage all event settings surfaces"]}]],
[744,"MCP coverage gap: CRM collision decisions",[{"route":"events/[slug]/crm/collisions","operations":["list and decide CRM collisions"]}]],[745,"MCP coverage gap: saved-segment lifecycle and export",[{"route":"events/[slug]/segments","operations":["create, update, delete, query, evaluate, and push segments"]},{"route":"events/[slug]/segments/export","operations":["export segment matches"]}]],[746,"MCP coverage gap: speaker-card QA and export",[{"route":"events/[slug]/speaker-cards","operations":["QA-filter and download existing speaker cards"]}]],
[747,"MCP coverage gap: site-wide sponsor support inbox",[{"route":"support/sponsors","operations":["read cross-event sponsor support and assign unrouted mail"]}]],[748,"MCP coverage gap: remaining sponsorship manager operations",[{"route":"events/[slug]/sponsorship","operations":["manage benefits, add-ons, booth catalog, sponsor details, inventory, revocation, and invitations"]}]],[749,"MCP coverage gap: remaining project and plan-of-record operations",[{"route":"events/[slug]/projects","operations":["manage playbook templates and plan-of-record data"]},{"route":"events/[slug]/projects/[projectId]","operations":["manage project ordering, team, attachments, reanchoring, and plan history"]}]],
[750,"MCP coverage gap: remaining karma catalog operations",[{"route":"admin/karma","operations":["delete and seed karma activities"]}]],[751,"MCP coverage gap: complete CFP management and review operations",[{"route":"events/[slug]/cfp","operations":["manage CFP lifecycle, reviewers, communication, and export"]},{"route":"events/[slug]/cfp/review","operations":["score and annotate CFP reviews"]}]],[752,"MCP coverage gap: complete expense board lifecycle",[{"route":"events/[slug]/expenses","operations":["manage complete expense category and item lifecycle"]}]],
[753,"MCP coverage gap: complete schedule management operations",[{"route":"events/[slug]/schedule","operations":["manage complete schedule, material, publication, and signup lifecycle"]}]],[754,"MCP coverage gap: remaining CRM workspace and sponsorship-deal operations",[{"route":"events/[slug]/crm","operations":["complete residual CRM route operations"]},{"route":"events/[slug]/crm/people/[kind]/[id]","operations":["complete residual CRM route operations"]},{"route":"events/[slug]/crm/pipeline","operations":["complete residual CRM route operations"]},{"route":"events/[slug]/crm/pipeline/deals/[eventSponsorId]","operations":["complete residual CRM route operations"]}]],[755,"MCP coverage gap: venue deletion, layouts, and booth catalog",[{"route":"venues","operations":["manage venue deletions, layouts, and booth catalog"]}]],
[756,"MCP coverage gap: messaging immediate-send and test-send operations",[{"route":"events/[slug]/messaging","operations":["send broadcasts immediately","send test broadcasts"]}]],[757,"MCP coverage gap: support queue, saved-view, CSAT, auto-ack, and routing operations",[{"route":"events/[slug]/support","operations":["seed default support queues","create saved support views","delete saved support views"]},{"route":"events/[slug]/support/settings","operations":["seed default support queues","create support queues","update support queues","delete support queues","update CSAT-on-resolve","update auto-ack settings","create routing rules","update routing rules","delete routing rules"]}]],[758,"MCP coverage gap: report generation and sending, revenue targets, and CE writes",[{"route":"events/[slug]/reports","operations":["generate reports","send reports"]},{"route":"events/[slug]/revenue","operations":["set revenue targets"]},{"route":"events/[slug]/ce-readiness","operations":["create CE programs","update CE programs","delete CE programs","create and update CE approvals","delete CE approvals","create and update CE roles","delete CE roles"]}]],
] as const;
const temporaryRoots = new Set<string>();
let realOrganizerRoutes: string[];
let realTreeWalks = 0; beforeAll(() => {
  expect(validatePageExtensionsConfig(readFileSync(path.join(repositoryRoot, "next.config.ts"), "utf8"), REVIEWED_PAGE_EXTENSIONS)).toEqual([]);
  realOrganizerRoutes = enumerateOrganizerRoutes(organizerRoot, { pageExtensions: REVIEWED_PAGE_EXTENSIONS, onTraversalStart: () => { realTreeWalks += 1; } });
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
function writePage(root: string, relativePath: string, source = "export default function Page() {}\n"): void {
  const file = path.join(root, relativePath); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, source);
}
function writeRoute(root: string, relativePath: string): void { writePage(root, relativePath, "export async function GET() { return new Response(); }\n"); }
function assertOutsideRootSymlinks(createLink: typeof symlinkSync = symlinkSync): void {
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
        expect(path.relative(root, outside).startsWith("..")).toBe(true);
        expect(enumerateOrganizerRoutes(root)).toEqual(["shared"]);
        return;
      }
    throw error;
  }
  expect(enumerateOrganizerRoutes(root)).toEqual(["alias", "shared"]);
}
describe("MCP organizer-route coverage", () => {
  it("pins issue facts and bindings independently of the authoritative coverage source", () => {
    expect([...REVIEWED_OPEN_GAP_ISSUES].map(([number, value]) => [number, value.title, value.bindings])).toEqual(PINNED_ISSUE_CONTRACTS);
    for (const [number, value] of REVIEWED_OPEN_GAP_ISSUES)
      expect(value).toMatchObject({ state: "OPEN", verifiedAt: "2026-12-13", url: `https://github.com/The-AIE/Conference-OS/issues/${number}` });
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
  it("keeps organization homepage sections separate from site settings", () => {
    const tools = ["add_homepage_section", "set_homepage_order", "update_homepage_section_config"], manifest = readManifest(), routes = realOrganizerRoutes;
    expect(REVIEWED_TOOL_COVERAGE.get("organization/homepage")).toEqual({ tools, justification: "These site-scoped tools cover homepage section creation, ordering, visibility, and configuration.", operations: ["add, order, show or hide, and configure homepage sections"] }); expect(manifest["organization/homepage"]).toEqual({ tools, justification: "These site-scoped tools cover homepage section creation, ordering, visibility, and configuration." });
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
    const customConfig = "const nextConfig = { pageExtensions: ['tsx', 'mdx'] }; export default nextConfig;";
    expect(pageExtensionsFromConfig(customConfig)).toEqual(["tsx", "mdx"]);
    expect(validatePageExtensionsConfig(customConfig, ["tsx"])).toContain(
      "configured pageExtensions do not match organizer route extensions",
    );
    for (const source of ["export default { pageExtensions: ['js', 'jsx', 'ts', 'tsx', 'mdx'] };", "export default { pageExtensions: ['js', 'jsx', 'ts'] };", "const extensions = ['js', 'jsx', 'ts', 'tsx']; export default { pageExtensions: extensions };"])
      expect(validatePageExtensionsConfig(source, REVIEWED_PAGE_EXTENSIONS)).not.toEqual([]);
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
    assertOutsideRootSymlinks();
  });
  it.each(["EACCES", "EPERM", "UNKNOWN"])("handles unsupported symlink creation privilege for %s", (code) => {
    const error = Object.assign(new Error("fixture link creation denied"), { code });
    expect(() => assertOutsideRootSymlinks(() => { throw error; })).not.toThrow();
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
      [
        736,
        {
          state: "CLOSED",
          url: "https://github.com/The-AIE/Conference-OS/issues/736",
          verifiedAt: "2026-12-13",
        },
      ],
      [
        999,
        {
          state: "OPEN",
          url: "https://github.com/The-AIE/Conference-OS/issues/999",
          verifiedAt: "2026-12-13",
        },
      ],
    ]);
    const errors = validateMcpCoverage(
      '{"admin":{"gap":736}}',
      ["admin"],
      BY_NAME,
      {
        ...noRequiredAreas,
        reviewedOpenGapIssues,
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
    const reviewedOpenGapIssues = new Map([[736, { ...REVIEWED_OPEN_GAP_ISSUES.get(736)!, verifiedAt }]]);
    const errors = validateMcpCoverage(
      '{"admin/badges":{"gap":736}}',
      ["admin/badges"],
      BY_NAME,
      {
        ...noRequiredAreas,
        reviewedOpenGapIssues,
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
          ...REVIEWED_OPEN_GAP_ISSUES.get(736)!, state: "CLOSED",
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
        verificationDate: "2026-12-13",
      } as never,
    );
    expect(errors.join("\n")).toContain("does not match exact reviewed title");
    expect(errors.join("\n")).toContain("is not bound to this route");
    expect(errors.join("\n")).toContain("not recorded OPEN");
  });
  it("expires reviewed evidence after seven days without silently renewing offline metadata", () => {
    const raw = '{"admin/badges":{"gap":736}}';
    const options = { ...noRequiredAreas, reviewedOpenGapIssues: new Map([[736, REVIEWED_OPEN_GAP_ISSUES.get(736)!]]) };
    expect(validateMcpCoverage(raw, ["admin/badges"], BY_NAME, { ...options, verificationDate: "2026-12-20" })).toEqual([]);
    expect(validateMcpCoverage(raw, ["admin/badges"], BY_NAME, { ...options, verificationDate: "2026-12-21" }))
      .toContain("reviewed open-gap inventory issue #736 has stale reviewed verification date");
  });
  it("rejects duplicate route-operation gap bindings", () => {
    const reviewedOpenGapIssues = new Map([
      [736, {
        ...REVIEWED_OPEN_GAP_ISSUES.get(736)!,
        bindings: [{ route: "admin/badges", operations: ["manage badge catalog", "manage badge catalog"] }],
      }],
    ]);
    expect(validateMcpCoverage('{"admin/badges":{"gap":736}}', ["admin/badges"], BY_NAME, {
      ...noRequiredAreas, reviewedOpenGapIssues, requireAllReviewedGapIssuesUsed: false,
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
    expect(documentation).toContain("tests/unit/mcp-coverage.ts");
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
        ...noRequiredAreas, reviewedOpenGapIssues: new Map([[736, base]]), verificationDate,
      });
      if (expected) expect(errors.join("\n")).toContain(expected); else expect(errors).toEqual([]);
    }
    expect(validateMcpCoverage('{"admin/badges":{"gap":736}}', ["admin/badges"], BY_NAME, {
      ...noRequiredAreas, reviewedOpenGapIssues: new Map([[736, base]]), verificationDate: "2026/12/13",
    })).toEqual(["verificationDate must be a valid YYYY-MM-DD date"]);
    expect(validateMcpCoverage('{"admin/badges":{"gap":736}}', ["admin/badges"], BY_NAME, {
      ...noRequiredAreas, reviewedOpenGapIssues: new Map([[736, base]]), verificationDate: "2026-12-13",
    })).toEqual([]);
  });
  it("keeps reviewed issue facts independent from every supplied metadata field", () => {
    const base = REVIEWED_OPEN_GAP_ISSUES.get(736)!;
    const raw = '{"admin/badges":{"gap":736}}';
    expect(validateMcpCoverage(raw, ["admin/badges"], BY_NAME, {
      ...noRequiredAreas, verificationDate: "2026-12-21",
    })).toContain("reviewed open-gap inventory issue #736 has stale reviewed verification date");
    for (const [change, expected] of [
      [{ verifiedAt: "2026-12-12" }, "does not match reviewed verification evidence"],
      [{ state: "CLOSED" }, "is not recorded OPEN"],
      [{ title: `${base.title} changed` }, "does not match exact reviewed title"],
      [{ url: `${base.url}/changed` }, "has invalid reviewed metadata"],
      [{ bindings: [{ route: "admin/navigation", operations: ["manage badge catalog"] }] }, "does not match reviewed route-operation bindings"],
    ] as const) {
      const reviewedOpenGapIssues = new Map([[736, { ...base, ...change }]]);
      expect(validateMcpCoverage(raw, ["admin/badges"], BY_NAME, {
        ...noRequiredAreas, reviewedOpenGapIssues,
      }).join("\n")).toContain(expected);
    }
  });
  it("uses the injected gap inventory for every route and binding lookup", () => {
    const base = REVIEWED_OPEN_GAP_ISSUES.get(736)!;
    const reviewedOpenGapIssues = new Map([[736, { ...base, bindings: [{ route: "custom/route", operations: ["manage custom route"] }] }]]);
    const options = { ...noRequiredAreas, reviewedOpenGapIssues, enforceReviewedToolCoverage: true };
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
  it.each(["Pending review by legal team", "None for now, revisit"])(
    "rejects placeholder roots in exemptions and tool justifications: %s",
    (placeholder) => {
      expect(validateMcpCoverage(JSON.stringify({ admin: { exempt: placeholder } }), ["admin"], BY_NAME, noRequiredAreas))
        .toContain("admin: exempt reason must not be a placeholder");
      expect(validateMcpCoverage(JSON.stringify({ admin: { tools: ["whoami"], justification: `${placeholder} after the owner meeting.` } }), ["admin"], BY_NAME, noRequiredAreas))
        .toContain("admin: tools coverage requires a concrete justification");
    },
  );
  it.each(["Pendington review remains a named human workflow.", "Nonetheless the legal owner must review this route."])(
    "accepts near-miss prose that does not begin with a placeholder root: %s",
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
    writePage(chained, "@modal/(...)portal/(.)/malformed/page.tsx");
    expect(extractInterceptionRouteInformation("/portal/organizer-two/@modal/(...)portal/(.)organizer-two/events").interceptedRoute).toBe("/portal/(.)organizer-two/events");
    expect(enumerateOrganizerRoutes(chained, { appRoot, organizerUrlPrefix: "portal/organizer-two" })).toEqual([]);
  });
  it("keeps duplicate and order scans correct for escaped keys and nested values", () => {
    const raw = '{"a":{"exempt":"A durable human-only reason with { nested-looking } text."},"a\\u002fb":{"exempt":"Another durable human-only route reason."},"a/b":{"exempt":"A duplicate escaped route reason."}}';
    const errors = validateMcpCoverage(raw, ["a", "a/b"], BY_NAME, noRequiredAreas);
    expect(errors).toContain("duplicate route key: a/b");
    const large = Object.fromEntries(Array.from({ length: 250 }, (_, index) => [`route-${String(index).padStart(3, "0")}`, { exempt: `Concrete human-only operation ${index} stays in the authenticated UI.` }]));
    expect(validateMcpCoverage(JSON.stringify(large), Object.keys(large), BY_NAME, noRequiredAreas)).toEqual([]);
  });
  it("rejects exact issue metadata URL mutation from the canonical offline source", () => {
    const metadata = REVIEWED_OPEN_GAP_ISSUES.get(736)!;
    const changed = new Map([[736, { ...metadata, url: "https://github.com/The-AIE/Conference-OS/issues/999" }]]);
    expect(validateMcpCoverage('{"admin/badges":{"gap":736}}', ["admin/badges"], BY_NAME, {
      ...noRequiredAreas, reviewedOpenGapIssues: changed,
    })).toContain("reviewed open-gap inventory issue #736 has invalid reviewed metadata");
  });
  it("preserves later marker-looking segments with Next.js first-marker semantics", () => {
    const root = temporaryRoot("mcp-coverage-first-marker-");
    writePage(root, "events/settings/page.tsx");
    for (const [source, target] of [
      ["events/@modal/(...)organizer/events/(.)settings", "events/(.)settings"],
      ["@modal/(...)organizer/(..)secret", "(..)secret"],
    ]) {
      expect(extractInterceptionRouteInformation(`/organizer/${source}`).interceptedRoute).toBe(`/organizer/${target}`);
      writePage(root, `${source}/page.tsx`);
    }
    expect(enumerateOrganizerRoutes(root)).toEqual(["(..)secret", "events/(.)settings", "events/settings"]);
  });
  it("reads only exported config extensions despite comments and unrelated strings", () => {
    const source = `// pageExtensions: ['tsx']
      const note = "pageExtensions: ['js']";
      const unused = { pageExtensions: ['jsx'] };
      const nextConfig = { pageExtensions: ['tsx', /* markdown */ 'mdx'] }; export default nextConfig;`;
    const pageExtensions = pageExtensionsFromConfig(source);
    expect(pageExtensions).toEqual(["tsx", "mdx"]);
    const root = temporaryRoot("mcp-coverage-config-extensions-");
    writePage(root, "markdown/page.mdx");
    expect(enumerateOrganizerRoutes(root, { pageExtensions })).toEqual(["markdown"]);
  });
  it.each([
    "const extensions = ['tsx', 'mdx']; export default { pageExtensions: extensions };",
    "const pageExtensions = ['tsx', 'mdx']; export default { pageExtensions };",
    "export default { ...otherConfig };", "export default makeConfig();", "export default { pageExtensions: [ };",
    "export default { pageExtensions: ['tsx'], pageExtensions: ['mdx'] };",
  ])("rejects unsupported or ambiguous exported pageExtensions: %s", (source) => {
    expect(() => pageExtensionsFromConfig(source)).toThrow(/next.config/);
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
    expect(enumerateOrganizerRoutes(root)).toEqual(["feed", "feed/photo", "only"]);
    writePage(root, "(ops)/feed/page.tsx");
    expect(() => enumerateOrganizerRoutes(root)).toThrow(/route collision.*feed/);
  });
});
