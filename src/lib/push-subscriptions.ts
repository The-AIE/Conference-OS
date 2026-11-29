/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Store Web Push subscriptions by their browser-unique endpoint, with email and optional account or
 * registration identifiers for targeting.
 */

import { Prisma, type PrismaClient } from '@prisma/client';
import {
  canSend,
  normalizeCommEmail,
  isValidCommEmail,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';
import { HttpUrlValidationError, normalizeOptionalHttpUrl } from '@/lib/url-validation';
import { normalizedEmailSql } from '@/lib/people/normalized-email-sql';
import {
  sendWebPush,
  type PushSubscriptionLike,
  type SendWebPushResult,
  type WebPushPayload,
} from '@/lib/web-push';

export type PushSubscriptionInput = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  expirationTime?: number | null;
  email?: string | null;
  clerkUserId?: string | null;
  /**
   * Set only when `email` is the signed-in caller's own verified email.
   * A forwarded preferences token must leave this false so an email match
   * can refresh keys without stamping that caller's Clerk id.
   */
  claimUnlinkedClerkId?: boolean;
  registrationId?: string | null;
  userAgent?: string | null;
};

export type PushSubscriptionDb = {
  pushSubscription: {
    findUnique: (args: {
      where: { endpoint: string };
      select: { email: true; clerkUserId: true };
    }) => Promise<{ email: string | null; clerkUserId: string | null } | null>;
    create: (args: {
      data: {
        endpoint: string;
        p256dh: string;
        auth: string;
        email?: string | null;
        clerkUserId?: string | null;
        registrationId?: string | null;
        userAgent?: string | null;
        expirationTime?: bigint | null;
      };
    }) => Promise<{ id: string; endpoint: string }>;
    updateMany: (args: {
      where: Record<string, unknown>;
      data: {
        p256dh: string;
        auth: string;
        email?: string | null;
        clerkUserId?: string | null;
        registrationId?: string | null;
        userAgent?: string | null;
        expirationTime?: bigint | null;
      };
    }) => Promise<{ count: number }>;
    deleteMany: (args: {
      where: { endpoint?: string; email?: string; clerkUserId?: string };
    }) => Promise<{ count: number }>;
    findMany: (args: {
      where: Record<string, unknown>;
      select?: Record<string, boolean>;
      take?: number;
    }) => Promise<
      Array<{
        id: string;
        endpoint: string;
        p256dh: string;
        auth: string;
        email?: string | null;
      }>
    >;
    delete: (args: { where: { endpoint: string } }) => Promise<unknown>;
  };
  updateManyByNormalizedEmail: (args: {
    endpoint: string;
    email: string;
    requireUnlinked: boolean;
    data: {
      p256dh: string;
      auth: string;
      email: string | null;
      clerkUserId?: string | null;
      registrationId: string | null;
      userAgent: string | null;
      expirationTime: bigint | null;
    };
  }) => Promise<{ count: number }>;
};

/**
 * Methods `sendPushToEmail` actually calls. Send-only callers must not be
 * typed as `PushSubscriptionDb`: that type also requires the normalized-email
 * update, which a bare Prisma client cast does not provide.
 */
export type PushSubscriptionSendDb = {
  pushSubscription: Pick<
    PushSubscriptionDb['pushSubscription'],
    'findMany' | 'deleteMany'
  >;
};

const ENDPOINT_MAX = 2048;
const KEY_MAX = 256;

/**
 * Reject an obviously-unsafe endpoint at subscribe time too (defense in
 * depth alongside the same check `sendWebPush` applies before every send —
 * see web-push.ts's SSRF-hardening comment): raw IP literals (including
 * hex/decimal-obfuscated ones) and localhost/.local/.internal/home.arpa
 * names are never a real browser push-service endpoint.
 */
