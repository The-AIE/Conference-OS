/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = {
  id: string;
  sponsorId: string | null;
  affiliateOrganizationId: string | null;
  name: string;
  email: string;
  role: string;
  isPrimary: boolean;
  sponsorPrimaryFor: string | null;
  affiliatePrimaryFor: string | null;
  createdAt: Date;
  updatedAt: Date;
};

const { store, prismaMock } = vi.hoisted(() => {
  const store = {
    rows: [] as Row[],
    sponsors: new Map<string, { id: string; contactName: string; contactEmail: string }>(),
    partners: new Map<string, { id: string; contactName: string | null; contactEmail: string | null }>(),
    nextId: 1,
  };

  function matchesWhere(
    row: Row,
    where: {
      id?: string;
      sponsorId?: string;
      affiliateOrganizationId?: string;
      isPrimary?: boolean;
      NOT?: { id?: string };
    }
  ) {
    if (where.id && row.id !== where.id) return false;
    if (where.sponsorId && row.sponsorId !== where.sponsorId) return false;
    if (
      where.affiliateOrganizationId &&
      row.affiliateOrganizationId !== where.affiliateOrganizationId
    ) {
      return false;
    }
    if (where.isPrimary !== undefined && row.isPrimary !== where.isPrimary) {
      return false;
    }
    if (where.NOT?.id && row.id === where.NOT.id) return false;
    return true;
  }

  function nextId() {
    store.nextId += 1;
    return `c-${store.nextId}`;
  }

  const prismaMock: Record<string, unknown> = {
    orgPartnerContact: {
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        store.rows.filter((r) => matchesWhere(r, where as never)),
      findFirst: async ({ where }: { where: Record<string, unknown> }) =>
        store.rows.find((r) => matchesWhere(r, where as never)) ?? null,
      count: async ({ where }: { where: Record<string, unknown> }) =>
        store.rows.filter((r) => matchesWhere(r, where as never)).length,
      create: async ({
        data,
      }: {
        data: Omit<Row, "id" | "createdAt" | "updatedAt">;
      }) => {
        const row: Row = {
          ...data,
          id: nextId(),
          createdAt: new Date(Date.UTC(2026, 7, 15, store.nextId)),
          updatedAt: new Date(),
        };
        store.rows.push(row);
        return row;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<Row>;
      }) => {
        const row = store.rows.find((r) => r.id === where.id);
        if (!row) throw new Error("missing");
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Partial<Row>;
      }) => {
        let count = 0;
        for (const row of store.rows) {
          if (!matchesWhere(row, where as never)) continue;
          Object.assign(row, data);
          count += 1;
        }
        return { count };
      },
      delete: async ({ where }: { where: { id: string } }) => {
        const idx = store.rows.findIndex((r) => r.id === where.id);
        if (idx < 0) throw new Error("missing");
        const [removed] = store.rows.splice(idx, 1);
        return removed;
      },
    },
    sponsor: {
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { contactName: string; contactEmail: string };
      }) => {
        const row = store.sponsors.get(where.id);
        if (!row) throw new Error("missing sponsor");
        Object.assign(row, data);
        return row;
      },
    },
    affiliateOrganization: {
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { contactName: string; contactEmail: string };
      }) => {
        const row = store.partners.get(where.id);
        if (!row) throw new Error("missing partner");
        Object.assign(row, data);
        return row;
      },
    },
    $transaction: async (fn: (tx: Record<string, unknown>) => unknown) =>
      fn(prismaMock),
  };

  return { store, prismaMock };
});

function resetStore() {
  store.rows = [];
  store.sponsors.clear();
  store.partners.clear();
  store.nextId = 1;
}

vi.mock("@/lib/db", () => ({ prisma: prismaMock }));

import {
  ONLY_CONTACT_DELETE_ERROR,
  addOrgPartnerContact,
  deleteOrgPartnerContact,
  ensurePrimaryFromEmbedded,
  listOrgPartnerContacts,
  updateOrgPartnerContact,
} from "../../src/lib/org-partner-contacts";

beforeEach(() => {
  resetStore();
  store.sponsors.set("s1", {
    id: "s1",
    contactName: "Embedded",
    contactEmail: "embedded@acme.com",
  });
  store.partners.set("p1", {
    id: "p1",
    contactName: "Embedded P",
    contactEmail: "embedded@meetup.org",
  });
});

