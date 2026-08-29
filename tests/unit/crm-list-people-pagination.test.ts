/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOrganizationId: vi.fn(),
  queryCandidates: vi.fn(),
  hydrateCandidates: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/crm/contact-spine", () => ({
  getSiteOrganizationId: mocks.getOrganizationId,
}));
vi.mock("@/lib/crm/people-query", () => ({
  queryCrmPeopleCandidates: mocks.queryCandidates,
  hydrateCrmPeopleCandidates: mocks.hydrateCandidates,
}));

import { listCrmPeople } from "@/lib/crm/people-read";
import { listCrmPeople as listCrmPeopleCompat } from "@/lib/crm/local";

describe("listCrmPeople bounded query integration (#1611)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationId.mockResolvedValue("org-1");
  });

  it("keeps the compatibility barrel wired to the focused boundary", () => {
    expect(listCrmPeopleCompat).toBe(listCrmPeople);
  });

  it("passes immutable event/org filters into the bounded query seam", async () => {
    mocks.queryCandidates.mockResolvedValue({
      candidates: [],
      nextCursor: null,
      legacyFallbackSources: [],
    });
    mocks.hydrateCandidates.mockResolvedValue(new Map());

    const result = await listCrmPeople("evt-1", "event-one", {
      q: "vip",
      kind: "SPEAKER",
      cursor: "opaque",
      limit: 999,
    });

    expect(mocks.queryCandidates).toHaveBeenCalledWith({
      eventId: "evt-1",
      organizationId: "org-1",
      q: "vip",
      kind: "SPEAKER",
      cursor: "opaque",
      pageSize: 200,
      includeOrganizationProspects: true,
    });
    expect(mocks.hydrateCandidates).toHaveBeenCalledWith("evt-1", []);
    expect(result).toEqual({
      people: [],
      nextCursor: null,
      pageSize: 200,
      truncated: false,
      legacyFallbackSources: [],
    });
  });

  it("maps page-only hydration and exposes legacy fallback metadata", async () => {
    const candidates = [
      {
        source: "contact",
        sourceKey: "contact:c-1",
        contactId: "c-1",
        subjectKind: null,
        subjectId: "c-1",
        name: "Ada Lovelace",
        email: "ada@example.com",
        organization: "Analytical Engines",
        isProspect: false,
        sortName: "ada lovelace",
      },
      {
        source: "vendor",
        sourceKey: "vendor:v-1",
        contactId: null,
        subjectKind: "VENDOR",
        subjectId: "v-1",
        name: "Grace Hopper",
        email: "grace@example.com",
        organization: "Compilers Inc",
        isProspect: false,
        sortName: "grace hopper",
      },
    ];
    mocks.queryCandidates.mockResolvedValue({
      candidates,
      nextCursor: "next",
      legacyFallbackSources: ["vendor"],
    });
    mocks.hydrateCandidates.mockResolvedValue(
      new Map([
        [
          "contact:c-1",
          {
            candidateKey: "contact:c-1",
            kinds: ["REGISTRATION", "SPEAKER"],
            roles: ["Attendee", "Speaker", "Speaker"],
            contactTags: ["imported"],
            assignedTags: ["vip", "imported"],
            openTaskCount: 2,
            primaryKind: "REGISTRATION",
            primaryId: "reg-1",
          },
        ],
        [
          "vendor:v-1",
          {
            candidateKey: "vendor:v-1",
            kinds: ["VENDOR"],
            roles: ["Vendor"],
            contactTags: [],
            assignedTags: ["expo"],
            openTaskCount: 1,
            primaryKind: "VENDOR",
            primaryId: "v-1",
          },
        ],
      ]),
    );

    const result = await listCrmPeople("evt-1", "event-one");

    expect(mocks.queryCandidates).toHaveBeenCalledWith({
      eventId: "evt-1",
      organizationId: "org-1",
      q: "",
      kind: null,
      cursor: null,
      pageSize: 50,
      includeOrganizationProspects: true,
    });
    expect(mocks.hydrateCandidates).toHaveBeenCalledWith("evt-1", candidates);
    expect(result.nextCursor).toBe("next");
    expect(result.pageSize).toBe(50);
    expect(result.legacyFallbackSources).toEqual(["vendor"]);
    expect(result.people[0]).toMatchObject({
      kind: "REGISTRATION",
      kinds: ["REGISTRATION", "SPEAKER"],
      id: "reg-1",
      contactId: "c-1",
      roles: ["Attendee", "Speaker"],
      tags: ["imported", "vip"],
      href: "/organizer/events/event-one/crm/people/REGISTRATION/reg-1",
    });
    expect(result.people[1]).toMatchObject({
      kind: "VENDOR",
      id: "v-1",
      contactId: null,
      href: "/organizer/events/event-one/crm/people/VENDOR/v-1",
    });
  });

  it("propagates strict event membership into the SQL query seam", async () => {
    mocks.queryCandidates.mockResolvedValue({
      candidates: [],
      nextCursor: null,
      legacyFallbackSources: [],
    });
    mocks.hydrateCandidates.mockResolvedValue(new Map());

    await listCrmPeople("evt-1", "event-one", {
      includeOrganizationProspects: false,
    });

    expect(mocks.queryCandidates).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: "evt-1",
        organizationId: "org-1",
        includeOrganizationProspects: false,
      }),
    );
  });
});
