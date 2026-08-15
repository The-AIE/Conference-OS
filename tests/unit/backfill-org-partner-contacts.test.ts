/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  applyBackfillPlans,
  collectBackfillSources,
  parseBackfillArgs,
} from "../../scripts/backfill-org-partner-contacts";
import { planOrgPartnerContactBackfill } from "../../src/lib/org-partner-contacts-core";

describe("backfill-org-partner-contacts (#1221)", () => {
  it("defaults to dry-run unless --apply is passed", () => {
    expect(parseBackfillArgs([])).toEqual({ apply: false, dryRun: true });
    expect(parseBackfillArgs(["--apply"])).toEqual({
      apply: true,
      dryRun: false,
    });
  });

  it("collects parents and plans only those without an existing contact", async () => {
    const db = {
      sponsor: {
        findMany: async () => [
          {
            id: "s1",
            companyName: "Acme",
            contactName: "Ada",
            contactEmail: "ada@acme.com",
            _count: { contacts: 0 },
          },
          {
            id: "s2",
            companyName: "Already",
            contactName: "Old",
            contactEmail: "old@already.com",
            _count: { contacts: 1 },
          },
        ],
      },
      affiliateOrganization: {
        findMany: async () => [
          {
            id: "p1",
            name: "Meetup",
            contactName: "Pat",
            contactEmail: "pat@meetup.org",
            _count: { contacts: 0 },
          },
        ],
      },
    };

    const sources = await collectBackfillSources(db);
    const plans = planOrgPartnerContactBackfill(sources);
    expect(plans.map((p) => p.parent.id).sort()).toEqual(["p1", "s1"]);
    expect(plans.every((p) => p.isPrimary)).toBe(true);
  });

  it("applyBackfillPlans writes one row per plan and is re-runnable via the planner", async () => {
    const created: Array<Record<string, unknown>> = [];
    const db = {
      orgPartnerContact: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          created.push(data);
          return { id: `id-${created.length}` };
        },
      },
    };
    const plans = planOrgPartnerContactBackfill({
      sponsors: [
        {
          id: "s1",
          companyName: "Acme",
          contactName: "Ada",
          contactEmail: "ada@acme.com",
          existingContactCount: 0,
        },
      ],
      partners: [],
    });
    const n = await applyBackfillPlans(db, plans);
    expect(n).toBe(1);
    expect(created[0]).toMatchObject({
      sponsorId: "s1",
      email: "ada@acme.com",
      isPrimary: true,
      sponsorPrimaryFor: "s1",
    });

    const again = planOrgPartnerContactBackfill({
      sponsors: [
        {
          id: "s1",
          companyName: "Acme",
          contactName: "Ada",
          contactEmail: "ada@acme.com",
          existingContactCount: 1,
        },
      ],
      partners: [],
    });
    expect(again).toEqual([]);
  });
});
