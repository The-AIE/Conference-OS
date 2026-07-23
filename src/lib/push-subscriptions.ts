/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #74 B33: persist and look up Web Push subscriptions.
 *
 * Subscriptions are keyed by push endpoint (browser-unique). Linked to an
 * email and optional clerkUserId / registrationId for targeting.
 */

import type { PrismaClient } from '@prisma/client';
import {
  canSend,
  normalizeCommEmail,
  isValidCommEmail,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';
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
  registrationId?: string | null;
  userAgent?: string | null;
};

export type PushSubscriptionDb = {
  pushSubscription: {
    upsert: (args: {
      where: { endpoint: string };
      create: {
        endpoint: string;
        p256dh: string;
        auth: string;
        email?: string | null;
        clerkUserId?: string | null;
        registrationId?: string | null;
        userAgent?: string | null;
        expirationTime?: bigint | null;
      };
      update: {
        p256dh: string;
        auth: string;
        email?: string | null;
        clerkUserId?: string | null;
        registrationId?: string | null;
        userAgent?: string | null;
        expirationTime?: bigint | null;
      };
    }) => Promise<{ id: string; endpoint: string }>;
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
};

const ENDPOINT_MAX = 2048;
const KEY_MAX = 256;

function isHttpsEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function validatePushSubscriptionInput(
  input: PushSubscriptionInput
): { ok: true } | { ok: false; error: string } {
  const endpoint = input.endpoint?.trim() ?? '';
  if (!endpoint || endpoint.length > ENDPOINT_MAX) {
    return { ok: false, error: 'Push endpoint is required' };
  }
  if (!isHttpsEndpoint(endpoint)) {
    return { ok: false, error: 'Push endpoint must be an https URL' };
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
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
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

  const row = await db.pushSubscription.upsert({
    where: { endpoint },
    create: {
      endpoint,
      p256dh,
      auth,
      email,
      clerkUserId: input.clerkUserId ?? null,
      registrationId: input.registrationId ?? null,
      userAgent: input.userAgent?.slice(0, 512) ?? null,
      expirationTime,
    },
    update: {
      p256dh,
      auth,
      email,
      clerkUserId: input.clerkUserId ?? null,
      registrationId: input.registrationId ?? null,
      userAgent: input.userAgent?.slice(0, 512) ?? null,
      expirationTime,
    },
  });

  return { ok: true, id: row.id };
}

export async function deletePushSubscriptionByEndpoint(
  endpoint: string,
  db: PushSubscriptionDb
): Promise<number> {
  const result = await db.pushSubscription.deleteMany({
    where: { endpoint: endpoint.trim() },
  });
  return result.count;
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
    pushDb: PushSubscriptionDb;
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

  const results: SendWebPushResult[] = [];
  let sent = 0;
  for (const row of rows) {
    const sub: PushSubscriptionLike = {
      endpoint: row.endpoint,
      keys: { p256dh: row.p256dh, auth: row.auth },
    };
    const result = await sendWebPush(sub, payload);
    results.push(result);
    if (result.success) sent += 1;
    if (result.gone) {
      await deps.pushDb.pushSubscription.deleteMany({
        where: { endpoint: row.endpoint },
      });
    }
  }

  return { attempted: rows.length, sent, results, skippedPreference: false };
}

/** Narrow Prisma client for production wiring. */
export function asPushSubscriptionDb(
  prisma: PrismaClient
): PushSubscriptionDb {
  return prisma as unknown as PushSubscriptionDb;
}
