/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #2001 PR 2: the organizer speaker lookup asks the identity adapter which
 * accounts have VERIFIED an exact address. These cases pin the adapter's
 * verification filter, paging and fail-closed behaviour, and the provider
 * routing that lets product code and unit tests reach it without a Clerk SDK.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getUserList: vi.fn() }));

vi.mock('@clerk/nextjs/server', () => ({
  clerkClient: async () => ({ users: { getUserList: mocks.getUserList } }),
}));

import {
  clerkIdentityProvider,
  findUserIdsWithVerifiedEmail,
  findVerifiedEmailsForUser,
  selectUserIdsWithVerifiedEmail,
  VERIFIED_EMAIL_LOOKUP_MAX_PAGES,
  VERIFIED_EMAIL_LOOKUP_PAGE_SIZE,
  type ClerkUserLike,
} from '@/lib/identity/clerk';
import {
  findUserIdsWithVerifiedEmail as findThroughProvider,
  findVerifiedEmailsForUser as findAddressesThroughProvider,
  setIdentityProviderForTests,
} from '@/lib/identity/provider';
import { IdentityAccountMissingError, type IdentityProvider } from '@/lib/identity/types';
import { installClerkServerEnv } from '../helpers/clerk-session';

let users: ClerkUserLike[];
let restoreEnv: () => void;

const address = (emailAddress: string, status: string | null = 'verified') => ({
  id: `idn_${emailAddress}`,
  emailAddress,
  verification: status === null ? null : { status },
});

const user = (
  id: string,
  ...emailAddresses: ReturnType<typeof address>[]
): ClerkUserLike => ({
  id,
  primaryEmailAddressId: emailAddresses[0]?.id ?? null,
  emailAddresses,
});

/** Clerk's email filter narrows loosely (same domain); the adapter decides. */
async function looseUserList({
  emailAddress,
  limit,
  offset,
}: {
  emailAddress: string[];
  limit: number;
  offset: number;
}) {
  const domain = emailAddress[0]!.split('@')[1]!;
  const matched = users.filter((candidate) =>
    (candidate.emailAddresses ?? []).some((entry) =>
      entry.emailAddress.toLowerCase().includes(domain),
    ),
  );
  return { data: matched.slice(offset, offset + limit), totalCount: matched.length };
}

const fillOthers = (count: number) => {
  for (let index = 0; index < count; index += 1) {
    users.push(user(`user_other_${index}`, address(`other${index}@example.com`)));
  }
};

beforeEach(() => {
  vi.clearAllMocks();
  users = [];
  mocks.getUserList.mockImplementation(looseUserList);
  restoreEnv = installClerkServerEnv();
});

afterEach(() => {
  vi.unstubAllEnvs();
  restoreEnv();
  setIdentityProviderForTests(null);
});

describe('selectUserIdsWithVerifiedEmail (#2001 PR 2)', () => {
  it('keeps only users on whom that exact address is verified', () => {
    const list = [
      user('user_buyer', address('buyer@example.com')),
      user(
        'user_unverified',
        address('ada.smith@example.com', 'unverified'),
        address('ada@personal.example'),
      ),
      user('user_expired', address('ada.smith@example.com', 'expired')),
      user('user_no_verification', address('ada.smith@example.com', null)),
      user('user_underscore', address('ada_smith@example.com')),
      user('user_ada', address(' Ada.Smith@Example.com')),
    ];
    expect(selectUserIdsWithVerifiedEmail(list, 'ADA.smith@example.com ')).toEqual([
      'user_ada',
    ]);
    // `_` and `.` are different characters, never wildcards.
    expect(selectUserIdsWithVerifiedEmail(list, 'ada_smith@example.com')).toEqual([
      'user_underscore',
    ]);
    expect(selectUserIdsWithVerifiedEmail(list, 'a%@example.com')).toEqual([]);
  });

  it('an unverified copy of the address never counts, even when another account verified it', () => {
    const unverifiedCopy = user('user_unverified', address('ada@example.com', 'unverified'));
    const verifiedCopy = user('user_verified', address('ada@example.com'));
    expect(
      selectUserIdsWithVerifiedEmail([unverifiedCopy, verifiedCopy], 'ada@example.com'),
    ).toEqual(['user_verified']);
    expect(selectUserIdsWithVerifiedEmail([unverifiedCopy], 'ada@example.com')).toEqual([]);
  });

  it('returns every verified owner once, and nothing for an unusable email', () => {
    const a = user('user_a', address('ada@example.com'));
    const b = user('user_b', address('ADA@example.com'));
    expect(selectUserIdsWithVerifiedEmail([a, b, a], 'ada@example.com')).toEqual([
      'user_a',
      'user_b',
    ]);
    expect(selectUserIdsWithVerifiedEmail([a], '   ')).toEqual([]);
    expect(selectUserIdsWithVerifiedEmail([a], 'not-an-email')).toEqual([]);
  });
});

