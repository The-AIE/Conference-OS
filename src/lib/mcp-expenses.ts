/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * MCP expense/budget tool handlers (#1188).
 *
 * Lets end-user agents populate an event budget conversationally. Semantics
 * mirror scripts/seed-expenses.ts:
 *   - dryRun defaults TRUE on every write
 *   - idempotent skip-by-name (categories) / skip-by-description (items)
 *   - integer cents only; missing amounts seed at 0 (never invent numbers)
 *
 * ACL: read tools are tier `read` + event-scoped. Write tools are tier
 * `event` AND require the distinct `expenses:write` scope (enforced in
 * handleMcpRequest via tool.requiredScopes / principalHasScopes).
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import {
  MCP_SCOPE_EXPENSES_WRITE,
  mcpAuditActor,
  type McpAuthContext,
  type McpToolTier,
} from "./mcp-acl";
import { computeExpenseSummary } from "./expenses-core";

type ToolHandler = (
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) => Promise<unknown>;

export interface McpExpenseToolFragment {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<
      string,
      { type: string; description?: string; items?: { type: string } | { type: string; properties?: Record<string, unknown> } }
    >;
    required?: string[];
  };
  behaviorSummary: string;
  tier: McpToolTier;
  write: boolean;
  /** Extra scopes beyond role tier — write tools require expenses:write. */
  requiredScopes?: readonly string[];
  handler: ToolHandler;
}

// ─── Small helpers ───────────────────────────────────────────────────────

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function reqStr(params: Record<string, unknown>, key: string): string {
  const v = params[key];
  if (typeof v !== "string" || !v.trim()) {
    throw new Error(`Missing required parameter: ${key}`);
  }
  return v.trim();
}

function optBool(v: unknown): boolean | undefined {
  if (typeof v === "boolean") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  return undefined;
}

/**
 * Immutable authorized event scope from the MCP router.
 * Never fall back to client-supplied params.eventId (cross-event leak).
 */
function requireAuthorizedEventId(eventId: string | null): string {
  if (!eventId || typeof eventId !== "string" || !eventId.trim()) {
    throw new Error(
      "eventId is required — use an event-scoped key or pass eventId (system-wide keys only)"
    );
  }
  return eventId.trim();
}

/**
 * Dry-run gate for expense writes: default dry-run ON.
 * Apply only when dryRun is explicitly false.
 * (Unlike CRM we do not accept confirm=true — financial surface is stricter.)
 */
export function expenseWriteIsDryRun(params: Record<string, unknown>): boolean {
  if (optBool(params.dryRun) === false) return false;
  return true;
}

/**
 * Integer cents only. Rejects floats, strings, negatives, NaN, Infinity.
 * Does NOT parse currency strings like "$38.95" — caller commits to 3895.
 * Missing / undefined → 0 (never invent numbers; same as seed-expenses.ts).
 */
export function parseCents(
  value: unknown,
  field: string,
  opts: { optional?: boolean; allowNull?: boolean } = {}
): number | null {
  if (value === undefined) {
    if (opts.optional || opts.allowNull) return opts.allowNull ? null : 0;
    return 0;
  }
  if (value === null) {
    if (opts.allowNull) return null;
    throw new Error(`${field} must be a non-negative integer number of cents (null not allowed)`);
  }
  if (typeof value !== "number") {
    throw new Error(
      `${field} must be a non-negative integer number of cents (got ${typeof value}; do not pass currency strings)`
    );
  }
  if (!Number.isFinite(value)) {
    throw new Error(`${field} must be a finite non-negative integer number of cents`);
  }
  if (!Number.isInteger(value)) {
    throw new Error(
      `${field} must be an integer number of cents (got ${value}; pass 3895 for $38.95, not 38.95)`
    );
  }
  if (value < 0) {
    throw new Error(`${field} must be a non-negative integer number of cents (got ${value})`);
  }
  // Match expenseItemInputSchema upper bound.
  if (value > 1_000_000_000) {
    throw new Error(`${field} exceeds maximum allowed cents (1_000_000_000)`);
  }
  return value;
}

const DRY_RUN_PROPS = {
  dryRun: {
    type: "boolean",
    description:
      "Default true. Preview only — returns the rows that WOULD be created/changed. Pass dryRun:false to commit.",
  },
} as const;

