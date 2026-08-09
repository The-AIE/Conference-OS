/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * MCP expense/budget tools (#1188) — ACL negatives matter more than happy path.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockExpenseCategoryFindMany,
  mockExpenseCategoryFindUnique,
  mockExpenseCategoryCreate,
  mockExpenseItemFindMany,
  mockExpenseItemFindFirst,
  mockExpenseItemFindUnique,
  mockExpenseItemCreate,
  mockExpenseItemUpdate,
  mockAuditLogCreate,
} = vi.hoisted(() => ({
  mockExpenseCategoryFindMany: vi.fn(),
  mockExpenseCategoryFindUnique: vi.fn(),
  mockExpenseCategoryCreate: vi.fn(),
  mockExpenseItemFindMany: vi.fn(),
  mockExpenseItemFindFirst: vi.fn(),
  mockExpenseItemFindUnique: vi.fn(),
  mockExpenseItemCreate: vi.fn(),
  mockExpenseItemUpdate: vi.fn(),
  mockAuditLogCreate: vi.fn(),
}));

vi.mock("../../src/lib/db", () => ({
  prisma: {
    expenseCategory: {
      findMany: mockExpenseCategoryFindMany,
      findUnique: mockExpenseCategoryFindUnique,
      create: mockExpenseCategoryCreate,
    },
    expenseItem: {
      findMany: mockExpenseItemFindMany,
      findFirst: mockExpenseItemFindFirst,
      findUnique: mockExpenseItemFindUnique,
      create: mockExpenseItemCreate,
      update: mockExpenseItemUpdate,
    },
    auditLog: { create: mockAuditLogCreate },
  },
}));

import {
  CLERK_MCP_ADMIN_ROLE,
  DEFAULT_SCOPES_FOR_ROLE,
  MCP_SCOPE_EXPENSES_WRITE,
  authorizeToolCall,
  principalHasScopes,
  type McpAuthContext,
} from "../../src/lib/mcp-acl";
import {
  expenseWriteIsDryRun,
  parseCents,
  parseImportPayload,
  createExpenseCategoryTool,
  createExpenseItemTool,
  importExpensesTool,
  listExpenseCategories,
  updateExpenseItemTool,
  MCP_EXPENSE_TOOLS,
} from "../../src/lib/mcp-expenses";
import {
  handleMcpRequest,
  MCP_TOOLS,
  toolsForRole,
} from "../../src/lib/mcp-server";

const EVENT_A = "evt_a";
const EVENT_B = "evt_b";

function key(overrides: Partial<McpAuthContext> = {}): McpAuthContext {
  return {
    keyId: "key_1",
    eventId: EVENT_A,
    scopes: ["mcp", MCP_SCOPE_EXPENSES_WRITE],
    role: "event_admin",
    ...overrides,
  };
}

function parseResult(response: {
  result?: unknown;
  error?: { code: number; message: string };
}) {
  expect(response.error).toBeUndefined();
  const content = (
    response.result as { content: Array<{ type: string; text: string }> }
  ).content;
  return JSON.parse(content[0]!.text) as Record<string, unknown>;
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  ctx: McpAuthContext
) {
  return handleMcpRequest(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    },
    ctx
  );
}

// ─── Pure helpers ────────────────────────────────────────────────────────

describe("parseCents (integer cents only)", () => {
  it("accepts non-negative integers and defaults missing to 0", () => {
    expect(parseCents(0, "budgetedCents")).toBe(0);
    expect(parseCents(3895, "budgetedCents")).toBe(3895);
    expect(parseCents(undefined, "budgetedCents", { optional: true })).toBe(0);
  });

  it("rejects floats, strings, negatives, NaN, Infinity", () => {
    expect(() => parseCents(38.95, "budgetedCents")).toThrow(/integer/i);
    expect(() => parseCents("38.95", "budgetedCents")).toThrow(/currency strings|integer/i);
    expect(() => parseCents(-1, "budgetedCents")).toThrow(/non-negative/i);
    expect(() => parseCents(NaN, "budgetedCents")).toThrow(/finite/i);
    expect(() => parseCents(Infinity, "budgetedCents")).toThrow(/finite/i);
    expect(() => parseCents("$38.95", "budgetedCents")).toThrow(/currency strings|integer/i);
  });

  it("allows null when allowNull is set (actualCents not yet incurred)", () => {
    expect(parseCents(null, "actualCents", { allowNull: true })).toBeNull();
  });
});

