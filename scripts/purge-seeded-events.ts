/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * purge-seeded-events — Event-level seed purge with cascade inventory (#1454).
 *
 * PR #1421 stamped `seedBatch` on Event, Session, SessionSpeaker, TicketType,
 * Sponsor, and FaqItem, and shipped a row-level lister. This tool is the
 * Event-level delete: `Event.deleteMany` cascades through Postgres into
 * sessions, registrations, policies, and dozens of other children. A seeded
 * event that later accumulated unmarked descendants would lose that data
 * silently if deleted blind. We inventory the Event-scoped cascade closure
 * first, and refuse any event that is not fully marked.
 *
 * Rules (do not weaken):
 *
 *   1. Non-null `seedBatch` = seeded. Null = unmarked / provenance unknown,
 *      never treated as seeded and never treated as safe-to-delete. Reuses
 *      `SEEDED_BATCH_WHERE` / `isSeededProvenance` from seed-provenance.ts.
 *   2. Descendants on tables WITHOUT `seedBatch` (Track, EventPolicy,
 *      EventSponsor, SponsorTier, Registration, SessionReview, …) are
 *      unmarked by definition; existence of any Event-scoped row blocks.
 *   3. Descendants IN `SEEDED_ROW_MODELS`: any scoped row with null
 *      `seedBatch` blocks. Any non-null `seedBatch` is marked/safe even
 *      when it is a *different* batch than the Event's own — the rule is
 *      "unmarked NULL blocks", not "cross-batch blocks". `--batch` only
 *      filters which *Events* are candidates; it does not change
 *      descendant-inventory scoping.
 *
 * Current seeders will be refused. prisma/seed.ts, seed-demo.ts, and the
 * Space Jam seeders write structural rows (Track, EventPolicy, EventSponsor,
 * SponsorTier, …) that have no `seedBatch` column and therefore always
 * block by rule 2. That is the correct conservative behavior. Broadening
 * purge-ability requires stamping those tables in a future schema change
 * — out of scope here.
 *
 * Per-event independence: each candidate Event is checked and purged or
 * blocked on its own. One dirty Event does not block a different clean
 * Event's purge in the same run (the opposite of "one dirty event blocks
 * the whole run").
 *
 * Sponsor is a shared directory-style model and is NOT cascade-deleted
 * from Event — it is not inventoried. EventSponsor (the per-event join)
 * is the cascade descendant, has no seedBatch, and its existence blocks.
 *
 * Volunteer evidence is outside that closure. VolunteerProgram,
 * VolunteerProfile, VolunteerWaiverVersion, and VolunteerWaiverAcceptance
 * each reference Event with onDelete: Restrict. Inventory counts those four
 * event-scoped rows separately. Any existing row blocks that event, including
 * when every cascade descendant is seeded. Zero rows do not block. The cascade
 * parsers still follow only onDelete: Cascade, so a Restrict row is never a
 * deletable descendant. VolunteerBenefitGrant has no Event foreign key; the
 * profile it requires already blocks, so grants are not queried on their own.
 *
 * A delete that still hits a foreign key (Prisma P2003) aborts the PostgreSQL
 * transaction. That error is classified only after rollback, on the outer
 * client. The event stays, later events in the batch still run, and there is
 * no second delete. The reported reason does not include the driver message,
 * constraint name, or field values. A follow-up count that succeeds keeps its
 * model, count, and diagnostic reason. A follow-up read that fails keeps the
 * model and count and replaces the reason with one stable sentence.
 *
 * Safety posture:
 *
 *   1. DRY RUN BY DEFAULT. Without `--apply` nothing is deleted.
 *   2. Refuses every protected production host unless SEED_FORCE=1,
 *      matching purge-demo-data.ts. Checked on the actual `--apply` CLI
 *      path, not only the bare guard function.
 *   3. `--event <slug>` naming a missing event or an event whose own
 *      `seedBatch` is null exits non-zero — never a silent no-op success.
 *   4. Inventory and delete happen in ONE Prisma `$transaction`: lock the
 *      Event row, re-run the full inventory inside the transaction, then
 *      `deleteMany` only if still clear. An earlier dry-run SELECT is not
 *      a snapshot Postgres CASCADE will honor. `deleteMany` re-asserts
 *      `seedBatch: { not: null }` (not delete-by-id alone).
 *   5. Cascade closure is walked from the schema (Prisma 7's client DMMF
 *      does not populate `relationOnDelete`). Two independent methods
 *      must agree on the model set before any apply.
 *
 * Do not import scripts/purge-demo-data.ts — its `main()` runs on import.
 *
 * Usage:
 *   npm run purge:seeded-events
 *   npm run purge:seeded-events -- --apply
 *   npm run purge:seeded-events -- --event some-slug
 *   npm run purge:seeded-events -- --batch <id>
 *   npm run purge:seeded-events -- --event some-slug --apply
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { createPrismaClient } from "@/lib/prisma-factory";
import {
  DISPOSABLE_STAMP_HINT,
  overriddenByDisposableStamp,
  type DisposableStampClient,
} from "@/lib/disposable-database-stamp";
import {
  isSeededProvenance,
  SEEDED_BATCH_WHERE,
  SEEDED_ROW_MODELS,
} from "@/lib/seed-provenance";
import { argvFlagValue } from "./seed-batch";
import { isProductionDatabaseHost } from "./database-env-guard.mjs";

const SEEDED_ROW_MODEL_SET: ReadonlySet<string> = new Set(SEEDED_ROW_MODELS);

let _prisma: ReturnType<typeof createPrismaClient> | undefined;
const db = () => (_prisma ??= createPrismaClient());

/**
 * True when DATABASE_URL points at a production host (canonical protected
 * list via isProductionDatabaseHost) and SEED_FORCE is not exactly "1".
 * Pure — no side effects, so it is unit-testable.
 */
export function isForbiddenProductionHost(
  databaseUrl: string | undefined,
  seedForce: string | undefined
): boolean {
  return isProductionDatabaseHost(databaseUrl) && seedForce !== "1";
}

/** Hostname only — never the credentials — so this is safe to print and log. */
export function describeTarget(databaseUrl: string | undefined): string {
  if (!databaseUrl) return "(DATABASE_URL not set)";
  try {
    return new URL(databaseUrl).hostname;
  } catch {
    return "(unparseable DATABASE_URL)";
  }
}

export function defaultSchemaPath(): string {
  return path.join(process.cwd(), "prisma", "schema.prisma");
}

export function loadPrismaSchemaText(schemaPath = defaultSchemaPath()): string {
  return readFileSync(schemaPath, "utf8");
}

export type CascadeEdge = {
  childModel: string;
  parentModel: string;
  relationField: string;
  fromFields: string[];
};

/** Path from a descendant toward Event: the descendant's own FK first. */
export type CascadePath = CascadeEdge[];

export type CascadeClosure = {
  /** Sorted model names in the Event cascade closure, excluding Event. */
  models: string[];
  paths: Record<string, CascadePath>;
  edges: CascadeEdge[];
};

export type InventoryBlock = {
  model: string;
  reason: string;
  count: number;
};

export type SeededEventCandidate = {
  id: string;
  slug: string;
  name: string;
  seedBatch: string;
};

export type EventInventory = {
  event: SeededEventCandidate;
  blocks: InventoryBlock[];
};

export type ApplyEventResult = {
  event: SeededEventCandidate;
  deleted: boolean;
  count: number;
  blocks: InventoryBlock[];
};

type DelegateOps = {
  findMany: (args: unknown) => Promise<Array<{ id?: string; seedBatch?: string | null }>>;
  count: (args: unknown) => Promise<number>;
};

export type EventDelegate = {
  findUnique: (args: unknown) => Promise<{
    id: string;
    slug: string;
    name: string;
    seedBatch: string | null;
  } | null>;
  findMany: (args: unknown) => Promise<
    Array<{
      id: string;
      slug: string;
      name: string;
      seedBatch: string | null;
    }>
  >;
  deleteMany: (args: unknown) => Promise<{ count: number }>;
};

export type PurgeClient = {
  event: EventDelegate;
  $transaction: <T>(
    fn: (tx: PurgeClient) => Promise<T>,
    options?: { timeout?: number; maxWait?: number }
  ) => Promise<T>;
  $queryRaw: (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ) => Promise<unknown>;
} & Record<string, unknown>;

export type PurgeArgs = {
  apply: boolean;
  eventSlug?: string;
  batchId?: string;
};

export type PurgeEnv = {
  DATABASE_URL?: string;
  SEED_FORCE?: string;
};

export type MainDeps = {
  db?: PurgeClient;
  argv?: readonly string[];
  env?: PurgeEnv;
  schemaText?: string;
  log?: (line: string) => void;
  error?: (line: string) => void;
};

export function parsePurgeArgs(argv: readonly string[]): PurgeArgs {
  return {
    apply: argv.includes("--apply"),
    eventSlug: argvFlagValue(argv, "--event"),
    batchId: argvFlagValue(argv, "--batch"),
  };
}

export function prismaDelegateName(model: string): string {
  return model.slice(0, 1).toLowerCase() + model.slice(1);
}

/** Strip // and /* comments without dropping quoted strings. */
export function stripPrismaComments(src: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    if (src[i] === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (src[i] === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
      i = Math.min(i + 2, src.length);
      continue;
    }
    if (src[i] === '"') {
      out += src[i];
      i += 1;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\") {
          out += src[i];
          i += 1;
          if (i < src.length) {
            out += src[i];
            i += 1;
          }
        } else {
          out += src[i];
          i += 1;
        }
      }
      if (i < src.length) {
        out += src[i];
        i += 1;
      }
      continue;
    }
    out += src[i];
    i += 1;
  }
  return out;
}

