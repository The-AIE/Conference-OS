/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  registrationFindFirst: vi.fn(),
  cfpSubmissionFindFirst: vi.fn(),
  sponsorFindFirst: vi.fn(),
  eventSponsorFindFirst: vi.fn(),
  crmContactFindFirst: vi.fn(),
  vendorFindFirst: vi.fn(),
  volunteerSignupFindFirst: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    registration: { findFirst: mocks.registrationFindFirst },
    cfpSubmission: { findFirst: mocks.cfpSubmissionFindFirst },
    sponsor: { findFirst: mocks.sponsorFindFirst },
    eventSponsor: { findFirst: mocks.eventSponsorFindFirst },
    crmContact: { findFirst: mocks.crmContactFindFirst },
    vendor: { findFirst: mocks.vendorFindFirst },
    volunteerSignup: { findFirst: mocks.volunteerSignupFindFirst },
  },
}));

import { resolveCrmSubject as resolveCrmSubjectCompat } from "../../src/lib/crm/local";
import { resolveCrmSubject } from "../../src/lib/crm/subject";

const allFinders = [
  mocks.registrationFindFirst,
  mocks.cfpSubmissionFindFirst,
  mocks.sponsorFindFirst,
  mocks.eventSponsorFindFirst,
  mocks.crmContactFindFirst,
  mocks.vendorFindFirst,
  mocks.volunteerSignupFindFirst,
];

const primaryContactsSelect = {
  contacts: {
    where: { isPrimary: true },
    take: 1,
    orderBy: { createdAt: "asc" },
    select: { name: true, email: true, isPrimary: true },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  for (const finder of allFinders) finder.mockResolvedValue(null);
});

