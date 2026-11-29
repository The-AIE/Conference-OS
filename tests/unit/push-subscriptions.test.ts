/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  asPushSubscriptionDb,
  sendPushToEmail,
  upsertPushSubscription,
  validatePushSubscriptionInput,
  type PushSubscriptionDb,
} from '@/lib/push-subscriptions';
import { sendWebPush } from '@/lib/web-push';
import type { CommPreferenceDb } from '@/lib/comm-preferences';

vi.mock('@/lib/web-push', () => ({
  sendWebPush: vi.fn(async () => ({ success: true, statusCode: 201 })),
}));

function makePrefDb(optedIn = true): CommPreferenceDb {
  return {
    commPreference: {
      findUnique: vi.fn(async () => ({ optedIn })),
    },
  } as unknown as CommPreferenceDb;
}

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
      findUnique: vi.fn(async ({ where }) => rows.get(where.endpoint) ?? null),
      create: vi.fn(async ({ data }) => {
        const id = `ps_${rows.size + 1}`;
        const row = {
          id,
          endpoint: data.endpoint,
          p256dh: data.p256dh,
          auth: data.auth,
          email: data.email ?? null,
          clerkUserId: data.clerkUserId ?? null,
        };
        rows.set(data.endpoint, row);
        return { id, endpoint: data.endpoint };
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        const endpoint = where.endpoint as string;
        const existing = rows.get(endpoint);
        const owners = (where.OR as Array<Record<string, unknown>>) ?? [where];
        const owns = owners.some((owner) =>
          Object.entries(owner).every(([key, value]) => {
            if (key === 'endpoint') return existing?.endpoint === value;
            if (key === 'email') {
              return existing?.email === value;
            }
            return existing?.[key as 'clerkUserId'] === value;
          })
        );
        if (!existing || !owns) return { count: 0 };
        rows.set(endpoint, {
          ...existing,
          p256dh: data.p256dh,
          auth: data.auth,
          ...(data.email !== undefined ? { email: data.email } : {}),
          ...(data.clerkUserId !== undefined ? { clerkUserId: data.clerkUserId } : {}),
        });
        return { count: 1 };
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
    updateManyByNormalizedEmail: vi.fn(async ({ endpoint, email, requireUnlinked, data }) => {
      const existing = rows.get(endpoint);
      const owns =
        existing?.email?.trim().toLowerCase() === email.trim().toLowerCase() &&
        (!requireUnlinked || existing?.clerkUserId === null);
      if (!existing || !owns) return { count: 0 };
      rows.set(endpoint, {
        ...existing,
        p256dh: data.p256dh,
        auth: data.auth,
        email: data.email,
        ...(data.clerkUserId !== undefined ? { clerkUserId: data.clerkUserId } : {}),
      });
      return { count: 1 };
    }),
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

  it('accepts a normal-looking https push-service endpoint', () => {
    const result = validatePushSubscriptionInput({
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
      keys: { p256dh: 'abc', auth: 'def' },
    });
    expect(result.ok).toBe(true);
  });

  it('rejects a raw IP literal endpoint (SSRF hardening)', () => {
    const result = validatePushSubscriptionInput({
      endpoint: 'https://127.0.0.1/steal',
      keys: { p256dh: 'abc', auth: 'def' },
    });
    expect(result.ok).toBe(false);
  });

  it('rejects a localhost endpoint (SSRF hardening)', () => {
    const result = validatePushSubscriptionInput({
      endpoint: 'https://localhost/steal',
      keys: { p256dh: 'abc', auth: 'def' },
    });
    expect(result.ok).toBe(false);
  });

  it('rejects an .internal endpoint (SSRF hardening)', () => {
    const result = validatePushSubscriptionInput({
      endpoint: 'https://vault.internal/steal',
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

  it('does not let another Clerk user take over an existing endpoint', async () => {
    const { db, rows } = makeDb();
    await upsertPushSubscription(
      {
        endpoint: 'https://push.example/owned',
        keys: { p256dh: 'victim-p256dh', auth: 'victim-auth' },
        email: 'victim@example.com',
        clerkUserId: 'user_victim',
      },
      db
    );

    const result = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/owned',
        keys: { p256dh: 'attacker-p256dh', auth: 'attacker-auth' },
        email: 'attacker@example.com',
        clerkUserId: 'user_attacker',
      },
      db
    );

    expect(result).toEqual({ ok: false, reason: 'not_owner' });
    expect(rows.get('https://push.example/owned')).toMatchObject({
      p256dh: 'victim-p256dh',
      auth: 'victim-auth',
      email: 'victim@example.com',
      clerkUserId: 'user_victim',
    });
  });

  it('lets a preference-token identity refresh a Clerk-linked endpoint with the same email', async () => {
    const { db, rows } = makeDb();
    rows.set('https://push.example/clerk-linked', {
      id: 'ps_clerk_linked',
      endpoint: 'https://push.example/clerk-linked',
      p256dh: 'stale-p256dh',
      auth: 'stale-auth',
      email: 'owner@example.com',
      clerkUserId: 'user_owner',
    });

    const result = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/clerk-linked',
        keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
        email: 'OWNER@example.com',
      },
      db
    );

    expect(result).toEqual({ ok: true });
    expect(rows.get('https://push.example/clerk-linked')).toMatchObject({
      p256dh: 'fresh-p256dh',
      auth: 'fresh-auth',
      email: 'owner@example.com',
      clerkUserId: 'user_owner',
    });
  });

  it('does not rebind a Clerk-linked endpoint through another user with its email token', async () => {
    const { db, rows } = makeDb();
    rows.set('https://push.example/forwarded-token', {
      id: 'ps_forwarded_token',
      endpoint: 'https://push.example/forwarded-token',
      p256dh: 'stale-p256dh',
      auth: 'stale-auth',
      email: 'contact-c@example.com',
      clerkUserId: 'user_c',
    });

    const result = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/forwarded-token',
        keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
        email: 'contact-c@example.com',
        clerkUserId: 'user_a',
      },
      db
    );

    expect(result).toEqual({ ok: true });
    expect(rows.get('https://push.example/forwarded-token')).toMatchObject({
      p256dh: 'fresh-p256dh',
      auth: 'fresh-auth',
      email: 'contact-c@example.com',
      clerkUserId: 'user_c',
    });
  });

  it('does not replace a Clerk-owned row email with a forwarded-token email', async () => {
    const { db, rows } = makeDb();
    rows.set('https://push.example/clerk-forwarded-token', {
      id: 'ps_clerk_forwarded_token',
      endpoint: 'https://push.example/clerk-forwarded-token',
      p256dh: 'stale-p256dh',
      auth: 'stale-auth',
      email: 'owner@example.com',
      clerkUserId: 'user_owner',
    });

    const result = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/clerk-forwarded-token',
        keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
        email: 'forwarded@example.com',
        clerkUserId: 'user_owner',
        claimUnlinkedClerkId: false,
      },
      db
    );

    expect(result).toEqual({ ok: true });
    expect(rows.get('https://push.example/clerk-forwarded-token')).toMatchObject({
      p256dh: 'fresh-p256dh',
      auth: 'fresh-auth',
      email: 'owner@example.com',
      clerkUserId: 'user_owner',
    });
  });

  it('does not let a forwarded-token Clerk id claim an unlinked row and rewrite it later', async () => {
    const { db, rows } = makeDb();
    rows.set('https://push.example/unlinked-token', {
      id: 'ps_unlinked_token',
      endpoint: 'https://push.example/unlinked-token',
      p256dh: 'victim-p256dh',
      auth: 'victim-auth',
      email: 'victim@example.com',
      clerkUserId: null,
    });

    // resolveIdentity pairs a forwarded token email with the signed-in Clerk
    // id. Email ownership may refresh keys; it must not stamp that Clerk id.
    const claimed = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/unlinked-token',
        keys: { p256dh: 'attacker-p256dh', auth: 'attacker-auth' },
        email: 'victim@example.com',
        clerkUserId: 'user_attacker',
        claimUnlinkedClerkId: false,
      },
      db
    );

    expect(claimed).toEqual({ ok: true });
    expect(rows.get('https://push.example/unlinked-token')).toMatchObject({
      p256dh: 'attacker-p256dh',
      auth: 'attacker-auth',
      email: 'victim@example.com',
      clerkUserId: null,
    });

    const rewritten = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/unlinked-token',
        keys: { p256dh: 'rewritten-p256dh', auth: 'rewritten-auth' },
        email: 'attacker@example.com',
        clerkUserId: 'user_attacker',
      },
      db
    );

    expect(rewritten).toEqual({ ok: false, reason: 'not_owner' });
    expect(rows.get('https://push.example/unlinked-token')).toMatchObject({
      p256dh: 'attacker-p256dh',
      auth: 'attacker-auth',
      email: 'victim@example.com',
      clerkUserId: null,
    });
  });

  it('does not stamp a Clerk id onto an unlinked legacy email row', async () => {
    const { db, rows } = makeDb();
    rows.set('https://push.example/legacy-unlinked', {
      id: 'ps_legacy_unlinked',
      endpoint: 'https://push.example/legacy-unlinked',
      p256dh: 'victim-p256dh',
      auth: 'victim-auth',
      email: ' Victim@Example.com',
      clerkUserId: null,
    });

    const result = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/legacy-unlinked',
        keys: { p256dh: 'attacker-p256dh', auth: 'attacker-auth' },
        email: 'victim@example.com',
        clerkUserId: 'user_attacker',
        claimUnlinkedClerkId: false,
      },
      db
    );

    expect(result).toEqual({ ok: true });
    expect(rows.get('https://push.example/legacy-unlinked')).toMatchObject({
      p256dh: 'attacker-p256dh',
      auth: 'attacker-auth',
      email: 'victim@example.com',
      clerkUserId: null,
    });
  });

  it('lets the signed-in owner claim an unlinked row, including a legacy email', async () => {
    const { db, rows } = makeDb();
    rows.set('https://push.example/own-unlinked', {
      id: 'ps_own_unlinked',
      endpoint: 'https://push.example/own-unlinked',
      p256dh: 'stale-p256dh',
      auth: 'stale-auth',
      email: ' Owner@Example.com',
      clerkUserId: null,
    });

    const result = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/own-unlinked',
        keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
        email: 'owner@example.com',
        clerkUserId: 'user_owner',
        claimUnlinkedClerkId: true,
      },
      db
    );

    expect(result).toEqual({ ok: true });
    expect(rows.get('https://push.example/own-unlinked')).toMatchObject({
      p256dh: 'fresh-p256dh',
      auth: 'fresh-auth',
      email: 'owner@example.com',
      clerkUserId: 'user_owner',
    });
  });

  it('uses the same claim default for an unlinked update and a create', async () => {
    const { db, rows } = makeDb();
    rows.set('https://push.example/default-update', {
      id: 'ps_default_update',
      endpoint: 'https://push.example/default-update',
      p256dh: 'stale-p256dh',
      auth: 'stale-auth',
      email: 'owner@example.com',
      clerkUserId: null,
    });

    const input = {
      keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
      email: 'owner@example.com',
      clerkUserId: 'user_owner',
    };
    const updated = await upsertPushSubscription(
      { endpoint: 'https://push.example/default-update', ...input },
      db
    );
    const created = await upsertPushSubscription(
      { endpoint: 'https://push.example/default-create', ...input },
      db
    );

    expect(updated).toEqual({ ok: true });
    expect(created).toEqual({ ok: true });
    expect(rows.get('https://push.example/default-update')?.clerkUserId).toBe(
      'user_owner'
    );
    expect(rows.get('https://push.example/default-create')?.clerkUserId).toBe(
      'user_owner'
    );
  });

  it('keeps a Clerk id on a row created by a caller with no email', async () => {
    const { db, rows } = makeDb();

    const result = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/clerk-only-create',
        keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
        clerkUserId: 'user_clerk_only',
        claimUnlinkedClerkId: false,
      },
      db
    );

    expect(result).toEqual({ ok: true });
    expect(rows.get('https://push.example/clerk-only-create')).toMatchObject({
      email: null,
      clerkUserId: 'user_clerk_only',
    });
  });

  it('refreshes a Clerk-owned row without an email and does not clear or match an empty email', async () => {
    const { db, rows } = makeDb();
    rows.set('https://push.example/clerk-only-refresh', {
      id: 'ps_clerk_only_refresh',
      endpoint: 'https://push.example/clerk-only-refresh',
      p256dh: 'stale-p256dh',
      auth: 'stale-auth',
      email: 'stored@example.com',
      clerkUserId: 'user_clerk_only',
    });
    rows.set('https://push.example/empty-email-row', {
      id: 'ps_empty_email_row',
      endpoint: 'https://push.example/empty-email-row',
      p256dh: 'owner-p256dh',
      auth: 'owner-auth',
      email: '',
      clerkUserId: null,
    });

    const refreshed = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/clerk-only-refresh',
        keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
        clerkUserId: 'user_clerk_only',
      },
      db
    );
    const empty = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/empty-email-row',
        keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
        clerkUserId: 'user_clerk_only',
      },
      db
    );

    expect(refreshed).toEqual({ ok: true });
    expect(rows.get('https://push.example/clerk-only-refresh')).toMatchObject({
      p256dh: 'fresh-p256dh',
      auth: 'fresh-auth',
      email: 'stored@example.com',
      clerkUserId: 'user_clerk_only',
    });
    expect(empty).toEqual({ ok: false, reason: 'not_owner' });
    expect(rows.get('https://push.example/empty-email-row')).toMatchObject({
      p256dh: 'owner-p256dh',
      auth: 'owner-auth',
      email: '',
      clerkUserId: null,
    });
  });

  it('does not store a forwarded-token Clerk id on a newly created row', async () => {
    const { db, rows } = makeDb();

    const result = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/new-token',
        keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
        email: 'victim@example.com',
        clerkUserId: 'user_attacker',
        claimUnlinkedClerkId: false,
      },
      db
    );

    expect(result).toEqual({ ok: true });
    expect(rows.get('https://push.example/new-token')).toMatchObject({
      email: 'victim@example.com',
      clerkUserId: null,
    });
  });

  it('matches a stored owner email case- and whitespace-insensitively', async () => {
    const { db, rows } = makeDb();
    rows.set('https://push.example/legacy-email', {
      id: 'ps_legacy_email',
      endpoint: 'https://push.example/legacy-email',
      p256dh: 'stale-p256dh',
      auth: 'stale-auth',
      email: ' Owner@Example.com',
      clerkUserId: 'user_owner',
    });

    const result = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/legacy-email',
        keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
        email: 'owner@example.com',
      },
      db
    );

    expect(result).toEqual({ ok: true });
    expect(rows.get('https://push.example/legacy-email')).toMatchObject({
      p256dh: 'fresh-p256dh',
      auth: 'fresh-auth',
      clerkUserId: 'user_owner',
    });
  });

  it('refuses a preference-token identity with a different email', async () => {
    const { db, rows } = makeDb();
    rows.set('https://push.example/clerk-linked', {
      id: 'ps_clerk_linked',
      endpoint: 'https://push.example/clerk-linked',
      p256dh: 'owner-p256dh',
      auth: 'owner-auth',
      email: 'owner@example.com',
      clerkUserId: 'user_owner',
    });

    const result = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/clerk-linked',
        keys: { p256dh: 'attacker-p256dh', auth: 'attacker-auth' },
        email: 'attacker@example.com',
      },
      db
    );

    expect(result).toEqual({ ok: false, reason: 'not_owner' });
    expect(rows.get('https://push.example/clerk-linked')).toMatchObject({
      p256dh: 'owner-p256dh',
      auth: 'owner-auth',
      email: 'owner@example.com',
      clerkUserId: 'user_owner',
    });
  });

  it.each([
    ['null', null],
    ['empty', ''],
  ])('does not treat a %s email or the endpoint alone as ownership', async (_label, email) => {
    const { db, rows } = makeDb();
    rows.set('https://push.example/no-email-owner', {
      id: 'ps_no_email_owner',
      endpoint: 'https://push.example/no-email-owner',
      p256dh: 'owner-p256dh',
      auth: 'owner-auth',
      email,
      clerkUserId: null,
    });

    const result = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/no-email-owner',
        keys: { p256dh: 'replacement-p256dh', auth: 'replacement-auth' },
      },
      db
    );

    expect(result).toEqual({ ok: false, reason: 'not_owner' });
    expect(rows.get('https://push.example/no-email-owner')).toMatchObject({
      p256dh: 'owner-p256dh',
      auth: 'owner-auth',
      clerkUserId: null,
    });
  });

  it('updates a same-owner endpoint created before the ownership lookup', async () => {
    const { db, rows } = makeDb();
    vi.mocked(db.pushSubscription.findUnique).mockImplementationOnce(
      async ({ where }) => {
        rows.set(where.endpoint, {
          id: 'ps_same_owner',
          endpoint: where.endpoint,
          p256dh: 'stale-p256dh',
          auth: 'stale-auth',
          email: 'attendee@example.com',
          clerkUserId: 'user_attendee',
        });
        return rows.get(where.endpoint) ?? null;
      }
    );

    const result = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/raced-before-lookup',
        keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
        email: 'attendee@example.com',
        clerkUserId: 'user_attendee',
      },
      db
    );

    expect(result).toEqual({ ok: true });
    expect(rows.get('https://push.example/raced-before-lookup')).toMatchObject({
      p256dh: 'fresh-p256dh',
      auth: 'fresh-auth',
      email: 'attendee@example.com',
      clerkUserId: 'user_attendee',
    });
  });

  it('creates the subscription when the row found at lookup vanishes before retry', async () => {
    const { db, rows } = makeDb();
    vi.mocked(db.pushSubscription.findUnique).mockImplementationOnce(
      async ({ where }) => {
        rows.set(where.endpoint, {
          id: 'ps_vanished',
          endpoint: where.endpoint,
          p256dh: 'stale-p256dh',
          auth: 'stale-auth',
          email: 'attendee@example.com',
          clerkUserId: 'user_attendee',
        });
        const vanished = rows.get(where.endpoint) ?? null;
        rows.delete(where.endpoint);
        return vanished;
      }
    );

    const result = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/vanished-before-retry',
        keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
        email: 'attendee@example.com',
        clerkUserId: 'user_attendee',
      },
      db
    );

    expect(result).toEqual({ ok: true });
    expect(rows.get('https://push.example/vanished-before-retry')).toMatchObject({
      p256dh: 'fresh-p256dh',
      auth: 'fresh-auth',
      email: 'attendee@example.com',
      clerkUserId: 'user_attendee',
    });
  });

  it('does not overwrite another owner that wins a concurrent create', async () => {
    const { db, rows } = makeDb();
    vi.mocked(db.pushSubscription.create).mockImplementationOnce(async ({ data }) => {
      rows.set(data.endpoint, {
        id: 'ps_victim',
        endpoint: data.endpoint,
        p256dh: 'victim-p256dh',
        auth: 'victim-auth',
        email: 'victim@example.com',
        clerkUserId: 'user_victim',
      });
      throw { code: 'P2002' };
    });

    const result = await upsertPushSubscription(
      {
        endpoint: 'https://push.example/raced',
        keys: { p256dh: 'attacker-p256dh', auth: 'attacker-auth' },
        email: 'attacker@example.com',
        clerkUserId: 'user_attacker',
      },
      db
    );

    expect(result).toEqual({ ok: false, reason: 'not_owner' });
    expect(rows.get('https://push.example/raced')).toMatchObject({
      p256dh: 'victim-p256dh',
      auth: 'victim-auth',
      email: 'victim@example.com',
      clerkUserId: 'user_victim',
    });
  });

  it('refreshes keys when a same-owner row appears between create and the second lookup', async () => {
    const { db, rows } = makeDb();
    const endpoint = 'https://push.example/same-owner-after-create';
    let createAttempted = false;

    vi.mocked(db.pushSubscription.findUnique).mockImplementation(async ({ where }) => {
      if (!createAttempted) return null;
      if (!rows.has(where.endpoint)) {
        rows.set(where.endpoint, {
          id: 'ps_same_owner_late',
          endpoint: where.endpoint,
          p256dh: 'stale-p256dh',
          auth: 'stale-auth',
          email: 'attendee@example.com',
          clerkUserId: 'user_attendee',
        });
      }
      return rows.get(where.endpoint) ?? null;
    });
    vi.mocked(db.pushSubscription.create).mockImplementation(async () => {
      createAttempted = true;
      throw { code: 'P2002' };
    });

    const result = await upsertPushSubscription(
      {
        endpoint,
        keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
        email: 'attendee@example.com',
        clerkUserId: 'user_attendee',
      },
      db
    );

    expect(result).toEqual({ ok: true });
    expect(rows.get(endpoint)).toMatchObject({
      p256dh: 'fresh-p256dh',
      auth: 'fresh-auth',
      email: 'attendee@example.com',
      clerkUserId: 'user_attendee',
    });
  });

  it('retries create when the P2002 conflict row has vanished', async () => {
    const { db, rows } = makeDb();
    const endpoint = 'https://push.example/p2002-vanished';
    let creates = 0;
    vi.mocked(db.pushSubscription.create).mockImplementation(async ({ data }) => {
      creates += 1;
      if (creates === 1) throw { code: 'P2002' };
      const row = {
        id: 'ps_retried',
        endpoint: data.endpoint,
        p256dh: data.p256dh,
        auth: data.auth,
        email: data.email ?? null,
        clerkUserId: data.clerkUserId ?? null,
      };
      rows.set(data.endpoint, row);
      return { id: row.id, endpoint: data.endpoint };
    });

    const result = await upsertPushSubscription(
      {
        endpoint,
        keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
        email: 'attendee@example.com',
        clerkUserId: 'user_attendee',
      },
      db
    );

    expect(result).toEqual({ ok: true });
    expect(creates).toBe(2);
    expect(rows.get(endpoint)).toMatchObject({
      p256dh: 'fresh-p256dh',
      auth: 'fresh-auth',
      email: 'attendee@example.com',
      clerkUserId: 'user_attendee',
    });
  });

  it('returns a real failure when a create conflict stays unresolved', async () => {
    const { db, rows } = makeDb();
    const endpoint = 'https://push.example/unresolved-create';
    vi.mocked(db.pushSubscription.create).mockImplementation(async () => {
      throw { code: 'P2002' };
    });
    vi.mocked(db.pushSubscription.findUnique).mockResolvedValue(null);

    const result = await upsertPushSubscription(
      {
        endpoint,
        keys: { p256dh: 'fresh-p256dh', auth: 'fresh-auth' },
        email: 'attendee@example.com',
        clerkUserId: 'user_attendee',
      },
      db
    );

    expect(result).toEqual({
      ok: false,
      error: 'Push subscription could not be saved',
    });
    expect(result).not.toHaveProperty('reason');
    expect(db.pushSubscription.create).toHaveBeenCalledTimes(3);
    expect(rows.has(endpoint)).toBe(false);
  });
});

