/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readModelPath = "src/lib/crm/sponsorship-deal-detail-read.ts";
const routePath =
  "src/app/(admin)/organizer/events/[slug]/crm/people/[kind]/[id]/page.tsx";
const presentationPath =
  "src/app/(admin)/organizer/events/[slug]/crm/people/[kind]/[id]/sponsorship-deal-detail.tsx";

describe("CRM sponsorship deal-detail architecture boundary (#1695)", () => {
  it("builds on the #1694 resolver and never re-enters legacy support join helpers", () => {
    const source = readFileSync(readModelPath, "utf8");

    expect(source).toContain('import "server-only"');
    expect(source).toContain(
      'from "@/lib/crm/sponsorship-workspace-read"',
    );
    expect(source).toContain("buildLinkedSponsorCasesQuery");
    expect(source).toContain("sponsorEventDealSubjectPredicates");
    for (const forbidden of [
      "resolveCrmLinkForSender",
      "listSupportHistoryForCrmSubject",
      "countOpenSupportCasesForOrgs",
      "resolveEmailsForEventSponsor",
    ]) {
      expect(source).not.toContain(forbidden);
    }
  });

  it("keeps presentation free of Prisma, subsystem hotspots, and qualify/link mutations", () => {
    const presentation = readFileSync(presentationPath, "utf8");

    for (const forbidden of [
      "@/lib/db",
      "@prisma/client",
      "@/lib/crm/actions",
      "@/lib/support/actions",
      "@/lib/services/sponsorship",
      "@/lib/support/crm-history",
      "resolveCrmLinkForSender",
      "qualifySponsor",
      "linkSponsor",
      "use server",
    ]) {
      expect(presentation).not.toContain(forbidden);
    }
  });

  it("dispatches EventSponsor requests to the bounded reader before legacy subject loaders", () => {
    const route = readFileSync(routePath, "utf8");
    const dealBranch = route.indexOf("if (kind === 'EVENT_SPONSOR')");
    const legacyAuthorization = route.indexOf(
      "const access = await requireAdminOrDemoEvent(slug)",
    );

    expect(route).toContain(
      "readSponsorshipDealDetail(slug, id",
    );
    expect(route).toContain("selectedCaseId: query.selectedCaseId");
    expect(dealBranch).toBeGreaterThan(-1);
    expect(legacyAuthorization).toBeGreaterThan(dealBranch);
  });
});
