/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  listCrmPeople as listCrmPeopleCompat,
  listEventCrmTags as listEventCrmTagsCompat,
  listSupportCases as listSupportCasesCompat,
  listUnrenewedSponsors as listUnrenewedSponsorsCompat,
} from "@/lib/crm/local";
import { listCrmPeople } from "@/lib/crm/people-read";
import { listUnrenewedSponsors } from "@/lib/crm/renewal-read";
import { listSupportCases } from "@/lib/crm/support-case-read";
import { listEventCrmTags } from "@/lib/crm/tag-read";

const repoRoot = process.cwd();
const srcRoot = join(repoRoot, "src");
const localBarrelPath = join(srcRoot, "lib/crm/local.ts");
const dbModulePath = join(srcRoot, "lib/db");
const sourceExtensions = new Set([".ts", ".tsx", ".mts", ".cts"]);

function sourceFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return sourceExtensions.has(extname(entry.name)) ? [path] : [];
  });
}

function importSources(source: string): string[] {
  return Array.from(
    source.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g),
    (match) => match[1],
  );
}

function resolvedModulePath(file: string, specifier: string): string | null {
  if (specifier.startsWith("@/")) {
    return join(srcRoot, specifier.slice(2));
  }
  if (specifier.startsWith(".")) {
    return resolve(dirname(file), specifier);
  }
  return null;
}

const expectedDirectDbImporters = [
  "src/app/(admin)/organizer/events/[slug]/crm/actions.ts",
  "src/app/(admin)/organizer/events/[slug]/crm/collisions/page.tsx",
  "src/app/(admin)/organizer/events/[slug]/crm/import/page.tsx",
  "src/app/(admin)/organizer/events/[slug]/crm/orgs/page.tsx",
  "src/app/(admin)/organizer/events/[slug]/crm/page.tsx",
  "src/app/(admin)/organizer/events/[slug]/crm/people/[kind]/[id]/page.tsx",
  "src/lib/crm/activity.ts",
  "src/lib/crm/contact-history.ts",
  "src/lib/crm/contact-spine.ts",
  "src/lib/crm/deliverables.ts",
  "src/lib/crm/enrichment.ts",
  "src/lib/crm/people-query.ts",
  "src/lib/crm/pipeline-read.ts",
  "src/lib/crm/renewal-read.ts",
  "src/lib/crm/sponsorship-revenue-cockpit-read.ts",
  "src/lib/crm/sponsor-pipeline.ts",
  "src/lib/crm/sponsorship-deal-detail-read.ts",
  "src/lib/crm/sponsorship-workspace-read.ts",
  "src/lib/crm/subject-bundle.ts",
  "src/lib/crm/subject-commands.ts",
  "src/lib/crm/subject.ts",
  "src/lib/crm/support-case-read.ts",
  "src/lib/crm/sync.ts",
  "src/lib/crm/tag-read.ts",
  "src/lib/mcp-crm.ts",
].sort();

describe("CRM allowed-import graph", () => {
  it("keeps production callers off the compatibility barrel", () => {
    const offenders = sourceFiles(srcRoot)
      .filter((file) => file !== localBarrelPath)
      .filter((file) =>
        importSources(readFileSync(file, "utf8")).some(
          (specifier) =>
            resolvedModulePath(file, specifier) ===
            localBarrelPath.replace(/\.ts$/, ""),
        ),
      )
      .map((file) => relative(repoRoot, file));

    expect(offenders).toEqual([]);
  });

  it("keeps crm/local.ts as an explicit compatibility-only barrel", () => {
    const source = readFileSync(localBarrelPath, "utf8");
    const exportTargets = Array.from(
      source.matchAll(/from\s+["']([^"']+)["']/g),
      (match) => match[1],
    ).sort();

    expect(source).toContain('import "server-only"');
    expect(source).not.toMatch(
      /@\/lib\/db|\bprisma\s*\.|\bfunction\b|\bclass\b/,
    );
    expect(exportTargets).toEqual(
      [
        "@/lib/crm/activity",
        "@/lib/crm/contact-history",
        "@/lib/crm/local-core",
        "@/lib/crm/people-read",
        "@/lib/crm/pipeline-command",
        "@/lib/crm/pipeline-read",
        "@/lib/crm/renewal-read",
        "@/lib/crm/subject",
        "@/lib/crm/subject-bundle",
        "@/lib/crm/subject-commands",
        "@/lib/crm/support-case-read",
        "@/lib/crm/tag-read",
        "@prisma/client",
      ].sort(),
    );
  });

  it("fails closed when a new CRM owner bypasses a focused boundary", () => {
    const graphRoots = [
      join(srcRoot, "lib/crm"),
      join(srcRoot, "app/(admin)/organizer/events/[slug]/crm"),
    ];
    const candidates = [
      ...graphRoots.flatMap(sourceFiles),
      join(srcRoot, "lib/mcp-crm.ts"),
    ];
    const directDbImporters = candidates
      .filter((file) =>
        importSources(readFileSync(file, "utf8")).some(
          (specifier) => resolvedModulePath(file, specifier) === dbModulePath,
        ),
      )
      .map((file) => relative(repoRoot, file))
      .sort();

    expect(directDbImporters).toEqual(expectedDirectDbImporters);
  });

  it("preserves compatibility export identity for the migrated reads", () => {
    expect(listCrmPeopleCompat).toBe(listCrmPeople);
    expect(listEventCrmTagsCompat).toBe(listEventCrmTags);
    expect(listUnrenewedSponsorsCompat).toBe(listUnrenewedSponsors);
    expect(listSupportCasesCompat).toBe(listSupportCases);
  });
});
