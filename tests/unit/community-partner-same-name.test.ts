/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodeCommunityPartnerNotes } from "@/lib/community-partners-core";

const affiliateFindFirst = vi.hoisted(() => vi.fn());
const sponsorTierFindFirst = vi.hoisted(() => vi.fn());
const writes = vi.hoisted(() => ({
  affiliateUpdate: vi.fn(), affiliateCreate: vi.fn(),
  eventSponsorCreate: vi.fn(), eventSponsorUpdate: vi.fn(),
  sponsorCreate: vi.fn(), sponsorUpdate: vi.fn(), inviteCreate: vi.fn(),
  sponsorTierCreate: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: (run: (tx: unknown) => unknown) =>
      run({
        affiliateOrganization: {
          findFirst: affiliateFindFirst,
          update: writes.affiliateUpdate,
          create: writes.affiliateCreate,
        },
        eventSponsor: {
          findMany: async () => [{ id: "es-1", sponsorId: "tombstone-1", notes: "[cos:communityPartner affiliateOrgId=org-1 eventSponsorId=es-1]" }],
          findFirst: async () => null,
          update: writes.eventSponsorUpdate,
          create: writes.eventSponsorCreate,
          count: async () => 0,
          findUnique: async () => null,
        },
        sponsor: {
          findUnique: async ({ where }: { where: { id: string } }) => where.id === "sp-1"
            ? { id: "sp-1", contactEmail: "pat@example.com", clerkUserId: "user-1" }
            : { id: where.id, contactEmail: "retired-es-1@tombstone.invalid", clerkUserId: null },
          create: writes.sponsorCreate,
          update: writes.sponsorUpdate,
          updateMany: async () => ({ count: 0 }),
        },
        orgPartnerContact: {
          findFirst: async () => ({ id: "contact-1", name: "Pat", email: "pat@example.com" }),
          count: async () => 1,
          update: async () => ({}),
          updateMany: async () => ({ count: 0 }),
          create: async () => ({ id: "contact-1" }),
        },
        partnerOnboardingInvite: {
          findMany: async () => [],
          updateMany: async () => ({ count: 0 }),
          create: writes.inviteCreate,
        },
        virtualBooth: { updateMany: async () => ({ count: 0 }) },
      }),
    affiliateOrganization: { findFirst: affiliateFindFirst },
    sponsorTier: {
      findFirst: sponsorTierFindFirst,
      aggregate: async () => ({ _max: { displayOrder: 0 } }),
      create: writes.sponsorTierCreate,
    },
  },
}));

import { createCommunityPartner } from "@/lib/community-partners";

const partnerNotes = encodeCommunityPartnerNotes({
  affiliateOrgId: "org-1",
  eventSponsorId: "es-1",
});
const input = {
  name: "River Guild",
  contactName: "Pat Updated",
  contactEmail: "updated@example.com",
  quota: 4,
  notes: "new notes",
  logoUrl: null,
  website: "https://example.com",
};

function expectNoWrites() {
  for (const write of Object.values(writes)) expect(write).not.toHaveBeenCalled();
}

describe("createCommunityPartner same-name rejection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sponsorTierFindFirst.mockResolvedValue({ id: "tier-1" });
  });

  it("rejects an active community partner without writing", async () => {
    affiliateFindFirst.mockResolvedValue({ id: "org-1", notes: partnerNotes });
    await expect(createCommunityPartner("event-1", input)).rejects.toThrow(
      "A community partner with this name already exists.",
    );
    expectNoWrites();
  });

  it("rejects an unmarked scholarship organization without writing", async () => {
    affiliateFindFirst.mockResolvedValue({
      id: "org-2",
      notes: "Scholarship org",
      contactName: "Scholar",
      contactEmail: "scholar@example.com",
    });
    await expect(createCommunityPartner("event-1", input)).rejects.toThrow(
      "An affiliate organization with this name already exists.",
    );
    expectNoWrites();
  });

  it("rejects a retired same-name affiliate with the duplicate-name error and writes nothing", async () => {
    affiliateFindFirst.mockResolvedValue({
      id: "org-1",
      notes: "River Guild\n[cos:retiredCommunityPartner]\n[cos:retiredPartnerSponsor sponsorId=sp-1]",
      contactName: "Pat",
      contactEmail: "pat@example.com",
      quota: 2,
    });
    await expect(createCommunityPartner("event-1", input)).rejects.toThrow(
      "An affiliate organization with this name already exists.",
    );
    expectNoWrites();
  });

  it("rejects a same-name affiliate before creating a missing community-partner tier", async () => {
    sponsorTierFindFirst.mockResolvedValue(null);
    affiliateFindFirst.mockResolvedValue({
      id: "org-2",
      notes: "Scholarship org",
    });
    await expect(createCommunityPartner("event-1", input)).rejects.toThrow(
      "An affiliate organization with this name already exists.",
    );
    expect(writes.sponsorTierCreate).not.toHaveBeenCalled();
    expectNoWrites();
  });
});