function extractModelBlocks(
  src: string
): Array<{ name: string; body: string }> {
  const models: Array<{ name: string; body: string }> = [];
  const re = /\bmodel\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(src))) {
    const name = match[1];
    let i = match.index + match[0].length;
    let depth = 1;
    while (i < src.length && depth > 0) {
      const ch = src[i];
      i += 1;
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
    }
    models.push({ name, body: src.slice(match.index + match[0].length, i - 1) });
  }
  return models;
}

function parseRelationArgs(args: string): {
  fromFields: string[];
  onDelete?: string;
} {
  const fieldsMatch = args.match(/fields:\s*\[([^\]]*)\]/);
  const onDeleteMatch = args.match(
    /onDelete:\s*(Cascade|SetNull|Restrict|NoAction|SetDefault)/
  );
  const fromFields = fieldsMatch
    ? fieldsMatch[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  return { fromFields, onDelete: onDeleteMatch?.[1] };
}

/**
 * Method 1 — structured field parser. Walks model bodies line-by-line and
 * builds child-side cascade edges from `@relation(fields: …, onDelete: Cascade)`.
 */
export function parseCascadeEdgesStructured(schemaText: string): CascadeEdge[] {
  const src = stripPrismaComments(schemaText);
  const edges: CascadeEdge[] = [];
  const fieldRe =
    /^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)(\[\])?(\?)?(?:\s+(.*))?$/;
  for (const { name: childModel, body } of extractModelBlocks(src)) {
    for (const rawLine of body.split("\n")) {
      const line = rawLine.trim();
      if (!line || line.startsWith("@@")) continue;
      const fieldMatch = fieldRe.exec(line);
      if (!fieldMatch) continue;
      const relationField = fieldMatch[1];
      const parentModel = fieldMatch[2];
      const attrs = fieldMatch[5] ?? "";
      const relMatch = attrs.match(/@relation\((.*)\)\s*$/);
      if (!relMatch) continue;
      const { fromFields, onDelete } = parseRelationArgs(relMatch[1]);
      if (onDelete !== "Cascade") continue;
      if (fromFields.length === 0) continue;
      edges.push({ childModel, parentModel, relationField, fromFields });
    }
  }
  return edges;
}