async function auditExpenseWrite(
  ctx: McpAuthContext,
  action: string,
  entityType: string,
  entityId: string,
  diff: Record<string, unknown>
) {
  const actor = mcpAuditActor(ctx);
  await prisma.auditLog.create({
    data: {
      actorType: actor.actorType,
      actorId: actor.actorId,
      action,
      entityType,
      entityId,
      diff: {
        ...diff,
        principalType: ctx.principalType ?? "API_KEY",
      } as Prisma.InputJsonValue,
    },
  });
}

// ─── Read handlers ───────────────────────────────────────────────────────

/**
 * Categories for an event with item counts and budget totals.
 */
export async function listExpenseCategories(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const eid = requireAuthorizedEventId(eventId);
  const categories = await prisma.expenseCategory.findMany({
    where: { eventId: eid },
    orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
    include: {
      items: {
        select: {
          id: true,
          budgetedCents: true,
          actualCents: true,
          paid: true,
        },
      },
    },
  });

  const withLines = categories.map((c) => ({
    id: c.id,
    name: c.name,
    description: c.description,
    displayOrder: c.displayOrder,
    items: c.items.map((i) => ({
      id: i.id,
      categoryId: c.id,
      description: "",
      vendor: null,
      budgetedCents: i.budgetedCents,
      actualCents: i.actualCents,
      paid: i.paid,
      incurredOn: null,
      notes: null,
      displayOrder: 0,
    })),
  }));
  const summary = computeExpenseSummary(withLines);

  return {
    eventId: eid,
    categories: categories.map((c) => {
      const sub = summary.categories.find((s) => s.categoryId === c.id);
      return {
        id: c.id,
        name: c.name,
        description: c.description,
        displayOrder: c.displayOrder,
        itemCount: c.items.length,
        budgetedCents: sub?.budgetedCents ?? 0,
        actualCents: sub?.actualCents ?? 0,
        varianceCents: sub?.varianceCents ?? 0,
        unpaidCents: sub?.unpaidCents ?? 0,
      };
    }),
    totals: summary.totals,
  };
}

/**
 * Line items for a category (or all categories for the event).
 */
export async function listExpenseItems(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const eid = requireAuthorizedEventId(eventId);
  const categoryId = str(params.categoryId);

  if (categoryId) {
    const category = await prisma.expenseCategory.findUnique({
      where: { id: categoryId },
      select: { id: true, eventId: true, name: true },
    });
    if (!category || category.eventId !== eid) {
      throw new Error("Category not found for this event");
    }
    const items = await prisma.expenseItem.findMany({
      where: { categoryId },
      orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
    });
    return {
      eventId: eid,
      categoryId,
      categoryName: category.name,
      items: items.map((i) => ({
        id: i.id,
        categoryId: i.categoryId,
        description: i.description,
        vendor: i.vendor,
        budgetedCents: i.budgetedCents,
        actualCents: i.actualCents,
        paid: i.paid,
        incurredOn: i.incurredOn,
        notes: i.notes,
        displayOrder: i.displayOrder,
      })),
    };
  }

  const categories = await prisma.expenseCategory.findMany({
    where: { eventId: eid },
    orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
    include: {
      items: { orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }] },
    },
  });

  return {
    eventId: eid,
    items: categories.flatMap((c) =>
      c.items.map((i) => ({
        id: i.id,
        categoryId: c.id,
        categoryName: c.name,
        description: i.description,
        vendor: i.vendor,
        budgetedCents: i.budgetedCents,
        actualCents: i.actualCents,
        paid: i.paid,
        incurredOn: i.incurredOn,
        notes: i.notes,
        displayOrder: i.displayOrder,
      }))
    ),
  };
}

// ─── Write handlers ──────────────────────────────────────────────────────