function isSafePushEndpoint(endpoint: string): boolean {
  try {
    return normalizeOptionalHttpUrl(endpoint, {
      label: 'Push endpoint',
      kind: 'image', // https-only, same as the image-URL validator
    }) !== null;
  } catch (error) {
    if (error instanceof HttpUrlValidationError) return false;
    throw error;
  }
}

export function validatePushSubscriptionInput(
  input: PushSubscriptionInput
): { ok: true } | { ok: false; error: string } {
  const endpoint = input.endpoint?.trim() ?? '';
  if (!endpoint || endpoint.length > ENDPOINT_MAX) {
    return { ok: false, error: 'Push endpoint is required' };
  }
  if (!isSafePushEndpoint(endpoint)) {
    return { ok: false, error: 'Push endpoint must be a public https URL' };
  }
  const p256dh = input.keys?.p256dh?.trim() ?? '';
  const auth = input.keys?.auth?.trim() ?? '';
  if (!p256dh || p256dh.length > KEY_MAX) {
    return { ok: false, error: 'Missing or invalid p256dh key' };
  }
  if (!auth || auth.length > KEY_MAX) {
    return { ok: false, error: 'Missing or invalid auth key' };
  }
  if (input.email && !isValidCommEmail(input.email)) {
    return { ok: false, error: 'Invalid email' };
  }
  return { ok: true };
}

export async function upsertPushSubscription(
  input: PushSubscriptionInput,
  db: PushSubscriptionDb
): Promise<
  | { ok: true }
  | { ok: false; error: string }
  | { ok: false; reason: 'not_owner' | 'persistence_failure' }
