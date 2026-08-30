/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applySmsStart,
  applySmsStop,
  canSend,
  evaluateCanSend,
  getOptedOutEmails,
  getPreferenceMatrix,
  isSmsStartBody,
  isSmsStopBody,
  issuePreferenceToken,
  normalizeCommEmail,
  upsertCommPreference,
  verifyPreferenceToken,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';

type Row = {
  email: string;
  channel: string;
  category: string;
  optedIn: boolean;
  phone?: string | null;
  clerkUserId?: string | null;
};

function makeDb(seed: Row[] = []) {
  const rows: Row[] = seed.map((r) => ({ ...r }));

  const db: CommPreferenceDb = {
    commPreference: {
      findUnique: vi.fn(async ({ where }) => {
        const key = where.email_channel_category;
        const found = rows.find(
          (r) =>
            r.email === key.email &&
            r.channel === key.channel &&
            r.category === key.category
        );
        return found
          ? {
              optedIn: found.optedIn,
              phone: found.phone ?? null,
              clerkUserId: found.clerkUserId ?? null,
            }
          : null;
      }),
      findMany: vi.fn(async ({ where }) => {
        return rows.filter((r) => {
          if (where.email && typeof where.email === 'object' && 'in' in where.email) {
            const list = where.email.in as string[];
            if (!list.includes(r.email)) return false;
          } else if (typeof where.email === 'string' && r.email !== where.email) {
            return false;
          }
          if (typeof where.channel === 'string' && r.channel !== where.channel) {
            return false;
          }
          if (typeof where.category === 'string' && r.category !== where.category) {
            return false;
          }
          if (
            where.category &&
            typeof where.category === 'object' &&
            'in' in where.category
          ) {
            const list = where.category.in as string[];
            if (!list.includes(r.category)) return false;
          }
          if (where.optedIn === false && r.optedIn !== false) return false;
          if (typeof where.phone === 'string' && r.phone !== where.phone) {
            return false;
          }
          return true;
        });
      }),
      upsert: vi.fn(async ({ where, create, update }) => {
        const key = where.email_channel_category;
        const idx = rows.findIndex(
          (r) =>
            r.email === key.email &&
            r.channel === key.channel &&
            r.category === key.category
        );
        if (idx >= 0) {
          rows[idx] = {
            ...rows[idx],
            optedIn: update.optedIn,
            phone:
              update.phone !== undefined ? update.phone : rows[idx].phone,
            clerkUserId:
              update.clerkUserId !== undefined
                ? update.clerkUserId
                : rows[idx].clerkUserId,
          };
          return rows[idx];
        }
        const created: Row = {
          email: create.email,
          channel: create.channel,
          category: create.category,
          optedIn: create.optedIn,
          phone: create.phone ?? null,
          clerkUserId: create.clerkUserId ?? null,
        };
        rows.push(created);
        return created;
      }),
    },
    registration: {
      findMany: vi.fn(async ({ where }) => {
        const phoneIn =
          where.phone &&
          typeof where.phone === 'object' &&
          'in' in where.phone
            ? (where.phone.in as string[])
            : [];
        // Seed registrations for STOP tests via closure mutation below.
        return regs.filter((reg) =>
          phoneIn.length ? phoneIn.includes(reg.phone ?? '') : true
        );
      }),
    },
  };

  const regs: Array<{ email: string; phone: string | null }> = [];

  return {
    db,
    rows,
    regs,
    seedReg(email: string, phone: string) {
      regs.push({ email, phone });
    },
  };
}