export async function createExpenseCategoryTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) {
  const eid = requireAuthorizedEventId(eventId);
  const dryRun = expenseWriteIsDryRun(params);
  const name = reqStr(params, "name");
  if (name.length > 80) throw new Error("name must be at most 80 characters");
  const description = str(params.description)?.slice(0, 2000) ?? null;
  const displayOrder =
    typeof params.displayOrder === "number" && Number.isInteger(params.displayOrder)
      ? params.displayOrder
      : 0;

  const existing = await prisma.expenseCategory.findUnique({
    where: { eventId_name: { eventId: eid, name } },
    select: { id: true, name: true, description: true, displayOrder: true },
  });

  if (existing) {
    return {
      ok: true,
      dryRun,
      skipped: true,
      reason: "category already exists by name (idempotent skip)",
      category: existing,
    };
  }

  const wouldCreate = {
    eventId: eid,
    name,
    description,
    displayOrder,
  };

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      skipped: false,
      wouldCreate,
    };
  }

  const created = await prisma.expenseCategory.create({ data: wouldCreate });
  await auditExpenseWrite(ctx, "MCP_EXPENSE_CATEGORY_CREATE", "expense_category", created.id, {
    eventId: eid,
    name,
    description,
    displayOrder,
  });
  return {
    ok: true,
    dryRun: false,
    skipped: false,
    category: {
      id: created.id,
      name: created.name,
      description: created.description,
      displayOrder: created.displayOrder,
    },
  };
}

export async function createExpenseItemTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) {
  const eid = requireAuthorizedEventId(eventId);
  const dryRun = expenseWriteIsDryRun(params);
  const categoryId = reqStr(params, "categoryId");
  const description = reqStr(params, "description");
  if (description.length > 200) {
    throw new Error("description must be at most 200 characters");
  }

  const category = await prisma.expenseCategory.findUnique({
    where: { id: categoryId },
    select: { id: true, eventId: true, name: true },
  });
  if (!category || category.eventId !== eid) {
    throw new Error("Category not found for this event");
  }

  const budgetedCents = parseCents(params.budgetedCents, "budgetedCents", {
    optional: true,
  }) as number;
  const actualCents = parseCents(params.actualCents, "actualCents", {
    allowNull: true,
    optional: true,
  });
  const vendor = str(params.vendor)?.slice(0, 120) ?? null;
  const notes = str(params.notes)?.slice(0, 2000) ?? null;
  const paid = optBool(params.paid) === true;
  const displayOrder =
    typeof params.displayOrder === "number" && Number.isInteger(params.displayOrder)
      ? params.displayOrder
      : 0;

  // Idempotent skip-by-description within the category (seed-expenses.ts semantics).
  const existing = await prisma.expenseItem.findFirst({
    where: { categoryId, description },
    select: {
      id: true,
      description: true,
      vendor: true,
      budgetedCents: true,
      actualCents: true,
      paid: true,
      notes: true,
      displayOrder: true,
    },
  });

  if (existing) {
    return {
      ok: true,
      dryRun,
      skipped: true,
      reason: "item already exists by description in this category (idempotent skip)",
      item: existing,
    };
  }

  const wouldCreate = {
    categoryId,
    description,
    vendor,
    budgetedCents,
    actualCents,
    paid,
    notes,
    displayOrder,
  };

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      skipped: false,
      categoryName: category.name,
      wouldCreate,
    };
  }

  const created = await prisma.expenseItem.create({ data: wouldCreate });
  await auditExpenseWrite(ctx, "MCP_EXPENSE_ITEM_CREATE", "expense_item", created.id, {
    eventId: eid,
    categoryId,
    description,
    budgetedCents,
    actualCents,
  });
  return {
    ok: true,
    dryRun: false,
    skipped: false,
    item: {
      id: created.id,
      categoryId: created.categoryId,
      description: created.description,
      vendor: created.vendor,
      budgetedCents: created.budgetedCents,
      actualCents: created.actualCents,
      paid: created.paid,
      notes: created.notes,
      displayOrder: created.displayOrder,
    },
  };
}