/**
 * Method 2 — independent regex scan of `onDelete: Cascade` occurrences.
 * Discovers the same child→parent edges without the line-oriented field
 * parser used by method 1. A same-function self-check is not independent.
 */
export function parseCascadeEdgesRegexScan(schemaText: string): CascadeEdge[] {
  const src = stripPrismaComments(schemaText);
  const edges: CascadeEdge[] = [];
  const fieldRe =
    /(?:^|\n)\s*([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)(?:\[\])?\??[^\n]*@relation\(([^)]*)\)/g;
  for (const { name: childModel, body } of extractModelBlocks(src)) {
    fieldRe.lastIndex = 0;
    let fieldMatch: RegExpExecArray | null;
    while ((fieldMatch = fieldRe.exec(body))) {
      const relationField = fieldMatch[1];
      const parentModel = fieldMatch[2];
      const args = fieldMatch[3];
      if (!/onDelete:\s*Cascade/.test(args)) continue;
      if (!/fields:\s*\[/.test(args)) continue;
      const { fromFields } = parseRelationArgs(args);
      if (fromFields.length === 0) continue;
      edges.push({ childModel, parentModel, relationField, fromFields });
    }
  }
  return edges;
}

export function buildClosureFromEdges(edges: CascadeEdge[]): CascadeClosure {
  const byParent = new Map<string, CascadeEdge[]>();
  for (const edge of edges) {
    const list = byParent.get(edge.parentModel) ?? [];
    list.push(edge);
    byParent.set(edge.parentModel, list);
  }
  const paths: Record<string, CascadePath> = {};
  const visited = new Set<string>(["Event"]);
  const queue: string[] = ["Event"];
  while (queue.length > 0) {
    const parent = queue.shift();
    if (!parent) break;
    for (const edge of byParent.get(parent) ?? []) {
      if (visited.has(edge.childModel)) continue;
      visited.add(edge.childModel);
      const parentPath = parent === "Event" ? [] : paths[parent];
      paths[edge.childModel] = [edge, ...(parentPath ?? [])];
      queue.push(edge.childModel);
    }
  }
  visited.delete("Event");
  return {
    models: [...visited].sort(),
    paths,
    edges,
  };
}

/** Method 1 walker: structured parse → Event-rooted cascade closure. */
export function walkEventCascadeClosure(schemaText: string): CascadeClosure {
  return buildClosureFromEdges(parseCascadeEdgesStructured(schemaText));
}

/** Method 2 walker: regex scan → Event-rooted cascade closure. */
export function scanEventCascadeClosure(schemaText: string): CascadeClosure {
  return buildClosureFromEdges(parseCascadeEdgesRegexScan(schemaText));
}

export function cascadeMethodDisagreement(
  walkerModels: ReadonlySet<string>,
  scanModels: ReadonlySet<string>
): { onlyWalker: string[]; onlyScan: string[] } {
  const onlyWalker = [...walkerModels]
    .filter((m) => !scanModels.has(m))
    .sort();
  const onlyScan = [...scanModels].filter((m) => !walkerModels.has(m)).sort();
  return { onlyWalker, onlyScan };
}

/**
 * Completeness cross-check: two independent edge-discovery methods must
 * agree on model-set membership (not a magic count). Throws on disagreement.
 */
export function assertCascadeMethodsAgree(
  walkerModels: ReadonlySet<string>,
  scanModels: ReadonlySet<string>
): Set<string> {
  const { onlyWalker, onlyScan } = cascadeMethodDisagreement(
    walkerModels,
    scanModels
  );
  if (onlyWalker.length > 0 || onlyScan.length > 0) {
    throw new Error(
      "Cascade completeness cross-check failed.\n" +
        `  only in walker: ${onlyWalker.join(", ") || "(none)"}\n` +
        `  only in scan: ${onlyScan.join(", ") || "(none)"}`
    );
  }
  return new Set(walkerModels);
}

export function assertClosureModelsExistInDmmf(models: readonly string[]): void {
  const names = new Set<string>(Object.values(Prisma.ModelName));
  const missing = models.filter((m) => !names.has(m));
  if (missing.length > 0) {
    throw new Error(
      `Cascade walker produced models absent from Prisma DMMF: ${missing.join(", ")}`
    );
  }
}

export function liveEventCascadeClosure(
  schemaText: string = loadPrismaSchemaText()
): CascadeClosure {
  const walker = walkEventCascadeClosure(schemaText);
  const scan = scanEventCascadeClosure(schemaText);
  assertCascadeMethodsAgree(new Set(walker.models), new Set(scan.models));
  assertClosureModelsExistInDmmf(walker.models);
  return walker;
}

/**
 * Event-scoped Prisma `where` for one descendant, via the cascade path.
 * Direct children use `{ eventId }`. Transitive models nest through the
 * chain (e.g. SessionReview → `{ session: { eventId } }`) so Event B's
 * rows cannot block a purge of Event A.
 */
export function buildEventScopedWhere(
  path: CascadePath | undefined,
  eventId: string
): Record<string, unknown> {
  if (!path || path.length === 0) {
    throw new Error("Cannot build an Event-scoped where without a cascade path");
  }
  const last = path[path.length - 1];
  if (last.parentModel !== "Event") {
    throw new Error(
      `Cascade path does not end at Event (ends at ${last.parentModel})`
    );
  }
  const innermost = last.fromFields.includes("eventId")
    ? { eventId }
    : last.fromFields.length === 1
      ? { [last.fromFields[0]]: eventId }
      : { [last.relationField]: { id: eventId } };
  let where: Record<string, unknown> = innermost;
  for (let i = path.length - 2; i >= 0; i -= 1) {
    where = { [path[i].relationField]: where };
  }
  return where;
}

function getDelegate(client: PurgeClient, model: string): DelegateOps | null {
  const name = prismaDelegateName(model);
  const raw = client[name];
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Partial<DelegateOps>;
  if (typeof rec.findMany !== "function" || typeof rec.count !== "function") {
    return null;
  }
  return rec as DelegateOps;
}

function failClosedBlock(model: string, detail: string): InventoryBlock {
  return {
    model,
    reason: `query failed (fail closed): ${detail}`,
    count: 1,
  };
}

/**
 * Direct Event Restrict delegates. Not derived from the cascade walker:
 * that walker must keep ignoring Restrict.
 */
const VOLUNTEER_EVENT_RESTRICT_MODELS = [
  "VolunteerProgram",
  "VolunteerProfile",
  "VolunteerWaiverVersion",
  "VolunteerWaiverAcceptance",
] as const;

function isPrismaForeignKeyViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  return (err as { code?: unknown }).code === "P2003";
}