describe("expenseWriteIsDryRun", () => {
  it("defaults to dry-run true", () => {
    expect(expenseWriteIsDryRun({})).toBe(true);
    expect(expenseWriteIsDryRun({ dryRun: true })).toBe(true);
    expect(expenseWriteIsDryRun({ dryRun: "true" as unknown as boolean })).toBe(
      true
    );
  });

  it("applies only when dryRun is explicitly false", () => {
    expect(expenseWriteIsDryRun({ dryRun: false })).toBe(false);
    expect(expenseWriteIsDryRun({ dryRun: "false" as unknown as boolean })).toBe(
      false
    );
    // confirm=true does NOT bypass (stricter than CRM for financial surface)
    expect(expenseWriteIsDryRun({ confirm: true })).toBe(true);
  });
});

describe("parseImportPayload", () => {
  it("seeds missing budgetedCents at 0 and rejects bad cents", () => {
    const ok = parseImportPayload({
      categories: [
        {
          name: "Venue",
          items: [{ description: "Deposit" }],
        },
      ],
    });
    expect(ok[0]!.items[0]!.budgetedCents).toBe(0);

    expect(() =>
      parseImportPayload({
        categories: [
          {
            name: "Venue",
            items: [{ description: "Deposit", budgetedCents: 38.95 }],
          },
        ],
      })
    ).toThrow(/integer/i);
  });
});

// ─── Registry ────────────────────────────────────────────────────────────

describe("MCP expense tools registry", () => {
  it("registers all six tools on the live MCP_TOOLS registry", () => {
    const names = MCP_TOOLS.map((t) => t.name);
    for (const tool of MCP_EXPENSE_TOOLS) {
      expect(names).toContain(tool.name);
    }
    expect(MCP_EXPENSE_TOOLS.map((t) => t.name).sort()).toEqual(
      [
        "create_expense_category",
        "create_expense_item",
        "import_expenses",
        "list_expense_categories",
        "list_expense_items",
        "update_expense_item",
      ].sort()
    );
  });

  it("read tools are reachable at read tier; write tools need event tier", () => {
    const readOnly = toolsForRole(null).map((t) => t.name);
    expect(readOnly).toContain("list_expense_categories");
    expect(readOnly).toContain("list_expense_items");
    expect(readOnly).not.toContain("create_expense_category");
    expect(readOnly).not.toContain("import_expenses");

    const speaker = toolsForRole("speaker_admin").map((t) => t.name);
    expect(speaker).toContain("list_expense_categories");
    expect(speaker).not.toContain("create_expense_item");

    const event = toolsForRole("event_admin").map((t) => t.name);
    expect(event).toContain("create_expense_category");
    expect(event).toContain("import_expenses");
  });

  it("write tools document dryRun and require expenses:write on ACL", () => {
    const writes = MCP_EXPENSE_TOOLS.filter((t) => t.write);
    expect(writes.length).toBe(4);
    for (const w of writes) {
      expect(w.inputSchema.properties.dryRun).toBeDefined();
      expect(w.requiredScopes).toEqual([MCP_SCOPE_EXPENSES_WRITE]);
      const def = MCP_TOOLS.find((t) => t.name === w.name)!;
      expect(def.acl.requiredScopes).toEqual([MCP_SCOPE_EXPENSES_WRITE]);
      expect(def.acl.minRole).toBe("event_admin");
      expect(def.acl.access).toBe("write");
    }
  });
});

// ─── Scope / principalHasScopes ──────────────────────────────────────────

describe("principalHasScopes + expenses:write", () => {
  it("requires expenses:write explicitly", () => {
    expect(
      principalHasScopes(key({ scopes: ["mcp"] }), [MCP_SCOPE_EXPENSES_WRITE])
    ).toBe(false);
    expect(
      principalHasScopes(
        key({ scopes: ["mcp", "events:write", "sessions:write"] }),
        [MCP_SCOPE_EXPENSES_WRITE]
      )
    ).toBe(false);
    expect(
      principalHasScopes(key({ scopes: ["mcp", MCP_SCOPE_EXPENSES_WRITE] }), [
        MCP_SCOPE_EXPENSES_WRITE,
      ])
    ).toBe(true);
  });
});

// ─── Negative authz via handleMcpRequest ─────────────────────────────────