export async function updateExpenseItemTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) {
  const eid = requireAuthorizedEventId(eventId);
  const dryRun = expenseWriteIsDryRun(params);
  const itemId = reqStr(params, "itemId");

  const existing = await prisma.expenseItem.findUnique({
    where: { id: itemId },
    include: {
      category: { select: { id: true, eventId: true, name: true } },
    },
  });
  if (!existing || existing.category.eventId !== eid) {
    throw new Error("Expense item not found for this event");
  }

  const patch: Record<string, unknown> = {};
  if ("description" in params && params.description !== undefined) {
    const d = reqStr(params, "description");
    if (d.length > 200) throw new Error("description must be at most 200 characters");
    patch.description = d;
  }
  if ("vendor" in params) {
    // null = explicitly clear; string = set; any other type rejects (do not
    // silently wipe via str() → undefined → null).
    if (params.vendor === null) {
      patch.vendor = null;
    } else if (typeof params.vendor === "string") {
      patch.vendor = params.vendor.slice(0, 120);
    } else if (params.vendor !== undefined) {
      throw new Error(
        `vendor must be a string or null (got ${typeof params.vendor})`
      );
    }
  }
  if ("budgetedCents" in params && params.budgetedCents !== undefined) {
    patch.budgetedCents = parseCents(params.budgetedCents, "budgetedCents");
  }
  if ("actualCents" in params) {
    if (params.actualCents === null) {
      patch.actualCents = null;
    } else if (params.actualCents !== undefined) {
      patch.actualCents = parseCents(params.actualCents, "actualCents");
    }
  }
  if ("paid" in params && params.paid !== undefined) {
    const p = optBool(params.paid);
    if (p === undefined) throw new Error("paid must be a boolean");
    patch.paid = p;
  }
  if ("notes" in params) {
    // null = explicitly clear; string = set; any other type rejects (do not
    // silently wipe via str() → undefined → null).
    if (params.notes === null) {
      patch.notes = null;
    } else if (typeof params.notes === "string") {
      patch.notes = params.notes.slice(0, 2000);
    } else if (params.notes !== undefined) {
      throw new Error(
        `notes must be a string or null (got ${typeof params.notes})`
      );
    }
  }
  if (
    "displayOrder" in params &&
    typeof params.displayOrder === "number" &&
    Number.isInteger(params.displayOrder)
  ) {
    patch.displayOrder = params.displayOrder;
  }

  if (Object.keys(patch).length === 0) {
    throw new Error("No updatable fields provided");
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      itemId,
      categoryId: existing.categoryId,
      before: {
        description: existing.description,
        vendor: existing.vendor,
        budgetedCents: existing.budgetedCents,
        actualCents: existing.actualCents,
        paid: existing.paid,
        notes: existing.notes,
        displayOrder: existing.displayOrder,
      },
      wouldChange: patch,
    };
  }

  const updated = await prisma.expenseItem.update({
    where: { id: itemId },
    data: patch,
  });
  await auditExpenseWrite(ctx, "MCP_EXPENSE_ITEM_UPDATE", "expense_item", itemId, {
    eventId: eid,
    categoryId: existing.categoryId,
    patch,
  });
  return {
    ok: true,
    dryRun: false,
    item: {
      id: updated.id,
      categoryId: updated.categoryId,
      description: updated.description,
      vendor: updated.vendor,
      budgetedCents: updated.budgetedCents,
      actualCents: updated.actualCents,
      paid: updated.paid,
      notes: updated.notes,
      displayOrder: updated.displayOrder,
    },
  };
}

type ImportItemInput = {
  description: string;
  vendor?: string | null;
  budgetedCents: number;
  actualCents: number | null;
  paid: boolean;
  notes?: string | null;
  displayOrder: number;
};

type ImportCategoryInput = {
  name: string;
  description?: string | null;
  displayOrder: number;
  items: ImportItemInput[];
};

/**
 * Parse and validate the structured import payload.
 * Rejects invalid cents before any DB work.
 */