describe('evaluateCanSend / canSend', () => {
  it('transactional is always allowed even when stored optedOut', async () => {
    expect(evaluateCanSend('transactional', false)).toBe(true);
    expect(evaluateCanSend('transactional', null)).toBe(true);

    const { db } = makeDb([
      {
        email: 'ada@example.com',
        channel: 'email',
        category: 'transactional',
        optedIn: false,
      },
    ]);
    await expect(
      canSend('ada@example.com', 'email', 'transactional', db)
    ).resolves.toBe(true);
  });

  it('defaults to opted-in when no preference row exists', async () => {
    const { db } = makeDb();
    await expect(
      canSend('ada@example.com', 'email', 'marketing', db)
    ).resolves.toBe(true);
    await expect(
      canSend('ada@example.com', 'sms', 'event_updates', db)
    ).resolves.toBe(true);
  });

  it('respects opt-out per channel and category', async () => {
    const { db } = makeDb([
      {
        email: 'ada@example.com',
        channel: 'email',
        category: 'marketing',
        optedIn: false,
      },
      {
        email: 'ada@example.com',
        channel: 'sms',
        category: 'event_updates',
        optedIn: false,
      },
      {
        email: 'ada@example.com',
        channel: 'email',
        category: 'event_updates',
        optedIn: true,
      },
    ]);

    await expect(
      canSend('ada@example.com', 'email', 'marketing', db)
    ).resolves.toBe(false);
    await expect(
      canSend('ada@example.com', 'sms', 'event_updates', db)
    ).resolves.toBe(false);
    // Other channel/category still allowed
    await expect(
      canSend('ada@example.com', 'email', 'event_updates', db)
    ).resolves.toBe(true);
    await expect(
      canSend('ada@example.com', 'sms', 'marketing', db)
    ).resolves.toBe(true);
  });

  it('normalizes email case for lookups', async () => {
    const { db } = makeDb([
      {
        email: 'ada@example.com',
        channel: 'email',
        category: 'community',
        optedIn: false,
      },
    ]);
    await expect(
      canSend('Ada@Example.com', 'email', 'community', db)
    ).resolves.toBe(false);
    expect(normalizeCommEmail('  Ada@Example.com ')).toBe('ada@example.com');
  });

  it('getOptedOutEmails returns only explicit opt-outs for channel+category', async () => {
    const { db } = makeDb([
      {
        email: 'a@example.com',
        channel: 'email',
        category: 'event_updates',
        optedIn: false,
      },
      {
        email: 'b@example.com',
        channel: 'email',
        category: 'event_updates',
        optedIn: true,
      },
      {
        email: 'c@example.com',
        channel: 'sms',
        category: 'event_updates',
        optedIn: false,
      },
    ]);

    const set = await getOptedOutEmails(
      ['a@example.com', 'b@example.com', 'c@example.com'],
      'email',
      'event_updates',
      db
    );
    expect([...set]).toEqual(['a@example.com']);

    const transactional = await getOptedOutEmails(
      ['a@example.com'],
      'email',
      'transactional',
      db
    );
    expect(transactional.size).toBe(0);
  });
});

describe('upsertCommPreference', () => {
  it('upserts on the unique [email, channel, category] key', async () => {
    const { db, rows } = makeDb();

    await expect(
      upsertCommPreference(
        {
          email: 'Ada@Example.com',
          channel: 'email',
          category: 'marketing',
          optedIn: false,
        },
        db
      )
    ).resolves.toEqual({ ok: true });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      email: 'ada@example.com',
      channel: 'email',
      category: 'marketing',
      optedIn: false,
    });

    await upsertCommPreference(
      {
        email: 'ada@example.com',
        channel: 'email',
        category: 'marketing',
        optedIn: true,
        phone: '+19195550123',
      },
      db
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      optedIn: true,
      phone: '+19195550123',
    });
    expect(db.commPreference.upsert).toHaveBeenCalledTimes(2);
  });

  it('forces transactional optedIn=true', async () => {
    const { db, rows } = makeDb();
    await upsertCommPreference(
      {
        email: 'ada@example.com',
        channel: 'email',
        category: 'transactional',
        optedIn: false,
      },
      db
    );
    expect(rows[0]?.optedIn).toBe(true);
  });

  it('builds a full matrix with defaults', async () => {
    const { db } = makeDb([
      {
        email: 'ada@example.com',
        channel: 'sms',
        category: 'marketing',
        optedIn: false,
        phone: '+15551212',
      },
    ]);
    const matrix = await getPreferenceMatrix('ada@example.com', db);
    expect(matrix?.email).toBe('ada@example.com');
    expect(matrix?.phone).toBe('+15551212');
    expect(matrix?.cells).toHaveLength(12); // 3 channels × 4 categories
    const smsMarketing = matrix?.cells.find(
      (c) => c.channel === 'sms' && c.category === 'marketing'
    );
    expect(smsMarketing).toMatchObject({
      optedIn: false,
      isDefault: false,
    });
    const emailMarketing = matrix?.cells.find(
      (c) => c.channel === 'email' && c.category === 'marketing'
    );
    expect(emailMarketing).toMatchObject({
      optedIn: true,
      isDefault: true,
    });
  });
});