describe('asPushSubscriptionDb normalized email fallback', () => {
  it('writes updatedAt in UTC, matching Prisma DateTime storage', async () => {
    const executeRaw = vi.fn(async () => 1);
    const db = asPushSubscriptionDb({
      $executeRaw: executeRaw,
      pushSubscription: {},
    } as never);

    await db.updateManyByNormalizedEmail({
      endpoint: 'https://push.example/legacy',
      email: 'owner@example.com',
      requireUnlinked: false,
      data: {
        p256dh: 'p',
        auth: 'a',
        email: 'owner@example.com',
        registrationId: null,
        userAgent: null,
        expirationTime: null,
      },
    });

    const calls = executeRaw.mock.calls as unknown as Array<[{ strings: string[] }]>;
    expect(calls).toHaveLength(1);
    const text = calls[0][0].strings.join(' ');
    expect(text).toContain("(now() AT TIME ZONE 'UTC')");
    expect(text).not.toContain('CURRENT_TIMESTAMP');
  });
});

describe('sendPushToEmail (#74)', () => {
  beforeEach(() => {
    vi.mocked(sendWebPush).mockReset();
  });

  it('sends to every subscription for the email in parallel, not serially', async () => {
    const { db } = makeDb();
    await upsertPushSubscription(
      { endpoint: 'https://push.example/1', keys: { p256dh: 'p1', auth: 'a1' }, email: 'a@b.com' },
      db
    );
    await upsertPushSubscription(
      { endpoint: 'https://push.example/2', keys: { p256dh: 'p2', auth: 'a2' }, email: 'a@b.com' },
      db
    );

    // Deferred promises, so this genuinely distinguishes parallel from
    // serial: a serial `for` loop awaiting each send in turn would never
    // even START the second send while the first is still pending — this
    // asserts it DOES start, before either one is allowed to resolve.
    const started: string[] = [];
    const releasers = new Map<string, () => void>();
    vi.mocked(sendWebPush).mockImplementation(async (sub) => {
      started.push(sub.endpoint);
      await new Promise<void>((resolve) => {
        releasers.set(sub.endpoint, resolve);
      });
      return { success: true, statusCode: 201 };
    });

    const pending = sendPushToEmail(
      'a@b.com',
      { title: 'x' },
      { pushDb: db, prefDb: makePrefDb() }
    );

    // Give both mocked sends a chance to start (their sync prefix runs
    // before either awaits its own release) before releasing either one.
    await vi.waitFor(() => expect(started).toHaveLength(2));
    expect(started).toContain('https://push.example/1');
    expect(started).toContain('https://push.example/2');

    releasers.get('https://push.example/1')?.();
    releasers.get('https://push.example/2')?.();
    const result = await pending;

    expect(result.attempted).toBe(2);
    expect(result.sent).toBe(2);
  });

  it('deletes gone subscriptions and still counts the surviving one as sent', async () => {
    const { db, rows } = makeDb();
    await upsertPushSubscription(
      { endpoint: 'https://push.example/gone', keys: { p256dh: 'p1', auth: 'a1' }, email: 'a@b.com' },
      db
    );
    await upsertPushSubscription(
      { endpoint: 'https://push.example/ok', keys: { p256dh: 'p2', auth: 'a2' }, email: 'a@b.com' },
      db
    );

    vi.mocked(sendWebPush).mockImplementation(async (sub) => {
      if (sub.endpoint === 'https://push.example/gone') {
        return { success: false, gone: true, error: 'Gone' };
      }
      return { success: true, statusCode: 201 };
    });

    const result = await sendPushToEmail(
      'a@b.com',
      { title: 'x' },
      { pushDb: db, prefDb: makePrefDb() }
    );

    expect(result.attempted).toBe(2);
    expect(result.sent).toBe(1);
    expect(rows.has('https://push.example/gone')).toBe(false);
    expect(rows.has('https://push.example/ok')).toBe(true);
  });

  it('reports skippedPreference and never queries subscriptions when opted out', async () => {
    const { db } = makeDb();
    await upsertPushSubscription(
      { endpoint: 'https://push.example/3', keys: { p256dh: 'p', auth: 'a' }, email: 'a@b.com' },
      db
    );

    const result = await sendPushToEmail(
      'a@b.com',
      { title: 'x' },
      { pushDb: db, prefDb: makePrefDb(false) }
    );

    expect(result.skippedPreference).toBe(true);
    expect(result.attempted).toBe(0);
    expect(sendWebPush).not.toHaveBeenCalled();
  });
});