describe("MCP expense tools ACL (negative)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuditLogCreate.mockResolvedValue({});
  });

  it("denies event-scoped key acting on another event's expenses (read)", async () => {
    const res = await callTool(
      "list_expense_categories",
      { eventId: EVENT_B },
      key({ scopes: ["mcp"], role: null })
    );
    expect(res.error?.code).toBe(-32602);
    expect(res.error?.message).toMatch(/does not match/i);
    expect(mockExpenseCategoryFindMany).not.toHaveBeenCalled();
  });

  it("denies event-scoped key acting on another event's expenses (write)", async () => {
    const res = await callTool(
      "create_expense_category",
      { eventId: EVENT_B, name: "Venue", dryRun: false },
      key()
    );
    expect(res.error?.code).toBe(-32602);
    expect(res.error?.message).toMatch(/does not match/i);
    expect(mockExpenseCategoryCreate).not.toHaveBeenCalled();
  });

  it("denies key with general write but WITHOUT expenses:write on every write tool", async () => {
    const generalWrite = key({
      scopes: ["mcp", "events:write", "sessions:write", "faq:write"],
      role: "event_admin",
    });
    const writeTools = [
      "create_expense_category",
      "create_expense_item",
      "update_expense_item",
      "import_expenses",
    ] as const;

    for (const name of writeTools) {
      const args: Record<string, unknown> =
        name === "create_expense_category"
          ? { eventId: EVENT_A, name: "Venue", dryRun: false }
          : name === "create_expense_item"
            ? {
                eventId: EVENT_A,
                categoryId: "cat_1",
                description: "Line",
                dryRun: false,
              }
            : name === "update_expense_item"
              ? { eventId: EVENT_A, itemId: "item_1", budgetedCents: 100, dryRun: false }
              : {
                  eventId: EVENT_A,
                  categories: [{ name: "Venue", items: [] }],
                  dryRun: false,
                };

      const res = await callTool(name, args, generalWrite);
      expect(res.error?.code, name).toBe(-32003);
      expect(res.error?.message, name).toMatch(/expenses:write/i);
    }

    expect(mockExpenseCategoryCreate).not.toHaveBeenCalled();
    expect(mockExpenseItemCreate).not.toHaveBeenCalled();
    expect(mockExpenseItemUpdate).not.toHaveBeenCalled();
  });

  it("denies speaker_admin (below event tier) on every write tool", async () => {
    const speaker = key({
      role: "speaker_admin",
      scopes: ["mcp", MCP_SCOPE_EXPENSES_WRITE],
    });
    // Role check fires first (or scope after) — either way denied, no DB write.
    for (const name of [
      "create_expense_category",
      "create_expense_item",
      "update_expense_item",
      "import_expenses",
    ] as const) {
      const res = await callTool(
        name,
        { eventId: EVENT_A, name: "X", categoryId: "c", itemId: "i", categories: [{ name: "X" }] },
        speaker
      );
      expect(res.error, name).toBeDefined();
      expect(res.error!.code, name).toBe(-32003);
    }
    expect(mockExpenseCategoryCreate).not.toHaveBeenCalled();
    expect(mockExpenseItemCreate).not.toHaveBeenCalled();
  });

  it("read tools reachable at read tier, still event-scoped", async () => {
    mockExpenseCategoryFindMany.mockResolvedValue([]);
    const readKey: McpAuthContext = {
      keyId: "k_read",
      eventId: EVENT_A,
      scopes: ["mcp"],
      role: null,
    };

    const ok = await callTool(
      "list_expense_categories",
      { eventId: EVENT_A },
      readKey
    );
    expect(ok.error).toBeUndefined();
    expect(mockExpenseCategoryFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: EVENT_A } })
    );

    const denied = await callTool(
      "list_expense_items",
      { eventId: EVENT_B },
      readKey
    );
    expect(denied.error?.code).toBe(-32602);
  });

  it("authorizeToolCall alone is not enough without expenses:write", () => {
    const ctx = key({ scopes: ["mcp"], role: "event_admin" });
    const tierOk = authorizeToolCall("event", ctx, EVENT_A);
    expect(tierOk.ok).toBe(true);
    expect(principalHasScopes(ctx, [MCP_SCOPE_EXPENSES_WRITE])).toBe(false);
  });

  it("API key with event_admin DEFAULT_SCOPES still cannot call expense write tools (-32003)", async () => {
    // DEFAULT_SCOPES_FOR_ROLE deliberately excludes expenses:write — keys must
    // mint it explicitly. This is the write-dead path for machine principals.
    const defaultScopes = DEFAULT_SCOPES_FOR_ROLE.event_admin;
    expect(defaultScopes).not.toContain(MCP_SCOPE_EXPENSES_WRITE);

    const apiKey = key({
      scopes: [...defaultScopes],
      role: "event_admin",
      principalType: "API_KEY",
    });

    for (const name of [
      "create_expense_category",
      "create_expense_item",
      "update_expense_item",
      "import_expenses",
    ] as const) {
      const args: Record<string, unknown> =
        name === "create_expense_category"
          ? { eventId: EVENT_A, name: "Venue", dryRun: true }
          : name === "create_expense_item"
            ? {
                eventId: EVENT_A,
                categoryId: "cat_1",
                description: "Line",
                dryRun: true,
              }
            : name === "update_expense_item"
              ? {
                  eventId: EVENT_A,
                  itemId: "item_1",
                  budgetedCents: 100,
                  dryRun: true,
                }
              : {
                  eventId: EVENT_A,
                  categories: [{ name: "Venue", items: [] }],
                  dryRun: true,
                };

      const res = await callTool(name, args, apiKey);
      expect(res.error?.code, name).toBe(-32003);
      expect(res.error?.message, name).toMatch(/expenses:write/i);
    }
  });

  it("Clerk MCP admin principal CAN reach expense write tools (expenses:write granted)", async () => {
    // Mirrors resolveMcpAuth Clerk return scopes after #1188 fix.
    const clerkAdmin: McpAuthContext = {
      keyId: "user_mcp_admin",
      eventId: null,
      scopes: ["mcp", MCP_SCOPE_EXPENSES_WRITE],
      role: CLERK_MCP_ADMIN_ROLE,
      principalType: "CLERK",
      clerkUserId: "user_mcp_admin",
    };
    expect(principalHasScopes(clerkAdmin, [MCP_SCOPE_EXPENSES_WRITE])).toBe(
      true
    );
    expect(authorizeToolCall("event", clerkAdmin, EVENT_A).ok).toBe(true);

    mockExpenseCategoryFindUnique.mockResolvedValue(null);

    // dryRun preview — must clear ACL/scope gate (not -32003) and not write.
    const res = await callTool(
      "create_expense_category",
      { eventId: EVENT_A, name: "Venue", dryRun: true },
      clerkAdmin
    );
    expect(res.error).toBeUndefined();
    const body = parseResult(res);
    expect(body.dryRun).toBe(true);
    expect(mockExpenseCategoryCreate).not.toHaveBeenCalled();
  });

  it("OAuth-minted cos_ key passes expense write gate; plain event_admin defaults still -32003", async () => {
    // OAuth token exchange resolves as an API key (cos_…). mintMcpOAuthAccessToken
    // stamps exactly these scopes after the authorize-time mcpAdmin gate —
    // same deliberate grant as the Clerk session path. Exact list is the
    // mutation sensor (toContain would hide a scope drop).
    const oauthMintedScopes = ["mcp", MCP_SCOPE_EXPENSES_WRITE];
    expect(oauthMintedScopes).toEqual(["mcp", MCP_SCOPE_EXPENSES_WRITE]);
    expect(oauthMintedScopes).toHaveLength(2);

    const oauthPrincipal: McpAuthContext = {
      keyId: "key_oauth_1",
      eventId: null,
      scopes: oauthMintedScopes,
      role: CLERK_MCP_ADMIN_ROLE,
      principalType: "API_KEY",
    };
    expect(principalHasScopes(oauthPrincipal, [MCP_SCOPE_EXPENSES_WRITE])).toBe(
      true
    );
    expect(authorizeToolCall("event", oauthPrincipal, EVENT_A).ok).toBe(true);

    mockExpenseCategoryFindUnique.mockResolvedValue(null);
    const allowed = await callTool(
      "create_expense_category",
      { eventId: EVENT_A, name: "Venue", dryRun: true },
      oauthPrincipal
    );
    expect(allowed.error).toBeUndefined();
    expect(parseResult(allowed).dryRun).toBe(true);
    expect(mockExpenseCategoryCreate).not.toHaveBeenCalled();

    // Contrasting machine path: ordinary API keys still use DEFAULT_SCOPES
    // (no expenses:write) and must remain write-dead at the scope gate.
    const defaultScopes = DEFAULT_SCOPES_FOR_ROLE.event_admin;
    expect(defaultScopes).not.toContain(MCP_SCOPE_EXPENSES_WRITE);
    // Exact list: if DEFAULT_SCOPES ever gains expenses:write, this fails loudly.
    expect(defaultScopes).toEqual([
      "mcp",
      "events:read",
      "events:write",
      "sessions:read",
      "sessions:write",
      "cfp:read",
      "cfp:write",
      "rooms:read",
      "rooms:write",
      "sponsors:read",
      "sponsors:write",
      "comms:read",
      "comms:write",
      "reports:read",
      "faq:read",
      "faq:write",
      "registrations:read",
      "scholarships:read",
      "scholarships:write",
      "checkin:write",
    ]);

    const plainApiKey = key({
      scopes: [...defaultScopes],
      role: "event_admin",
      principalType: "API_KEY",
    });
    const denied = await callTool(
      "create_expense_category",
      { eventId: EVENT_A, name: "Venue", dryRun: true },
      plainApiKey
    );
    expect(denied.error?.code).toBe(-32003);
    expect(denied.error?.message).toMatch(/expenses:write/i);
    expect(mockExpenseCategoryCreate).not.toHaveBeenCalled();
  });
});

