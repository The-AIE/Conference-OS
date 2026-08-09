/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Ephemeral Clerk profiles for bulk-imported attendees (#1144).
 *
 * EventBrite (and similar) imports need a non-null Registration.clerkUserId.
 * For each imported email we either link an existing Clerk user or create an
 * "ephemeral" one stamped with publicMetadata.importedFrom so a later real
 * sign-in can claim those registrations (see registration-claim.ts).
 *
 * Side effects: live mode calls the Clerk Backend Admin API (createUser).
 * Dry-run may call getUserList (read-only) to report create vs link, but never
 * createUser. Unit tests inject a mock client — never hit real Clerk.
 */

import { createClerkClient } from "@clerk/backend";

/**
 * Admin-API readiness for import scripts (CLI-safe — do not import from
 * `@/lib/auth`, which pulls Next.js request APIs).
 */
function isClerkSecretConfigured(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const key = env.CLERK_SECRET_KEY;
  return Boolean(key && !key.includes("placeholder"));
}

/** publicMetadata key marking an import-provisioned Clerk account. */
export const IMPORTED_FROM_METADATA_KEY = "importedFrom" as const;

/** publicMetadata key for when the ephemeral account was created. */
export const IMPORTED_AT_METADATA_KEY = "importedAt" as const;

/** Default import source stamp for EventBrite bulk load. */
export const IMPORTED_FROM_EVENTBRITE = "eventbrite" as const;

/**
 * Default pacing between sequential Clerk Admin API calls.
 * Mirrors EventBrite client's `pageDelayMs` shape; ~100ms keeps us under
 * Clerk's documented ~10 req/sec budget.
 */
export const DEFAULT_CLERK_PAGE_DELAY_MS = 100;

export type EphemeralImportPublicMetadata = {
  importedFrom: string;
  importedAt: string;
};

export type CreateOrLinkOutcome =
  | "linked"
  | "created"
  | "would-link"
  | "would-create";

export type CreateOrLinkClerkUserResult = {
  /**
   * Clerk user id to store on Registration.
   * Null only for dry-run `would-create` (no write, no existing id).
   */
  clerkUserId: string | null;
  outcome: CreateOrLinkOutcome;
};

/** Minimal Clerk users surface used by this module (injectable in tests). */
export type ClerkUsersClient = {
  getUserList: (params: {
    emailAddress: string[];
    limit?: number;
  }) => Promise<{ data: Array<{ id: string; publicMetadata?: unknown }> }>;
  createUser: (params: {
    emailAddress: string[];
    firstName?: string;
    lastName?: string;
    publicMetadata?: Record<string, unknown>;
    skipPasswordRequirement?: boolean;
  }) => Promise<{ id: string }>;
  getUser: (userId: string) => Promise<{
    id: string;
    publicMetadata?: unknown;
  }>;
};

export type CreateOrLinkClerkUserOptions = {
  /** When true, never call createUser — only getUserList for plan reporting. */
  dryRun?: boolean;
  /** Delay between sequential Admin API calls (ms). Default 100. */
  pageDelayMs?: number;
  /** Injected client for tests. Production path builds from CLERK_SECRET_KEY. */
  clerk?: ClerkUsersClient;
  /** Injected sleep for tests. */
  sleep?: (ms: number) => Promise<void>;
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultClerkClient(): ClerkUsersClient {
  const client = createClerkClient({
    secretKey: process.env.CLERK_SECRET_KEY!,
  });
  return client.users;
}

/**
 * True when Clerk publicMetadata marks this account as import-provisioned
 * and therefore eligible to be superseded by a real sign-in with the same email.
 */
export function isEphemeralImportedClerkUser(
  publicMetadata: unknown,
): boolean {
  if (!publicMetadata || typeof publicMetadata !== "object") return false;
  const from = (publicMetadata as Record<string, unknown>)[
    IMPORTED_FROM_METADATA_KEY
  ];
  return typeof from === "string" && from.trim().length > 0;
}

export function buildEphemeralImportMetadata(input?: {
  importedFrom?: string;
  importedAt?: string;
}): EphemeralImportPublicMetadata {
  return {
    importedFrom: (input?.importedFrom ?? IMPORTED_FROM_EVENTBRITE).trim(),
    importedAt: input?.importedAt ?? new Date().toISOString(),
  };
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Create a paced Clerk Admin caller. Sequential calls wait `pageDelayMs`
 * after the previous call starts (same shape as EventbriteClient.pageDelayMs).
 */
export function createClerkCallPacer(options?: {
  pageDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}): <T>(fn: () => Promise<T>) => Promise<T> {
  const pageDelayMs = options?.pageDelayMs ?? DEFAULT_CLERK_PAGE_DELAY_MS;
  const sleep = options?.sleep ?? defaultSleep;
  let chain: Promise<unknown> = Promise.resolve();

  return function paced<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(async () => {
      if (pageDelayMs > 0) await sleep(pageDelayMs);
      return fn();
    });
    // Keep the chain alive even if a call rejects, so later calls still pace.
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

/**
 * Idempotent: same email always resolves to the same Clerk user id.
 *
 * - Look up by email first (`getUserList`); if found, return that id (link).
 * - Otherwise create with publicMetadata `{ importedFrom, importedAt }`.
 * - Dry-run: getUserList only — never createUser.
 */
export async function createOrLinkClerkUser(
  email: string,
  firstName?: string | null,
  lastName?: string | null,
  metadata?: { importedFrom?: string; importedAt?: string },
  options: CreateOrLinkClerkUserOptions = {},
): Promise<CreateOrLinkClerkUserResult> {
  const normalized = normalizeEmail(email);
  if (!normalized || !normalized.includes("@")) {
    throw new Error(`createOrLinkClerkUser: invalid email ${JSON.stringify(email)}`);
  }

  const dryRun = options.dryRun === true;
  const hasInjectedClient = Boolean(options.clerk);

  if (!hasInjectedClient && !isClerkSecretConfigured()) {
    if (dryRun) {
      return { clerkUserId: null, outcome: "would-create" };
    }
    throw new Error(
      "createOrLinkClerkUser: Clerk is not configured (CLERK_SECRET_KEY). " +
        "Live EventBrite import requires Clerk Admin credentials to provision ephemeral users.",
    );
  }

  const users = options.clerk ?? defaultClerkClient();
  const paced = createClerkCallPacer({
    pageDelayMs: options.pageDelayMs,
    sleep: options.sleep,
  });

  const existing = await paced(async () => {
    const page = await users.getUserList({
      emailAddress: [normalized],
      limit: 10,
    });
    return page.data[0] ?? null;
  });

  if (existing) {
    return {
      clerkUserId: existing.id,
      outcome: dryRun ? "would-link" : "linked",
    };
  }

  if (dryRun) {
    return { clerkUserId: null, outcome: "would-create" };
  }

  const publicMetadata = buildEphemeralImportMetadata(metadata);
  const first = firstName?.trim() || undefined;
  const last = lastName?.trim() || undefined;

  try {
    const created = await paced(async () =>
      users.createUser({
        emailAddress: [normalized],
        ...(first ? { firstName: first } : {}),
        ...(last ? { lastName: last } : {}),
        publicMetadata,
        skipPasswordRequirement: true,
      }),
    );
    return { clerkUserId: created.id, outcome: "created" };
  } catch (err) {
    // Concurrent import for the same email: re-lookup and link.
    const retry = await paced(async () => {
      const page = await users.getUserList({
        emailAddress: [normalized],
        limit: 10,
      });
      return page.data[0] ?? null;
    });
    if (retry) {
      return { clerkUserId: retry.id, outcome: "linked" };
    }
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `createOrLinkClerkUser: failed to create Clerk user for ${normalized}: ${message}`,
    );
  }
}

/**
 * Read-only plan helper for dry-run reporting (create vs link).
 * Never calls createUser.
 */
export async function planCreateOrLinkClerkUser(
  email: string,
  options: Omit<CreateOrLinkClerkUserOptions, "dryRun"> = {},
): Promise<CreateOrLinkClerkUserResult> {
  return createOrLinkClerkUser(email, null, null, undefined, {
    ...options,
    dryRun: true,
  });
}