export function parseImportPayload(params: Record<string, unknown>): ImportCategoryInput[] {
  const raw = params.categories;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("categories must be a non-empty array");
  }
  if (raw.length > 200) {
    throw new Error("categories may contain at most 200 entries per import");
  }

  const out: ImportCategoryInput[] = [];
  for (let ci = 0; ci < raw.length; ci++) {
    const c = raw[ci];
    if (!c || typeof c !== "object" || Array.isArray(c)) {
      throw new Error(`categories[${ci}] must be an object`);
    }
    const cat = c as Record<string, unknown>;
    const name = typeof cat.name === "string" ? cat.name.trim() : "";
    if (!name) throw new Error(`categories[${ci}].name is required`);
    if (name.length > 80) throw new Error(`categories[${ci}].name must be at most 80 characters`);

    const itemsRaw = cat.items;
    if (itemsRaw !== undefined && !Array.isArray(itemsRaw)) {
      throw new Error(`categories[${ci}].items must be an array when provided`);
    }
    const itemsList = (itemsRaw as unknown[] | undefined) ?? [];
    if (itemsList.length > 500) {
      throw new Error(`categories[${ci}].items may contain at most 500 entries`);
    }

    const items: ImportItemInput[] = [];
    for (let ii = 0; ii < itemsList.length; ii++) {
      const it = itemsList[ii];
      if (!it || typeof it !== "object" || Array.isArray(it)) {
        throw new Error(`categories[${ci}].items[${ii}] must be an object`);
      }
      const item = it as Record<string, unknown>;
      const description =
        typeof item.description === "string" ? item.description.trim() : "";
      if (!description) {
        throw new Error(`categories[${ci}].items[${ii}].description is required`);
      }
      if (description.length > 200) {
        throw new Error(
          `categories[${ci}].items[${ii}].description must be at most 200 characters`
        );
      }
      items.push({
        description,
        vendor:
          item.vendor === null || item.vendor === undefined
            ? null
            : str(item.vendor)?.slice(0, 120) ?? null,
        budgetedCents: parseCents(item.budgetedCents, `categories[${ci}].items[${ii}].budgetedCents`, {
          optional: true,
        }) as number,
        actualCents: parseCents(item.actualCents, `categories[${ci}].items[${ii}].actualCents`, {
          allowNull: true,
          optional: true,
        }),
        paid: optBool(item.paid) === true,
        notes:
          item.notes === null || item.notes === undefined
            ? null
            : str(item.notes)?.slice(0, 2000) ?? null,
        displayOrder:
          typeof item.displayOrder === "number" && Number.isInteger(item.displayOrder)
            ? item.displayOrder
            : ii,
      });
    }

    out.push({
      name,
      description:
        cat.description === null || cat.description === undefined
          ? null
          : str(cat.description)?.slice(0, 2000) ?? null,
      displayOrder:
        typeof cat.displayOrder === "number" && Number.isInteger(cat.displayOrder)
          ? cat.displayOrder
          : ci,
      items,
    });
  }
  return out;
}

/**
 * Bulk import categories + items. Idempotent skip-by-name / skip-by-description.
 * dryRun defaults true.
 */
