/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
    invites: [] as { sponsorId: string; email: string; clerkUserId?: string; status: string; revokedAt?: Date }[],
    sponsors: new Map<string, { id: string; contactName: string; contactEmail: string; clerkUserId?: string | null }>(),
    partners: new Map<string, { id: string; contactName: string | null; contactEmail: string | null }>(),
    failDelete: false,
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
    auditLog: { findMany: async () => [] },
    partnerOnboardingInvite: {
      findMany: async ({ where }: { where: { sponsorId: string } }) => store.invites.map((row, i) => ({ ...row, id: String(i) })).filter(row => row.sponsorId === where.sponsorId),
      updateManyAndReturn: async ({ where, data }: { where: { id: { in: string[] }; status: { in: string[] } }; data: { status: string; revokedAt: Date } }) => {
        return store.invites.flatMap((row, i) => {
          if (!where.id.in.includes(String(i)) || !where.status.in.includes(row.status)) return [];
          return [{ ...Object.assign(row, data), id: String(i) }];
        });
      },
    },
    orgPartnerContact: {
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        store.rows.filter((r) => matchesWhere(r, where as never)),
      findFirst: async ({ where }: { where: Record<string, unknown> }) =>
        structuredClone(store.rows.find((r) => matchesWhere(r, where as never)) ?? null),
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
        if (store.failDelete) throw new Error("write failed");
        const idx = store.rows.findIndex((r) => r.id === where.id);
        if (idx < 0) throw new Error("missing");
        const [removed] = store.rows.splice(idx, 1);
        return removed;
      },
    },
    eventSponsor: { findFirst: async () => ({ id: "es", sponsorId: "s1", sponsor: structuredClone(store.sponsors.get("s1")) }), update: async () => ({}) },
    sponsor: {
      findUnique: async ({ where }: { where: { id: string } }) => structuredClone(store.sponsors.get(where.id)),
      updateMany: async ({ where, data }: { where: { id: string; clerkUserId: string }; data: { clerkUserId: null } }) => {
        const row = store.sponsors.get(where.id);
        if (row?.clerkUserId === where.clerkUserId) Object.assign(row, data);
      },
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
      findFirst: async () => ({ ...store.partners.get("p1"), notes: "[cos:communityPartner eventSponsorId=es]" }),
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
    $transaction: async (fn: (tx: Record<string, unknown>) => unknown) => {
      const snapshot = structuredClone({ rows: store.rows, invites: store.invites, sponsors: store.sponsors });
      try { return await fn(prismaMock); } catch (error) { Object.assign(store, snapshot); throw error; }
    },
  };

  return { store, prismaMock };
});

function resetStore() {
  store.failDelete = false;
  store.rows = [];
  store.invites = [];
  store.sponsors.clear();
  store.partners.clear();
  store.nextId = 1;
}

const verifiedEmails = vi.hoisted(() => vi.fn(async (): Promise<unknown> => ["old@example.com", "embedded@acme.com"]));
vi.mock("@/lib/identity/provider", () => ({ findVerifiedEmailsForUser: verifiedEmails }));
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

it.each(["remove", "replace"])("%s revokes all usable contact invites in the contact transaction", async (operation) => {
  const parent = { kind: "sponsor" as const, id: "s1" };
  await addOrgPartnerContact(parent, { name: "Owner", email: "owner@example.com" });
  const { contact } = await addOrgPartnerContact(parent, { name: "Ada", email: "ada@example.com" });
  store.invites = ["PENDING", "REDEEMED", "EXPIRED"].map(status => ({ sponsorId: "s1", email: "ada@example.com", status }));
  store.invites.push({ sponsorId: "other", email: "ada@example.com", status: "REDEEMED" });
  if (operation === "remove") await deleteOrgPartnerContact(parent, contact.id);
  else await updateOrgPartnerContact(parent, contact.id, { name: "New", email: "new@example.com" });
  expect(store.invites.map(row => row.status)).toEqual(["REVOKED", "REVOKED", "EXPIRED", "REDEEMED"]);
  expect(store.rows.some(row => row.email === "ada@example.com")).toBe(false);
});

