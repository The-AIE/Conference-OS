/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readModelPath = "src/lib/crm/sponsorship-revenue-cockpit-read.ts";
const routePath =
  "src/app/(admin)/organizer/events/[slug]/crm/pipeline/page.tsx";
const presentationPath =
  "src/app/(admin)/organizer/events/[slug]/crm/pipeline/sponsorship-revenue-cockpit.tsx";

describe("CRM sponsorship revenue cockpit architecture boundary (#1696)", () => {
  it("reuses the authorized portfolio, existing revenue stream, dashboard math, and exactly one target read", () => {
    const source = readFileSync(readModelPath, "utf8");

    expect(source).toContain('import "server-only"');
    expect(source).toContain("readSponsorshipWorkspace");
    expect(source).toContain("getSponsorshipRevenue");
    expect(source).toContain("buildRevenueDashboard");
    expect(source).toContain(
      "SPONSORSHIP_REVENUE_COCKPIT_MAX_DB_OPERATIONS = 7",
    );
    expect(source).toContain("SPONSORSHIP_REVENUE_STREAM_DB_OPERATIONS = 6");
    expect(source.match(/prisma\.[A-Za-z]+\.[A-Za-z]+/g)).toEqual([
      "prisma.revenueTarget.findUnique",
    ]);
    expect(source).toContain("streamKey: SPONSORSHIP_STREAM_KEY");
  });

  it("keeps the mode read-only and free of parallel revenue math, billing, and pipeline mutations", () => {
    const source = readFileSync(readModelPath, "utf8");
    const presentation = readFileSync(presentationPath, "utf8");

    for (const forbidden of [
      "setRevenueTarget",
      "pipelineAmountCents",
      "stripe",
      ".create(",
      ".update(",
      ".upsert(",
      ".delete(",
    ]) {
      expect(source).not.toContain(forbidden);
    }
    for (const forbidden of [
      "@/lib/db",
      "@/lib/services/expenses",
      "@/lib/services/revenue-dashboard",
      "use server",
      "setRevenueTarget",
      "stripe",
    ]) {
      expect(presentation).not.toContain(forbidden);
    }
  });

  it("mounts revenue as a secondary mode while retaining the portfolio as primary", () => {
    const route = readFileSync(routePath, "utf8");

    expect(route).toContain(
      'first(query.mode) === "revenue" ? "revenue" : "portfolio"',
    );
    expect(route).toContain("readSponsorshipRevenueCockpit(slug");
    expect(route).toContain("readSponsorshipWorkspace(slug");
    expect(route).toContain("<SponsorshipRevenueCockpit cockpit={cockpit}");
    expect(route).toContain("<SponsorshipPortfolio workspace={workspace}");
  });
});
