/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readModelPath = "src/lib/crm/sponsorship-deal-detail-read.ts";
const legacySubjectRoutePath =
  "src/app/(admin)/organizer/events/[slug]/crm/people/[kind]/[id]/page.tsx";
const premiumDealRoutePath =
  "src/app/(admin)/organizer/events/[slug]/crm/pipeline/deals/[eventSponsorId]/page.tsx";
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

  it("mounts the bounded detail separately without replacing the sponsor subject workspace", () => {
    const legacyRoute = readFileSync(legacySubjectRoutePath, "utf8");
    const premiumRoute = readFileSync(premiumDealRoutePath, "utf8");

    expect(premiumRoute).toContain(
      "readSponsorshipDealDetail(slug, eventSponsorId",
    );
    expect(premiumRoute).toContain("selectedCaseId: query.selectedCaseId");
    expect(legacyRoute).not.toContain("readSponsorshipDealDetail");
    expect(legacyRoute).not.toContain("return <SponsorshipDealDetail");
    for (const retainedCapability of [
      "buildSubjectTimeline",
      "loadCrmSubjectEnrichment",
      "CrmEnrichmentPanel",
      "CrmSupportHistorySection",
      "CrmDeliverablesPanel",
      "CrmSubjectPanel",
      "showPipeline={detail.kind === 'EVENT_SPONSOR'}",
    ]) {
      expect(legacyRoute).toContain(retainedCapability);
    }
  });
});
