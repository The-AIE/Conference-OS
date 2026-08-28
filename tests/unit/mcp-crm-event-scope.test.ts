/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type EventFixture = {
  id: string;
  name: string;
  slug: string;
  startDate: Date;
  endDate: Date;
};

type LinkFixture = {
  id: string;
  eventId: string | null;
  subjectKind:
    | "REGISTRATION"
    | "SPEAKER"
    | "SPONSOR_CONTACT"
    | "EVENT_SPONSOR"
    | "VENDOR"
    | "VOLUNTEER"
    | "PARTNER";
  subjectId: string;
  createdAt: Date;
};

type ContactFixture = {
  id: string;
  organizationId: string;
  email: string;
  firstName: string;
  lastName: string;
  companyName: string | null;
  isProspect: boolean;
  tags: string[];
  roleHints: string[];
  links: LinkFixture[];
};

type ContactWhere = {
  organizationId: string;
  links?: { some?: { eventId: string } };
  OR?: Array<{
    links?: {
      some?: { eventId: string };
      none?: { subjectKind: string };
    };
    isProspect?: boolean;
  }>;
};

type ContactFindManyArgs = {
  where: ContactWhere;
  select?: {
    links?: {
      where?: { OR?: Array<{ eventId?: string | null }> };
    };
  };
};

const fixtures = vi.hoisted(() => ({
  organizationId: "org-1",
  events: new Map<string, EventFixture>(),
  contacts: [] as ContactFixture[],
  fallbackRegistrations: [] as Array<{
    id: string;
    eventId: string;
    firstName: string;
    lastName: string;
    email: string;
    organization: string | null;
  }>,
  forceContactIds: null as string[] | null,
}));

const mocks = vi.hoisted(() => ({
  crmContactFindMany: vi.fn(),
  crmContactFindFirst: vi.fn(),
  crmContactLinkFindFirst: vi.fn(),
}));

function matchingSelectedLinks(
  contact: ContactFixture,
  args: ContactFindManyArgs,
): LinkFixture[] {
  const clauses = args.select?.links?.where?.OR as
    | Array<{ eventId?: string | null }>
    | undefined;
  if (!clauses) return contact.links;
  return contact.links.filter((link) =>
    clauses.some((clause) => link.eventId === clause.eventId),
  );
}

function contactMatchesWhere(
  contact: ContactFixture,
  where: ContactWhere,
): boolean {
  if (contact.organizationId !== where.organizationId) return false;
  const strictEventId = where.links?.some?.eventId;
  if (strictEventId !== undefined) {
    return contact.links.some(
      (link) => link.eventId === strictEventId,
    );
  }
  return (where.OR ?? []).some((clause) => {
    const eventId = clause.links?.some?.eventId;
    if (eventId !== undefined) {
      return contact.links.some(
        (link) => link.eventId === eventId,
      );
    }
    if (clause.isProspect === true) {
      return (
        contact.isProspect &&
        !contact.links.some(
          (link) => link.subjectKind === "REGISTRATION",
        )
      );
    }
    return false;
  });
}

vi.mock("@/lib/crm/contact-spine", () => ({
  getSiteOrganizationId: vi.fn(async () => fixtures.organizationId),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const event = fixtures.events.get(where.id);
        return event ? { slug: event.slug } : null;
      }),
      findMany: vi.fn(async () => []),
    },
    crmContact: {
      findMany: mocks.crmContactFindMany,
      findFirst: mocks.crmContactFindFirst,
    },
    crmContactLink: {
      findFirst: mocks.crmContactLinkFindFirst,
      findMany: vi.fn(async () => []),
    },
    registration: {
      findMany: vi.fn(async ({ where }: { where: { eventId: string } }) =>
        fixtures.fallbackRegistrations.filter(
          (registration) => registration.eventId === where.eventId,
        ),
      ),
      findFirst: vi.fn(),
    },
    cfpSubmission: { findMany: vi.fn(async () => []), findFirst: vi.fn() },
    eventSponsor: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    vendor: { findMany: vi.fn(async () => []), findFirst: vi.fn() },
    volunteerSignup: { findMany: vi.fn(async () => []), findFirst: vi.fn() },
    sponsor: { findFirst: vi.fn() },
    crmTagAssignment: { findMany: vi.fn(async () => []), upsert: vi.fn() },
    crmTask: { groupBy: vi.fn(async () => []), findMany: vi.fn(), create: vi.fn() },
    crmTag: { findMany: vi.fn(), upsert: vi.fn() },
    crmNote: { findMany: vi.fn(), create: vi.fn() },
    crmActivity: { findMany: vi.fn(), create: vi.fn() },
    organization: { findFirst: vi.fn(async () => ({ id: fixtures.organizationId })) },
    auditLog: { create: vi.fn() },
  },
}));