it('returns only verified mailboxes of the exact account and fails closed when unavailable', async () => {
  mocks.getUserList.mockResolvedValue({ totalCount: 1, data: [user('user_subject', address(' Ada@Example.com '), address('other@example.com'), address('unverified@example.com', 'unverified'))] });
  await expect(findAddressesThroughProvider('user_subject')).resolves.toEqual(['ada@example.com', 'other@example.com']);
  expect(mocks.getUserList).toHaveBeenCalledWith({ userId: ['user_subject'], limit: 1 });
  for (const data of [[], [user('user_neighbor', address('ada@example.com'))]]) {
    mocks.getUserList.mockResolvedValue({ data });
    await expect(findVerifiedEmailsForUser('user_subject')).rejects.toThrow('Verified account addresses unavailable');
  }
  mocks.getUserList.mockRejectedValue(new Error('provider unavailable'));
  await expect(findVerifiedEmailsForUser('user_subject')).rejects.toThrow('provider unavailable');
  setIdentityProviderForTests({ ...clerkIdentityProvider, findVerifiedEmailsForUser: undefined });
  expect(() => findAddressesThroughProvider('user_subject')).toThrow('Verified account addresses unavailable');
});

it('distinguishes confirmed account absence from incomplete or failed identity lookups', async () => {
  mocks.getUserList.mockResolvedValueOnce({ data: [], totalCount: 0 });
  await expect(findAddressesThroughProvider('user_subject')).rejects.toBeInstanceOf(IdentityAccountMissingError);
  expect(mocks.getUserList).toHaveBeenCalledWith({ userId: ['user_subject'], limit: 1 });

  for (const result of [
    { data: [] }, { data: [], totalCount: 1 }, { data: null, totalCount: 0 },
    { data: [user('other')], totalCount: 1 }, { data: [user('user_subject')], totalCount: 2 },
    { data: [{ id: 'user_subject' }], totalCount: 1 },
    { data: [user('user_subject', address('bad'))], totalCount: 1 },
  ]) {
    mocks.getUserList.mockResolvedValueOnce(result);
    await expect(findAddressesThroughProvider('user_subject')).rejects.not.toBeInstanceOf(IdentityAccountMissingError);
  }
  mocks.getUserList.mockRejectedValueOnce(new Error('provider unavailable'));
  await expect(findAddressesThroughProvider('user_subject')).rejects.not.toBeInstanceOf(IdentityAccountMissingError);
  mocks.getUserList.mockResolvedValueOnce({ data: [user('user_subject')], totalCount: 1 });
  await expect(findAddressesThroughProvider('user_subject')).resolves.toEqual([]);
});

