/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { MCP_CRM_TOOLS } from "../../src/lib/mcp-crm";
import { BY_NAME } from "../../src/lib/mcp-tools/registry";
import {
  enumerateOrganizerRoutes,
  isInsideOrganizerRoot,
  REQUIRED_TOP_LEVEL_AREAS,
  REVIEWED_GAP_CONTRACTS,
  REVIEWED_OPEN_GAP_ISSUES,
  validateMcpCoverage,
} from "./mcp-coverage";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const organizerRoot = path.join(repositoryRoot, "src/app/(admin)/organizer");
const fixtureRoot = path.join(repositoryRoot, "tests/fixtures/mcp-coverage");
const noRequiredAreas = {
  requiredTopLevelAreas: [],
  requireAllReviewedGapIssuesUsed: false,
  enforceReviewedToolCoverage: false,
} as const;
const temporaryRoots = new Set<string>();

afterEach(() => {
  const cleanupErrors: unknown[] = [];
  for (const root of temporaryRoots) {
    try {
      rmSync(root, { force: true, recursive: true });
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  temporaryRoots.clear();
  if (cleanupErrors.length > 0) throw cleanupErrors[0];
});

function temporaryRoot(prefix: string): string {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  temporaryRoots.add(root);
  return root;
}

function readManifest(): Record<string, { gap?: number | number[]; exempt?: string }> {
  return JSON.parse(readFileSync(path.join(repositoryRoot, "docs/mcp-coverage.json"), "utf8"));
}

function fixture(name: string): string {
  return readFileSync(path.join(fixtureRoot, name), "utf8");
}

function validateFixture(name: string, routes = ["admin"]): string[] {
  return validateMcpCoverage(fixture(name), routes, BY_NAME, noRequiredAreas);
}

function writePage(root: string, relativePath: string, source = "export default function Page() {}\n"): void {
  const file = path.join(root, relativePath);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, source);
}

function writeRoute(root: string, relativePath: string): void {
  writePage(root, relativePath, "export async function GET() { return new Response(); }\n");
}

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
    if (
      error instanceof Error &&
      "code" in error &&
      ["EACCES", "EPERM", "UNKNOWN"].includes(String(error.code))
    ) {
      expect(path.relative(root, outside).startsWith("..")).toBe(true);
      expect(enumerateOrganizerRoutes(root)).toEqual(["shared"]);
    }
    // A missing filesystem fixture must fail; the portable proof also runs below.
    throw error;
  }
  expect(enumerateOrganizerRoutes(root)).toEqual(["alias", "shared"]);
}