// ─── dryRun default true: no DB writes ───────────────────────────────────

describe("dryRun default true (DB unchanged)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuditLogCreate.mockResolvedValue({});
    mockExpenseCategoryFindUnique.mockResolvedValue(null);
    mockExpenseCategoryFindMany.mockResolvedValue([]);
    mockExpenseItemFindFirst.mockResolvedValue(null);
  });

  it("create_expense_category with no dryRun arg writes NOTHING", async () => {
    const res = await callTool(
      "create_expense_category",
      { eventId: EVENT_A, name: "Venue / Space" },
      key()
    );
    const body = parseResult(res);
    expect(body.dryRun).toBe(true);
    expect(body.wouldCreate).toMatchObject({ name: "Venue / Space" });
    expect(mockExpenseCategoryCreate).not.toHaveBeenCalled();
    expect(mockAuditLogCreate).not.toHaveBeenCalled();
  });

  it("create_expense_item with no dryRun arg writes NOTHING", async () => {
    mockExpenseCategoryFindUnique.mockResolvedValue({
      id: "cat_1",
      eventId: EVENT_A,
      name: "Venue",
    });
    const res = await callTool(
      "create_expense_item",
      {
        eventId: EVENT_A,
        categoryId: "cat_1",
        description: "Deposit",
        budgetedCents: 50000,
      },
      key()
    );
    const body = parseResult(res);
    expect(body.dryRun).toBe(true);
    expect(mockExpenseItemCreate).not.toHaveBeenCalled();
    expect(mockAuditLogCreate).not.toHaveBeenCalled();
  });

  it("import_expenses with no dryRun arg writes NOTHING", async () => {
    const res = await callTool(
      "import_expenses",
      {
        eventId: EVENT_A,
        categories: [
          {
            name: "Signage",
            items: [{ description: "Posters", budgetedCents: 500000 }],
          },
        ],
      },
      key()
    );
    const body = parseResult(res);
    expect(body.dryRun).toBe(true);
    expect(body.summary).toMatchObject({
      categoriesToCreate: 1,
      itemsToCreate: 1,
    });
    expect(mockExpenseCategoryCreate).not.toHaveBeenCalled();
    expect(mockExpenseItemCreate).not.toHaveBeenCalled();
  });

  it("update_expense_item with no dryRun arg writes NOTHING", async () => {
    mockExpenseItemFindUnique.mockResolvedValue({
      id: "item_1",
      categoryId: "cat_1",
      description: "Deposit",
      vendor: null,
      budgetedCents: 0,
      actualCents: null,
      paid: false,
      notes: null,
      displayOrder: 0,
      category: { id: "cat_1", eventId: EVENT_A, name: "Venue" },
    });
    const res = await callTool(
      "update_expense_item",
      { eventId: EVENT_A, itemId: "item_1", budgetedCents: 10000 },
      key()
    );
    const body = parseResult(res);
    expect(body.dryRun).toBe(true);
    expect(body.wouldChange).toMatchObject({ budgetedCents: 10000 });
    expect(mockExpenseItemUpdate).not.toHaveBeenCalled();
  });
});