> {
  const valid = validatePushSubscriptionInput(input);
  if (!valid.ok) return valid;

  const endpoint = input.endpoint.trim();
  const p256dh = input.keys.p256dh.trim();
  const auth = input.keys.auth.trim();
  const email = input.email ? normalizeCommEmail(input.email) : null;
  const expirationTime =
    typeof input.expirationTime === 'number' && Number.isFinite(input.expirationTime)
      ? BigInt(Math.trunc(input.expirationTime))
      : null;

  const data = {
    p256dh,
    auth,
    email,
    clerkUserId: input.clerkUserId ?? null,
    registrationId: input.registrationId ?? null,
    userAgent: input.userAgent?.slice(0, 512) ?? null,
    expirationTime,
  };
  const dataWithoutClerkUserId = {
    p256dh,
    auth,
    email,
    registrationId: input.registrationId ?? null,
    userAgent: input.userAgent?.slice(0, 512) ?? null,
    expirationTime,
  };
  // Omitted preserves the original direct-caller behavior: a caller that
  // supplies a Clerk id is asserting that the email is their own. Routes
  // handling forwarded tokens must pass false explicitly.
  const claimUnlinkedClerkId = input.claimUnlinkedClerkId !== false;

  // Each ordered write authorizes itself. Clerk ownership wins first. An
  // email owner may stamp clerkUserId only on an unlinked row, and only when
  // the caller sets claimUnlinkedClerkId (their own verified email, never a
  // forwarded preferences token). The final email refresh never changes a
  // non-null Clerk owner.
  const unlinkedData =
    claimUnlinkedClerkId && input.clerkUserId ? data : dataWithoutClerkUserId;
  const updateOwned = async () => {
    if (input.clerkUserId) {
      // A caller with no email is refreshing keys, not clearing a stored
      // address. A forwarded token may also refresh a Clerk-owned row, but
      // its email must never replace that Clerk owner's stored address.
      const { email: _storedEmail, ...keysOnly } = data;
      const clerkOwned = await db.pushSubscription.updateMany({
        where: { endpoint, clerkUserId: input.clerkUserId },
        data: email && claimUnlinkedClerkId ? data : keysOnly,
      });
      if (clerkOwned.count > 0) return clerkOwned;
    }

    if (email) {
      const unlinkedEmailOwned = await db.pushSubscription.updateMany({
        where: { endpoint, email, clerkUserId: null },
        data: unlinkedData,
      });
      if (unlinkedEmailOwned.count > 0) return unlinkedEmailOwned;

      const emailOwned = await db.pushSubscription.updateMany({
        where: { endpoint, email },
        data: dataWithoutClerkUserId,
      });
      if (emailOwned.count > 0) return emailOwned;

      // Legacy/directly-written rows may not have normalized stored email.
      // Preserve the same two ownership rules with a literal lower(trim())
      // predicate; every fallback remains one conditional write.
      const unlinkedNormalizedEmailOwned = await db.updateManyByNormalizedEmail({
        endpoint,
        email,
        requireUnlinked: true,
        data: unlinkedData,
      });
      if (unlinkedNormalizedEmailOwned.count > 0) return unlinkedNormalizedEmailOwned;

      return db.updateManyByNormalizedEmail({
        endpoint,
        email,
        requireUnlinked: false,
        data: dataWithoutClerkUserId,
      });
    }

    return { count: 0 };
  };

  const callerOwnsRow = (row: {
    email: string | null;
    clerkUserId: string | null;
  }): boolean => {
    if (input.clerkUserId && row.clerkUserId === input.clerkUserId) return true;
    if (!email || !row.email) return false;
    return normalizeCommEmail(row.email) === email;
  };
  const readOwner = () =>
    db.pushSubscription.findUnique({
      where: { endpoint },
      select: { email: true, clerkUserId: true },
    });
  // A forwarded token may create an email-owned row, but must not be born
  // with the signed-in Clerk id. A caller with no email is creating their
  // own row and keeps the id. Absent the flag, callers that pass a Clerk
  // id are creating their own subscription and keep today's behavior.
  const createData =
    !claimUnlinkedClerkId && email ? dataWithoutClerkUserId : data;

  // One bounded cycle. A same-owner row can appear after create and before
  // the next lookup; a P2002 conflict can vanish before the retry. Either
  // case must refresh or create, not report not_owner. If the cycle is still
  // unresolved, this is a real failure: POST must not answer success when
  // nothing was stored for a caller who owns or could own the row. A
  // confirmed foreign owner still returns not_owner and writes nothing.
  const MAX_ATTEMPTS = 3;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const updated = await updateOwned();
    if (updated.count > 0) return { ok: true };

    const existing = await readOwner();
    if (existing) {
      if (callerOwnsRow(existing)) {
        const refreshed = await updateOwned();
        if (refreshed.count > 0) return { ok: true };
        continue;
      }
      const racedUpdate = await updateOwned();
      if (racedUpdate.count > 0) return { ok: true };
      const remaining = await readOwner();
      if (remaining && callerOwnsRow(remaining)) {
        const refreshed = await updateOwned();
        if (refreshed.count > 0) return { ok: true };
        continue;
      }
      if (remaining) return { ok: false, reason: 'not_owner' };
    }

    try {
      await db.pushSubscription.create({
        data: {
          endpoint,
          ...createData,
        },
      });
      return { ok: true };
    } catch (error) {
      if ((error as { code?: unknown })?.code !== 'P2002') throw error;
    }
  }

  return { ok: false, reason: 'persistence_failure' };
}

/**
 * Load subscriptions for an email and send a push, respecting the B8
 * preference matrix (channel=push, category defaults to event_updates).
 * Falls back is the caller's job (email/SMS) when this returns no successes.
 */
