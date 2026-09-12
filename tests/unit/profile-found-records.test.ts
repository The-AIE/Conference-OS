/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProfileFoundRecordsSection } from "@/app/(public)/profile/found-records-section";
import { getContextualHelpByFeature } from "@/lib/contextual-help";
import {
  PROFILE_FOUND_RECORDS_DIFFERENT_EMAIL_LINE,
  PROFILE_FOUND_RECORDS_HELP_FEATURE,
  summarizeProfileFoundRecords,
} from "@/lib/profile-found-records";

const PAGE_PATH = "src/app/(public)/profile/[[...user-profile]]/page.tsx";

function decode(html: string): string {
  return html
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

describe("profile 'What we found for you' (#2001)", () => {
  it("counts registrations by event and lists CFP submissions and sessions by title", () => {
    const records = summarizeProfileFoundRecords({
      registrations: [
        { event: { id: "evt_2026", name: "All Things AI 2026" } },
        { event: { id: "evt_2025", name: "All Things AI 2025" } },
        { event: { id: "evt_2025", name: "All Things AI 2025" } },
      ],
      cfpSubmissions: [
        {
          id: "cfp_1",
          talkTitle: "Agents in production",
          event: { name: "All Things AI 2026" },
          session: null,
        },
        {
          id: "cfp_2",
          talkTitle: "Proposal title",
          event: { name: "All Things AI 2025" },
          session: { title: "Shipping evals" },
        },
      ],
    });

    expect(records.registrationsByEvent).toEqual([
      { eventId: "evt_2026", eventName: "All Things AI 2026", count: 1 },
      { eventId: "evt_2025", eventName: "All Things AI 2025", count: 2 },
    ]);
    expect(records.talks).toEqual([
      {
        id: "cfp_1",
        title: "Agents in production",
        eventName: "All Things AI 2026",
        kind: "cfp-submission",
      },
      {
        id: "cfp_2",
        title: "Shipping evals",
        eventName: "All Things AI 2025",
        kind: "speaker-session",
      },
    ]);
  });

  it("renders the found-records block with counts, titles, the email line, and a help link", () => {
    const html = decode(
      renderToStaticMarkup(
        createElement(ProfileFoundRecordsSection, {
          records: summarizeProfileFoundRecords({
            registrations: [
              { event: { id: "evt_2025", name: "All Things AI 2025" } },
              { event: { id: "evt_2025", name: "All Things AI 2025" } },
            ],
            cfpSubmissions: [
              {
                id: "cfp_1",
                talkTitle: "Agents in production",
                event: { name: "All Things AI 2026" },
              },
            ],
          }),
        }),
      ),
    );

    expect(html).toContain("What we found for you");
    expect(html).toContain("2 registrations for All Things AI 2025");
    expect(html).toContain("Your CFP submission: Agents in production");
    expect(html).toContain(PROFILE_FOUND_RECORDS_DIFFERENT_EMAIL_LINE);
    expect(PROFILE_FOUND_RECORDS_DIFFERENT_EMAIL_LINE).toBe(
      "Used a different email with us before? Add it to your account and verify it, then come back here and we'll link those records too.",
    );
    const help = getContextualHelpByFeature(PROFILE_FOUND_RECORDS_HELP_FEATURE);
    expect(html).toContain(`href="/help/${help?.guide}#${help?.section}"`);
    expect(html).toContain(`data-help-feature="${PROFILE_FOUND_RECORDS_HELP_FEATURE}"`);
    // 44px target and weights at or below 500.
    expect(html).toContain("min-h-11");
    expect(html).not.toMatch(/font-(semibold|bold|extrabold|black)/);
  });

  it("says plainly when nothing is linked yet and still shows the email line", () => {
    const html = decode(
      renderToStaticMarkup(
        createElement(ProfileFoundRecordsSection, {
          records: summarizeProfileFoundRecords({
            registrations: [],
            cfpSubmissions: [],
          }),
        }),
      ),
    );
    expect(html).toContain("What we found for you");
    expect(html).toContain("We haven't found registrations or CFP submissions");
    expect(html).not.toContain("<ul");
    expect(html).toContain(PROFILE_FOUND_RECORDS_DIFFERENT_EMAIL_LINE);
  });

  it("mounts the block on /profile after linking, and reads only owned records (unowned CFP matches only when the link failed)", () => {
    const page = readFileSync(join(process.cwd(), PAGE_PATH), "utf8");
    expect(page).toContain("<ProfileFoundRecordsSection");
    expect(page).toContain("claimCfpSubmissionsForCurrentUser()");
    expect(page).toContain("claimImportedRegistrationsForCurrentUser()");
    // CFP rows go through the owner-restricted lib read, never an ad-hoc query.
    expect(page).toContain("listProfileCfpSubmissions({");
    expect(page).toContain('linkSucceeded: cfpClaim.status === "fulfilled"');
    expect(page).not.toContain("prisma.cfpSubmission.findMany");
    expect(page).not.toContain("cfpSubmissionsForAccountWhere");
    // Registrations shown in the block are owned-only.
    expect(page).toMatch(
      /prisma\.registration\.findMany\(\{\s*where: \{ clerkUserId: userId \}/,
    );
    // Claims run before the reads so this render shows linked history.
    expect(page.indexOf("claimCfpSubmissionsForCurrentUser()")).toBeLessThan(
      page.indexOf("listProfileCfpSubmissions({"),
    );
  });
});