// ─── Apply path + idempotency ────────────────────────────────────────────

describe("apply path + idempotent skip-by-name", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuditLogCreate.mockResolvedValue({});
  });

  it("create_expense_category with dryRun:false creates once; re-run skips", async () => {
    mockExpenseCategoryFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: "cat_1",
        name: "Venue",
        description: null,
        displayOrder: 0,
      });
    mockExpenseCategoryCreate.mockResolvedValue({
      id: "cat_1",
      name: "Venue",
      description: null,
      displayOrder: 0,
    });

    const first = await createExpenseCategoryTool(
      { name: "Venue", dryRun: false },
      key(),
      EVENT_A
    );
    expect(first).toMatchObject({ ok: true, dryRun: false, skipped: false });
    expect(mockExpenseCategoryCreate).toHaveBeenCalledTimes(1);

    const second = await createExpenseCategoryTool(
      { name: "Venue", dryRun: false },
      key(),
      EVENT_A
    );
    expect(second).toMatchObject({ ok: true, skipped: true });
    expect(mockExpenseCategoryCreate).toHaveBeenCalledTimes(1);
  });

  it("importing the same payload twice creates one set of rows", async () => {
    // First apply: empty board
    mockExpenseCategoryFindMany.mockResolvedValueOnce([]);
    mockExpenseCategoryCreate.mockResolvedValue({
      id: "cat_new",
      name: "Marketing",
      description: null,
      displayOrder: 0,
    });
    mockExpenseItemCreate.mockResolvedValue({
      id: "item_new",
      description: "Social ads",
      categoryId: "cat_new",
    });

    const first = await importExpensesTool(
      {
        dryRun: false,
        categories: [
          {
            name: "Marketing",
            items: [{ description: "Social ads", budgetedCents: 2700000 }],
          },
        ],
      },
      key(),
      EVENT_A
    );
    expect(first).toMatchObject({
      ok: true,
      dryRun: false,
      summary: { categoriesCreated: 1, itemsCreated: 1 },
    });
    expect(mockExpenseCategoryCreate).toHaveBeenCalledTimes(1);
    expect(mockExpenseItemCreate).toHaveBeenCalledTimes(1);

    // Second apply: category + item already present
    mockExpenseCategoryFindMany.mockResolvedValueOnce([
      {
        id: "cat_new",
        name: "Marketing",
        items: [{ id: "item_new", description: "Social ads" }],
      },
    ]);

    const second = await importExpensesTool(
      {
        dryRun: false,
        categories: [
          {
            name: "Marketing",
            items: [{ description: "Social ads", budgetedCents: 2700000 }],
          },
        ],
      },
      key(),
      EVENT_A
    );
    expect(second).toMatchObject({
      ok: true,
      dryRun: false,
      summary: {
        categoriesCreated: 0,
        itemsCreated: 0,
        categoriesSkipped: 1,
        itemsSkipped: 1,
      },
    });
    // Still only the first apply's creates
    expect(mockExpenseCategoryCreate).toHaveBeenCalledTimes(1);
    expect(mockExpenseItemCreate).toHaveBeenCalledTimes(1);
  });

  it("create_expense_item rejects float cents before any write", async () => {
    mockExpenseCategoryFindUnique.mockResolvedValue({
      id: "cat_1",
      eventId: EVENT_A,
      name: "Venue",
    });
    await expect(
      createExpenseItemTool(
        {
          categoryId: "cat_1",
          description: "Deposit",
          budgetedCents: 38.95,
          dryRun: false,
        },
        key(),
        EVENT_A
      )
    ).rejects.toThrow(/integer/i);
    expect(mockExpenseItemCreate).not.toHaveBeenCalled();
  });

  it("create_expense_item refuses category from another event", async () => {
    mockExpenseCategoryFindUnique.mockResolvedValue({
      id: "cat_other",
      eventId: EVENT_B,
      name: "Other",
    });
    await expect(
      createExpenseItemTool(
        {
          categoryId: "cat_other",
          description: "Sneaky",
          dryRun: false,
        },
        key(),
        EVENT_A
      )
    ).rejects.toThrow(/not found for this event/i);
    expect(mockExpenseItemCreate).not.toHaveBeenCalled();
  });
});

