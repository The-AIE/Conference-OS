/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  captureCommunityOptInAfterRegistration,
  COMMUNITY_INVITE_CATEGORY,
  COMMUNITY_INVITE_CHANNEL,
  hasExplicitCommunityInviteConsent,
} from '@/lib/community-opt-in';
import type { CommPreferenceDb } from '@/lib/comm-preferences';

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
  const upsert = vi.fn(
    async ({
      where,
      create,
      update,
    }: {
      where: {
        email_channel_category: {
          email: string;
          channel: string;
          category: string;
        };
      };
      create: Row;
      update: Partial<Row>;
    }) => {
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
          optedIn: update.optedIn ?? rows[idx].optedIn,
          phone:
            update.phone !== undefined ? update.phone : rows[idx].phone,
          clerkUserId:
            update.clerkUserId !== undefined
              ? update.clerkUserId
              : rows[idx].clerkUserId,
        };
        return rows[idx];
      }
      rows.push({ ...create });
      return create;
    }
  );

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
      findMany: vi.fn(async () => rows),
      upsert,
    },
  };

  return { db, rows, upsert };
}

describe('hasExplicitCommunityInviteConsent', () => {
  it('is fail-closed: missing row → false', async () => {
    const { db } = makeDb();
    await expect(
      hasExplicitCommunityInviteConsent('ada@example.com', db)
    ).resolves.toBe(false);
  });

  it('is fail-closed: optedIn false → false', async () => {
    const { db } = makeDb([
      {
        email: 'ada@example.com',
        channel: COMMUNITY_INVITE_CHANNEL,
        category: COMMUNITY_INVITE_CATEGORY,
        optedIn: false,
      },
    ]);
    await expect(
      hasExplicitCommunityInviteConsent('ada@example.com', db)
    ).resolves.toBe(false);
  });

  it('returns true only for explicit email×community optedIn true', async () => {
    const { db } = makeDb([
      {
        email: 'ada@example.com',
        channel: COMMUNITY_INVITE_CHANNEL,
        category: COMMUNITY_INVITE_CATEGORY,
        optedIn: true,
      },
    ]);
    await expect(
      hasExplicitCommunityInviteConsent('ada@example.com', db)
    ).resolves.toBe(true);
    // Wrong channel does not count
    await expect(
      hasExplicitCommunityInviteConsent('other@example.com', db)
    ).resolves.toBe(false);
  });

  it('normalizes email case', async () => {
    const { db } = makeDb([
      {
        email: 'ada@example.com',
        channel: 'email',
        category: 'community',
        optedIn: true,
      },
    ]);
    await expect(
      hasExplicitCommunityInviteConsent('  Ada@Example.com ', db)
    ).resolves.toBe(true);
  });

  it('rejects invalid email', async () => {
    const { db } = makeDb();
    await expect(hasExplicitCommunityInviteConsent('', db)).resolves.toBe(
      false
    );
    await expect(
      hasExplicitCommunityInviteConsent('not-an-email', db)
    ).resolves.toBe(false);
  });
});

describe('captureCommunityOptInAfterRegistration', () => {
  it('checked path: upserts email×community optedIn true (invite may proceed)', async () => {
    const { db, rows, upsert } = makeDb();

    const result = await captureCommunityOptInAfterRegistration({
      attendeeEmail: 'Ada@Example.com',
      communityInviteConsent: true,
      phone: '+19195550123',
      clerkUserId: 'user_1',
      db,
    });

    expect(result).toEqual({ written: true });
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(rows).toEqual([
      {
        email: 'ada@example.com',
        channel: 'email',
        category: 'community',
        optedIn: true,
        phone: '+19195550123',
        clerkUserId: 'user_1',
      },
    ]);
    await expect(
      hasExplicitCommunityInviteConsent('ada@example.com', db)
    ).resolves.toBe(true);
  });

  it('unchecked path: leaves no row (fail-closed / opted_out skip)', async () => {
    const { db, rows, upsert } = makeDb();

    const result = await captureCommunityOptInAfterRegistration({
      attendeeEmail: 'ada@example.com',
      communityInviteConsent: false,
      db,
    });

    expect(result).toEqual({ written: false });
    expect(upsert).not.toHaveBeenCalled();
    expect(rows).toEqual([]);
    await expect(
      hasExplicitCommunityInviteConsent('ada@example.com', db)
    ).resolves.toBe(false);
  });

  it('undefined / null consent is not silent opt-in', async () => {
    const { db, upsert } = makeDb();

    await expect(
      captureCommunityOptInAfterRegistration({
        attendeeEmail: 'ada@example.com',
        communityInviteConsent: undefined,
        db,
      })
    ).resolves.toEqual({ written: false });

    await expect(
      captureCommunityOptInAfterRegistration({
        attendeeEmail: 'ada@example.com',
        communityInviteConsent: null,
        db,
      })
    ).resolves.toEqual({ written: false });

    expect(upsert).not.toHaveBeenCalled();
  });

  it('does not write on invalid email even when checked', async () => {
    const { db, upsert } = makeDb();
    await expect(
      captureCommunityOptInAfterRegistration({
        attendeeEmail: 'not-valid',
        communityInviteConsent: true,
        db,
      })
    ).resolves.toEqual({ written: false });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('swallows upsert failures so registration is never blocked', async () => {
    const { db } = makeDb();
    db.commPreference.upsert = vi.fn(async () => {
      throw new Error('db down');
    });

    await expect(
      captureCommunityOptInAfterRegistration({
        attendeeEmail: 'ada@example.com',
        communityInviteConsent: true,
        db,
      })
    ).resolves.toEqual({ written: false });
  });
});