describe("org-partner-contacts db layer (#1221 primary enforcement)", () => {
  const parent = { kind: "sponsor" as const, id: "s1" };

  it("makes the first created contact primary and syncs embedded columns", async () => {
    const result = await addOrgPartnerContact(parent, {
      name: "Ada",
      email: "ada@acme.com",
      role: "BILLING",
      isPrimary: false,
    });
    expect(result.contact.isPrimary).toBe(true);
    expect(result.warning).toBeNull();
    expect(store.sponsors.get("s1")).toMatchObject({
      contactName: "Ada",
      contactEmail: "ada@acme.com",
    });
    expect(store.rows[0].sponsorPrimaryFor).toBe("s1");
  });

  it("enforces at most one primary when a later contact is marked primary", async () => {
    await addOrgPartnerContact(parent, {
      name: "Ada",
      email: "ada@acme.com",
    });
    const second = await addOrgPartnerContact(parent, {
      name: "Grace",
      email: "grace@acme.com",
      isPrimary: true,
    });
    expect(second.contact.isPrimary).toBe(true);
    const primaries = store.rows.filter((r) => r.isPrimary);
    expect(primaries).toHaveLength(1);
    expect(primaries[0].email).toBe("grace@acme.com");
    expect(store.rows.filter((r) => r.sponsorPrimaryFor)).toHaveLength(1);
  });

  it("warns on duplicate email but still creates the row", async () => {
    await addOrgPartnerContact(parent, {
      name: "Ada",
      email: "ada@acme.com",
    });
    const dup = await addOrgPartnerContact(parent, {
      name: "Ada 2",
      email: "ADA@acme.com",
    });
    expect(dup.warning).toMatch(/already uses ada@acme.com/i);
    expect(store.rows).toHaveLength(2);
    expect(dup.contact.isPrimary).toBe(false);
  });

  it("promotes the oldest sibling when the primary is deleted", async () => {
    await addOrgPartnerContact(parent, {
      name: "Ada",
      email: "ada@acme.com",
    });
    const second = await addOrgPartnerContact(parent, {
      name: "Grace",
      email: "grace@acme.com",
    });
    const primary = store.rows.find((r) => r.isPrimary)!;
    const result = await deleteOrgPartnerContact(parent, primary.id);
    expect(result.promotedId).toBe(second.contact.id);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0].isPrimary).toBe(true);
    expect(store.sponsors.get("s1")?.contactEmail).toBe("grace@acme.com");
  });

  it("blocks deleting the only contact", async () => {
    const only = await addOrgPartnerContact(parent, {
      name: "Ada",
      email: "ada@acme.com",
    });
    await expect(
      deleteOrgPartnerContact(parent, only.contact.id)
    ).rejects.toThrow(ONLY_CONTACT_DELETE_ERROR);
    expect(store.rows).toHaveLength(1);
  });

  it("lets a non-primary be deleted without touching the primary", async () => {
    await addOrgPartnerContact(parent, {
      name: "Ada",
      email: "ada@acme.com",
    });
    const extra = await addOrgPartnerContact(parent, {
      name: "Grace",
      email: "grace@acme.com",
    });
    await deleteOrgPartnerContact(parent, extra.contact.id);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0].email).toBe("ada@acme.com");
    expect(store.rows[0].isPrimary).toBe(true);
  });

  it("updates a contact and demotes the previous primary when requested", async () => {
    await addOrgPartnerContact(parent, {
      name: "Ada",
      email: "ada@acme.com",
    });
    const extra = await addOrgPartnerContact(parent, {
      name: "Grace",
      email: "grace@acme.com",
    });
    await updateOrgPartnerContact(parent, extra.contact.id, {
      name: "Grace H",
      email: "grace@acme.com",
      role: "MARKETING",
      isPrimary: true,
    });
    const listed = await listOrgPartnerContacts(parent);
    const primaries = listed.filter((c) => c.isPrimary);
    expect(primaries).toHaveLength(1);
    expect(primaries[0].name).toBe("Grace H");
    expect(store.sponsors.get("s1")?.contactName).toBe("Grace H");
  });

  it("ensurePrimaryFromEmbedded is idempotent and creates the first primary", async () => {
    const created = await ensurePrimaryFromEmbedded(parent, {
      name: "Embedded",
      email: "embedded@acme.com",
    });
    expect(created?.isPrimary).toBe(true);
    const again = await ensurePrimaryFromEmbedded(parent, {
      name: "Embedded",
      email: "embedded@acme.com",
    });
    expect(store.rows).toHaveLength(1);
    expect(again?.id).toBe(created?.id);
  });

  it("scopes partner contacts separately from sponsor contacts", async () => {
    await addOrgPartnerContact(
      { kind: "partner", id: "p1" },
      { name: "Pat", email: "pat@meetup.org" }
    );
    expect(await listOrgPartnerContacts(parent)).toEqual([]);
    expect(
      await listOrgPartnerContacts({ kind: "partner", id: "p1" })
    ).toHaveLength(1);
  });
});