describe("CRM subject resolver boundary", () => {
  it("keeps the compatibility export as the focused function reference", () => {
    expect(resolveCrmSubjectCompat).toBe(resolveCrmSubject);
  });

  it.each(["registration", " REGISTRATION", "UNKNOWN"])(
    "returns null for invalid kind %s without querying",
    async (kind) => {
      await expect(resolveCrmSubject("event-1", kind, "subject-1")).resolves.toBeNull();
      for (const finder of allFinders) expect(finder).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["REGISTRATION", "registrationFindFirst"],
    ["SPEAKER", "cfpSubmissionFindFirst"],
    ["SPONSOR_CONTACT", "sponsorFindFirst"],
    ["EVENT_SPONSOR", "eventSponsorFindFirst"],
    ["PARTNER", "crmContactFindFirst"],
    ["VENDOR", "vendorFindFirst"],
    ["VOLUNTEER", "volunteerSignupFindFirst"],
  ] as const)("returns null after exactly one %s lookup", async (kind, finderKey) => {
    await expect(resolveCrmSubject("event-1", kind, "subject-1")).resolves.toBeNull();
    expect(mocks[finderKey]).toHaveBeenCalledTimes(1);
    expect(allFinders.reduce((count, finder) => count + finder.mock.calls.length, 0)).toBe(1);
  });

  it("preserves the registration predicate, select, display name, and check-in conversion", async () => {
    mocks.registrationFindFirst.mockResolvedValue({
      id: "registration-1",
      firstName: "Ada",
      lastName: "Lovelace",
      email: "ada@example.test",
      organization: "Analytical Engines",
      jobTitle: "Programmer",
      phone: "555-0101",
      status: "CONFIRMED",
      checkInAt: new Date("2026-09-15T13:00:00.000Z"),
    });

    await expect(resolveCrmSubject("event-1", "REGISTRATION", "registration-1")).resolves.toEqual({
      kind: "REGISTRATION",
      id: "registration-1",
      name: "Ada Lovelace",
      email: "ada@example.test",
      organization: "Analytical Engines",
      roles: ["Attendee"],
      extra: {
        jobTitle: "Programmer",
        phone: "555-0101",
        status: "CONFIRMED",
        checkInAt: "2026-09-15T13:00:00.000Z",
      },
    });
    expect(mocks.registrationFindFirst).toHaveBeenCalledWith({
      where: { id: "registration-1", eventId: "event-1" },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        organization: true,
        jobTitle: true,
        phone: true,
        status: true,
        checkInAt: true,
      },
    });
  });

  it("preserves the speaker predicate, select, and DTO", async () => {
    mocks.cfpSubmissionFindFirst.mockResolvedValue({
      id: "speaker-1",
      firstName: null,
      lastName: null,
      email: "speaker@example.test",
      organization: "Speakers Inc",
      jobTitle: "Researcher",
      status: "ACCEPTED",
      talkTitle: "Practical AI",
    });

    await expect(resolveCrmSubject("event-1", "SPEAKER", "speaker-1")).resolves.toEqual({
      kind: "SPEAKER",
      id: "speaker-1",
      name: "speaker@example.test",
      email: "speaker@example.test",
      organization: "Speakers Inc",
      roles: ["Speaker"],
      extra: {
        jobTitle: "Researcher",
        status: "ACCEPTED",
        talkTitle: "Practical AI",
      },
    });
    expect(mocks.cfpSubmissionFindFirst).toHaveBeenCalledWith({
      where: { id: "speaker-1", eventId: "event-1" },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        organization: true,
        jobTitle: true,
        status: true,
        talkTitle: true,
      },
    });
  });

  it("preserves sponsor membership scope, primary precedence, and embedded empty-string fallback", async () => {
    mocks.sponsorFindFirst
      .mockResolvedValueOnce({
        id: "sponsor-1",
        companyName: "Acme",
        contactName: "Embedded Name",
        contactEmail: "embedded@example.test",
        contactPhone: "555-0102",
        website: "https://acme.example",
        contacts: [{ name: "Primary Name", email: "primary@example.test", isPrimary: true }],
      })
      .mockResolvedValueOnce({
        id: "sponsor-2",
        companyName: "No Contact Co",
        contactName: null,
        contactEmail: null,
        contactPhone: null,
        website: null,
        contacts: [],
      });

    await expect(resolveCrmSubject("event-1", "SPONSOR_CONTACT", "sponsor-1")).resolves.toEqual({
      kind: "SPONSOR_CONTACT",
      id: "sponsor-1",
      name: "Primary Name",
      email: "primary@example.test",
      organization: "Acme",
      roles: ["Sponsor contact"],
      extra: { phone: "555-0102", website: "https://acme.example" },
    });
    await expect(resolveCrmSubject("event-1", "SPONSOR_CONTACT", "sponsor-2")).resolves.toEqual({
      kind: "SPONSOR_CONTACT",
      id: "sponsor-2",
      name: "No Contact Co",
      email: "",
      organization: "No Contact Co",
      roles: ["Sponsor contact"],
      extra: { phone: null, website: null },
    });
    expect(mocks.sponsorFindFirst).toHaveBeenNthCalledWith(1, {
      where: { id: "sponsor-1", events: { some: { eventId: "event-1" } } },
      select: {
        id: true,
        companyName: true,
        contactName: true,
        contactEmail: true,
        contactPhone: true,
        website: true,
        ...primaryContactsSelect,
      },
    });
  });

  it("preserves event-sponsor scope, primary contact, paid stage, zero amount, and ISO date", async () => {
    mocks.eventSponsorFindFirst.mockResolvedValue({
      id: "deal-1",
      paid: true,
      invoiceSentDate: new Date("2026-12-17T00:00:00Z"),
      invoiceReference: "ref 😀",
      pipelineStage: "PROPOSAL",
      pipelineAmountCents: 0,
      expectedCloseAt: new Date("2026-09-01T12:00:00.000Z"),
      notes: "Priority deal",
      boothNumber: "B-12",
      sponsor: {
        companyName: "Acme",
        contactName: "Embedded Name",
        contactEmail: "embedded@example.test",
        contacts: [{ name: "Primary Name", email: "primary@example.test", isPrimary: true }],
      },
      tier: { name: "Platinum" },
    });

    await expect(resolveCrmSubject("event-1", "EVENT_SPONSOR", "deal-1")).resolves.toEqual({
      kind: "EVENT_SPONSOR",
      id: "deal-1",
      name: "Acme",
      email: "primary@example.test",
      organization: "Acme",
      roles: ["Sponsor deal"],
      extra: {
        contactName: "Primary Name",
        tier: "Platinum",
        stage: "PAID",
        paid: "yes",
        invoiceSentDate: "2026-12-17",
        invoiceReference: "ref 😀",
        amountCents: "0",
        expectedCloseAt: "2026-09-01T12:00:00.000Z",
        boothNumber: "B-12",
        notes: "Priority deal",
      },
    });
    expect(mocks.eventSponsorFindFirst).toHaveBeenCalledWith({
      where: { id: "deal-1", eventId: "event-1" },
      select: {
        id: true,
        paid: true,
        invoiceSentDate: true,
        invoiceReference: true,
        pipelineStage: true,
        pipelineAmountCents: true,
        expectedCloseAt: true,
        notes: true,
        boothNumber: true,
        sponsor: {
          select: {
            companyName: true,
            contactName: true,
            contactEmail: true,
            ...primaryContactsSelect,
          },
        },
        tier: { select: { name: true } },
      },
    });
  });

  it("preserves the partner OR scope, DTO, and empty-array nulls", async () => {
    mocks.crmContactFindFirst.mockResolvedValue({
      id: "partner-1",
      email: "partner@example.test",
      firstName: "Grace",
      lastName: "Hopper",
      companyName: "Navy",
      jobTitle: "Rear Admiral",
      phone: "555-0103",
      isProspect: false,
      tags: [],
      roleHints: ["advisor", "speaker"],
    });

    await expect(resolveCrmSubject("event-1", "PARTNER", "partner-1")).resolves.toEqual({
      kind: "PARTNER",
      id: "partner-1",
      name: "Grace Hopper",
      email: "partner@example.test",
      organization: "Navy",
      roles: ["Partner"],
      extra: {
        jobTitle: "Rear Admiral",
        phone: "555-0103",
        isProspect: "no",
        tags: null,
        roleHints: "advisor, speaker",
      },
    });
    expect(mocks.crmContactFindFirst).toHaveBeenCalledWith({
      where: {
        id: "partner-1",
        OR: [
          {
            links: {
              some: {
                eventId: "event-1",
                subjectKind: "PARTNER",
                subjectId: "partner-1",
              },
            },
          },
          { links: { some: { eventId: "event-1" } } },
        ],
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        companyName: true,
        jobTitle: true,
        phone: true,
        isProspect: true,
        tags: true,
        roleHints: true,
      },
    });
  });

  it("preserves vendor contact-name fallback and exact DTO", async () => {
    mocks.vendorFindFirst.mockResolvedValue({
      id: "vendor-1",
      name: "Venue Services",
      contactName: "",
      contactEmail: null,
      contactPhone: "555-0104",
      website: null,
      notes: "Load-in at 8",
    });

    await expect(resolveCrmSubject("event-1", "VENDOR", "vendor-1")).resolves.toEqual({
      kind: "VENDOR",
      id: "vendor-1",
      name: "Venue Services",
      email: null,
      organization: "Venue Services",
      roles: ["Vendor"],
      extra: { phone: "555-0104", website: null, notes: "Load-in at 8" },
    });
    expect(mocks.vendorFindFirst).toHaveBeenCalledWith({
      where: { id: "vendor-1", eventId: "event-1" },
      select: {
        id: true,
        name: true,
        contactName: true,
        contactEmail: true,
        contactPhone: true,
        website: true,
        notes: true,
      },
    });
  });

  it("preserves volunteer event scope, need title, and exact DTO", async () => {
    mocks.volunteerSignupFindFirst.mockResolvedValue({
      id: "volunteer-1",
      name: "Lin Chen",
      email: "lin@example.test",
      phone: null,
      status: "CONFIRMED",
      notes: null,
      need: { title: "Registration desk" },
    });

    await expect(resolveCrmSubject("event-1", "VOLUNTEER", "volunteer-1")).resolves.toEqual({
      kind: "VOLUNTEER",
      id: "volunteer-1",
      name: "Lin Chen",
      email: "lin@example.test",
      organization: null,
      roles: ["Volunteer"],
      extra: {
        phone: null,
        status: "CONFIRMED",
        shift: "Registration desk",
        notes: null,
      },
    });
    expect(mocks.volunteerSignupFindFirst).toHaveBeenCalledWith({
      where: { id: "volunteer-1", eventId: "event-1" },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        status: true,
        notes: true,
        need: { select: { title: true } },
      },
    });
  });

  it("propagates Prisma errors unchanged", async () => {
    const sentinel = new Error("sentinel database error");
    mocks.registrationFindFirst.mockRejectedValue(sentinel);
    await expect(resolveCrmSubject("event-1", "REGISTRATION", "registration-1")).rejects.toBe(sentinel);
  });
});