describe("MCP organizer-route coverage", () => {
  it("matches every real organizer page to registered tools, a permanent exemption, or a gap", () => {
    const routes = enumerateOrganizerRoutes(organizerRoot);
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

  it("keeps the required top-level inventory areas in the traversal denominator", () => {
    const routes = enumerateOrganizerRoutes(organizerRoot);
    for (const area of REQUIRED_TOP_LEVEL_AREAS) {
      expect(routes.some((route) => route === area || route.startsWith(`${area}/`)), area).toBe(true);
    }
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

  it.each(["EACCES", "EPERM", "UNKNOWN"])("fails the outside-root proof when link creation raises %s", (code) => {
    const error = Object.assign(new Error("fixture link creation denied"), { code });
    expect(() => assertOutsideRootSymlinks(() => { throw error; })).toThrow(error);
  });

  it("always exercises the walker's portable filesystem boundary predicate", () => {
    const root = path.resolve("organizer");
    expect(isInsideOrganizerRoot(root, root)).toBe(true);
    expect(isInsideOrganizerRoot(root, path.join(root, "nested/page.tsx"))).toBe(true);
    for (const outside of [path.dirname(root), `${root}-outside`, path.resolve(root, "../escaped/page.tsx")])
      expect(isInsideOrganizerRoot(root, outside)).toBe(false);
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
    ["invalid-json.json", "manifest must be valid JSON"],
    ["duplicate-route-key.json", "duplicate route key: admin"],
    ["missing-route.json", "missing route key: admin"],
    ["stale-route.json", "stale route key: stale"],
    ["misspelled-tool.json", "unknown BY_NAME tool"],
    ["gap-zero.json", "gap must be a positive integer"],
    ["gap-negative.json", "gap must be a positive integer"],
    ["gap-fractional.json", "gap must be a positive integer"],
    ["gap-string.json", "gap must be a positive integer"],
    ["tools-empty.json", "tools must be a non-empty array"],
    ["tools-duplicate.json", "tool names must be unique"],
    ["zero-discriminator.json", "exactly one of tools, exempt, or gap"],
    ["multiple-discriminators.json", "exactly one of tools, exempt, or gap"],
    ["exempt-empty.json", "at least 15 characters"],
    ["exempt-short.json", "at least 15 characters"],
    ["exempt-n-a.json", "must not be a placeholder"],
    ["exempt-na.json", "must not be a placeholder"],
    ["exempt-todo.json", "must not be a placeholder"],
    ["exempt-tbd.json", "must not be a placeholder"],
    ["exempt-later.json", "must not be a placeholder"],
    ["exempt-future.json", "must not be a placeholder"],
    ["exempt-not-yet.json", "must not be a placeholder"],
    ["exempt-not-currently-exposed.json", "must not be a placeholder"],
  ])("rejects negative fixture %s", (name, expectedError) => {
    expect(validateFixture(name).join("\n")).toContain(expectedError);
  });

  it.each([
    "Not currently exposed.",
    "Not applicable.",
    "To be determined",
    "Will add later.",
    "Not exposed yet.",
    "TODO: decide later on this",
    "N/A - not yet exposed here",
    "Not applicable for now, revisit later",
    "To be determined after launch",
    "Will add later when the provider is ready",
    "Later, after the event launch",
    "N.A. this route",
    "n.a. human only",
    "T.B.D. after launch window",
    "N . A . for this route",
    "T-B-D after launch window",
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
    expect(validateMcpCoverage(JSON.stringify(manifest), enumerateOrganizerRoutes(organizerRoot), BY_NAME))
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
    const bindings = REVIEWED_GAP_CONTRACTS.get(168)!.bindings;
    expect.soft(bindings).toContainEqual({ route, operations: [
      "seed default support queues", "create saved support views", "delete saved support views",
    ] });
    expect(validateMcpCoverage(JSON.stringify({ [route]: { gap: 168 } }), [route], BY_NAME, noRequiredAreas)).toEqual([]);
    const metadata = REVIEWED_OPEN_GAP_ISSUES.get(168)!;
    for (const replacement of [
      bindings.filter((item) => item.route !== route),
      bindings.map((item) => item.route === route ? { ...item, operations: ["list support cases"] } : item),
    ]) {
      expect(validateMcpCoverage(JSON.stringify({ [route]: { gap: 168 } }), [route], BY_NAME, {
        ...noRequiredAreas, reviewedOpenGapIssues: new Map([[168, { ...metadata, bindings: replacement }]]),
      })).toContain("reviewed open-gap inventory issue #168 does not match reviewed route-operation bindings");
    }
    expect(readManifest()[route]).toEqual({ gap: 168 });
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
    expect(validateMcpCoverage(JSON.stringify({ [route]: { exempt } }), [route], BY_NAME, noRequiredAreas)).toEqual([]);
    expect(validateMcpCoverage(JSON.stringify({ [route]: { exempt: "No independent organizer operation exists here." } }), [route], BY_NAME, noRequiredAreas))
      .toContain(`${route}: exemption does not match reviewed operation rationale`);
  });

  it("requires the event-search exemption to acknowledge record reads and human review", () => {
    const route = "events/[slug]/search";
    const exempt = "Searches this event's sessions, registrations, sponsors, CFP submissions, expenses, and vendors, including registration data; this cross-record navigation read remains human-only so an organizer reviews potentially personal results in the authenticated event UI.";
    const manifest = readManifest();
    expect.soft(manifest[route]).toEqual({ exempt });
    expect(validateMcpCoverage(JSON.stringify({ [route]: { exempt } }), [route], BY_NAME, noRequiredAreas)).toEqual([]);
    manifest[route] = { exempt: "Interactive UI navigation search has no independent organizer operation." };
    expect(validateMcpCoverage(JSON.stringify(manifest), enumerateOrganizerRoutes(organizerRoot), BY_NAME))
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
          bindings: [{ route: "admin/badges", operations: ["manage badge catalog"] }],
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

  it("requires every route binding even when another route still cites the omitted issue", () => {
    const manifest = readManifest();
    const routes = enumerateOrganizerRoutes(organizerRoot);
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
    expect(() => enumerateOrganizerRoutes(root)).toThrow(/route collision.*feed\/compose/);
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
});