/**
 * Event-scoped existence check for volunteer evidence. A non-zero count
 * blocks even when the row carries some other seed stamp. A missing
 * delegate or a failed count fails closed. Grants are omitted: every grant
 * requires a VolunteerProfile, and that profile is one of the four.
 */
async function inventoryVolunteerRestrictRows(
  client: PurgeClient,
  eventId: string
): Promise<InventoryBlock[]> {
  const checks = VOLUNTEER_EVENT_RESTRICT_MODELS.map(async (model) => {
    const delegate = getDelegate(client, model);
    if (!delegate) {
      return failClosedBlock(
        model,
        `Prisma delegate missing for ${prismaDelegateName(model)}`
      );
    }
    try {
      const count = await delegate.count({ where: { eventId } });
      if (count === 0) return null;
      return {
        model,
        reason: `${count} restricted volunteer row(s) block purge (onDelete: Restrict on Event)`,
        count,
      } satisfies InventoryBlock;
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      return failClosedBlock(model, detail);
    }
  });
  const blocks: InventoryBlock[] = [];
  for (const result of await Promise.all(checks)) {
    if (result) blocks.push(result);
  }
  return blocks;
}

/**
 * Inventory every Event-scoped cascade descendant, then count the four
 * direct volunteer Restrict models. Does not delete. Caller supplies a
 * client that may be a transaction client. Restrict stays out of `closure`.
 */
