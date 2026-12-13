/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { isDeniedMcpTool } from "../../src/lib/mcp-acl";

export const REQUIRED_TOP_LEVEL_AREAS = [
  "admin",
  "compliance",
  "events",
  "health",
  "legal",
  "organization",
  "reviews",
  "support",
  "venues",
] as const;

type ReviewedOpenGapIssue = {
  state: "OPEN";
  title: string;
  url: string;
  verifiedAt: string;
};

export const REVIEWED_OPEN_GAP_ISSUES: ReadonlyMap<
  number,
  ReviewedOpenGapIssue
> = new Map([
  [
    139,
    {
      state: "OPEN",
      title: "MCP: add a read-only list_admins tool",
      url: "https://github.com/The-AIE/Conference-OS/issues/139",
      verifiedAt: "2026-12-13",
    },
  ],
  [
    152,
    {
      state: "OPEN",
      title: "MCP: read and manage ticket types and discount codes",
      url: "https://github.com/The-AIE/Conference-OS/issues/152",
      verifiedAt: "2026-12-13",
    },
  ],
  [
    155,
    {
      state: "OPEN",
      title: "MCP: registrations, attendees, orders and check-in",
      url: "https://github.com/The-AIE/Conference-OS/issues/155",
      verifiedAt: "2026-12-13",
    },
  ],
  [
    167,
    {
      state: "OPEN",
      title: "MCP: draft, preview and schedule broadcasts",
      url: "https://github.com/The-AIE/Conference-OS/issues/167",
      verifiedAt: "2026-12-13",
    },
  ],
  [
    168,
    {
      state: "OPEN",
      title: "MCP: support desk tools beyond listing cases",
      url: "https://github.com/The-AIE/Conference-OS/issues/168",
      verifiedAt: "2026-12-13",
    },
  ],
  [
    171,
    {
      state: "OPEN",
      title: "MCP: partner, media, vendor, volunteer and virtual-event tools",
      url: "https://github.com/The-AIE/Conference-OS/issues/171",
      verifiedAt: "2026-12-13",
    },
  ],
  [
    175,
    {
      state: "OPEN",
      title:
        "MCP: read-only reports, revenue, traffic, activity and CE-readiness",
      url: "https://github.com/The-AIE/Conference-OS/issues/175",
      verifiedAt: "2026-12-13",
    },
  ],
  [
    178,
    {
      state: "OPEN",
      title: "MCP: reviews, testimonials, pull-quotes and feedback moderation",
      url: "https://github.com/The-AIE/Conference-OS/issues/178",
      verifiedAt: "2026-12-13",
    },
  ],
  [
    182,
    {
      state: "OPEN",
      title: "MCP: projects, tasks and event-plan tools",
      url: "https://github.com/The-AIE/Conference-OS/issues/182",
      verifiedAt: "2026-12-13",
    },
  ],
  [
    186,
    {
      state: "OPEN",
      title: "MCP: integration status and site/event navigation",
      url: "https://github.com/The-AIE/Conference-OS/issues/186",
      verifiedAt: "2026-12-13",
    },
  ],
  [
    208,
    {
      state: "OPEN",
      title: "CRM MCP: bounded contact and organization writes",
      url: "https://github.com/The-AIE/Conference-OS/issues/208",
      verifiedAt: "2026-12-13",
    },
  ],
  [
    736,
    {
      state: "OPEN",
      title: "MCP coverage gap: admin/badges catalog operations",
      url: "https://github.com/The-AIE/Conference-OS/issues/736",
      verifiedAt: "2026-12-13",
    },
  ],
  [
    738,
    {
      state: "OPEN",
      title: "MCP coverage gap: paid promotions operations",
      url: "https://github.com/The-AIE/Conference-OS/issues/738",
      verifiedAt: "2026-12-13",
    },
  ],
  [
    739,
    {
      state: "OPEN",
      title: "MCP coverage gap: organization homepage campaign phases",
      url: "https://github.com/The-AIE/Conference-OS/issues/739",
      verifiedAt: "2026-12-13",
    },
  ],
  [
    740,
    {
      state: "OPEN",
      title:
        "MCP coverage gap: session recap generate, edit, publish, and export",
      url: "https://github.com/The-AIE/Conference-OS/issues/740",
      verifiedAt: "2026-12-13",
    },
  ],
  [
    741,
    {
      state: "OPEN",
      title: "MCP coverage gap: organization site-profile settings",
      url: "https://github.com/The-AIE/Conference-OS/issues/741",
      verifiedAt: "2026-12-13",
    },
  ],
]);