it.each(["remove", "replace"])("%s cannot target another sponsor's contact", async (operation) => {
  const { contact } = await addOrgPartnerContact({ kind: "sponsor", id: "s1" }, { name: "Owner", email: "owner@example.com" });
  const other = { kind: "sponsor" as const, id: "other" };
  await expect(operation === "remove" ? deleteOrgPartnerContact(other, contact.id) : updateOrgPartnerContact(other, contact.id, { name: "Other", email: "other@example.com" })).rejects.toThrow("Contact not found");
  expect(store.rows[0].email).toBe("owner@example.com");
});

it("community partner replacement revokes sponsor grants in the same transaction", async () => {
  const { updateCommunityPartner } = await import("@/lib/community-partners");
  await addOrgPartnerContact({ kind: "sponsor", id: "s1" }, { name: "Old", email: "old@example.com" });
  store.invites.push({ sponsorId: "s1", email: "old@example.com", status: "REDEEMED" });
  await updateCommunityPartner("event", "p1", { name: "New", contactName: "New", contactEmail: "new@example.com", quota: 0, website: null, notes: null, logoUrl: null });
  expect(store.invites[0].status).toBe("REVOKED");
  expect(store.rows[0].email).toBe("new@example.com");
});
it("contact removal and revocation roll back together when deletion fails", async () => {
  const parent = { kind: "sponsor" as const, id: "s1" };
  await addOrgPartnerContact(parent, { name: "Owner", email: "owner@example.com" });
  const { contact } = await addOrgPartnerContact(parent, { name: "Old", email: "old@example.com" });
  store.invites.push({ sponsorId: "s1", email: "old@example.com", status: "REDEEMED" });
  store.failDelete = true;
  await expect(deleteOrgPartnerContact(parent, contact.id)).rejects.toThrow("write failed");
  expect(store.invites[0].status).toBe("REDEEMED");
  expect(store.rows.some(row => row.id === contact.id)).toBe(true);
});

it("removal clears the bound account so re-adding its email cannot restore portal access", async () => {
  const parent = { kind: "sponsor" as const, id: "s1" };
  const { contact } = await addOrgPartnerContact(parent, { name: "Old", email: "old@example.com" });
  await addOrgPartnerContact(parent, { name: "Next", email: "next@example.com" });
  store.sponsors.get("s1")!.clerkUserId = "actor";
  store.invites.push({ sponsorId: "s1", email: " OLD@example.com ", clerkUserId: "actor", status: "REDEEMED" });
  await deleteOrgPartnerContact(parent, contact.id);
  await addOrgPartnerContact(parent, { name: "Old", email: "old@example.com" });
  expect(store.sponsors.get("s1")!.clerkUserId).toBeNull();
  expect(store.invites[0].status).toBe("REVOKED");
});
it("replacing a legacy embedded contact clears its grant and portal binding", async () => {
  store.sponsors.get("s1")!.clerkUserId = "actor";
  store.invites.push({ sponsorId: "s1", email: "embedded@acme.com", clerkUserId: "actor", status: "REDEEMED" });
  await addOrgPartnerContact({ kind: "sponsor", id: "s1" }, { name: "New", email: "new@example.com" });
  expect(store.sponsors.get("s1")!.clerkUserId).toBeNull();
  expect(store.invites[0].status).toBe("REVOKED");
});

it("rolls back a legacy-bound contact edit if the provider returns an invalid result", async () => {
  const parent = { kind: "sponsor" as const, id: "s1" };
  await addOrgPartnerContact(parent, { name: "Owner", email: "owner@example.com" });
  const { contact } = await addOrgPartnerContact(parent, { name: "Other", email: "other@example.com" });
  store.sponsors.get(parent.id)!.clerkUserId = "owner";
  verifiedEmails.mockResolvedValueOnce(null);
  await expect(deleteOrgPartnerContact(parent, contact.id)).rejects.toThrow("Unable to verify sponsor contact");
  expect(store.sponsors.get(parent.id)!.clerkUserId).toBe("owner");
  expect(store.rows.some(row => row.id === contact.id)).toBe(true);
});
