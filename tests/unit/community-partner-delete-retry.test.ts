/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { encodeCommunityPartnerNotes } from "@/lib/community-partners-core";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  affiliateFindFirst: vi.fn(),
  affiliateDelete: vi.fn(),
  seatCount: vi.fn(),
  eventSponsorFindFirst: vi.fn(),
  eventSponsorDelete: vi.fn(),
  eventSponsorCount: vi.fn(),
  sponsorDelete: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: mocks.transaction,
  },
}));

vi.mock("@/lib/org-partner-contacts", () => ({
  ALL_CONTACTS_INCLUDE: { contacts: true },
  primaryFromPartner: () => ({ name: "Pat", email: "pat@example.com" }),
}));

import { deleteCommunityPartner } from "@/lib/community-partners";

const notes = encodeCommunityPartnerNotes({
  affiliateOrgId: "org-1",
  eventSponsorId: "es-1",
});

describe("deleteCommunityPartner serializable cleanup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.transaction.mockImplementation(async (run: (tx: unknown) => unknown) =>
      run({
        affiliateOrganization: {
          findFirst: mocks.affiliateFindFirst,
          delete: mocks.affiliateDelete,
        },
        sponsorCompTicket: { count: mocks.seatCount },
        eventSponsor: {
          findFirst: mocks.eventSponsorFindFirst,
          delete: mocks.eventSponsorDelete,
          count: mocks.eventSponsorCount,
        },
        sponsor: { delete: mocks.sponsorDelete },
      }),
    );
    mocks.affiliateFindFirst.mockResolvedValue({
      id: "org-1",
      notes,
      _count: { scholarshipApplications: 0 },
    });
    mocks.seatCount.mockResolvedValue(0);
    mocks.eventSponsorFindFirst.mockResolvedValue({ id: "es-1", sponsorId: "sp-1", notes });
    mocks.eventSponsorDelete.mockResolvedValue({});
    mocks.eventSponsorCount.mockResolvedValue(0);
    mocks.affiliateDelete.mockResolvedValue({});
  });

  it("rethrows a serialization conflict from sponsor cleanup so deletion can retry", async () => {
    const conflict = new Prisma.PrismaClientKnownRequestError("conflict", {
      code: "P2034",
      clientVersion: "test",
    });
    mocks.sponsorDelete.mockRejectedValue(conflict);

    await expect(deleteCommunityPartner("event-1", "org-1")).rejects.toBe(conflict);
    expect(mocks.transaction).toHaveBeenCalledTimes(3);
    expect(mocks.affiliateDelete).not.toHaveBeenCalled();
  });

  it("does not delete a sponsor pointer that belongs to another event or affiliate", async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue(null);
    mocks.sponsorDelete.mockResolvedValue({});

    await deleteCommunityPartner("event-1", "org-1");

    expect(mocks.eventSponsorFindFirst).toHaveBeenCalledWith({
      where: { id: "es-1", eventId: "event-1" },
      select: { id: true, notes: true, sponsorId: true },
    });
    expect(mocks.eventSponsorDelete).not.toHaveBeenCalled();
    expect(mocks.sponsorDelete).not.toHaveBeenCalled();
    expect(mocks.affiliateDelete).toHaveBeenCalledWith({ where: { id: "org-1" } });
  });
});