const EXEMPTION_PLACEHOLDERS = new Set([
  "n/a",
  "na",
  "todo",
  "tbd",
  "later",
  "future",
  "not yet",
  "not currently exposed",
  "not applicable",
  "to be determined",
  "will add later",
  "not exposed yet",
]);

const ORGANIZER_PAGE_FILES = new Set([
  "page.js",
  "page.jsx",
  "page.ts",
  "page.tsx",
]);

function isPlaceholderExemption(reason: string): boolean {
  const normalized = reason
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!?;:,]+$/g, "");
  if (EXEMPTION_PLACEHOLDERS.has(normalized)) return true;

  return [
    /^(?:todo|tbd)(?:\b|\s*[-:])/,
    /^n\s*\/?\s*a(?:\b|\s*[-:])/,
    /^not\s+(?:yet|currently)\s+exposed\b/,
  ].some((pattern) => pattern.test(normalized));
}

function urlSegments(
  segments: readonly string[],
  directoryName: string,
): string[] {
  const intercept = ["(..)(..)", "(...)", "(..)", "(.)"].find(
    (marker) =>
      directoryName.startsWith(marker) && directoryName.length > marker.length,
  );
  if (intercept) {
    const target = directoryName.slice(intercept.length);
    if (intercept === "(.)") return [...segments, target];
    if (intercept === "(..)") return [...segments.slice(0, -1), target];
    if (intercept === "(..)(..)") return [...segments.slice(0, -2), target];
    return [target];
  }
  if (
    directoryName.startsWith("@") ||
    (directoryName.startsWith("(") && directoryName.endsWith(")"))
  ) {
    return [...segments];
  }
  return [...segments, directoryName];
}

export type CoverageValidationOptions = {
  requiredTopLevelAreas?: readonly string[];
  reviewedOpenGapIssues?: ReadonlyMap<number, ReviewedOpenGapIssue>;
  requireAllReviewedGapIssuesUsed?: boolean;
};

type SourceValue =
  | { kind: "object"; entries: { key: string; value: SourceValue }[] }
  | { kind: "other" };