describe('SMS STOP handler', () => {
  it('recognizes STOP keyword variants', () => {
    expect(isSmsStopBody('STOP')).toBe(true);
    expect(isSmsStopBody(' stop ')).toBe(true);
    expect(isSmsStopBody('Unsubscribe')).toBe(true);
    expect(isSmsStopBody('cancel')).toBe(true);
    expect(isSmsStopBody('quit')).toBe(true);
    expect(isSmsStopBody('STOP!')).toBe(true);
    expect(isSmsStopBody('hello')).toBe(false);
    expect(isSmsStopBody('')).toBe(false);
  });

  it('sets sms marketing and event_updates optedIn=false for the phone', async () => {
    const store = makeDb();
    store.seedReg('ada@example.com', '+19195550123');

    const result = await applySmsStop('+1 (919) 555-0123', store.db);
    expect(result.ok).toBe(true);
    expect(result.phone).toBe('+19195550123');
    expect(result.emailsUpdated).toContain('ada@example.com');

    await expect(
      canSend('ada@example.com', 'sms', 'marketing', store.db)
    ).resolves.toBe(false);
    await expect(
      canSend('ada@example.com', 'sms', 'event_updates', store.db)
    ).resolves.toBe(false);
    // Email channel untouched; transactional always on
    await expect(
      canSend('ada@example.com', 'email', 'marketing', store.db)
    ).resolves.toBe(true);
    await expect(
      canSend('ada@example.com', 'sms', 'transactional', store.db)
    ).resolves.toBe(true);
  });

  it('is graceful when phone cannot be normalized', async () => {
    const { db } = makeDb();
    const result = await applySmsStop('not-a-phone', db);
    expect(result.ok).toBe(false);
    expect(result.emailsUpdated).toEqual([]);
  });
});

describe('SMS START/UNSTOP handler', () => {
  it('recognizes START and UNSTOP, not YES or STOP', () => {
    expect(isSmsStartBody('START')).toBe(true);
    expect(isSmsStartBody(' start ')).toBe(true);
    expect(isSmsStartBody('UNSTOP')).toBe(true);
    expect(isSmsStartBody('unstop!')).toBe(true);
    expect(isSmsStartBody('YES')).toBe(false);
    expect(isSmsStartBody('STOP')).toBe(false);
    expect(isSmsStartBody('hello')).toBe(false);
  });

  it('restores sms marketing and event_updates optedIn=true after STOP', async () => {
    const store = makeDb();
    store.seedReg('ada@example.com', '+19195550123');

    await applySmsStop('+1 (919) 555-0123', store.db);
    await expect(
      canSend('ada@example.com', 'sms', 'marketing', store.db)
    ).resolves.toBe(false);

    const result = await applySmsStart('+1 (919) 555-0123', store.db);
    expect(result.ok).toBe(true);
    expect(result.emailsUpdated).toContain('ada@example.com');
    await expect(
      canSend('ada@example.com', 'sms', 'marketing', store.db)
    ).resolves.toBe(true);
    await expect(
      canSend('ada@example.com', 'sms', 'event_updates', store.db)
    ).resolves.toBe(true);
  });
});

describe('preference tokens', () => {
  const ENV_KEY = 'COMM_PREFERENCE_TOKEN_SECRET';
  const previous = process.env[ENV_KEY];

  beforeEach(() => {
    process.env[ENV_KEY] = 'test-preference-secret-for-unit-tests';
  });

  afterEach(() => {
    if (previous === undefined) delete process.env[ENV_KEY];
    else process.env[ENV_KEY] = previous;
  });

  it('round-trips a signed token for an email', () => {
    const token = issuePreferenceToken('Ada@Example.com');
    expect(token).toBeTruthy();
    expect(verifyPreferenceToken(token!)).toEqual({
      email: 'ada@example.com',
    });
    expect(verifyPreferenceToken('tampered.' + token!.split('.')[1])).toBeNull();
  });

  it('rejects expired tokens', () => {
    // Issue at epoch so exp (epoch + 90d) is far in the past relative to now
    const old = issuePreferenceToken('ada@example.com', new Date(0));
    expect(old).toBeTruthy();
    expect(verifyPreferenceToken(old!)).toBeNull();
  });
});