import {
  listCrmPeople,
  type CrmPersonRow,
} from "@/lib/crm/local";
import { authorizeToolCall, type McpAuthContext } from "@/lib/mcp-acl";
import { MCP_CRM_TOOLS } from "@/lib/mcp-crm";

const searchTool = MCP_CRM_TOOLS.find(
  (tool) => tool.name === "crm_search_contacts",
)!;

const eventAdmin: McpAuthContext = {
  keyId: "event-a-key",
  eventId: "event-a",
  scopes: ["mcp"],
  role: "event_admin",
};

const systemWideClerk: McpAuthContext = {
  keyId: "clerk-admin",
  clerkUserId: "clerk-admin",
  principalType: "CLERK",
  eventId: null,
  scopes: ["mcp"],
  role: "cos_admin",
};

type SearchResult = {
  eventId: string;
  people: Array<CrmPersonRow & { roleHistory?: unknown }>;
  nextCursor: string | null;
  pageSize: number;
};

function link(
  id: string,
  eventId: string | null,
  subjectKind: LinkFixture["subjectKind"],
  subjectId: string,
  createdAt: string,
): LinkFixture {
  return {
    id,
    eventId,
    subjectKind,
    subjectId,
    createdAt: new Date(createdAt),
  };
}

describe("crm_search_contacts event membership (#1659)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixtures.forceContactIds = null;
    fixtures.organizationId = "org-1";
    fixtures.events = new Map([
      [
        "event-a",
        {
          id: "event-a",
          name: "Event A",
          slug: "event-a",
          startDate: new Date("2026-09-15T13:00:00.000Z"),
          endDate: new Date("2026-09-15T21:00:00.000Z"),
        },
      ],
      [
        "event-b",
        {
          id: "event-b",
          name: "Event B",
          slug: "event-b",
          startDate: new Date("2025-09-15T13:00:00.000Z"),
          endDate: new Date("2025-09-15T21:00:00.000Z"),
        },
      ],
    ]);
    fixtures.contacts = [
      {
        id: "contact-a",
        organizationId: "org-1",
        email: "a-linked@example.com",
        firstName: "A",
        lastName: "Linked",
        companyName: "A Corp",
        isProspect: true,
        tags: ["a-tag"],
        roleHints: ["partner"],
        links: [
          link(
            "link-a",
            "event-a",
            "PARTNER",
            "partner-a",
            "2026-08-01T00:00:00.000Z",
          ),
        ],
      },
      {
        id: "contact-both",
        organizationId: "org-1",
        email: "both@example.com",
        firstName: "Both",
        lastName: "Events",
        companyName: "Both Corp",
        isProspect: true,
        tags: ["both-tag"],
        roleHints: ["speaker", "partner"],
        links: [
          link(
            "link-both-a",
            "event-a",
            "PARTNER",
            "partner-both-a",
            "2026-08-02T00:00:00.000Z",
          ),
          link(
            "link-both-b",
            "event-b",
            "SPEAKER",
            "speaker-both-b",
            "2025-08-02T00:00:00.000Z",
          ),
        ],
      },
      {
        id: "contact-b-only",
        organizationId: "org-1",
        email: "b-only@example.com",
        firstName: "Foreign",
        lastName: "Prospect",
        companyName: "B Corp",
        isProspect: true,
        tags: ["b-tag"],
        roleHints: ["partner"],
        links: [
          link(
            "link-b-only",
            "event-b",
            "PARTNER",
            "partner-b-only",
            "2025-08-03T00:00:00.000Z",
          ),
        ],
      },
      {
        id: "contact-unlinked",
        organizationId: "org-1",
        email: "unlinked@example.com",
        firstName: "Unlinked",
        lastName: "Prospect",
        companyName: "Unlinked Corp",
        isProspect: true,
        tags: ["unlinked-tag"],
        roleHints: ["partner"],
        links: [
          link(
            "link-null-event",
            null,
            "PARTNER",
            "partner-unlinked",
            "2026-08-04T00:00:00.000Z",
          ),
        ],
      },
    ];
    fixtures.fallbackRegistrations = [
      {
        id: "registration-fallback",
        eventId: "event-a",
        firstName: "Legacy",
        lastName: "Fallback",
        email: "fallback@example.com",
        organization: "Legacy Org",
      },
    ];

    mocks.crmContactFindMany.mockImplementation(async (args) => {
      const selectedIds = fixtures.forceContactIds;
      const contacts = selectedIds
        ? fixtures.contacts.filter((contact) => selectedIds.includes(contact.id))
        : fixtures.contacts.filter((contact) =>
            contactMatchesWhere(contact, args.where),
          );
      return contacts
        .map((contact) => ({
          id: contact.id,
          email: contact.email,
          firstName: contact.firstName,
          lastName: contact.lastName,
          companyName: contact.companyName,
          isProspect: contact.isProspect,
          tags: contact.tags,
          roleHints: contact.roleHints,
          links: matchingSelectedLinks(contact, args),
        }))
        .sort((left, right) =>
          `${left.lastName}\u0000${left.firstName}\u0000${left.email}`.localeCompare(
            `${right.lastName}\u0000${right.firstName}\u0000${right.email}`,
          ),
        );
    });
    mocks.crmContactFindFirst.mockImplementation(async ({ where }) => {
      const contact = fixtures.contacts.find(
        (candidate) =>
          candidate.id === where.id &&
          candidate.organizationId === where.organizationId,
      );
      if (!contact) return null;
      return {
        id: contact.id,
        email: contact.email,
        firstName: contact.firstName,
        lastName: contact.lastName,
        companyName: contact.companyName,
        isProspect: contact.isProspect,
        tags: contact.tags,
        roleHints: contact.roleHints,
        links: [...contact.links]
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .map((contactLink) => ({
            ...contactLink,
            event: contactLink.eventId
              ? fixtures.events.get(contactLink.eventId) ?? null
              : null,
          })),
      };
    });
    mocks.crmContactLinkFindFirst.mockImplementation(async ({ where }) => {
      const contact = fixtures.contacts.find(
        (candidate) => candidate.id === where.contactId,
      );
      const matchingLink = contact?.links.find(
        (contactLink) => contactLink.eventId === where.eventId,
      );
      return matchingLink ? { id: matchingLink.id } : null;
    });
  });

  it("pins strict membership in the database predicate and ignores the client event id", async () => {
    const result = (await searchTool.handler(
      { eventId: "event-b", includeHistory: false },
      eventAdmin,
      "event-a",
    )) as SearchResult;

    expect(mocks.crmContactFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId: "org-1",
          links: { some: { eventId: "event-a" } },
        },
      }),
    );
    expect(result.people.map((person) => person.contactId)).toEqual([
      "contact-a",
      "contact-both",
      null,
    ]);
    expect(result.people.map((person) => person.email)).toEqual([
      "a-linked@example.com",
      "both@example.com",
      "fallback@example.com",
    ]);
    expect(result.people).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ contactId: "contact-b-only" }),
        expect.objectContaining({ contactId: "contact-unlinked" }),
      ]),
    );
  });

  it("cannot recover a B-only prospect with q, kind, or includeHistory", async () => {
    for (const includeHistory of [false, true]) {
      const result = (await searchTool.handler(
        {
          eventId: "event-b",
          q: "b-only@example.com",
          kind: "PARTNER",
          limit: 1,
          includeHistory,
        },
        eventAdmin,
        "event-a",
      )) as SearchResult;
      expect(result.people).toEqual([]);
      expect(result.nextCursor).toBeNull();
    }
    expect(mocks.crmContactFindFirst).not.toHaveBeenCalled();
  });

  it("walks full limit=1 pages without unauthorized ids, repeats, or cursor loops", async () => {
    const seen: string[] = [];
    const pageSizes: number[] = [];
    let cursor: string | null = "foreign-cursor";
    for (let pageCount = 0; pageCount < 10; pageCount += 1) {
      const result = (await searchTool.handler(
        { limit: 1, cursor, includeHistory: false },
        eventAdmin,
        "event-a",
      )) as SearchResult;
      pageSizes.push(result.people.length);
      for (const person of result.people) {
        const id = person.contactId ?? person.id;
        expect(seen).not.toContain(id);
        expect(id).not.toBe("contact-b-only");
        expect(id).not.toBe("contact-unlinked");
        seen.push(id);
      }
      cursor = result.nextCursor;
      if (!cursor) break;
      expect(pageCount).toBeLessThan(9);
    }

    expect(seen).toEqual([
      "contact-a",
      "contact-both",
      "registration-fallback",
    ]);
    expect(pageSizes).toEqual([1, 1, 1]);
  });

  it("returns complete A+B role history only after the A link is re-proven", async () => {
    const result = (await searchTool.handler(
      { q: "both@example.com", includeHistory: true },
      eventAdmin,
      "event-a",
    )) as SearchResult;

    expect(mocks.crmContactLinkFindFirst).toHaveBeenCalledWith({
      where: { contactId: "contact-both", eventId: "event-a" },
      select: { id: true },
    });
    expect(result.people).toHaveLength(1);
    expect(result.people[0]).toMatchObject({
      contactId: "contact-both",
      email: "both@example.com",
      roleHistory: [
        {
          linkId: "link-both-a",
          eventId: "event-a",
          subjectKind: "PARTNER",
          subjectId: "partner-both-a",
          eventName: "Event A",
          eventSlug: "event-a",
        },
        {
          linkId: "link-both-b",
          eventId: "event-b",
          subjectKind: "SPEAKER",
          subjectId: "speaker-both-b",
          eventName: "Event B",
          eventSlug: "event-b",
        },
      ],
    });
    expect(result.people[0].roleHistory).toEqual([
      {
        linkId: "link-both-a",
        subjectKind: "PARTNER",
        subjectId: "partner-both-a",
        roleLabel: "Partner",
        eventId: "event-a",
        eventName: "Event A",
        eventSlug: "event-a",
        eventStart: "2026-09-15T13:00:00.000Z",
        eventEnd: "2026-09-15T21:00:00.000Z",
        linkedAt: "2026-08-02T00:00:00.000Z",
      },
      {
        linkId: "link-both-b",
        subjectKind: "SPEAKER",
        subjectId: "speaker-both-b",
        roleLabel: "Speaker",
        eventId: "event-b",
        eventName: "Event B",
        eventSlug: "event-b",
        eventStart: "2025-09-15T13:00:00.000Z",
        eventEnd: "2025-09-15T21:00:00.000Z",
        linkedAt: "2025-08-02T00:00:00.000Z",
      },
    ]);
    expect(
      mocks.crmContactLinkFindFirst.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.crmContactFindFirst.mock.invocationCallOrder[0]);
  });

  it("fails closed before history if a future query regression returns a foreign contact", async () => {
    fixtures.forceContactIds = ["contact-b-only"];

    await expect(
      searchTool.handler(
        { includeHistory: true },
        eventAdmin,
        "event-a",
      ),
    ).rejects.toThrow("Contact is not associated with this event");

    expect(mocks.crmContactLinkFindFirst).toHaveBeenCalledWith({
      where: { contactId: "contact-b-only", eventId: "event-a" },
      select: { id: true },
    });
    expect(mocks.crmContactFindFirst).not.toHaveBeenCalled();
  });

  it("preserves organizer and system-wide Clerk organization prospects", async () => {
    const organizerResult = await listCrmPeople("event-a", "event-a", {
      q: "unlinked@example.com",
    });
    expect(organizerResult.people).toEqual([
      expect.objectContaining({
        contactId: "contact-unlinked",
        email: "unlinked@example.com",
      }),
    ]);

    const systemResult = (await searchTool.handler(
      { q: "b-only@example.com", includeHistory: false },
      systemWideClerk,
      "event-a",
    )) as SearchResult;
    expect(systemResult.people).toEqual([
      expect.objectContaining({
        contactId: "contact-b-only",
        email: "b-only@example.com",
      }),
    ]);
    expect(mocks.crmContactFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          organizationId: "org-1",
          OR: [
            { links: { some: { eventId: "event-a" } } },
            {
              isProspect: true,
              links: { none: { subjectKind: "REGISTRATION" } },
            },
          ],
        },
      }),
    );
  });

  it("keeps event-id mismatch denied at the router authorization boundary", () => {
    expect(authorizeToolCall("event", eventAdmin, "event-b")).toMatchObject({
      ok: false,
    });
  });
});
