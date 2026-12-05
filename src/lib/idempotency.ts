/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * F-4 §3 — shared idempotency-key primitive.
 *
 * Extracts the proven SlackDelivery / DiscordDelivery claim shape
 * (`@@unique` insert as the atomic lock; FAILED reclaimable; success
 * terminal) into a domain-agnostic helper any mutation path can call:
 *
 *   await withIdempotency({ scope, key, payload }, async () => { ... });
 *
 * Contract (design doc §3 — all seven are implemented, not just @@unique):
 * 1. Operation scope — uniqueness is (scope, key), never the key alone.
 * 2. Canonical request-payload binding — requestHash; mismatch → 409.
 * 3. Atomic claim — unique-constraint insert is the lock (P2002 = taken).
 * 4. Replay response — COMPLETED returns stored result, no re-execution.
 * 5. Retryable vs terminal — FAILED reclaims; COMPLETED never re-runs.
 * 6. Stored result — JSON column generic enough for any consumer.
 * 7. Retention — IDEMPOTENCY_RETENTION_DAYS + pruneIdempotencyClaims().
 *
 * Do NOT migrate Slack/Discord onto this yet. Per-domain adoption is
 * separate, later work per the design doc estimate / §5 sequencing.
 *
 * `payload` and the wrapped fn()'s result (`T`) must be plain
 * JSON-compatible values: objects, arrays, strings, numbers, booleans,
 * null/undefined, Date, and bigint are all canonicalized. Map, Set, class
 * instances, and other non-plain-object/array container types are NOT
 * supported and their canonicalization behavior is undefined — this
 * primitive's callers are expected to be parsed HTTP request bodies and
 * plain application data (which JSON.parse never produces as Map/Set/
 * sparse arrays), not arbitrary JS values. If a future call site needs to
 * pass one of these, canonicalize it to a plain object/array yourself
 * before calling withIdempotency, rather than relying on this primitive
 * to reject or correctly handle it.
 */

import { createHash } from "node:crypto";
import { Prisma, type IdempotencyClaimStatus } from "@prisma/client";
import { prisma } from "@/lib/db";

// ─── Public constants (retention policy) ─────────────────────────────

/**
 * Claim rows older than this may be pruned. Default 30 days matches a
 * generous client-retry window for money/consent mutations without
 * unbounded table growth. Age is measured from `createdAt`.
 *
 * The prune helper is available now; wiring it into a scheduled job
 * (Inngest) is a follow-up — policy is defined even if the job is not.
 */
export const IDEMPOTENCY_RETENTION_DAYS = 30;

/**
 * A CLAIMED row older than this is treated as abandoned (process crash
 * mid-flight) and may be reclaimed by a same-payload retry. Prevents a
 * stuck claim from permanently blocking a legitimate retry.
 */
const IDEMPOTENCY_STALE_CLAIM_MS = 15 * 60 * 1000;

const DEFAULT_POLL_INTERVAL_MS = 50;
const DEFAULT_WAIT_TIMEOUT_MS = 30_000;
const MAX_ERROR_LEN = 500;

// ─── Errors ──────────────────────────────────────────────────────────

/**
 * Same (scope, key) was already claimed with a *different* request
 * payload. Callers should surface this as HTTP 409 — never silently
 * return the first mutation's result for a different request.
 */
export class IdempotencyKeyConflictError extends Error {
  readonly name = "IdempotencyKeyConflictError";
  readonly httpStatus = 409;
  readonly scope: string;
  readonly key: string;

  constructor(scope: string, key: string) {
    super(
      `Idempotency key reused with a different request payload (scope="${scope}", key="${key}")`
    );
    this.scope = scope;
    this.key = key;
  }
}

/**
 * Waited for an in-flight claim to complete but it did not reach a
 * terminal state within the timeout. Safe to retry later (the original
 * holder may still finish, or a stale reclaim may open).
 */
export class IdempotencyInProgressError extends Error {
  readonly name = "IdempotencyInProgressError";
  readonly httpStatus = 409;
  readonly scope: string;
  readonly key: string;

