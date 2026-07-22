/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  buildIntegrationSections,
  filterIntegrations,
  groupIntegrationsByCategory,
  matchesIntegrationQuery,
  sortIntegrationsByDisplayPriority,
} from "@/lib/integrations/inventory-grouping";
import type { IntegrationCardDto } from "@/lib/integrations/catalog-shared";

function card(
  overrides: Partial<IntegrationCardDto> &
    Pick<IntegrationCardDto, "id" | "name" | "category">,
): IntegrationCardDto {
  return {
    description: `${overrides.name} description`,
    status: "not_configured",
    statusLabel: "Not configured",
    statusDetail: "No configuration is detected.",
    requiredEnv: [],
    missingEnv: [],
    enabledForEvent: null,
    capabilities: {
      configure: { mode: "deployment", label: "Manage in deployment" },
      test: { mode: "unavailable", label: "No in-app test" },
      toggle: { mode: "unavailable", label: "Deployment managed" },
    },
    ...overrides,
  };
}

const beehiiv = card({
  id: "beehiiv",
  name: "Beehiiv",
  category: "ESP & Community",
  requiredEnv: ["BEEHIIV_API_KEY"],
});
const mailchimp = card({
  id: "mailchimp",
  name: "Mailchimp",
  category: "ESP & Community",
});
const kit = card({
  id: "kit",
  name: "Kit",
  category: "ESP & Community",
});
const resend = card({
  id: "resend",
  name: "Resend",
  category: "Communications",
  status: "connected",
  statusLabel: "Connected",
});
const slack = card({
  id: "slack",
  name: "Slack",
  category: "Communications",
  status: "error",
  statusLabel: "Error",
});
const clerk = card({
  id: "clerk",
  name: "Clerk",
  category: "Authentication",
});
const stripe = card({
  id: "stripe",
  name: "Stripe",
  category: "Payments",
});

const catalog = [mailchimp, clerk, resend, beehiiv, stripe, kit, slack];

describe("sortIntegrationsByDisplayPriority", () => {
  it("orders F-18 ESP ids Beehiiv → Mailchimp → Kit before unknowns", () => {
    const sorted = [kit, mailchimp, beehiiv, resend]
      .slice()
      .sort(sortIntegrationsByDisplayPriority);
    expect(sorted.map((item) => item.id)).toEqual([
      "beehiiv",
      "mailchimp",
      "kit",
      "resend",
    ]);
  });

  it("falls back to name when both ranks are equal", () => {
    const zebra = card({ id: "zebra", name: "Zebra", category: "Media & AI" });
    const alpha = card({ id: "alpha", name: "Alpha", category: "Media & AI" });
    const sorted = [zebra, alpha]
      .slice()
      .sort(sortIntegrationsByDisplayPriority);
    expect(sorted.map((item) => item.name)).toEqual(["Alpha", "Zebra"]);
  });
});

describe("matchesIntegrationQuery", () => {
  it("matches name, category, status label, and env var names", () => {
    expect(matchesIntegrationQuery(beehiiv, "beehiiv")).toBe(true);
    expect(matchesIntegrationQuery(beehiiv, "esp")).toBe(true);
    expect(matchesIntegrationQuery(beehiiv, "not configured")).toBe(true);
    expect(matchesIntegrationQuery(beehiiv, "beehiv_api")).toBe(false);
    expect(matchesIntegrationQuery(beehiiv, "beehiv")).toBe(false);
    expect(matchesIntegrationQuery(beehiiv, "beehii")).toBe(true);
    expect(matchesIntegrationQuery(beehiiv, "BEEHIIV_API_KEY".toLowerCase())).toBe(
      true,
    );
    expect(matchesIntegrationQuery(resend, "connected")).toBe(true);
    expect(matchesIntegrationQuery(resend, "beehiiv")).toBe(false);
  });

  it("treats empty query as match-all", () => {
    expect(matchesIntegrationQuery(beehiiv, "")).toBe(true);
  });
});

describe("filterIntegrations", () => {
  it("narrows by category filter", () => {
    const filtered = filterIntegrations(catalog, {
      categoryFilter: "ESP & Community",
    });
    expect(filtered.map((item) => item.id)).toEqual([
      "beehiiv",
      "mailchimp",
      "kit",
    ]);
  });

  it("narrows by free-text query across the full catalog", () => {
    const filtered = filterIntegrations(catalog, { query: "  Slack  " });
    expect(filtered.map((item) => item.id)).toEqual(["slack"]);
  });

  it("combines category filter and query", () => {
    const filtered = filterIntegrations(catalog, {
      categoryFilter: "Communications",
      query: "error",
    });
    expect(filtered.map((item) => item.id)).toEqual(["slack"]);
  });

  it("returns an empty list when nothing matches", () => {
    expect(
      filterIntegrations(catalog, { query: "definitely-not-an-integration" }),
    ).toEqual([]);
  });
});

describe("groupIntegrationsByCategory", () => {
  it("groups cards by category and preserves INTEGRATION_CATEGORIES order", () => {
    const sections = groupIntegrationsByCategory(catalog);
    expect(sections.map((section) => section.category)).toEqual([
      "Authentication",
      "Payments",
      "Communications",
      "ESP & Community",
    ]);
    expect(sections.find((s) => s.category === "Media & AI")).toBeUndefined();
  });

  it("sorts entries inside each section by display priority", () => {
    const sections = groupIntegrationsByCategory(catalog);
    const esp = sections.find((s) => s.category === "ESP & Community");
    expect(esp?.entries.map((item) => item.id)).toEqual([
      "beehiiv",
      "mailchimp",
      "kit",
    ]);
  });

  it("omits empty categories", () => {
    const sections = groupIntegrationsByCategory([beehiiv]);
    expect(sections).toHaveLength(1);
    expect(sections[0]?.category).toBe("ESP & Community");
  });
});

describe("buildIntegrationSections", () => {
  it("filters then groups so search still narrows section results", () => {
    const sections = buildIntegrationSections(catalog, {
      query: "mail",
    });
    expect(sections).toHaveLength(1);
    expect(sections[0]?.category).toBe("ESP & Community");
    expect(sections[0]?.entries.map((item) => item.id)).toEqual(["mailchimp"]);
  });

  it("honors category tabs while keeping priority order inside the section", () => {
    const sections = buildIntegrationSections(catalog, {
      categoryFilter: "ESP & Community",
    });
    expect(sections).toHaveLength(1);
    expect(sections[0]?.entries.map((item) => item.id)).toEqual([
      "beehiiv",
      "mailchimp",
      "kit",
    ]);
  });

  it("returns no sections when the filter excludes everything", () => {
    expect(
      buildIntegrationSections(catalog, {
        categoryFilter: "Media & AI",
        query: "stripe",
      }),
    ).toEqual([]);
  });
});