export async function importExpensesTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) {
  const eid = requireAuthorizedEventId(eventId);
  const dryRun = expenseWriteIsDryRun(params);
  const catalog = parseImportPayload(params);

  const existing = await prisma.expenseCategory.findMany({
    where: { eventId: eid },
    include: { items: { select: { id: true, description: true } } },
  });
  const existingByName = new Map(existing.map((c) => [c.name, c]));

  const wouldCreateCategories: Array<{
    name: string;
    description: string | null;
    displayOrder: number;
  }> = [];
  const wouldCreateItems: Array<{
    categoryName: string;
    description: string;
    vendor: string | null;
    budgetedCents: number;
    actualCents: number | null;
    paid: boolean;
    notes: string | null;
    displayOrder: number;
  }> = [];
  const skippedCategories: string[] = [];
  const skippedItems: Array<{ categoryName: string; description: string }> = [];

  // Mutable map of category name → id for apply path (created ids filled in).
  const categoryIds = new Map<string, string>();
  for (const c of existing) categoryIds.set(c.name, c.id);

  for (const category of catalog) {
    const prior = existingByName.get(category.name);
    if (prior) {
      skippedCategories.push(category.name);
      categoryIds.set(category.name, prior.id);
    } else {
      wouldCreateCategories.push({
        name: category.name,
        description: category.description ?? null,
        displayOrder: category.displayOrder,
      });
    }

    const existingItemDescs = new Set(
      prior?.items.map((i) => i.description) ?? []
    );

    for (const item of category.items) {
      if (existingItemDescs.has(item.description)) {
        skippedItems.push({
          categoryName: category.name,
          description: item.description,
        });
        continue;
      }
      // Also skip duplicates within the same import payload.
      existingItemDescs.add(item.description);
      wouldCreateItems.push({
        categoryName: category.name,
        description: item.description,
        vendor: item.vendor ?? null,
        budgetedCents: item.budgetedCents,
        actualCents: item.actualCents,
        paid: item.paid,
        notes: item.notes ?? null,
        displayOrder: item.displayOrder,
      });
    }
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      eventId: eid,
      wouldCreateCategories,
      wouldCreateItems,
      skippedCategories,
      skippedItems,
      summary: {
        categoriesToCreate: wouldCreateCategories.length,
        itemsToCreate: wouldCreateItems.length,
        categoriesSkipped: skippedCategories.length,
        itemsSkipped: skippedItems.length,
      },
    };
  }

  const createdCategories: Array<{ id: string; name: string }> = [];
  const createdItems: Array<{ id: string; categoryName: string; description: string }> =
    [];

  for (const cat of wouldCreateCategories) {
    const created = await prisma.expenseCategory.create({
      data: {
        eventId: eid,
        name: cat.name,
        description: cat.description,
        displayOrder: cat.displayOrder,
      },
    });
    categoryIds.set(cat.name, created.id);
    createdCategories.push({ id: created.id, name: created.name });
    await auditExpenseWrite(
      ctx,
      "MCP_EXPENSE_CATEGORY_CREATE",
      "expense_category",
      created.id,
      { eventId: eid, name: cat.name, via: "import_expenses" }
    );
  }

  for (const item of wouldCreateItems) {
    const categoryId = categoryIds.get(item.categoryName);
    if (!categoryId) {
      // Should not happen: category either existed or was just created.
      throw new Error(
        `Internal error: missing category id for "${item.categoryName}" after import`
      );
    }
    const created = await prisma.expenseItem.create({
      data: {
        categoryId,
        description: item.description,
        vendor: item.vendor,
        budgetedCents: item.budgetedCents,
        actualCents: item.actualCents,
        paid: item.paid,
        notes: item.notes,
        displayOrder: item.displayOrder,
      },
    });
    createdItems.push({
      id: created.id,
      categoryName: item.categoryName,
      description: created.description,
    });
    await auditExpenseWrite(ctx, "MCP_EXPENSE_ITEM_CREATE", "expense_item", created.id, {
      eventId: eid,
      categoryId,
      description: item.description,
      budgetedCents: item.budgetedCents,
      via: "import_expenses",
    });
  }

  return {
    ok: true,
    dryRun: false,
    eventId: eid,
    createdCategories,
    createdItems,
    skippedCategories,
    skippedItems,
    summary: {
      categoriesCreated: createdCategories.length,
      itemsCreated: createdItems.length,
      categoriesSkipped: skippedCategories.length,
      itemsSkipped: skippedItems.length,
    },
  };
}

// ─── Registry fragments ──────────────────────────────────────────────────

const WRITE_SCOPES = [MCP_SCOPE_EXPENSES_WRITE] as const;