  constructor(scope: string, key: string) {
    super(
      `Idempotency claim still in progress (scope="${scope}", key="${key}")`
    );
    this.scope = scope;
    this.key = key;
  }
}

// ─── Canonical payload binding ───────────────────────────────────────

/**
 * Use a sentinel prefix to distinguish canonicalized non-string values from ordinary strings,
 * including bigint versus numeric text and NaN versus its spelling; this handles legitimate payload
 * differences, not adversarially crafted sentinel collisions. Keep the NUL-containing tag
 * exclusively in stableStringify hashing input and never in stored or replayed results, which use
 * toStorableJson/toJsonValue because PostgreSQL jsonb rejects NUL bytes.
 */
const IDEMPOTENCY_TAG_PREFIX = "\u0000idempotency:";

/**
 * Tag every scalar leaf, including ordinary strings, before hashing. Wrapping strings in their own
 * type tag prevents crafted sentinel text from colliding with another type's canonical form.
 */
function taggedLeaf(type: string, content: string): string {
  return JSON.stringify(`${IDEMPOTENCY_TAG_PREFIX}${type}:${content}`);
}

/**
 * Deterministic string for HASHING ONLY (see hashIdempotencyPayload) --
 * object keys sorted recursively so `{a:1,b:2}` and `{b:2,a:1}` bind to
 * the same claim, arrays keep order. Every scalar leaf (string, number,
 * boolean, bigint, Date, undefined) is wrapped via taggedLeaf so no two
 * distinct (type, content) pairs can ever produce the same canonical
 * text. Deliberately NOT used for storing results (see toStorableJson
 * below) -- its output is fed straight into SHA-256, never JSON.parse'd
 * or persisted, so it does not need to stay valid/storable JSON.
 */