function parseSourceOrder(raw: string): SourceValue {
  let index = 0;

  function skipWhitespace(): void {
    while (/\s/.test(raw[index] ?? "")) index += 1;
  }

  function readString(): string {
    const start = index;
    index += 1;
    while (index < raw.length) {
      if (raw[index] === "\\") {
        index += 2;
        continue;
      }
      if (raw[index] === '"') {
        index += 1;
        return JSON.parse(raw.slice(start, index)) as string;
      }
      index += 1;
    }
    throw new Error("unterminated JSON string");
  }

  function readValue(): SourceValue {
    skipWhitespace();
    if (raw[index] === "{") return readObject();
    if (raw[index] === "[") {
      index += 1;
      skipWhitespace();
      while (raw[index] !== "]") {
        readValue();
        skipWhitespace();
        if (raw[index] === ",") {
          index += 1;
          continue;
        }
        break;
      }
      index += 1;
      return { kind: "other" };
    }
    if (raw[index] === '"') {
      readString();
      return { kind: "other" };
    }
    while (index < raw.length && !/[\s,}\]]/.test(raw[index] ?? "")) index += 1;
    return { kind: "other" };
  }

  function readObject(): SourceValue {
    const entries: { key: string; value: SourceValue }[] = [];
    index += 1;
    skipWhitespace();
    while (raw[index] !== "}") {
      const key = readString();
      skipWhitespace();
      index += 1;
      const value = readValue();
      entries.push({ key, value });
      skipWhitespace();
      if (raw[index] === ",") {
        index += 1;
        skipWhitespace();
        continue;
      }
      break;
    }
    index += 1;
    return { kind: "object", entries };
  }

  return readValue();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateMcpCoverage(
  raw: string,
  routeKeys: readonly string[],
  toolRegistry: Pick<ReadonlyMap<string, unknown>, "has">,
  options: CoverageValidationOptions = {},
): string[] {
  const errors: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return ["manifest must be valid JSON"];
  }

  if (!isRecord(parsed)) return ["manifest must be one top-level JSON object"];

  const source = parseSourceOrder(raw);
  if (source.kind !== "object")
    return ["manifest must be one top-level JSON object"];

  const manifestKeys = source.entries.map(({ key }) => key);
  const manifestKeySet = new Set(manifestKeys);
  const duplicateKeys = manifestKeys.filter(
    (key, index) => manifestKeys.indexOf(key) !== index,
  );
  for (const key of [...new Set(duplicateKeys)].sort()) {
    errors.push(`duplicate route key: ${key}`);
  }

  const sortedManifestKeys = [...manifestKeys].sort();
  if (JSON.stringify(manifestKeys) !== JSON.stringify(sortedManifestKeys)) {
    errors.push("manifest route keys must be sorted");
  }

  const sortedRouteKeys = [...routeKeys].sort();
  const routeKeySet = new Set(routeKeys);
  if (sortedRouteKeys.length === 0)
    errors.push("route traversal found zero organizer pages");
  if (new Set(sortedRouteKeys).size !== sortedRouteKeys.length) {
    errors.push("route traversal returned duplicate organizer routes");
  }

  for (const area of options.requiredTopLevelAreas ??
    REQUIRED_TOP_LEVEL_AREAS) {
    if (
      !sortedRouteKeys.some((key) => key === area || key.startsWith(`${area}/`))
    ) {
      errors.push(`route traversal missed required top-level area: ${area}`);
    }
  }

  for (const route of routeKeySet) {
    if (!Object.hasOwn(parsed, route))
      errors.push(`missing route key: ${route}`);
  }
  for (const route of manifestKeySet) {
    if (!routeKeySet.has(route)) errors.push(`stale route key: ${route}`);
  }

  const reviewedGapIssues =
    options.reviewedOpenGapIssues ?? REVIEWED_OPEN_GAP_ISSUES;
  const usedGapIssues = new Set<number>();

  for (const [route, value] of Object.entries(parsed)) {
    if (!isRecord(value)) {
      errors.push(`${route}: coverage value must be an object`);
      continue;
    }
    const sourceValue = source.entries
      .filter(({ key }) => key === route)
      .at(-1)?.value;
    const coverageKeys =
      sourceValue?.kind === "object"
        ? sourceValue.entries.map(({ key }) => key)
        : Object.keys(value);
    const duplicateDiscriminators = coverageKeys.filter(
      (key, index) => coverageKeys.indexOf(key) !== index,
    );
    for (const key of [...new Set(duplicateDiscriminators)].sort()) {
      errors.push(`${route}: duplicate coverage key: ${key}`);
    }
    const discriminators = coverageKeys.filter((key) =>
      ["tools", "exempt", "gap"].includes(key),
    );
    if (discriminators.length !== 1) {
      errors.push(
        `${route}: coverage value must have exactly one of tools, exempt, or gap`,
      );
      continue;
    }

    const allowedKeys =
      discriminators[0] === "tools"
        ? new Set(["tools", "justification"])
        : new Set(discriminators);
    if (coverageKeys.some((key) => !allowedKeys.has(key))) {
      errors.push(`${route}: coverage value has an unsupported key`);
      continue;
    }

    if ("tools" in value) {
      if (!Array.isArray(value.tools) || value.tools.length === 0) {
        errors.push(`${route}: tools must be a non-empty array`);
        continue;
      }
      if (
        value.tools.some(
          (name) => typeof name !== "string" || name.length === 0,
        )
      ) {
        errors.push(`${route}: every tool name must be a non-empty string`);
        continue;
      }
      const tools = value.tools as string[];
      if (
        typeof value.justification !== "string" ||
        value.justification.trim().length < 30 ||
        isPlaceholderExemption(value.justification)
      ) {
        errors.push(
          `${route}: tools coverage requires a concrete justification`,
        );
      }
      if (new Set(tools).size !== tools.length) {
        errors.push(`${route}: tool names must be unique within the route`);
      }
      for (const tool of tools) {
        if (!toolRegistry.has(tool)) {
          errors.push(`${route}: unknown BY_NAME tool: ${tool}`);
        } else if (isDeniedMcpTool(tool)) {
          errors.push(
            `${route}: BY_NAME tool is not exposed by MCP policy: ${tool}`,
          );
        }
      }
    } else if ("gap" in value) {
      if (!Number.isInteger(value.gap) || (value.gap as number) <= 0) {
        errors.push(`${route}: gap must be a positive integer issue number`);
      } else {
        const issueNumber = value.gap as number;
        usedGapIssues.add(issueNumber);
        const metadata = reviewedGapIssues.get(issueNumber);
        if (!metadata) {
          errors.push(
            `${route}: gap issue #${String(value.gap)} is not in the reviewed open-gap inventory`,
          );
        } else if (metadata.state !== "OPEN") {
          errors.push(
            `${route}: gap issue #${issueNumber} is not recorded OPEN in reviewed metadata`,
          );
        } else if (
          metadata.url !==
            `https://github.com/The-AIE/Conference-OS/issues/${issueNumber}` ||
          !/^\d{4}-\d{2}-\d{2}$/.test(metadata.verifiedAt) ||
          metadata.title.trim().length === 0
        ) {
          errors.push(
            `${route}: gap issue #${issueNumber} has invalid reviewed metadata`,
          );
        }
      }
    } else {
      if (typeof value.exempt !== "string") {
        errors.push(`${route}: exempt must be a string`);
        continue;
      }
      const reason = value.exempt.trim();
      if (reason.length < 15)
        errors.push(`${route}: exempt reason must have at least 15 characters`);
      if (isPlaceholderExemption(reason)) {
        errors.push(`${route}: exempt reason must not be a placeholder`);
      }
    }
  }

  if (
    options.requireAllReviewedGapIssuesUsed ??
    options.requiredTopLevelAreas === undefined
  ) {
    for (const issueNumber of reviewedGapIssues.keys()) {
      if (!usedGapIssues.has(issueNumber)) {
        errors.push(
          `reviewed open-gap inventory issue #${issueNumber} is unused`,
        );
      }
    }
  }

  return errors;
}