export async function inventoryEventDescendants(
  client: PurgeClient,
  eventId: string,
  closure: CascadeClosure
): Promise<InventoryBlock[]> {
  const blocks: InventoryBlock[] = [];
  const checks = closure.models.map(async (model) => {
    const path = closure.paths[model];
    const where = buildEventScopedWhere(path, eventId);
    const delegate = getDelegate(client, model);
    if (!delegate) {
      return failClosedBlock(
        model,
        `Prisma delegate missing for ${prismaDelegateName(model)}`
      );
    }
    if (SEEDED_ROW_MODEL_SET.has(model)) {
      try {
        const rows = await delegate.findMany({
          where,
          select: { id: true, seedBatch: true },
        });
        const unmarked = rows.filter((row) => !isSeededProvenance(row.seedBatch));
        if (unmarked.length === 0) return null;
        return {
          model,
          reason: `${unmarked.length} unmarked row(s) (null seedBatch — provenance unknown)`,
          count: unmarked.length,
        } satisfies InventoryBlock;
      } catch (err) {
        const detail = err instanceof Error ? err.message : "unknown error";
        return failClosedBlock(model, detail);
      }
    }
    try {
      const count = await delegate.count({ where });
      if (count === 0) return null;
      return {
        model,
        reason: `${count} row(s) exist (no seedBatch column; existence blocks)`,
        count,
      } satisfies InventoryBlock;
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      return failClosedBlock(model, detail);
    }
  });
  for (const result of await Promise.all(checks)) {
    if (result) blocks.push(result);
  }
  blocks.push(...(await inventoryVolunteerRestrictRows(client, eventId)));
  blocks.sort((a, b) => a.model.localeCompare(b.model));
  return blocks;
}