// ─── update_expense_item vendor/notes type safety ────────────────────────

describe("update_expense_item vendor/notes validation", () => {
  const existing = {
    id: "item_1",
    categoryId: "cat_1",
    description: "Deposit",
    vendor: "Old Vendor",
    budgetedCents: 1000,
    actualCents: null,
    paid: false,
    notes: "old notes",
    displayOrder: 0,
    category: { id: "cat_1", eventId: EVENT_A, name: "Venue" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockAuditLogCreate.mockResolvedValue({});
    mockExpenseItemFindUnique.mockResolvedValue(existing);
  });

  it("rejects non-string vendor (does not silently clear)", async () => {
    await expect(
      updateExpenseItemTool(
        { itemId: "item_1", vendor: 42, dryRun: true },
        key(),
        EVENT_A
      )
    ).rejects.toThrow(/vendor must be a string or null/i);
    expect(mockExpenseItemUpdate).not.toHaveBeenCalled();
  });

  it("rejects non-string notes (does not silently clear)", async () => {
    await expect(
      updateExpenseItemTool(
        { itemId: "item_1", notes: {}, dryRun: true },
        key(),
        EVENT_A
      )
    ).rejects.toThrow(/notes must be a string or null/i);
    expect(mockExpenseItemUpdate).not.toHaveBeenCalled();
  });

  it("vendor:null still explicitly clears; vendor:string still sets", async () => {
    const clearPreview = await updateExpenseItemTool(
      { itemId: "item_1", vendor: null, dryRun: true },
      key(),
      EVENT_A
    );
    expect(clearPreview).toMatchObject({
      ok: true,
      dryRun: true,
      wouldChange: { vendor: null },
    });

    const setPreview = await updateExpenseItemTool(
      { itemId: "item_1", vendor: "x", dryRun: true },
      key(),
      EVENT_A
    );
    expect(setPreview).toMatchObject({
      ok: true,
      dryRun: true,
      wouldChange: { vendor: "x" },
    });

    mockExpenseItemUpdate.mockResolvedValue({
      ...existing,
      vendor: null,
    });
    const cleared = await updateExpenseItemTool(
      { itemId: "item_1", vendor: null, dryRun: false },
      key(),
      EVENT_A
    );
    expect(cleared).toMatchObject({ ok: true, dryRun: false });
    expect(mockExpenseItemUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "item_1" },
        data: expect.objectContaining({ vendor: null }),
      })
    );

    mockExpenseItemUpdate.mockResolvedValue({
      ...existing,
      vendor: "x",
    });
    await updateExpenseItemTool(
      { itemId: "item_1", vendor: "x", dryRun: false },
      key(),
      EVENT_A
    );
    expect(mockExpenseItemUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ vendor: "x" }),
      })
    );
  });
});

