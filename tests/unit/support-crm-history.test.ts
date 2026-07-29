/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const findMany = vi.fn();
const count = vi.fn();
const linkFindMany = vi.fn();

vi.mock('@/lib/db', () => ({
  prisma: {
    supportCase: {
      findMany: (...args: unknown[]) => findMany(...args),
      count: (...args: unknown[]) => count(...args),
    },
    crmContactLink: {
      findMany: (...args: unknown[]) => linkFindMany(...args),
    },
  },
}));

import {
  countOpenSupportCasesByEmails,
  listSupportHistoryForCrmSubject,
} from '@/lib/support/crm-history';

describe('listSupportHistoryForCrmSubject (#888)', () => {
  beforeEach(() => {
    findMany.mockReset();
    count.mockReset();
  });

  it('returns empty without subject or emails (no unbounded query)', async () => {
    const result = await listSupportHistoryForCrmSubject({
      eventId: 'evt_1',
    });
    expect(result).toEqual({
      cases: [],
      openCount: 0,
      totalCount: 0,
      truncated: false,
    });
    expect(findMany).not.toHaveBeenCalled();
  });

  it('scopes by eventId and OR of subject + fromEmail, caps results', async () => {
    findMany.mockResolvedValue([
      {
        id: 'c1',
        number: 42,
        subject: 'Booth questions',
        status: 'OPEN',
        priority: 'NORMAL',
        assigneeClerkId: 'user_a',
        fromEmail: 'alex@example.com',
        updatedAt: new Date('2026-07-28T12:00:00Z'),
        queue: { name: 'Sponsors', slug: 'sponsors' },
      },
    ]);
    count
      .mockResolvedValueOnce(1) // total
      .mockResolvedValueOnce(1); // open

    const result = await listSupportHistoryForCrmSubject({
      eventId: 'evt_1',
      subjectKind: 'EVENT_SPONSOR',
      subjectId: 'sp_1',
      emails: ['Alex@Example.com'],
      limit: 25,
    });

    expect(findMany).toHaveBeenCalledTimes(1);
    const args = findMany.mock.calls[0][0] as {
      where: { eventId: string; OR: unknown[] };
      take: number;
    };
    expect(args.where.eventId).toBe('evt_1');
    expect(args.where.OR).toEqual(
      expect.arrayContaining([
        { subjectKind: 'EVENT_SPONSOR', subjectId: 'sp_1' },
        { fromEmail: { in: ['alex@example.com'] } },
      ]),
    );
    expect(args.take).toBe(26); // limit+1 truncation probe
    expect(result.openCount).toBe(1);
    expect(result.totalCount).toBe(1);
    expect(result.cases[0]?.number).toBe(42);
    expect(result.cases[0]?.queueName).toBe('Sponsors');
    expect(result.truncated).toBe(false);
  });

  it('marks truncated when more rows than limit', async () => {
    const rows = Array.from({ length: 3 }, (_, i) => ({
      id: `c${i}`,
      number: i + 1,
      subject: `S${i}`,
      status: i === 0 ? 'OPEN' : 'CLOSED',
      priority: 'NORMAL',
      assigneeClerkId: null,
      fromEmail: 'a@b.com',
      updatedAt: new Date(),
      queue: { name: 'General', slug: 'general' },
    }));
    findMany.mockResolvedValue(rows);
    count.mockResolvedValueOnce(10).mockResolvedValueOnce(2);

    const result = await listSupportHistoryForCrmSubject({
      eventId: 'evt_1',
      emails: ['a@b.com'],
      limit: 2,
    });
    expect(result.truncated).toBe(true);
    expect(result.cases).toHaveLength(2);
    expect(result.totalCount).toBe(10);
    expect(result.openCount).toBe(2);
  });
});

describe('countOpenSupportCasesByEmails (#888)', () => {
  beforeEach(() => {
    findMany.mockReset();
    linkFindMany.mockReset();
    linkFindMany.mockResolvedValue([]);
  });

  it('aggregates open cases per org key by contact email', async () => {
    findMany.mockResolvedValue([
      { fromEmail: 'a@co.com', subjectKind: null, subjectId: null },
      { fromEmail: 'a@co.com', subjectKind: null, subjectId: null },
      { fromEmail: 'b@co.com', subjectKind: null, subjectId: null },
    ]);
    const map = new Map([
      ['org1', ['a@co.com']],
      ['org2', ['B@co.com']],
      ['org3', [] as string[]],
    ]);
    const counts = await countOpenSupportCasesByEmails('evt_1', map);
    expect(counts.get('org1')).toBe(2);
    expect(counts.get('org2')).toBe(1);
    expect(counts.get('org3')).toBe(0);
  });

  it('includes CrmContactLink emails for EVENT_SPONSOR orgs', async () => {
    linkFindMany.mockResolvedValue([
      {
        subjectId: 'org1',
        contact: { email: 'linked@co.com' },
      },
    ]);
    findMany.mockResolvedValue([
      {
        fromEmail: 'linked@co.com',
        subjectKind: 'EVENT_SPONSOR',
        subjectId: 'org1',
      },
    ]);
    const map = new Map([['org1', ['primary@co.com']]]);
    const counts = await countOpenSupportCasesByEmails('evt_1', map);
    expect(counts.get('org1')).toBe(1);
    expect(linkFindMany).toHaveBeenCalled();
  });
});
