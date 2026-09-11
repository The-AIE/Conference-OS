/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/** #1970: set_homepage_order + update_homepage_section_config, incl. parity with the organizer action. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpAuthContext } from "@/lib/mcp-acl";

type Row = { id: string; key: string; type: string; isVisible: boolean; orderIndex: number; updatedAt: Date };
const T0 = new Date("2026-09-10T12:00:00.000Z");
const T1 = new Date("2026-09-11T09:30:00.000Z");

const { store, mocks } = vi.hoisted(() => ({
  store: { org: true, rows: [] as Row[], failKey: "", compete: null as ((rows: Row[]) => void) | null },
  mocks: {
    orgFind: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(),
    auditLogCreate: vi.fn(), revalidatePath: vi.fn(), requireAuthorized: vi.fn(),
  },
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    organization: { findFirst: mocks.orgFind, findUnique: mocks.orgFind },
    homepageSection: { findMany: mocks.findMany, findFirst: mocks.findFirst, updateMany: mocks.updateMany },
    auditLog: { create: mocks.auditLogCreate },
  },
}));
// Snapshot/restore models the transaction rolling back on a thrown error.
// store.compete models P2034: attempt one rolls back, a competing write commits, the callback reruns.
vi.mock("@/lib/prisma-retry", async () => {
  const { prisma } = await import("@/lib/db");
  return {
    withSerializableRetry: async (fn: (tx: unknown) => Promise<unknown>) => {
      const before = store.rows.map((row) => ({ ...row }));
      if (store.compete) {
        await fn(prisma).catch(() => undefined);
        store.rows = before.map((row) => ({ ...row }));
        store.compete(store.rows);
        store.compete = null;
        mocks.auditLogCreate.mockClear();
      }
      return fn(prisma).catch((error: unknown) => {
        store.rows = before;
        throw error;
      });
    },
  };
});
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/authz", () => ({ requireAuthorized: mocks.requireAuthorized }));

import { setHomepageOrderTool, updateHomepageSectionConfigTool } from "../../src/lib/mcp-tools/handlers";
import { toolsForRole } from "../../src/lib/mcp-tools/registry";
import { saveHomepageConfig } from "@/app/(admin)/organizer/organization/homepage/actions";

const ctx: McpAuthContext = { keyId: "key_cos_admin", eventId: null, scopes: ["mcp"], role: "cos_admin" };
const pick = (row: Row, select: object) =>
  Object.fromEntries(Object.keys(select).map((field) => [field, row[field as keyof Row]]));

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  Object.assign(store, { org: true, failKey: "", compete: null });
  store.rows = [
    { id: "s_hero", key: "hero", type: "HERO", isVisible: true, orderIndex: 0, updatedAt: T0 },
    { id: "s_news", key: "newsletter", type: "NEWSLETTER", isVisible: true, orderIndex: 1, updatedAt: T0 },
    { id: "s_lib", key: "library", type: "SESSION_LIBRARY", isVisible: false, orderIndex: 2, updatedAt: T0 },
  ];
  mocks.orgFind.mockImplementation(async () =>
    store.org ? { id: "org-1", featuredEvent: { slug: "all-things-ai-2027" } } : null
  );
  mocks.findMany.mockImplementation(async ({ select }) =>
    [...store.rows].sort((a, b) => a.orderIndex - b.orderIndex).map((row) => pick(row, select))
  );
  mocks.findFirst.mockImplementation(async ({ where, select }) => {
    const row = store.rows.find((r) => r.id === (where.id ?? r.id) && r.key === (where.key ?? r.key));
    return row ? pick(row, select) : null;
  });
  mocks.updateMany.mockImplementation(async ({ where, data }) => {
    const row = store.rows.find((r) => r.id === where.id && r.updatedAt.getTime() === where.updatedAt.getTime());
    if (!row || row.key === store.failKey) return { count: 0 };
    Object.assign(row, data, { updatedAt: T1 });
    return { count: 1 };
  });
});

function expectNoWrite() {
  expect(mocks.updateMany).not.toHaveBeenCalled();
  expect(mocks.auditLogCreate).not.toHaveBeenCalled();
}

function expectAuditAndRevalidation(action: string, fields: object) {
  expect(mocks.auditLogCreate.mock.calls[0][0].data).toMatchObject({ action, ...fields });
  expect(mocks.revalidatePath.mock.calls.map((call) => call[0])).toEqual([
    "/",
    "/organizer/organization/homepage",
    "/events/all-things-ai-2027",
  ]);
}

const order = [
  { key: "library", isVisible: true },
  { key: "hero", isVisible: true },
  { key: "newsletter", isVisible: false },
];

describe("set_homepage_order (#1970)", () => {
  it("writes the full list in order, guarded on the updatedAt read in the transaction, and audits it", async () => {
    const result = await setHomepageOrderTool({ sections: order }, ctx, null);

    expect(mocks.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: "s_lib", organizationId: "org-1", key: "library", type: "SESSION_LIBRARY", updatedAt: T0 },
      data: { orderIndex: 0, isVisible: true },
    });
    expect(result.sections).toEqual([
      { key: "library", type: "SESSION_LIBRARY", orderIndex: 0, isVisible: true, updatedAt: T1.toISOString() },
      { key: "hero", type: "HERO", orderIndex: 1, isVisible: true, updatedAt: T1.toISOString() },
      { key: "newsletter", type: "NEWSLETTER", orderIndex: 2, isVisible: false, updatedAt: T1.toISOString() },
    ]);
    expectAuditAndRevalidation("MCP_SET_HOMEPAGE_ORDER", {
      entityType: "organization",
      entityId: "org-1",
      diff: expect.objectContaining({ keys: ["library", "hero", "newsletter"], hiddenKeys: ["newsletter"] }),
    });
  });

  it.each([
    ["an omitted key", order.slice(0, 2), "Omitted section keys: newsletter"],
    ["an unknown key", [...order, { key: "ghost", isVisible: true }], "Unknown section keys: ghost"],
    ["a duplicate key", [...order, { key: "hero", isVisible: false }], 'Duplicate section key "hero"'],
    ["a non-array", "hero", "sections must be an array"],
    ["an extra field or missing visibility", [{ key: "hero", orderIndex: 4 }], "sections[0] must be exactly"],
  ])("rejects %s before any write", async (_label, sections, message) => {
    await expect(setHomepageOrderTool({ sections }, ctx, null)).rejects.toThrow(message);
    expectNoWrite();
  });

  it("surfaces a row changed mid-transaction as a conflict and rolls back earlier rows", async () => {
    store.failKey = "newsletter";
    const before = store.rows.map((row) => ({ ...row }));

    await expect(setHomepageOrderTool({ sections: order }, ctx, null)).rejects.toThrow(
      /^Conflict: .*Nothing was written/
    );
    expect(mocks.updateMany).toHaveBeenCalledTimes(3);
    expect(store.rows).toEqual(before);
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("serialization retries keep the first read (#1970)", () => {
  const hideHero = (patch: Partial<Row>) => (rows: Row[]) => Object.assign(rows.find((row) => row.key === "hero")!, patch);

  it("set_homepage_order conflicts instead of overwriting a write that committed before the retry", async () => {
    store.compete = hideHero({ isVisible: false, updatedAt: T1 });
    await expect(setHomepageOrderTool({ sections: order }, ctx, null)).rejects.toThrow(/^Conflict: .*Nothing was written/);
    expect(store.rows.find((row) => row.key === "hero")).toMatchObject({ isVisible: false, orderIndex: 0 });
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it("update_homepage_section_config without expectedUpdatedAt conflicts the same way", async () => {
    store.compete = hideHero({ updatedAt: T1 });
    await expect(updateHomepageSectionConfigTool({ key: "hero", config: { slides: [] } }, ctx, null)).rejects.toThrow(/^Conflict: /);
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });
});

describe("update_homepage_section_config (#1970)", () => {
  it.each([
    ["HERO", "hero", { slides: [{ imageUrl: "/a.webp", alt: "A" }, { alt: "no image" }], unknown: true }],
    ["SESSION_LIBRARY", "library", { eventSlug: " PAST-Event ", limit: 12, eventId: "internal" }],
  ])("persists and returns exactly what saveHomepageConfig persists for %s", async (type, key, submitted) => {
    mocks.requireAuthorized.mockResolvedValue("user_admin");
    const row = store.rows.find((candidate) => candidate.key === key)!;
    const admin = await saveHomepageConfig({ organizationId: "org-1", id: row.id, key, type, updatedAt: T0.toISOString(), configJson: JSON.stringify(submitted) });
    expect(admin.ok).toBe(true);
    const adminPersisted = mocks.updateMany.mock.calls[0][0].data.config;

    row.updatedAt = T0;
    mocks.updateMany.mockClear();
    const result = await updateHomepageSectionConfigTool({ key, config: submitted }, ctx, null);

    expect(mocks.updateMany.mock.calls[0][0]).toEqual({
      where: { id: row.id, organizationId: "org-1", key, type, updatedAt: T0 },
      data: { config: adminPersisted },
    });
    expect(result).toMatchObject({ key, type, config: adminPersisted, updatedAt: T1.toISOString() });
    // Invalid array entries drop silently; the returned config shows it.
    if (type === "HERO") expect(result.config).toEqual({ slides: [{ imageUrl: "/a.webp", alt: "A" }] });
  });

  it.each([
    ["a display-only type", { key: "newsletter", config: {} }, 'Section "newsletter" is a NEWSLETTER section, which is display-only'],
    ["an unknown key", { key: "ghost", config: {} }, 'No homepage section with key "ghost".'],
    ["invalid config", { key: "library", config: { limit: 0 } }, "config is not a valid SESSION_LIBRARY section config. Accepted shape:"],
    ["a non-object config", { key: "hero", config: [] }, "config must be a JSON object"],
    ["a stale expectedUpdatedAt", { key: "hero", config: {}, expectedUpdatedAt: "2026-09-01T00:00:00.000Z" }, /^Conflict: homepage section "hero"/],
  ])("rejects %s before any write", async (_label, params, message) => {
    await expect(updateHomepageSectionConfigTool(params, ctx, null)).rejects.toThrow(message);
    expectNoWrite();
  });

  it("pins an omitted expectedUpdatedAt to the row read, so a concurrent edit still conflicts", async () => {
    store.failKey = "hero";
    await expect(updateHomepageSectionConfigTool({ key: "hero", config: {} }, ctx, null)).rejects.toThrow(/^Conflict: /);
    expect(mocks.updateMany.mock.calls[0][0].where.updatedAt).toEqual(T0);
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it("audits the section and revalidates the root, the editor, and the featured event page", async () => {
    await updateHomepageSectionConfigTool({ key: "hero", config: { slides: [] }, expectedUpdatedAt: T0.toISOString() }, ctx, null);
    expectAuditAndRevalidation("MCP_UPDATE_HOMEPAGE_SECTION_CONFIG", {
      entityType: "homepage_section",
      entityId: "s_hero",
      diff: expect.objectContaining({ key: "hero", type: "HERO" }),
    });
  });
});

describe("singleton and tier (#1970)", () => {
  it("refuses both tools when no organization exists", async () => {
    store.org = false;
    await expect(setHomepageOrderTool({ sections: order }, ctx, null)).rejects.toThrow("No organization exists yet");
    await expect(updateHomepageSectionConfigTool({ key: "hero", config: {} }, ctx, null)).rejects.toThrow("No organization exists yet");
    expectNoWrite();
  });

  it("lists both tools for cos_admin only, never for event_admin", () => {
    const event = toolsForRole("event_admin").map((tool) => tool.name);
    const cos = toolsForRole("cos_admin").map((tool) => tool.name);
    for (const name of ["set_homepage_order", "update_homepage_section_config"]) {
      expect(event).not.toContain(name);
      expect(cos).toContain(name);
    }
  });
});