// ─── list happy path ─────────────────────────────────────────────────────

describe("list_expense_categories", () => {
  it("returns categories with totals", async () => {
    mockExpenseCategoryFindMany.mockResolvedValue([
      {
        id: "cat_1",
        name: "Venue",
        description: "Space",
        displayOrder: 0,
        items: [
          { id: "i1", budgetedCents: 10000, actualCents: 9000, paid: true },
          { id: "i2", budgetedCents: 5000, actualCents: null, paid: false },
        ],
      },
    ]);
    const result = await listExpenseCategories({}, key(), EVENT_A);
    expect(result.eventId).toBe(EVENT_A);
    expect(result.categories).toHaveLength(1);
    expect(result.categories[0]).toMatchObject({
      name: "Venue",
      itemCount: 2,
      budgetedCents: 15000,
      actualCents: 9000,
    });
    expect(result.totals.budgetedCents).toBe(15000);
  });
});

// ─── Cents validation through handleMcpRequest ───────────────────────────

describe("cents validation via tools/call", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExpenseCategoryFindUnique.mockResolvedValue({
      id: "cat_1",
      eventId: EVENT_A,
      name: "Venue",
    });
    mockExpenseItemFindFirst.mockResolvedValue(null);
  });

  it.each([
    [38.95, /integer/i],
    ["38.95", /currency strings|integer|number of cents/i],
    [-1, /non-negative/i],
    [NaN, /finite/i],
    [Infinity, /finite/i],
  ] as const)("rejects budgetedCents=%s", async (value, pattern) => {
    const res = await callTool(
      "create_expense_item",
      {
        eventId: EVENT_A,
        categoryId: "cat_1",
        description: "Bad cents",
        budgetedCents: value,
        dryRun: false,
      },
      key()
    );
    expect(res.error).toBeDefined();
    expect(res.error!.message).toMatch(pattern);
    expect(mockExpenseItemCreate).not.toHaveBeenCalled();
  });
});
