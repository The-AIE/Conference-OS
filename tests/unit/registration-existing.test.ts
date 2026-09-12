/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ prisma: {} }));

import {
  ALREADY_REGISTERED_CODE,
  ALREADY_REGISTERED_MESSAGE,
  AlreadyRegisteredError,
  DUPLICATE_BLOCKING_STATUSES,
  assertNoActiveRegistration,
  findActiveRegistration,
} from '@/lib/registrations/existing';

type Where = Record<string, unknown>;

/**
 * Evaluates the status/hold/placeholder filters the guard emits against plain
 * rows. Email matching is NOT modeled here: it happens in SQL
 * (people-email-match-postgres.test.ts), and each test states which ids that
 * SQL returned.
 */
function matches(row: Record<string, unknown>, where: Where): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'AND') return (cond as Where[]).every((c) => matches(row, c));
    if (key === 'OR') return (cond as Where[]).some((c) => matches(row, c));
    if (key === 'NOT') return !matches(row, cond as Where);
    const value = row[key];
    if (cond === null || typeof cond !== 'object') return value === cond;
    const c = cond as Where;
    if ('is' in c) return value != null && matches(value as Record<string, unknown>, c.is as Where);
    if ('in' in c) return (c.in as unknown[]).includes(value);
    if ('not' in c) return value !== c.not;
    if ('gt' in c) return value instanceof Date && value > (c.gt as Date);
    throw new Error(`unsupported condition on ${key}`);
  });
}

const now = Date.now();
function row(overrides: Record<string, unknown>) {
  return {
    id: 'reg-1',
    clerkUserId: null,
    eventId: 'evt-1',
    status: 'CONFIRMED',
    inventoryExpiresAt: null,
    createdAt: new Date(now - 60_000),
    groupSeat: null,
    ...overrides,
  };
}

/** `sqlMatchIds`: what the literal email SQL returned for this lookup. */
function dbWith(rows: Array<Record<string, unknown>>, sqlMatchIds: string[] = rows.map((r) => r.id as string)) {
  const $queryRaw = vi.fn(async () => sqlMatchIds.map((id) => ({ id })));
  const findFirst = vi.fn(async ({ where }: { where: Where }) => {
    const hit = rows.find((candidate) => matches(candidate, where));
    return hit ? { id: hit.id, clerkUserId: hit.clerkUserId, status: hit.status } : null;
  });
  return { db: { $queryRaw, registration: { findFirst } } as never, findFirst, $queryRaw };
}

describe('findActiveRegistration (#2001)', () => {
  it('looks up ids with the literal SQL helper, bound to the normalized email', async () => {
    const { db, $queryRaw, findFirst } = dbWith([row({})]);
    await expect(findActiveRegistration('evt-1', '  JANE@Example.COM ', db)).resolves.toMatchObject({ id: 'reg-1' });
    const [query] = $queryRaw.mock.calls[0] as unknown as [{ text: string; values: unknown[] }];
    expect(query.text).toContain('lower(btrim("email", $2::text)) = ANY($3::text[])');
    expect(query.values).toEqual(['evt-1', expect.any(String), ['jane@example.com']]);
    expect(findFirst.mock.calls[0][0].where).toMatchObject({ eventId: 'evt-1', id: { in: ['reg-1'] } });
  });

  it('skips the Prisma lookup when the SQL matched nothing', async () => {
    const { db, findFirst } = dbWith([row({})], []);
    await expect(findActiveRegistration('evt-1', 'ada_smith@example.com', db)).resolves.toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('ignores rows the SQL did not return', async () => {
    const { db } = dbWith([row({ id: 'reg-other' })], ['reg-1']);
    await expect(findActiveRegistration('evt-1', 'jane@example.com', db)).resolves.toBeNull();
  });

  it('ignores cancelled (including refunded) registrations', async () => {
    const { db } = dbWith([row({ status: 'CANCELLED' })]);
    await expect(findActiveRegistration('evt-1', 'jane@example.com', db)).resolves.toBeNull();
  });

  it('never counts an unpaid PENDING registration, live hold or expired', async () => {
    const expired = dbWith([row({ status: 'PENDING', inventoryExpiresAt: new Date(now - 1000) })]);
    await expect(findActiveRegistration('evt-1', 'jane@example.com', expired.db)).resolves.toBeNull();
    const live = dbWith([row({ status: 'PENDING', inventoryExpiresAt: new Date(now + 600_000) })]);
    await expect(findActiveRegistration('evt-1', 'jane@example.com', live.db)).resolves.toBeNull();
    const legacy = dbWith([row({ status: 'PENDING', inventoryExpiresAt: null, createdAt: new Date(now - 1000) })]);
    await expect(findActiveRegistration('evt-1', 'jane@example.com', legacy.db)).resolves.toBeNull();
  });

  it('counts only CONFIRMED, CHECKED_IN and DISPUTED', async () => {
    expect(DUPLICATE_BLOCKING_STATUSES).toEqual(['CONFIRMED', 'CHECKED_IN', 'DISPUTED']);
    for (const status of ['CONFIRMED', 'CHECKED_IN', 'DISPUTED']) {
      const { db } = dbWith([row({ status })]);
      await expect(findActiveRegistration('evt-1', 'jane@example.com', db)).resolves.toMatchObject({ status });
    }
    for (const status of ['PENDING', 'GROUP_RESERVED', 'CANCELLED']) {
      const { db } = dbWith([row({ status, inventoryExpiresAt: new Date(now + 600_000) })]);
      await expect(findActiveRegistration('evt-1', 'jane@example.com', db)).resolves.toBeNull();
    }
  });

  it('ignores unclaimed group-seat placeholders but counts claimed seats', async () => {
    const unclaimed = dbWith([row({ status: 'GROUP_RESERVED', groupSeat: { claimedAt: null } })]);
    await expect(findActiveRegistration('evt-1', 'jane@example.com', unclaimed.db)).resolves.toBeNull();
    const unclaimedConfirmed = dbWith([row({ groupSeat: { claimedAt: null } })]);
    await expect(findActiveRegistration('evt-1', 'jane@example.com', unclaimedConfirmed.db)).resolves.toBeNull();
    const claimed = dbWith([row({ groupSeat: { claimedAt: new Date(now) } })]);
    await expect(findActiveRegistration('evt-1', 'jane@example.com', claimed.db)).resolves.not.toBeNull();
  });

  it('is scoped to one event', async () => {
    const { db } = dbWith([row({ eventId: 'evt-2' })]);
    await expect(findActiveRegistration('evt-1', 'jane@example.com', db)).resolves.toBeNull();
  });

  it('never queries for a blank email', async () => {
    const { db, findFirst, $queryRaw } = dbWith([row({})]);
    await expect(findActiveRegistration('evt-1', '   ', db)).resolves.toBeNull();
    expect($queryRaw).not.toHaveBeenCalled();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('assertNoActiveRegistration throws a typed, plain-language error', async () => {
    const { db } = dbWith([row({ id: 'reg-existing' })]);
    const error = await assertNoActiveRegistration('evt-1', 'Jane@example.com', db).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AlreadyRegisteredError);
    expect(error).toMatchObject({
      code: ALREADY_REGISTERED_CODE,
      message: ALREADY_REGISTERED_MESSAGE,
      existingRegistrationId: 'reg-existing',
    });
    const none = dbWith([row({ id: 'reg-existing' })], []);
    await expect(assertNoActiveRegistration('evt-1', 'other@example.com', none.db)).resolves.toBeUndefined();
  });
});