export function enumerateOrganizerRoutes(root: string): string[] {
  const routes = new Set<string>();
  const realRoot = realpathSync(root);

  function isInsideRoot(target: string): boolean {
    const relative = path.relative(realRoot, target);
    return (
      relative === "" ||
      (!relative.startsWith("..") && !path.isAbsolute(relative))
    );
  }

  function visit(
    directory: string,
    segments: string[],
    ancestors: ReadonlySet<string>,
  ): void {
    const realDirectory = realpathSync(directory);
    if (!isInsideRoot(realDirectory)) return;
    if (ancestors.has(realDirectory)) return;
    const nextAncestors = new Set(ancestors).add(realDirectory);
    const entries = readdirSync(directory, { withFileTypes: true }).sort(
      (left, right) => left.name.localeCompare(right.name),
    );

    if (
      entries.some((entry) => {
        if (!ORGANIZER_PAGE_FILES.has(entry.name)) return false;
        if (entry.isFile()) return true;
        if (!entry.isSymbolicLink()) return false;
        try {
          const entryPath = path.join(directory, entry.name);
          return (
            statSync(entryPath).isFile() &&
            isInsideRoot(realpathSync(entryPath))
          );
        } catch {
          return false;
        }
      })
    ) {
      routes.add(segments.length === 0 ? "." : segments.join("/"));
    }

    for (const entry of entries) {
      if (entry.name.startsWith("_")) continue;
      const entryPath = path.join(directory, entry.name);
      let isDirectory = entry.isDirectory();
      if (entry.isSymbolicLink()) {
        try {
          isDirectory =
            statSync(entryPath).isDirectory() &&
            isInsideRoot(realpathSync(entryPath));
        } catch {
          isDirectory = false;
        }
      }
      if (isDirectory)
        visit(entryPath, urlSegments(segments, entry.name), nextAncestors);
    }
  }

  visit(root, [], new Set());
  return [...routes].sort();
}
