/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const routePath =
  "src/app/(admin)/organizer/events/[slug]/crm/pipeline/page.tsx";
const presentationPaths = [
  "src/app/(admin)/organizer/events/[slug]/crm/pipeline/loading.tsx",
  "src/app/(admin)/organizer/events/[slug]/crm/pipeline/sponsorship-mode-nav.tsx",
  "src/app/(admin)/organizer/events/[slug]/crm/pipeline/sponsorship-portfolio.tsx",
  "src/app/(admin)/organizer/events/[slug]/crm/pipeline/sponsorship-revenue-cockpit.tsx",
  "src/app/(admin)/organizer/events/[slug]/crm/people/[kind]/[id]/sponsorship-deal-detail.tsx",
] as const;

describe("CRM premium workspace responsive boundary (#1697)", () => {
  it("adds zero server queries and keeps the route on the two existing readers", () => {
    const route = readFileSync(routePath, "utf8");
    const presentation = presentationPaths
      .map((path) => readFileSync(path, "utf8"))
      .join("\n");

    expect(
      route.match(/await readSponsorship(?:RevenueCockpit|Workspace)\(/g),
    ).toEqual([
      "await readSponsorshipRevenueCockpit(",
      "await readSponsorshipWorkspace(",
    ]);
    expect(route).not.toMatch(
      /@\/lib\/db|prisma\.|\.(?:findMany|findFirst|findUnique)\(/,
    );
    expect(presentation).not.toMatch(
      /@\/lib\/db|@prisma\/client|prisma\.|\.(?:findMany|findFirst|findUnique|create|update|upsert|delete)\(/,
    );
  });

  it("ships deterministic loading, narrow navigation, focus, and long-content contracts", () => {
    const loading = readFileSync(presentationPaths[0], "utf8");
    const modeNav = readFileSync(presentationPaths[1], "utf8");
    const presentation = presentationPaths
      .slice(2)
      .map((path) => readFileSync(path, "utf8"))
      .join("\n");

    expect(loading).toContain('aria-busy="true"');
    expect(loading).toContain("Loading sponsorship workspace");
    expect(modeNav).toContain('aria-label="Sponsorship workspace mode"');
    expect(modeNav).toContain('aria-current={active ? "page" : undefined}');
    expect(modeNav).toContain("grid-cols-2");
    expect(modeNav).toContain("min-h-11");
    expect(modeNav).toContain("focus-visible:ring-2");
    expect(presentation).toContain("sm:flex-row");
    expect(presentation).toContain("[overflow-wrap:anywhere]");
    expect(presentation).toContain('aria-live="polite"');
  });

  it("retains stable query and anchor deep links for both workspace modes", () => {
    const route = readFileSync(routePath, "utf8");
    const modeNav = readFileSync(presentationPaths[1], "utf8");
    const portfolio = readFileSync(presentationPaths[2], "utf8");
    const revenue = readFileSync(presentationPaths[3], "utf8");

    expect(route).toContain('id="sponsorship-workspace-content"');
    expect(route).toContain('href="#sponsorship-workspace-content"');
    expect(modeNav).toContain("?mode=revenue");
    expect(portfolio).toContain('id="unlinked-sponsor-cases"');
    expect(portfolio).toContain('id="sponsor-portfolio-heading"');
    expect(revenue).toContain('id="sponsorship-revenue-heading"');
    expect(revenue).toContain('id="sponsorship-stage-heading"');
    expect(revenue).toContain('mode: "revenue"');
  });
});
