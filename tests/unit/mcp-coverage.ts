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

export const REVIEWED_OPEN_GAP_ISSUES: ReadonlySet<number> = new Set([
  139, 152, 155, 167, 168, 171, 175, 178, 182, 186, 208, 736,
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
]);

const ORGANIZER_PAGE_FILES = new Set(["page.js", "page.jsx", "page.ts", "page.tsx"]);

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

function urlSegments(segments: readonly string[], directoryName: string): string[] {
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
  reviewedOpenGapIssues?: ReadonlySet<number>;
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
  if (source.kind !== "object") return ["manifest must be one top-level JSON object"];

  const manifestKeys = source.entries.map(({ key }) => key);
  const duplicateKeys = manifestKeys.filter((key, index) => manifestKeys.indexOf(key) !== index);
  for (const key of [...new Set(duplicateKeys)].sort()) {
    errors.push(`duplicate route key: ${key}`);
  }

  const sortedManifestKeys = [...manifestKeys].sort();
  if (JSON.stringify(manifestKeys) !== JSON.stringify(sortedManifestKeys)) {
    errors.push("manifest route keys must be sorted");
  }

  const sortedRouteKeys = [...routeKeys].sort();
  if (sortedRouteKeys.length === 0) errors.push("route traversal found zero organizer pages");
  if (new Set(sortedRouteKeys).size !== sortedRouteKeys.length) {
    errors.push("route traversal returned duplicate organizer routes");
  }

  for (const area of options.requiredTopLevelAreas ?? REQUIRED_TOP_LEVEL_AREAS) {
    if (!sortedRouteKeys.some((key) => key === area || key.startsWith(`${area}/`))) {
      errors.push(`route traversal missed required top-level area: ${area}`);
    }
  }

  for (const route of sortedRouteKeys) {
    if (!Object.hasOwn(parsed, route)) errors.push(`missing route key: ${route}`);
  }
  for (const route of manifestKeys) {
    if (!sortedRouteKeys.includes(route)) errors.push(`stale route key: ${route}`);
  }

  for (const [route, value] of Object.entries(parsed)) {
    if (!isRecord(value)) {
      errors.push(`${route}: coverage value must be an object`);
      continue;
    }
    const sourceValue = source.entries.filter(({ key }) => key === route).at(-1)?.value;
    const discriminators =
      sourceValue?.kind === "object"
        ? sourceValue.entries.map(({ key }) => key)
        : Object.keys(value);
    const duplicateDiscriminators = discriminators.filter(
      (key, index) => discriminators.indexOf(key) !== index,
    );
    for (const key of [...new Set(duplicateDiscriminators)].sort()) {
      errors.push(`${route}: duplicate coverage key: ${key}`);
    }
    if (
      discriminators.length !== 1 ||
      !["tools", "exempt", "gap"].includes(discriminators[0] ?? "")
    ) {
      errors.push(`${route}: coverage value must have exactly one of tools, exempt, or gap`);
      continue;
    }

    if ("tools" in value) {
      if (!Array.isArray(value.tools) || value.tools.length === 0) {
        errors.push(`${route}: tools must be a non-empty array`);
        continue;
      }
      if (value.tools.some((name) => typeof name !== "string" || name.length === 0)) {
        errors.push(`${route}: every tool name must be a non-empty string`);
        continue;
      }
      const tools = value.tools as string[];
      if (new Set(tools).size !== tools.length) {
        errors.push(`${route}: tool names must be unique within the route`);
      }
      for (const tool of tools) {
        if (!toolRegistry.has(tool)) {
          errors.push(`${route}: unknown BY_NAME tool: ${tool}`);
        } else if (isDeniedMcpTool(tool)) {
          errors.push(`${route}: BY_NAME tool is not exposed by MCP policy: ${tool}`);
        }
      }
    } else if ("gap" in value) {
      if (!Number.isInteger(value.gap) || (value.gap as number) <= 0) {
        errors.push(`${route}: gap must be a positive integer issue number`);
      } else if (
        !(options.reviewedOpenGapIssues ?? REVIEWED_OPEN_GAP_ISSUES).has(value.gap as number)
      ) {
        errors.push(
          `${route}: gap issue #${String(value.gap)} is not in the reviewed open-gap inventory`,
        );
      }
    } else {
      if (typeof value.exempt !== "string") {
        errors.push(`${route}: exempt must be a string`);
        continue;
      }
      const reason = value.exempt.trim();
      if (reason.length < 15) errors.push(`${route}: exempt reason must have at least 15 characters`);
      if (isPlaceholderExemption(reason)) {
        errors.push(`${route}: exempt reason must not be a placeholder`);
      }
    }
  }

  return errors;
}

export function enumerateOrganizerRoutes(root: string): string[] {
  const routes = new Set<string>();

  function visit(directory: string, segments: string[], ancestors: ReadonlySet<string>): void {
    const realDirectory = realpathSync(directory);
    if (ancestors.has(realDirectory)) return;
    const nextAncestors = new Set(ancestors).add(realDirectory);
    const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name),
    );

    if (entries.some((entry) => entry.isFile() && ORGANIZER_PAGE_FILES.has(entry.name))) {
      routes.add(segments.length === 0 ? "." : segments.join("/"));
    }

    for (const entry of entries) {
      if (entry.name.startsWith("_")) continue;
      const entryPath = path.join(directory, entry.name);
      let isDirectory = entry.isDirectory();
      if (entry.isSymbolicLink()) {
        try {
          isDirectory = statSync(entryPath).isDirectory();
        } catch {
          isDirectory = false;
        }
      }
      if (isDirectory) visit(entryPath, urlSegments(segments, entry.name), nextAncestors);
    }
  }

  visit(root, [], new Set());
  return [...routes].sort();
}
