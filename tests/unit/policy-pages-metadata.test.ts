/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
  },
}));

import { generateMetadata as generatePoliciesIndexMetadata } from '../../src/app/(public)/events/[eventSlug]/policies/page';
import { generateMetadata as generatePolicyMetadata } from '../../src/app/(public)/events/[eventSlug]/policies/[policyKey]/page';

const EVENT_SLUG = 'all-things-ai-2027';
const EVENT_NAME = 'All Things AI 2027';

/** Stored custom policies, including one that is not published. */
const CUSTOM_POLICIES = [
  { id: 'pol-published', title: 'Lactation Room Policy', isPublished: true },
  { id: 'pol-draft', title: 'Draft Badge Policy', isPublished: false },
];

type CustomPolicyWhere = { id?: string; isPublished?: boolean };
type FindUniqueArgs = {
  where: { slug: string };
  select?: {
    customPolicies?: { where?: CustomPolicyWhere };
  };
};

/**
 * Behaves like the database for the metadata queries: the event resolves by
 * slug, and the nested customPolicies relation honours whatever `where` the
 * page passes. Dropping `isPublished: true` from the query would surface the
 * draft policy title, so the filter is exercised rather than assumed.
 */
function mockEventRow() {
  mocks.eventFindUnique.mockImplementation(async (args: FindUniqueArgs) => {
    if (args.where.slug !== EVENT_SLUG) return null;
    const row: { name: string; customPolicies?: { title: string }[] } = {
      name: EVENT_NAME,
    };
    const policyWhere = args.select?.customPolicies?.where;
    if (args.select?.customPolicies) {
      row.customPolicies = CUSTOM_POLICIES.filter(
        (policy) =>
          (policyWhere?.id === undefined || policy.id === policyWhere.id) &&
          (policyWhere?.isPublished === undefined ||
            policy.isPublished === policyWhere.isPublished),
      ).map((policy) => ({ title: policy.title }));
    }
    return row;
  });
}

function params<T>(value: T): { params: Promise<T> } {
  return { params: Promise.resolve(value) };
}

beforeEach(() => {
  mocks.eventFindUnique.mockReset();
  mockEventRow();
});

describe('policies index generateMetadata', () => {
  it('titles the page "Policies | {event name}"', async () => {
    await expect(
      generatePoliciesIndexMetadata(params({ eventSlug: EVENT_SLUG })),
    ).resolves.toEqual({ title: `Policies | ${EVENT_NAME}` });
    expect(mocks.eventFindUnique).toHaveBeenCalledWith({
      where: { slug: EVENT_SLUG },
      select: { name: true },
    });
  });

  it('falls back to "Policies" when the event is missing', async () => {
    await expect(
      generatePoliciesIndexMetadata(params({ eventSlug: 'no-such-event' })),
    ).resolves.toEqual({ title: 'Policies' });
  });
});

describe('policy detail generateMetadata', () => {
  it('titles a built-in policy key "{label} | {event}"', async () => {
    await expect(
      generatePolicyMetadata(
        params({ eventSlug: EVENT_SLUG, policyKey: 'code-of-conduct' }),
      ),
    ).resolves.toEqual({ title: `Code of Conduct | ${EVENT_NAME}` });
  });

  it('titles a published custom policy "{title} | {event}" and queries only published policies', async () => {
    await expect(
      generatePolicyMetadata(
        params({ eventSlug: EVENT_SLUG, policyKey: 'pol-published' }),
      ),
    ).resolves.toEqual({ title: `Lactation Room Policy | ${EVENT_NAME}` });
    expect(mocks.eventFindUnique).toHaveBeenCalledTimes(1);
    expect(mocks.eventFindUnique).toHaveBeenCalledWith({
      where: { slug: EVENT_SLUG },
      select: {
        name: true,
        customPolicies: {
          where: { id: 'pol-published', isPublished: true },
          select: { title: true },
        },
      },
    });
  });

  it('never leaks an unpublished custom policy title', async () => {
    const metadata = await generatePolicyMetadata(
      params({ eventSlug: EVENT_SLUG, policyKey: 'pol-draft' }),
    );
    expect(metadata).toEqual({ title: `Policy | ${EVENT_NAME}` });
    expect(metadata.title).not.toContain('Draft Badge Policy');
    expect(mocks.eventFindUnique.mock.calls[0]?.[0]).toMatchObject({
      select: { customPolicies: { where: { isPublished: true } } },
    });
  });

  it('titles an unknown policy id "Policy | {event}"', async () => {
    await expect(
      generatePolicyMetadata(
        params({ eventSlug: EVENT_SLUG, policyKey: 'pol-unknown' }),
      ),
    ).resolves.toEqual({ title: `Policy | ${EVENT_NAME}` });
  });

  it('uses the label alone when the event is missing', async () => {
    await expect(
      generatePolicyMetadata(
        params({ eventSlug: 'no-such-event', policyKey: 'privacy-policy' }),
      ),
    ).resolves.toEqual({ title: 'Privacy Policy' });
    await expect(
      generatePolicyMetadata(
        params({ eventSlug: 'no-such-event', policyKey: 'pol-published' }),
      ),
    ).resolves.toEqual({ title: 'Policy' });
  });
});