export function stableStringify(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return taggedLeaf("undefined", "");
  const t = typeof value;
  if (t === "string") return taggedLeaf("s", value as string);
  if (t === "boolean") return taggedLeaf("b", String(value));
  if (t === "number") return taggedLeaf("n", String(value));
  if (t === "bigint") return taggedLeaf("big", (value as bigint).toString());
  if (value instanceof Date) return taggedLeaf("date", value.toISOString());
  if (Array.isArray(value)) {
    // Use Array.from so sparse holes hash as undefined rather than disappearing and colliding with an
    // empty array. Callers are expected to supply parsed JSON or plain application data; other
    // container types remain unsupported.
    return `[${Array.from(value, (item) => stableStringify(item)).join(",")}]`;
  }
  if (t === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
      .join(",")}}`;
  }
  return taggedLeaf("other", String(value));
}

/** SHA-256 hex of the canonical request payload. */
export function hashIdempotencyPayload(payload: unknown): string {
  return createHash("sha256")
    .update(stableStringify(payload), "utf8")
    .digest("hex");
}

// ─── Store interface (injectable for unit tests) ─────────────────────

export type IdempotencyClaimRecord = {
  id: string;
  scope: string;
  idempotencyKey: string;
  requestHash: string;
  status: IdempotencyClaimStatus;
  result: unknown;
  lastError: string | null;
  attempts: number;
  claimedAt: Date;
  completedAt: Date | null;
  createdAt: Date;
};

/**
 * Persistence boundary for the claim ledger. Production uses Prisma;
 * unit tests inject an in-memory store so the seven contract properties
 * are proven without a live database.
 */
export interface IdempotencyStore {
  createClaim(input: {
    scope: string;
    idempotencyKey: string;
    requestHash: string;
    claimedAt: Date;
  }): Promise<{ id: string; claimedAt: Date }>;

  findByScopeKey(
    scope: string,
    idempotencyKey: string
  ): Promise<IdempotencyClaimRecord | null>;

  /**
   * Atomically reclaim a FAILED (or stale CLAIMED) row with the same
   * requestHash. Returns the row id and fencing token (`claimedAt`) when
   * this caller won the reclaim (count === 1); null if another
   * status/holder won the race.
   */
  reclaim(input: {
    scope: string;
    idempotencyKey: string;
    requestHash: string;
    claimedAt: Date;
    staleBefore: Date;
  }): Promise<{ id: string; claimedAt: Date } | null>;

  /**
   * Mark COMPLETED only when this caller still owns the claim. `claimedAt`
   * is the fencing token returned from createClaim/reclaim — a stale
   * holder whose claim was reclaimed will match zero rows and no-op.
   */
  complete(input: {
    id: string;
    claimedAt: Date;
    result: unknown;
    completedAt: Date;
  }): Promise<void>;

  /**
   * Mark FAILED only when this caller still owns the claim (same fencing
   * token as {@link complete}).
   */
  fail(input: {
    id: string;
    claimedAt: Date;
    lastError: string;
  }): Promise<void>;

  /**
   * Delete claim rows with createdAt strictly before `olderThan`.
   * Returns the number of rows removed.
   */
  deleteOlderThan(olderThan: Date): Promise<number>;
}

function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: unknown }).code === "P2002"
  );
}

/**
 * Recursively canonicalizes a wrapped fn() result for storage — separate
 * from stableStringify (correctness lens, re-review: reusing
 * stableStringify's NUL-prefixed hash-collision sentinel for stored
 * *results* only special-cased the top-level value, so a NESTED
 * `undefined` — e.g. `{ chargeId: "ch_1", receiptUrl: undefined }` —
 * fell through to the tagged-string branch and leaked the internal
 * sentinel, including a raw NUL byte, into the stored/replayed value;
 * Postgres jsonb rejects an embedded NUL outright, so this could even
 * throw on writes). Results don't need collision protection against a
 * caller-supplied payload the way hashed request inputs do — they just
 * need a sane, recursive, always-JSON-safe coercion. `undefined`
 * (anywhere in the structure) canonicalizes to `null`, matching the
 * documented "T must be JSON-serializable" contract's closest JSON
 * equivalent.
 */
function toStorableJson(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  const t = typeof value;
  if (t === "string" || t === "boolean") return value;
  if (t === "number") {
    return Number.isFinite(value as number) ? value : String(value);
  }
  if (t === "bigint") return (value as bigint).toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    // Use Array.from so sparse result holes become null instead of surviving into the value passed to
    // Prisma.
    return Array.from(value, (item) => toStorableJson(item));
  }
  if (t === "object") {
    const obj = value as Record<string, unknown>;
    // Use Object.fromEntries so a parsed __proto__ key becomes an ordinary own property. Bracket
    // assignment on a fresh object would invoke the inherited setter and alter its prototype.
    return Object.fromEntries(
      Object.keys(obj).map((k) => [k, toStorableJson(obj[k])])
    );
  }
  return String(value);
}

function toJsonValue(value: unknown): Prisma.InputJsonValue {
  return toStorableJson(value) as Prisma.InputJsonValue;
}

function fromJsonValue(value: unknown): unknown {
  return value ?? null;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    // Fall back when JSON.stringify returns undefined for thrown undefined, symbols, or functions.
    // Otherwise store.fail would throw while slicing the result and leave the claim stuck instead of
    // recording FAILED.
    return JSON.stringify(error) ?? String(error);
  } catch {
    return "unknown error";
  }
}

export const prismaIdempotencyStore: IdempotencyStore = {
  async createClaim(input) {
    // skipDuplicates → ON CONFLICT DO NOTHING, so a duplicate
    // (scope, idempotencyKey) returns count 0 instead of raising P2002
    // (which Prisma logs as prisma:error on every legitimate retry).
    // skipDuplicates skips on ANY unique constraint; this model has the
    // PK (`id`) plus one compound unique @@unique([scope, idempotencyKey]).
    const inserted = await prisma.idempotencyClaim.createMany({
      data: [
        {
          scope: input.scope,
          idempotencyKey: input.idempotencyKey,
          requestHash: input.requestHash,
          status: "CLAIMED",
          claimedAt: input.claimedAt,
        },
      ],
      skipDuplicates: true,
    });
    if (inserted.count === 0) {
      const err = Object.assign(new Error("Unique constraint failed"), {
        code: "P2002",
      });
      throw err;
    }
    const row = await prisma.idempotencyClaim.findUnique({
      where: {
        scope_idempotencyKey: {
          scope: input.scope,
          idempotencyKey: input.idempotencyKey,
        },
      },
      select: { id: true, claimedAt: true },
    });
    if (!row) {
      throw new Error(
        "idempotency claim insert succeeded but row was not readable"
      );
    }
    return { id: row.id, claimedAt: row.claimedAt };
  },

  async findByScopeKey(scope, idempotencyKey) {
    const row = await prisma.idempotencyClaim.findUnique({
      where: {
        scope_idempotencyKey: { scope, idempotencyKey },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      scope: row.scope,
      idempotencyKey: row.idempotencyKey,
      requestHash: row.requestHash,
      status: row.status,
      result: fromJsonValue(row.result),
      lastError: row.lastError,
      attempts: row.attempts,
      claimedAt: row.claimedAt,
      completedAt: row.completedAt,
      createdAt: row.createdAt,
    };
  },

  async reclaim(input) {
    // Single UPDATE that wins only when the row is FAILED or a stale
    // CLAIMED with the matching requestHash. Concurrent reclaimers: only
    // one gets count === 1 (the others re-read and wait/replay).
    // claimedAt is refreshed as a fencing token so a superseded holder's
    // later complete/fail cannot match the row.
    const result = await prisma.idempotencyClaim.updateMany({
      where: {
        scope: input.scope,
        idempotencyKey: input.idempotencyKey,
        requestHash: input.requestHash,
        OR: [
          { status: "FAILED" },
          { status: "CLAIMED", claimedAt: { lt: input.staleBefore } },
        ],
      },
      data: {
        status: "CLAIMED",
        attempts: { increment: 1 },
        claimedAt: input.claimedAt,
        completedAt: null,
        result: Prisma.JsonNull,
        lastError: null,
      },
    });
    if (result.count !== 1) return null;
    // Read back the claim only when claimedAt still matches our write. If a pause lets another caller
    // reclaim it, return null instead of mistaking that caller's fencing token for ours.
    const row = await prisma.idempotencyClaim.findUnique({
      where: {
        scope_idempotencyKey: {
          scope: input.scope,
          idempotencyKey: input.idempotencyKey,
        },
        claimedAt: input.claimedAt,
      },
      select: { id: true, claimedAt: true },
    });
    return row ? { id: row.id, claimedAt: row.claimedAt } : null;
  },

  async complete(input) {
    await prisma.idempotencyClaim.updateMany({
      where: {
        id: input.id,
        status: "CLAIMED",
        claimedAt: input.claimedAt,
      },
      data: {
        status: "COMPLETED",
        result: toJsonValue(input.result),
        completedAt: input.completedAt,
        lastError: null,
      },
    });
  },

  async fail(input) {
    await prisma.idempotencyClaim.updateMany({
      where: {
        id: input.id,
        status: "CLAIMED",
        claimedAt: input.claimedAt,
      },
      data: {
        status: "FAILED",
        lastError: input.lastError.slice(0, MAX_ERROR_LEN),
        completedAt: null,
        result: Prisma.JsonNull,
      },
    });
  },

  async deleteOlderThan(olderThan) {
    // Prune terminal COMPLETED or FAILED rows by createdAt, but prune CLAIMED rows only when their own
    // claimedAt fencing token is stale. Reclaim preserves createdAt, so using that timestamp for active
    // rows could delete a fresh claim and cause a completed side effect to run again.
    const result = await prisma.idempotencyClaim.deleteMany({
      where: {
        OR: [
          { status: { in: ["COMPLETED", "FAILED"] }, createdAt: { lt: olderThan } },
          { status: "CLAIMED", claimedAt: { lt: olderThan } },
        ],
      },
    });
    return result.count;
  },
};

// ─── withIdempotency ─────────────────────────────────────────────────

export type WithIdempotencyOptions = {
  /** Operation identity, e.g. "registration.create". Required. */
  scope: string;
  /** Caller-supplied key; unique only within scope. Required. */
  key: string;
  /**
   * Request parameters that must match on replay. Hashed canonically;
   * a later call with the same (scope, key) but different payload is
   * rejected with IdempotencyKeyConflictError (409).
   */
  payload: unknown;
  /** Override store (tests). Defaults to the Prisma-backed ledger. */
  store?: IdempotencyStore;
  /** Wait settings when another holder owns an in-flight CLAIMED row. */
  wait?: {
    pollIntervalMs?: number;
    timeoutMs?: number;
  };
  /**
   * CLAIMED rows older than this are reclaimable as abandoned.
   * Defaults to IDEMPOTENCY_STALE_CLAIM_MS.
   *
   * Must be set well above the wrapped operation's worst-case legitimate
   * duration: the fencing token (`claimedAt`) prevents a premature reclaim
   * from corrupting stored replay state, but does not cancel or prevent a
   * second `fn()` execution if a still-running call is reclaimed.
   */
  staleClaimMs?: number;
  /** Clock override for tests. */
  now?: () => Date;
};

type ClaimOutcome<T> =
  | { kind: "execute"; claimId: string; claimedAt: Date }
  | { kind: "replay"; result: T };

function assertNonEmpty(label: string, value: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`withIdempotency: ${label} is required`);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * When the unique insert loses, inspect the existing row:
 * - COMPLETED + same hash → replay stored result
 * - COMPLETED/FAILED/CLAIMED + different hash → 409 conflict
 * - FAILED + same hash → try reclaim; win → execute
 * - CLAIMED + same hash, not stale → poll until terminal / reclaimable
 * - CLAIMED + same hash, stale → try reclaim
 */
async function acquireOrReplay<T>(args: {
  store: IdempotencyStore;
  scope: string;
  key: string;
  requestHash: string;
  now: () => Date;
  staleClaimMs: number;
  pollIntervalMs: number;
  timeoutMs: number;
}): Promise<ClaimOutcome<T>> {
  const {
    store,
    scope,
    key,
    requestHash,
    now,
    staleClaimMs,
    pollIntervalMs,
    timeoutMs,
  } = args;
  const deadline = now().getTime() + timeoutMs;

  while (true) {
    const existing = await store.findByScopeKey(scope, key);
    if (!existing) {
      // Row vanished between P2002 and find (prune race). Caller should
      // retry the whole withIdempotency; surface as in-progress for now.
      throw new IdempotencyInProgressError(scope, key);
    }

    if (existing.requestHash !== requestHash) {
      throw new IdempotencyKeyConflictError(scope, key);
    }

    if (existing.status === "COMPLETED") {
      return { kind: "replay", result: existing.result as T };
    }

    if (existing.status === "FAILED") {
      const reclaimed = await store.reclaim({
        scope,
        idempotencyKey: key,
        requestHash,
        claimedAt: now(),
        staleBefore: new Date(now().getTime() - staleClaimMs),
      });
      if (reclaimed) {
        return {
          kind: "execute",
          claimId: reclaimed.id,
          claimedAt: reclaimed.claimedAt,
        };
      }
      // Lost reclaim race — loop and re-read (peer may be executing).
      if (now().getTime() >= deadline) {
        throw new IdempotencyInProgressError(scope, key);
      }
      await sleep(pollIntervalMs);
      continue;
    }

    // status === CLAIMED (in flight)
    const isStale =
      now().getTime() - existing.claimedAt.getTime() >= staleClaimMs;
    if (isStale) {
      const reclaimed = await store.reclaim({
        scope,
        idempotencyKey: key,
        requestHash,
        claimedAt: now(),
        staleBefore: new Date(now().getTime() - staleClaimMs),
      });
      if (reclaimed) {
        return {
          kind: "execute",
          claimId: reclaimed.id,
          claimedAt: reclaimed.claimedAt,
        };
      }
    }

    if (now().getTime() >= deadline) {
      throw new IdempotencyInProgressError(scope, key);
    }
    await sleep(pollIntervalMs);
  }
}

/**
 * Claim → execute → store-result → replay wrapper.
 *
 * - First caller with a free (scope, key) runs `fn` once and stores the
 *   JSON result under COMPLETED.
 * - Concurrent or sequential same-payload callers get that stored result
 *   without re-invoking `fn`.
 * - Same key, different payload → IdempotencyKeyConflictError (409).
 * - If `fn` throws, the claim becomes FAILED and the error rethrows; a
 *   later same-payload call may reclaim and retry.
 *
 * Set `staleClaimMs` well above the wrapped operation's worst-case
 * legitimate duration. The fencing token stops a superseded holder's
 * complete/fail from corrupting persisted replay state, but cannot stop a
 * premature reclaim from re-running `fn` while the original is still alive.
 *
 * `T` must be JSON-serializable (plain objects, arrays, primitives).
 */
export async function withIdempotency<T>(
  options: WithIdempotencyOptions,
  fn: () => Promise<T>
): Promise<T> {
  assertNonEmpty("scope", options.scope);
  assertNonEmpty("key", options.key);

  const store = options.store ?? prismaIdempotencyStore;
  const now = options.now ?? (() => new Date());
  const requestHash = hashIdempotencyPayload(options.payload);
  const staleClaimMs = options.staleClaimMs ?? IDEMPOTENCY_STALE_CLAIM_MS;
  const pollIntervalMs =
    options.wait?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const timeoutMs = options.wait?.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;

  let outcome: ClaimOutcome<T>;

  try {
    const created = await store.createClaim({
      scope: options.scope,
      idempotencyKey: options.key,
      requestHash,
      claimedAt: now(),
    });
    outcome = {
      kind: "execute",
      claimId: created.id,
      claimedAt: created.claimedAt,
    };
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    outcome = await acquireOrReplay<T>({
      store,
      scope: options.scope,
      key: options.key,
      requestHash,
      now,
      staleClaimMs,
      pollIntervalMs,
      timeoutMs,
    });
  }

  if (outcome.kind === "replay") {
    return outcome.result;
  }

  // Fence completion and failure by claimedAt so an old holder cannot overwrite a reclaimed row, and
  // keep mutation execution separate from completion persistence. If fn() succeeds but
  // store.complete() fails, leave the row CLAIMED rather than marking it FAILED and enabling
  // immediate reexecution; after staleClaimMs the result remains ambiguous, so external effects still
  // require downstream idempotency.
  let rawResult: T;
  try {
    rawResult = await fn();
  } catch (error) {
    try {
      await store.fail({
        id: outcome.claimId,
        claimedAt: outcome.claimedAt,
        lastError: errorMessage(error),
      });
    } catch {
      // Bookkeeping must not mask the original mutation failure.
    }
    throw error;
  }

  // Canonicalize the executed result before returning and storing it. First execution and later
  // replays must expose the same Date, bigint, and undefined representations.
  const result = toStorableJson(rawResult) as T;

  await store.complete({
    id: outcome.claimId,
    claimedAt: outcome.claimedAt,
    result,
    completedAt: now(),
  });
  return result;
}

/**
 * Age-based retention: delete claim rows older than `retentionDays`
 * (default {@link IDEMPOTENCY_RETENTION_DAYS}). Returns deleted count.
 *
 * Safe to call from a scheduled job. COMPLETED rows past the window are
 * no longer needed for client retries; FAILED/CLAIMED of that age are
 * abandoned noise. Callers that still need multi-week replay should
 * raise the retention window deliberately.
 */
export async function pruneIdempotencyClaims(options?: {
  retentionDays?: number;
  store?: IdempotencyStore;
  now?: () => Date;
}): Promise<number> {
  const store = options?.store ?? prismaIdempotencyStore;
  const now = options?.now ?? (() => new Date());
  const days = options?.retentionDays ?? IDEMPOTENCY_RETENTION_DAYS;
  if (!Number.isFinite(days) || days <= 0) {
    throw new Error("pruneIdempotencyClaims: retentionDays must be > 0");
  }
  const olderThan = new Date(now().getTime() - days * 24 * 60 * 60 * 1000);
  return store.deleteOlderThan(olderThan);
}

/**
 * In-memory store for unit tests. Simulates the unique-constraint insert
 * (P2002 on duplicate) and atomic reclaim semantics of the Prisma store.
 * Create is synchronous-check-then-set so concurrent callers in a single
 * Node event loop correctly lose the race on the second create.
 */
export function createMemoryIdempotencyStore(): IdempotencyStore {
  const rows = new Map<string, IdempotencyClaimRecord>();
  let seq = 0;

  const rowKey = (scope: string, key: string) => `${scope}\0${key}`;

  return {
    async createClaim(input) {
      const k = rowKey(input.scope, input.idempotencyKey);
      if (rows.has(k)) {
        const err = Object.assign(new Error("Unique constraint failed"), {
          code: "P2002",
        });
        throw err;
      }
      seq += 1;
      const id = `claim_${seq}`;
      rows.set(k, {
        id,
        scope: input.scope,
        idempotencyKey: input.idempotencyKey,
        requestHash: input.requestHash,
        status: "CLAIMED",
        result: null,
        lastError: null,
        attempts: 1,
        claimedAt: input.claimedAt,
        completedAt: null,
        createdAt: input.claimedAt,
      });
      return { id, claimedAt: input.claimedAt };
    },

    async findByScopeKey(scope, idempotencyKey) {
      const row = rows.get(rowKey(scope, idempotencyKey));
      return row ? { ...row } : null;
    },

    async reclaim(input) {
      const k = rowKey(input.scope, input.idempotencyKey);
      const row = rows.get(k);
      if (!row) return null;
      if (row.requestHash !== input.requestHash) return null;
      const reclaimable =
        row.status === "FAILED" ||
        (row.status === "CLAIMED" && row.claimedAt < input.staleBefore);
      if (!reclaimable) return null;
      const next: IdempotencyClaimRecord = {
        ...row,
        status: "CLAIMED",
        attempts: row.attempts + 1,
        claimedAt: input.claimedAt,
        completedAt: null,
        result: null,
        lastError: null,
      };
      rows.set(k, next);
      return { id: next.id, claimedAt: input.claimedAt };
    },

    async complete(input) {
      for (const [k, row] of rows) {
        if (
          row.id === input.id &&
          row.status === "CLAIMED" &&
          row.claimedAt.getTime() === input.claimedAt.getTime()
        ) {
          rows.set(k, {
            ...row,
            status: "COMPLETED",
            // Matches prismaIdempotencyStore.complete's toJsonValue
            // handling — an undefined result stores as null, not the
            // undefined/null-disambiguation sentinel used for payload
            // hashing.
            result: toJsonValue(input.result),
            completedAt: input.completedAt,
            lastError: null,
          });
          return;
        }
      }
    },

    async fail(input) {
      for (const [k, row] of rows) {
        if (
          row.id === input.id &&
          row.status === "CLAIMED" &&
          row.claimedAt.getTime() === input.claimedAt.getTime()
        ) {
          rows.set(k, {
            ...row,
            status: "FAILED",
            lastError: input.lastError.slice(0, MAX_ERROR_LEN),
            completedAt: null,
            result: null,
          });
          return;
        }
      }
    },

    async deleteOlderThan(olderThan) {
      // Mirrors prismaIdempotencyStore.deleteOlderThan's status-aware
      // pruning — see its comment for why createdAt alone isn't safe for
      // an actively-reclaimed CLAIMED row.
      let count = 0;
      for (const [k, row] of rows) {
        const prunable =
          row.status !== "CLAIMED"
            ? row.createdAt < olderThan
            : row.claimedAt < olderThan;
        if (prunable) {
          rows.delete(k);
          count += 1;
        }
      }
      return count;
    },
  };
}