export async function sendPushToEmail(
  email: string,
  payload: WebPushPayload,
  deps: {
    pushDb: PushSubscriptionSendDb;
    prefDb: CommPreferenceDb;
    category?: 'transactional' | 'marketing' | 'event_updates' | 'community';
  }
): Promise<{
  attempted: number;
  sent: number;
  results: SendWebPushResult[];
  skippedPreference: boolean;
}> {
  const category = deps.category ?? 'event_updates';
  if (!isValidCommEmail(email)) {
    return { attempted: 0, sent: 0, results: [], skippedPreference: false };
  }
  const normalized = normalizeCommEmail(email);

  const allowed = await canSend(normalized, 'push', category, deps.prefDb);
  if (!allowed) {
    return { attempted: 0, sent: 0, results: [], skippedPreference: true };
  }

  const rows = await deps.pushDb.pushSubscription.findMany({
    where: { email: normalized },
    take: 20,
  });

  // Fan out to every device in parallel, not serially: this can run from
  // a user-facing action (a peer message send), and sendWebPush already
  // carries its own per-endpoint timeout — up to 20 SERIAL sends could
  // otherwise stall that action for many times that timeout in the worst
  // case (one recipient with many stale/slow devices).
  const results = await Promise.all(
    rows.map(async (row) => {
      const sub: PushSubscriptionLike = {
        endpoint: row.endpoint,
        keys: { p256dh: row.p256dh, auth: row.auth },
      };
      const result = await sendWebPush(sub, payload);
      if (result.gone) {
        await deps.pushDb.pushSubscription.deleteMany({
          where: { endpoint: row.endpoint },
        });
      }
      return result;
    })
  );
  const sent = results.filter((r) => r.success).length;

  return { attempted: rows.length, sent, results, skippedPreference: false };
}

/**
 * Delete one endpoint only when the caller owns it. One conditional statement,
 * so a concurrent owner change cannot race a separate authorization read.
 * A verified normalized email owns a non-empty stored email even when the row
 * is Clerk-linked. A missing or empty caller email is not an owner and does
 * not match a null or empty stored email. Missing and unowned endpoints both
 * remove zero rows.
 */
export async function deleteOwnedPushSubscription(
  prisma: Pick<PrismaClient, '$executeRaw'>,
  input: { endpoint: string; email?: string | null; clerkUserId: string | null }
): Promise<number> {
  const clerkOwner = input.clerkUserId
    ? Prisma.sql`"clerkUserId" = ${input.clerkUserId}`
    : Prisma.sql`FALSE`;
  // Missing, empty, and whitespace-only emails are not owners. Undefined must
  // not compare equal to a null or empty stored email.
  const emailOwner =
    input.email && input.email.trim()
      ? Prisma.sql`${normalizedEmailSql('email')} = ${input.email}`
      : Prisma.sql`FALSE`;
  return prisma.$executeRaw(Prisma.sql`
    DELETE FROM "PushSubscription"
    WHERE "endpoint" = ${input.endpoint}
      AND (
        ${clerkOwner}
        OR ${emailOwner}
      )
  `);
}

/** Narrow Prisma client for production wiring. */
export function asPushSubscriptionDb(
  prisma: PrismaClient
): PushSubscriptionDb {
  return {
    pushSubscription: prisma.pushSubscription,
    updateManyByNormalizedEmail: async (
      {
        endpoint,
        email,
        requireUnlinked,
        data,
      }: Parameters<PushSubscriptionDb['updateManyByNormalizedEmail']>[0]
    ) => {
      const clerkAssignment = Object.hasOwn(data, 'clerkUserId')
        ? Prisma.sql`, "clerkUserId" = ${data.clerkUserId ?? null}`
        : Prisma.empty;
      const unlinkedGuard = requireUnlinked
        ? Prisma.sql`AND "clerkUserId" IS NULL`
        : Prisma.empty;
      const count = await prisma.$executeRaw(Prisma.sql`
        UPDATE "PushSubscription"
        SET "p256dh" = ${data.p256dh},
            "auth" = ${data.auth},
            "email" = ${data.email},
            "registrationId" = ${data.registrationId},
            "userAgent" = ${data.userAgent},
            "expirationTime" = ${data.expirationTime}
            ${clerkAssignment},
            "updatedAt" = (now() AT TIME ZONE 'UTC')
        WHERE "endpoint" = ${endpoint}
          AND ${normalizedEmailSql('email')} = ${email}
          ${unlinkedGuard}
      `);
      return { count };
    },
  } as unknown as PushSubscriptionDb;
}