const POST_ROLLBACK_READ_FAILURE =
  "foreign-key restriction blocked delete (Prisma P2003); follow-up read failed and the event was left intact";

function isFailedReadBlock(block: InventoryBlock): boolean {
  return block.reason.startsWith("query failed (fail closed):");
}

/**
 * After a P2003 rollback, re-read on the outer client. This must not run on
 * the aborted transaction and must not delete. An empty re-read, or a re-read
 * that throws, still blocks with the fixed fallback. A read that fails inside
 * the inventory keeps its model and count, but the driver text is replaced.
 * A count that succeeds keeps its model, count, and diagnostic reason.
 */
async function blocksAfterForeignKeyRollback(
  client: PurgeClient,
  eventId: string,
  closure: CascadeClosure
): Promise<InventoryBlock[]> {
  try {
    const blocks = await inventoryEventDescendants(client, eventId, closure);
    const sanitized = blocks.map((block) =>
      isFailedReadBlock(block)
        ? { model: block.model, count: block.count, reason: POST_ROLLBACK_READ_FAILURE }
        : block
    );
    if (sanitized.length > 0) return sanitized;
  } catch {
    // The delete already rolled back. A failed follow-up read stays fail closed.
  }
  return [
    {
      model: "Event",
      reason:
        "foreign-key restriction blocked delete (Prisma P2003); event left intact",
      count: 1,
    },
  ];
}

export async function findCandidateEvents(
  client: PurgeClient,
  args: Pick<PurgeArgs, "eventSlug" | "batchId">
): Promise<
  | { ok: true; events: SeededEventCandidate[] }
  | { ok: false; message: string }
> {
  if (args.eventSlug) {
    const event = await client.event.findUnique({
      where: { slug: args.eventSlug },
      select: { id: true, slug: true, name: true, seedBatch: true },
    });
    if (!event) {
      return { ok: false, message: `Event not found: ${args.eventSlug}` };
    }
    if (!isSeededProvenance(event.seedBatch)) {
      return {
        ok: false,
        message:
          `Event "${event.slug}" has null seedBatch (unmarked — provenance unknown) and cannot be purged`,
      };
    }
    if (args.batchId && event.seedBatch !== args.batchId) {
      return {
        ok: false,
        message:
          `Event "${event.slug}" seedBatch ${JSON.stringify(event.seedBatch)} does not match --batch ${JSON.stringify(args.batchId)}`,
      };
    }
    return {
      ok: true,
      events: [
        {
          id: event.id,
          slug: event.slug,
          name: event.name,
          seedBatch: event.seedBatch,
        },
      ],
    };
  }
  const where = args.batchId
    ? { seedBatch: args.batchId }
    : { ...SEEDED_BATCH_WHERE };
  const rows = await client.event.findMany({
    where,
    select: { id: true, slug: true, name: true, seedBatch: true },
    orderBy: { slug: "asc" },
  });
  const events: SeededEventCandidate[] = [];
  for (const row of rows) {
    if (!isSeededProvenance(row.seedBatch)) continue;
    if (args.batchId && row.seedBatch !== args.batchId) continue;
    events.push({
      id: row.id,
      slug: row.slug,
      name: row.name,
      seedBatch: row.seedBatch,
    });
  }
  return { ok: true, events };
}

