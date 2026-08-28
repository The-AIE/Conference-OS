/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSiteOrganizationId: vi.fn(),
  crmContactFindFirst: vi.fn(),
}));

vi.mock("@/lib/crm/contact-spine", () => ({
  getSiteOrganizationId: mocks.getSiteOrganizationId,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    crmContact: {
      findFirst: mocks.crmContactFindFirst,
    },
  },
}));

import { getCrmContactRoleHistory } from "@/lib/crm/contact-history";
import { getCrmContactRoleHistory as legacyGetCrmContactRoleHistory } from "@/lib/crm/local";

describe("getCrmContactRoleHistory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps the legacy crm/local export wired to the focused query", () => {
    expect(legacyGetCrmContactRoleHistory).toBe(getCrmContactRoleHistory);
  });

  it("degrades without an organization before querying contacts", async () => {
    mocks.getSiteOrganizationId.mockResolvedValue(null);

    await expect(getCrmContactRoleHistory("contact-1")).resolves.toEqual({
      available: false,
      contact: null,
      roles: [],
      reason: "Organization / contact spine not configured",
    });
    expect(mocks.crmContactFindFirst).not.toHaveBeenCalled();
  });

  it("scopes a missing contact to the site organization", async () => {
    mocks.getSiteOrganizationId.mockResolvedValue("org-1");
    mocks.crmContactFindFirst.mockResolvedValue(null);

    await expect(getCrmContactRoleHistory("foreign-contact")).resolves.toEqual({
      available: true,
      contact: null,
      roles: [],
      reason: "Contact not found",
    });
    expect(mocks.crmContactFindFirst).toHaveBeenCalledWith({
      where: { id: "foreign-contact", organizationId: "org-1" },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        companyName: true,
        isProspect: true,
        tags: true,
        roleHints: true,
        links: {
          select: {
            id: true,
            eventId: true,
            subjectKind: true,
            subjectId: true,
            createdAt: true,
            event: {
              select: {
                id: true,
                name: true,
                slug: true,
                startDate: true,
                endDate: true,
              },
            },
          },
          orderBy: { createdAt: "desc" },
        },
      },
    });
  });

  it("maps ordered contact links to the existing DTO and ISO date shape", async () => {
    mocks.getSiteOrganizationId.mockResolvedValue("org-1");
    mocks.crmContactFindFirst.mockResolvedValue({
      id: "contact-1",
      email: "ada@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      companyName: "Analytical Engines",
      isProspect: false,
      tags: ["vip"],
      roleHints: ["speaker"],
      links: [
        {
          id: "link-new",
          eventId: "event-2026",
          subjectKind: "SPEAKER",
          subjectId: "speaker-1",
          createdAt: new Date("2026-08-02T03:04:05.000Z"),
          event: {
            id: "event-2026",
            name: "Conference 2026",
            slug: "conference-2026",
            startDate: new Date("2026-09-15T13:00:00.000Z"),
            endDate: new Date("2026-09-15T21:00:00.000Z"),
          },
        },
        {
          id: "link-old",
          eventId: null,
          subjectKind: "PARTNER",
          subjectId: "partner-1",
          createdAt: new Date("2025-07-01T00:00:00.000Z"),
          event: null,
        },
      ],
    });

    await expect(getCrmContactRoleHistory("contact-1")).resolves.toEqual({
      available: true,
      contact: {
        id: "contact-1",
        email: "ada@example.com",
        name: "Ada Lovelace",
        companyName: "Analytical Engines",
        isProspect: false,
        tags: ["vip"],
        roleHints: ["speaker"],
      },
      roles: [
        {
          linkId: "link-new",
          subjectKind: "SPEAKER",
          subjectId: "speaker-1",
          roleLabel: "Speaker",
          eventId: "event-2026",
          eventName: "Conference 2026",
          eventSlug: "conference-2026",
          eventStart: "2026-09-15T13:00:00.000Z",
          eventEnd: "2026-09-15T21:00:00.000Z",
          linkedAt: "2026-08-02T03:04:05.000Z",
        },
        {
          linkId: "link-old",
          subjectKind: "PARTNER",
          subjectId: "partner-1",
          roleLabel: "Partner",
          eventId: null,
          eventName: null,
          eventSlug: null,
          eventStart: null,
          eventEnd: null,
          linkedAt: "2025-07-01T00:00:00.000Z",
        },
      ],
    });
  });
});
