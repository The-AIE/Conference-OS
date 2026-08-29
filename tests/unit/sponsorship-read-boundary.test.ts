/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import * as sponsorshipCompat from "@/lib/services/sponsorship";
import * as sponsorshipRead from "@/lib/services/sponsorship-read";

const readModulePath = "src/lib/services/sponsorship-read.ts";
const commandModulePath = "src/lib/services/sponsorship.ts";
const focusedConsumers = [
  "src/app/(admin)/organizer/events/[slug]/sponsorship/components/_shared.tsx",
  "src/app/(admin)/organizer/events/[slug]/sponsorship/components/tracker-tab.tsx",
  "src/app/(admin)/organizer/events/[slug]/sponsorship/page.tsx",
  "src/app/(public)/events/[eventSlug]/sponsor-claim/[claimToken]/page.tsx",
  "src/app/(public)/events/[eventSlug]/sponsors/prospectus/page.tsx",
  "src/app/(public)/sponsor/[eventSponsorId]/page.tsx",
  "src/lib/services/expenses.ts",
] as const;
const readExports = [
  "activeBoothFor",
  "boothAvailability",
  "buildInventorySnapshot",
  "computeInventoryItem",
  "computeInventoryKpis",
  "findCompTicketByClaimToken",
  "getCompTicketUsage",
  "getCompTicketUsageByEvent",
  "getEventSponsorWithContractUrl",
  "getSponsorshipInventory",
  "listBoothsForSponsor",
] as const;

describe("sponsorship read/command boundary", () => {
  it("keeps read ownership server-only and free of validation or command dependencies", () => {
    const source = readFileSync(readModulePath, "utf8");

    expect(source).toContain('import "server-only"');
    expect(source).not.toContain('from "zod"');
    expect(source).not.toContain("sponsorship.ts");
    expect(source).not.toContain("sponsorship-read.ts");
  });

  it("removes read implementations from the compatibility command service", () => {
    const source = readFileSync(commandModulePath, "utf8");

    expect(source).toContain('from "@/lib/services/sponsorship-read"');
    for (const name of readExports) {
      expect(source, name).not.toMatch(
        new RegExp(`export\\s+(?:async\\s+)?function\\s+${name}\\b`),
      );
    }
  });

  it("routes production read consumers through the focused owner module", () => {
    for (const path of focusedConsumers) {
      expect(readFileSync(path, "utf8"), path).toContain(
        "@/lib/services/sponsorship-read",
      );
    }
  });

  it("preserves compatibility identity for every extracted read", () => {
    for (const name of readExports) {
      expect(sponsorshipCompat[name], name).toBe(sponsorshipRead[name]);
    }
  });
});