async function lockEventRow(tx: PurgeClient, eventId: string): Promise<boolean> {
  const locked = (await tx.$queryRaw`
    SELECT "id" FROM "Event" WHERE "id" = ${eventId} FOR UPDATE
  `) as Array<{ id: string }> | unknown;
  if (Array.isArray(locked)) return locked.length > 0;
  return true;
}

/**
 * Apply one Event purge: lock, re-inventory inside the same transaction,
 * deleteMany only if still clear. Re-asserts `seedBatch: { not: null }`.
 * P2003 is handled after the transaction rolls back, not inside it.
 */
export async function applySeededEventPurge(
  client: PurgeClient,
  event: SeededEventCandidate,
  closure: CascadeClosure
): Promise<ApplyEventResult> {
  try {
    return await client.$transaction(
      async (tx) => {
        const locked = await lockEventRow(tx, event.id);
        if (!locked) {
          return {
            event,
            deleted: false,
            count: 0,
            blocks: [
              {
                model: "Event",
                reason: "row vanished under lock",
                count: 0,
              },
            ],
          };
        }
        const current = await tx.event.findUnique({
          where: { id: event.id },
          select: { id: true, slug: true, name: true, seedBatch: true },
        });
        if (!current || !isSeededProvenance(current.seedBatch)) {
          return {
            event,
            deleted: false,
            count: 0,
            blocks: [
              {
                model: "Event",
                reason: "seedBatch is null (unmarked — provenance unknown)",
                count: 1,
              },
            ],
          };
        }
        const blocks = await inventoryEventDescendants(tx, event.id, closure);
        if (blocks.length > 0) {
          return { event, deleted: false, count: 0, blocks };
        }
        const result = await tx.event.deleteMany({
          where: { id: event.id, seedBatch: { not: null } },
        });
        return {
          event,
          deleted: result.count > 0,
          count: result.count,
          blocks: [],
        };
      },
      { timeout: 30_000, maxWait: 10_000 }
    );
  } catch (err) {
    // PostgreSQL has aborted the transaction. Do not query on `tx`.
    if (!isPrismaForeignKeyViolation(err)) throw err;
    return {
      event,
      deleted: false,
      count: 0,
      blocks: await blocksAfterForeignKeyRollback(client, event.id, closure),
    };
  }
}

export function formatPartitionedReport(
  inventories: EventInventory[],
  applyResults?: ApplyEventResult[]
): string[] {
  const lines: string[] = [];
  const purgedSlugs = new Set(
    (applyResults ?? []).filter((r) => r.deleted).map((r) => r.event.slug)
  );
  const wouldPurge = inventories.filter((inv) => inv.blocks.length === 0);
  const blocked = inventories.filter((inv) => inv.blocks.length > 0);
  const verb = applyResults ? "Purged" : "Would purge";
  lines.push(`  ${verb} (${wouldPurge.length}):`);
  if (wouldPurge.length === 0) {
    lines.push("    (none)");
  } else {
    for (const inv of wouldPurge) {
      const applied =
        applyResults && purgedSlugs.has(inv.event.slug) ? "  [deleted]" : "";
      lines.push(
        `    - ${inv.event.slug}  (${inv.event.name})  batch=${inv.event.seedBatch}${applied}`
      );
    }
  }
  lines.push("");
  lines.push(`  Blocked (${blocked.length}):`);
  if (blocked.length === 0) {
    lines.push("    (none)");
  } else {
    for (const inv of blocked) {
      lines.push(`    - ${inv.event.slug}  (${inv.event.name})`);
      for (const block of inv.blocks) {
        lines.push(`        ${block.model}: ${block.reason}`);
      }
    }
  }
  return lines;
}

/**
 * Inventory every candidate Event (no deletes). Each event is independent.
 */
