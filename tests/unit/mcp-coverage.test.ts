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
  REQUIRED_TOP_LEVEL_AREAS,
  validateMcpCoverage,
} from "./mcp-coverage";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const organizerRoot = path.join(repositoryRoot, "src/app/(admin)/organizer");
const fixtureRoot = path.join(repositoryRoot, "tests/fixtures/mcp-coverage");
const noRequiredAreas = { requiredTopLevelAreas: [] } as const;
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

function fixture(name: string): string {
  return readFileSync(path.join(fixtureRoot, name), "utf8");
}

function validateFixture(name: string, routes = ["admin"]): string[] {
  return validateMcpCoverage(fixture(name), routes, BY_NAME, noRequiredAreas);
}

function writePage(root: string, relativePath: string): void {
  const file = path.join(root, relativePath);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "export default function Page() {}\n");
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
    expect(coverage["admin/navigation"]).toEqual({ gap: 186 });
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
    writePage(root, "deep/nested/@modal/(...)help/[topic]/page.tsx");

    expect(enumerateOrganizerRoutes(root)).toEqual([
      "feed/compose",
      "help/[topic]",
      "photo/[id]",
      "settings",
    ]);
  });

  it("includes in-root page symlinks and rejects file and directory links outside the root", () => {
    const root = temporaryRoot("mcp-coverage-safe-links-");
    const outside = temporaryRoot("mcp-coverage-outside-links-");
    writePage(root, "shared/page.tsx");
    writePage(outside, "escaped-directory/page.tsx");
    writePage(outside, "escaped-file/page.tsx");
    mkdirSync(path.join(root, "alias"), { recursive: true });
    mkdirSync(path.join(root, "outside-file"), { recursive: true });

    try {
      symlinkSync(
        path.join(root, "shared/page.tsx"),
        path.join(root, "alias/page.tsx"),
        "file",
      );
      symlinkSync(
        path.join(outside, "escaped-file/page.tsx"),
        path.join(root, "outside-file/page.tsx"),
        "file",
      );
      symlinkSync(
        path.join(outside, "escaped-directory"),
        path.join(root, "outside-directory"),
        "dir",
      );
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        ["EACCES", "EPERM", "UNKNOWN"].includes(String(error.code))
      ) {
        return;
      }
      throw error;
    }

    expect(enumerateOrganizerRoutes(root)).toEqual(["alias", "shared"]);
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
        "These tools report the authenticated principal, design contract, and installation status shown by this diagnostic route.",
    },
    {
      route: "events/[slug]/schedule",
      tools: ["list_sessions", "create_session", "update_session", "list_tracks"],
      justification:
        "These event-scoped read and write tools cover the route's session schedule and track operations.",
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

  it("uses source order for numeric-looking route keys", () => {
    const sorted = '{"10":{"gap":736},"2":{"gap":736}}';
    const unsorted = '{"2":{"gap":736},"10":{"gap":736}}';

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
      validateMcpCoverage(
        '{"admin/badges":{"gap":736}}',
        ["admin/badges"],
        BY_NAME,
        noRequiredAreas,
      ),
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

  it("reports a duplicated stale route only once in addition to its duplicate-key error", () => {
    const errors = validateMcpCoverage(
      '{"admin":{"gap":736},"stale":{"gap":736},"stale":{"gap":736}}',
      ["admin"],
      BY_NAME,
      noRequiredAreas,
    );

    expect(errors.filter((error) => error === "stale route key: stale")).toHaveLength(1);
    expect(errors).toContain("duplicate route key: stale");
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
      validateMcpCoverage(
        '{"admin":{"exempt":190}}',
        ["admin"],
        BY_NAME,
        noRequiredAreas,
      ),
    ).toContain("admin: exempt must be a string");
  });

  it("rejects duplicate routes returned by traversal", () => {
    expect(
      validateMcpCoverage(
        '{"admin":{"gap":190}}',
        ["admin", "admin"],
        BY_NAME,
        noRequiredAreas,
      ),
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
});
