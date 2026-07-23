/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  deletePushSubscriptionByEndpoint,
  upsertPushSubscription,
  validatePushSubscriptionInput,
  type PushSubscriptionDb,
} from '@/lib/push-subscriptions';

function makeDb() {
  const rows = new Map<
    string,
    {
      id: string;
      endpoint: string;
      p256dh: string;
      auth: string;
      email: string | null;
      clerkUserId: string | null;
    }
  >();

  const db: PushSubscriptionDb = {
    pushSubscription: {
      upsert: vi.fn(async ({ where, create, update }) => {
        const existing = rows.get(where.endpoint);
        if (existing) {
          const next = {
            ...existing,
            p256dh: update.p256dh,
            auth: update.auth,
            email: update.email ?? existing.email,
            clerkUserId: update.clerkUserId ?? existing.clerkUserId,
          };
          rows.set(where.endpoint, next);
          return { id: next.id, endpoint: next.endpoint };
        }
        const id = `ps_${rows.size + 1}`;
        const row = {
          id,
          endpoint: create.endpoint,
          p256dh: create.p256dh,
          auth: create.auth,
          email: create.email ?? null,
          clerkUserId: create.clerkUserId ?? null,
        };
        rows.set(create.endpoint, row);
        return { id, endpoint: create.endpoint };
      }),
      deleteMany: vi.fn(async ({ where }) => {
        if (where.endpoint && rows.has(where.endpoint)) {
          rows.delete(where.endpoint);
          return { count: 1 };
        }
        return { count: 0 };
      }),
      findMany: vi.fn(async ({ where }) => {
        return [...rows.values()].filter((r) => {
          if (where.email && r.email !== where.email) return false;
          return true;
        });
      }),
      delete: vi.fn(async ({ where }) => {
        rows.delete(where.endpoint);
      }),
    },
  };

  return { db, rows };
}

describe('push-subscriptions (#74)', () => {
  it('rejects non-https endpoints', () => {
    const result = validatePushSubscriptionInput({
      endpoint: 'http://insecure.example/push',
      keys: { p256dh: 'abc', auth: 'def' },
    });
    expect(result.ok).toBe(false);
  });

  it('upserts by endpoint', async () => {
    const { db, rows } = makeDb();
    const first = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/a',
        keys: { p256dh: 'p1', auth: 'a1' },
        email: 'Attendee@Example.com',
      },
      db
    );
    expect(first.ok).toBe(true);
    expect(rows.size).toBe(1);
    expect([...rows.values()][0].email).toBe('attendee@example.com');

    const second = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/a',
        keys: { p256dh: 'p2', auth: 'a2' },
        email: 'attendee@example.com',
      },
      db
    );
    expect(second.ok).toBe(true);
    expect(rows.size).toBe(1);
    expect([...rows.values()][0].p256dh).toBe('p2');
  });

  it('deletes by endpoint', async () => {
    const { db } = makeDb();
    await upsertPushSubscription(
      {
        endpoint: 'https://push.example/b',
        keys: { p256dh: 'p', auth: 'a' },
        email: 'a@b.com',
      },
      db
    );
    const count = await deletePushSubscriptionByEndpoint(
      'https://push.example/b',
      db
    );
    expect(count).toBe(1);
  });
});