export const MCP_EXPENSE_TOOLS: readonly McpExpenseToolFragment[] = [
  {
    name: "list_expense_categories",
    description:
      "List expense/budget categories for an event with item counts and budget/actual totals (integer cents).",
    inputSchema: {
      type: "object",
      properties: {
        eventId: {
          type: "string",
          description: "Event ID (inherited from event-scoped keys)",
        },
      },
      required: ["eventId"],
    },
    behaviorSummary:
      "Returns categories with itemCount, budgetedCents, actualCents, varianceCents, unpaidCents, plus grand totals. Event-scoped. Read tier.",
    tier: "read",
    write: false,
    handler: listExpenseCategories,
  },
  {
    name: "list_expense_items",
    description:
      "List expense line items for an event (optionally filtered by categoryId). Amounts in integer cents.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: {
          type: "string",
          description: "Event ID (inherited from event-scoped keys)",
        },
        categoryId: {
          type: "string",
          description: "Optional: limit to one category",
        },
      },
      required: ["eventId"],
    },
    behaviorSummary:
      "Returns line items (description, vendor, budgeted/actual cents, paid, notes). Event-scoped. Read tier.",
    tier: "read",
    write: false,
    handler: listExpenseItems,
  },
  {
    name: "create_expense_category",
    description:
      "Create an expense category for an event. dryRun defaults true (preview only). Idempotent skip-by-name. Requires Event Administrator + expenses:write scope.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: { type: "string", description: "Event ID" },
        name: { type: "string", description: "Category name (unique per event)" },
        description: { type: "string", description: "Optional description" },
        displayOrder: { type: "number", description: "Optional sort order (integer)" },
        ...DRY_RUN_PROPS,
      },
      required: ["eventId", "name"],
    },
    behaviorSummary:
      "Creates ExpenseCategory. dryRun default true. Skip if name already exists. Audits MCP_EXPENSE_CATEGORY_CREATE. Requires expenses:write.",
    tier: "event",
    write: true,
    requiredScopes: WRITE_SCOPES,
    handler: createExpenseCategoryTool,
  },
  {
    name: "create_expense_item",
    description:
      "Create a single expense line item under a category. dryRun defaults true. Idempotent skip-by-description. Integer cents only; missing budgetedCents seeds at 0. Requires Event Administrator + expenses:write scope.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: { type: "string", description: "Event ID" },
        categoryId: { type: "string", description: "Parent expense category ID" },
        description: { type: "string", description: "Line item description" },
        budgetedCents: {
          type: "number",
          description: "Budgeted amount in integer cents (default 0). No floats or currency strings.",
        },
        actualCents: {
          type: "number",
          description: "Optional actual amount in integer cents (null = not yet incurred)",
        },
        vendor: { type: "string", description: "Optional free-text vendor name" },
        paid: { type: "boolean", description: "Whether the line is paid (default false)" },
        notes: { type: "string", description: "Optional notes" },
        displayOrder: { type: "number", description: "Optional sort order (integer)" },
        ...DRY_RUN_PROPS,
      },
      required: ["eventId", "categoryId", "description"],
    },
    behaviorSummary:
      "Creates ExpenseItem. dryRun default true. Skip if description exists in category. Cents must be non-negative integers. Requires expenses:write.",
    tier: "event",
    write: true,
    requiredScopes: WRITE_SCOPES,
    handler: createExpenseItemTool,
  },
  {
    name: "update_expense_item",
    description:
      "Amend budgeted/actual/vendor/paid/notes on an existing expense item. dryRun defaults true. Requires Event Administrator + expenses:write scope.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: { type: "string", description: "Event ID (for scope check)" },
        itemId: { type: "string", description: "Expense item ID to update" },
        description: { type: "string" },
        budgetedCents: {
          type: "number",
          description: "Budgeted amount in integer cents (no floats or currency strings)",
        },
        actualCents: {
          type: "number",
          description: "Actual amount in integer cents; pass null to clear",
        },
        vendor: { type: "string", description: "Free-text vendor; null to clear" },
        paid: { type: "boolean" },
        notes: { type: "string" },
        displayOrder: { type: "number" },
        ...DRY_RUN_PROPS,
      },
      required: ["eventId", "itemId"],
    },
    behaviorSummary:
      "Patches ExpenseItem fields with event-scope check. dryRun default true returns before/wouldChange. Requires expenses:write.",
    tier: "event",
    write: true,
    requiredScopes: WRITE_SCOPES,
    handler: updateExpenseItemTool,
  },
  {
    name: "import_expenses",
    description:
      "Bulk import expense categories + line items (spreadsheet path). dryRun defaults true. Idempotent skip-by-name/description — never overwrites. Integer cents only; missing amounts seed at 0. Requires Event Administrator + expenses:write scope.",
    inputSchema: {
      type: "object",
      properties: {
        eventId: { type: "string", description: "Event ID" },
        categories: {
          type: "array",
          description:
            "Array of { name, description?, items?: [{ description, budgetedCents?, actualCents?, vendor?, paid?, notes? }] }",
          items: { type: "object" },
        },
        ...DRY_RUN_PROPS,
      },
      required: ["eventId", "categories"],
    },
    behaviorSummary:
      "Structured bulk import matching seed-expenses semantics. dryRun default true. Skip existing names/descriptions. Audits each create. Requires expenses:write.",
    tier: "event",
    write: true,
    requiredScopes: WRITE_SCOPES,
    handler: importExpensesTool,
  },
];