describe('findUserIdsWithVerifiedEmail: Clerk adapter (#2001 PR 2)', () => {
  it('asks Clerk for the normalized address and returns only verified owners', async () => {
    users.push(
      user('user_buyer', address('buyer@example.com')),
      user('user_unverified', address('ada.smith@example.com', 'unverified')),
      user('user_ada', address('Ada.Smith@example.com')),
    );
    await expect(findUserIdsWithVerifiedEmail(' Ada.Smith@Example.com ')).resolves.toEqual([
      'user_ada',
    ]);
    expect(mocks.getUserList).toHaveBeenCalledTimes(1);
    expect(mocks.getUserList).toHaveBeenCalledWith({
      emailAddress: ['ada.smith@example.com'],
      limit: VERIFIED_EMAIL_LOOKUP_PAGE_SIZE,
      offset: 0,
    });
  });

  it('reads the next page when a page comes back full', async () => {
    fillOthers(VERIFIED_EMAIL_LOOKUP_PAGE_SIZE);
    users.push(user('user_ada', address('ada@example.com')));
    await expect(findUserIdsWithVerifiedEmail('ada@example.com')).resolves.toEqual([
      'user_ada',
    ]);
    expect(
      mocks.getUserList.mock.calls.map(([params]) => (params as { offset: number }).offset),
    ).toEqual([0, VERIFIED_EMAIL_LOOKUP_PAGE_SIZE]);
  });

  it('fails closed when every allowed page is full: a partial list is never trusted', async () => {
    fillOthers(VERIFIED_EMAIL_LOOKUP_PAGE_SIZE * VERIFIED_EMAIL_LOOKUP_MAX_PAGES);
    users.push(user('user_ada', address('ada@example.com')));
    await expect(findUserIdsWithVerifiedEmail('ada@example.com')).rejects.toThrow(/Too many/);
    expect(mocks.getUserList).toHaveBeenCalledTimes(VERIFIED_EMAIL_LOOKUP_MAX_PAGES);
  });

  it('throws when Clerk errors, and when Clerk is not configured', async () => {
    mocks.getUserList.mockRejectedValueOnce(new Error('clerk down'));
    await expect(findUserIdsWithVerifiedEmail('ada@example.com')).rejects.toThrow('clerk down');

    mocks.getUserList.mockClear();
    vi.stubEnv('CLERK_SECRET_KEY', '');
    await expect(findUserIdsWithVerifiedEmail('ada@example.com')).rejects.toThrow(
      /not configured/,
    );
    await expect(findVerifiedEmailsForUser('user_subject')).rejects.toThrow('Verified account addresses unavailable');
    await expect(findVerifiedEmailsForUser('user_subject')).rejects.not.toBeInstanceOf(IdentityAccountMissingError);
    expect(mocks.getUserList).not.toHaveBeenCalled();
  });

  it('never asks Clerk about an unusable email', async () => {
    await expect(findUserIdsWithVerifiedEmail('not-an-email')).resolves.toEqual([]);
    expect(mocks.getUserList).not.toHaveBeenCalled();
  });
});

describe('verified-email lookup through the identity provider (#2001 PR 2)', () => {
  it('the Clerk provider carries the adapter lookup, and the provider export reaches it', async () => {
    users.push(user('user_ada', address('ada@example.com')));
    expect(clerkIdentityProvider.findUserIdsWithVerifiedEmail).toBe(
      findUserIdsWithVerifiedEmail,
    );
    await expect(findThroughProvider('ada@example.com')).resolves.toEqual(['user_ada']);
  });

  it('a unit-test provider overrides the lookup without touching Clerk', async () => {
    const override: IdentityProvider = {
      name: 'override',
      isConfigured: () => true,
      resolveActor: async () => ({ status: 'unauthenticated' }),
      getSubject: async () => null,
      getActor: async () => null,
      findUserIdsWithVerifiedEmail: async () => ['user_override'],
    };
    setIdentityProviderForTests(override);
    await expect(findThroughProvider('ada@example.com')).resolves.toEqual(['user_override']);
    expect(mocks.getUserList).not.toHaveBeenCalled();
  });
});