export async function inventorySeededEvents(
  client: PurgeClient,
  events: SeededEventCandidate[],
  closure: CascadeClosure
): Promise<EventInventory[]> {
  const out: EventInventory[] = [];
  for (const event of events) {
    const blocks = await inventoryEventDescendants(client, event.id, closure);
    out.push({ event, blocks });
  }
  return out;
}

export async function main(deps: MainDeps = {}): Promise<number> {
  const argv = deps.argv ?? process.argv.slice(2);
  const env = deps.env ?? process.env;
  const log = deps.log ?? ((line: string) => console.log(line));
  const error = deps.error ?? ((line: string) => console.error(line));
  const args = parsePurgeArgs(argv);
  const databaseUrl = env.DATABASE_URL;
  const schemaText = deps.schemaText ?? loadPrismaSchemaText();

  log("");
  log("  ConferenceOS — purge seeded events");
  log("  ──────────────────────────────────");
  log(`  target database : ${describeTarget(databaseUrl)}`);
  log(`  mode            : ${args.apply ? "APPLY (will delete)" : "dry run (no changes)"}`);
  log(`  event           : ${args.eventSlug ?? "(all seeded)"}`);
  log(`  batch           : ${args.batchId ?? "(all non-null seedBatch Events)"}`);
  log("");
  log("  --batch filters which Events are candidates; descendant inventory");
  log("  is always Event-scoped. Any non-null descendant seedBatch is safe");
  log("  (cross-batch does not block). Each Event is independent.");
  log("");

  // #45: a database stamped disposable through this same connection target
  // may be purged; a stamp never unlocks a known production host.
  if (
    args.apply &&
    isForbiddenProductionHost(databaseUrl, env.SEED_FORCE) &&
    !(await overriddenByDisposableStamp(
      databaseUrl,
      () => (deps.db ?? db()) as unknown as DisposableStampClient,
      log
    ))
  ) {
    error(
      "  REFUSED: --apply against a production host.\n" +
        "  Re-run without --apply to inspect it safely, point DATABASE_URL at a\n" +
        "  dev/staging branch, or set SEED_FORCE=1 to override (only when you\n" +
        "  genuinely intend to purge seeded events from production).\n" +
        `  ${DISPOSABLE_STAMP_HINT}\n`
    );
    return 1;
  }

  let closure: CascadeClosure;
  try {
    closure = liveEventCascadeClosure(schemaText);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    error(`  REFUSED: cascade completeness cross-check failed.\n  ${detail}\n`);
    return 1;
  }

  const client = deps.db ?? (db() as unknown as PurgeClient);
  const candidates = await findCandidateEvents(client, args);
  if (!candidates.ok) {
    error(`  ${candidates.message}\n`);
    return 1;
  }

  if (candidates.events.length === 0) {
    log("  No seeded events found. Nothing to purge.");
    log("");
    return 0;
  }

  const inventories = await inventorySeededEvents(
    client,
    candidates.events,
    closure
  );

  if (!args.apply) {
    for (const line of formatPartitionedReport(inventories)) log(line);
    log("");
    log("  Dry run — nothing was deleted.");
    log("  Re-run with --apply to delete events whose inventory is clear.");
    log("");
    return 0;
  }

  const applyResults: ApplyEventResult[] = [];
  for (const inv of inventories) {
    const result = await applySeededEventPurge(client, inv.event, closure);
    applyResults.push(result);
  }

  const after: EventInventory[] = applyResults.map((r) => ({
    event: r.event,
    blocks: r.blocks,
  }));
  for (const line of formatPartitionedReport(after, applyResults)) log(line);
  log("");

  const deleted = applyResults.filter((r) => r.deleted).length;
  const blocked = applyResults.filter((r) => r.blocks.length > 0).length;
  log(`  Deleted ${deleted} event(s). Blocked ${blocked} event(s).`);
  log("");
  if (blocked > 0) return 1;
  return 0;
}

const invoked = process.argv[1] ?? "";
if (/purge-seeded-events\.(ts|js|mjs|cjs)$/.test(invoked)) {
  main()
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await _prisma?.$disconnect();
    });
}
