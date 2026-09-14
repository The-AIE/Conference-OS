/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/** Homepage section MCP writes (#1970, #2036), incl. parity with the organizer action. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpAuthContext } from "@/lib/mcp-acl";

type Row = { id: string; key: string; type: string; isVisible: boolean; orderIndex: number; updatedAt: Date };
const T0 = new Date("2026-09-10T12:00:00.000Z");
const T1 = new Date("2026-09-11T09:30:00.000Z");

const { store, mocks } = vi.hoisted(() => ({
  store: { org: true, rows: [] as Row[], failKey: "", compete: null as ((rows: Row[]) => void) | null },
  mocks: {
    orgFind: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), createMany: vi.fn(), updateMany: vi.fn(),
    auditLogCreate: vi.fn(), revalidatePath: vi.fn(), requireAuthorized: vi.fn(),
  },
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    organization: { findFirst: mocks.orgFind, findUnique: mocks.orgFind },
    homepageSection: { findMany: mocks.findMany, findFirst: mocks.findFirst, createMany: mocks.createMany, updateMany: mocks.updateMany },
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

import { addHomepageSectionTool, setHomepageOrderTool, updateHomepageSectionConfigTool } from "../../src/lib/mcp-tools/handlers";
import { toolsForRole } from "../../src/lib/mcp-tools/registry";
import { addHomepageSectionByKey, parseAddHomepageSectionInput } from "@/lib/homepage-write";
import { HOMEPAGE_SECTION_KEY_PATTERN, HOMEPAGE_SECTION_TYPES } from "@/lib/homepage-section-types";
import { HOMEPAGE_ADMIN_MAX_ROWS } from "@/app/(admin)/organizer/organization/homepage/homepage-order-core";
import { saveHomepageConfig } from "@/app/(admin)/organizer/organization/homepage/actions";
import { run as runHomepageSeed } from "../../scripts/seed-homepage-sections";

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
  mocks.createMany.mockImplementation(async ({ data, skipDuplicates }) => {
    let count = 0;
    for (const section of data) {
      if (store.rows.some((row) => row.key === section.key)) {
        if (!skipDuplicates) throw new Error("Unique constraint failed: organizationId, key");
        continue;
      }
      store.rows.push({ ...section, id: `s_${section.key}`, updatedAt: T1 });
      count += 1;
    }
    return { count };
  });
  mocks.updateMany.mockImplementation(async ({ where, data }) => {
    const row = store.rows.find((r) => r.id === where.id && r.updatedAt.getTime() === where.updatedAt.getTime());
    if (!row || row.key === store.failKey) return { count: 0 };
    Object.assign(row, data, { updatedAt: T1 });
    return { count: 1 };
  });
});

function expectNoWrite() {
  expect(mocks.createMany).not.toHaveBeenCalled();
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

describe("add_homepage_section (#2036)", () => {
  const input = { key: "reel", type: "SIZZLE_REEL" };
  const keyMessage = 'key must be 1–64 characters of lowercase letters and digits in hyphen-separated words, starting with a letter (for example "home-reel").';
  const publicRow = ({ key, type, orderIndex, isVisible, updatedAt }: Row) =>
    ({ key, type, orderIndex, isVisible, updatedAt: updatedAt.toISOString() });
  const fillToCap = () => {
    store.rows = Array.from({ length: HOMEPAGE_ADMIN_MAX_ROWS }, (_, index) => ({
      id: `s_row-${index}`, key: `row-${index}`, type: "HERO", orderIndex: index, isVisible: true, updatedAt: T0,
    }));
  };

  it.each(["reel", "home-reel", "a", "a1-b2", "a".repeat(64)])("accepts the key %s", (key) => {
    expect(parseAddHomepageSectionInput({ key, type: "SIZZLE_REEL" })).toEqual({ key, type: "SIZZLE_REEL" });
  });

  it.each(["", "Reel", "1reel", "-reel", "reel-", "a--b", "reel section", "a".repeat(65), 123, null, undefined])(
    "rejects the invalid key %s with the exact parser message", (key) => {
      expect(() => parseAddHomepageSectionInput({ key, type: "SIZZLE_REEL" })).toThrow(new Error(keyMessage));
    }
  );

  it.each(["NOPE", 123, null, undefined])("rejects invalid type %s with all valid types", (type) => {
    expect(() => parseAddHomepageSectionInput({ key: "reel", type })).toThrow(
      new Error(`Unknown section type "${String(type)}". Valid types: ${HOMEPAGE_SECTION_TYPES.join(", ")}.`)
    );
    expect(HOMEPAGE_SECTION_TYPES).toContain("SIZZLE_REEL");
  });

  it("uses the exact same regex object for seed key validation", async () => {
    const test = vi.spyOn(HOMEPAGE_SECTION_KEY_PATTERN, "test");
    try {
      // Parse an injected manifest, then stop at the absent database target.
      const status = await runHomepageSeed({
        argv: ["example", "manifest.json"], env: {},
        manifestBytes: new TextEncoder().encode(JSON.stringify({
          version: 1, sections: [{ ...input, isVisible: false, config: {} }],
        })),
        writeReceipt: vi.fn(),
      });
      expect(status).toBe(1);
      expect(test).toHaveBeenCalledWith("reel");
      expect(test.mock.contexts[0]).toBe(HOMEPAGE_SECTION_KEY_PATTERN);
    } finally {
      test.mockRestore();
    }
  });

  it.each([
    [{ key: "1reel", type: "SIZZLE_REEL" }, keyMessage],
    [{ key: "reel", type: "NOPE" }, 'Unknown section type "NOPE". Valid types:'],
  ])("rejects invalid input %j before any database call", async (params, message) => {
    await expect(addHomepageSectionTool(params, ctx, null)).rejects.toThrow(message);
    expect(mocks.orgFind).not.toHaveBeenCalled();
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.findFirst).not.toHaveBeenCalled();
    expectNoWrite();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("appends a hidden config-less row after the maximum order, leaves existing rows unchanged, and audits and revalidates", async () => {
    store.rows[0].orderIndex = 8;
    const before = structuredClone(store.rows);
    const result = await addHomepageSectionTool(input, ctx, null);

    expect(mocks.findMany).toHaveBeenCalledWith({
      where: { organizationId: "org-1" },
      select: { id: true, key: true, type: true, orderIndex: true, isVisible: true, updatedAt: true },
    });
    expect(mocks.createMany).toHaveBeenCalledExactlyOnceWith({
      data: [{ organizationId: "org-1", ...input, isVisible: false, config: {}, orderIndex: 9 }],
      skipDuplicates: true,
    });
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: { organizationId: "org-1", key: "reel" },
      select: { id: true, key: true, type: true, orderIndex: true, isVisible: true, updatedAt: true },
    });
    expect(result).toEqual({ created: true, ...input, orderIndex: 9, isVisible: false, updatedAt: T1.toISOString() });
    expect(store.rows).toHaveLength(before.length + 1);
    expect(store.rows.slice(0, before.length)).toEqual(before);
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).toHaveBeenCalledTimes(1);
    expectAuditAndRevalidation("MCP_ADD_HOMEPAGE_SECTION", {
      entityType: "homepage_section", entityId: "s_reel",
      diff: { ...input, orderIndex: 9, principalType: "API_KEY" },
    });
  });

  it("returns the organization and complete saved row from the library", async () => {
    await expect(addHomepageSectionByKey(input)).resolves.toEqual({
      created: true, organizationId: "org-1",
      row: { id: "s_reel", ...input, orderIndex: 3, isVisible: false, updatedAt: T1.toISOString() },
    });
  });

  it("returns the unchanged existing row for the same key and type without side effects", async () => {
    const existing = store.rows[0];
    await expect(addHomepageSectionTool({ key: existing.key, type: existing.type }, ctx, null)).resolves.toEqual({
      created: false, ...publicRow(existing),
    });
    expectNoWrite();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses the same key with a different type without side effects", async () => {
    await expect(addHomepageSectionTool({ key: "hero", type: "SIZZLE_REEL" }, ctx, null)).rejects.toThrow(
      'Section key "hero" already exists as a HERO section.'
    );
    expectNoWrite();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses a new key at the row cap without side effects", async () => {
    fillToCap();
    await expect(addHomepageSectionTool(input, ctx, null)).rejects.toThrow(`A homepage can contain at most ${HOMEPAGE_ADMIN_MAX_ROWS} sections.`);
    expectNoWrite();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("returns an existing same-type row even at the row cap", async () => {
    fillToCap();
    const existing = store.rows[0];
    await expect(addHomepageSectionTool({ key: existing.key, type: existing.type }, ctx, null)).resolves.toEqual({
      created: false, ...publicRow(existing),
    });
    expectNoWrite();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses an empty homepage before creating its first row", async () => {
    store.rows = [];
    await expect(addHomepageSectionTool(input, ctx, null)).rejects.toThrow(
      "This homepage has no sections yet, so adding one would replace the default page. Adopt the homepage first (seed or organizer editor)."
    );
    expectNoWrite();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each(["SIZZLE_REEL", "HERO"])("handles a concurrent %s insert using skipDuplicates and the competing row", async (type) => {
    const competitor: Row = { id: "s_competitor", key: "reel", type, orderIndex: 17, isVisible: true, updatedAt: T0 };
    const insert = mocks.createMany.getMockImplementation()!;
    mocks.createMany.mockImplementationOnce(async (args) => {
      store.rows.push(competitor);
      // Model uniqueness: omitting skipDuplicates throws, like PostgreSQL.
      return insert(args);
    });
    const result = addHomepageSectionTool(input, ctx, null);
    if (type === input.type) {
      await expect(result).resolves.toEqual({ created: false, ...publicRow(competitor) });
    } else {
      await expect(result).rejects.toThrow('Section key "reel" already exists as a HERO section.');
    }
    expect(mocks.createMany).toHaveBeenCalledTimes(1);
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses when the inserted or competing row cannot be re-read", async () => {
    mocks.createMany.mockResolvedValueOnce({ count: 0 });
    await expect(addHomepageSectionTool(input, ctx, null)).rejects.toThrow('Could not read homepage section with key "reel" after adding it.');
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses when no organization exists", async () => {
    store.org = false;
    await expect(addHomepageSectionTool(input, ctx, null)).rejects.toThrow("No organization exists yet");
    expectNoWrite();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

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

  it("lists all three section tools for cos_admin only, never for event_admin", () => {
    const event = toolsForRole("event_admin").map((tool) => tool.name);
    const cos = toolsForRole("cos_admin").map((tool) => tool.name);
    for (const name of ["add_homepage_section", "set_homepage_order", "update_homepage_section_config"]) {
      expect(event).not.toContain(name);
      expect(cos).toContain(name);
    }
  });
});
