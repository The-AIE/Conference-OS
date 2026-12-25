/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import DashboardPage from '@/app/(public)/dashboard/page';

const mocks = vi.hoisted(() => ({ actor: vi.fn(), links: vi.fn(), visited: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requirePageActor: mocks.actor }));
vi.mock('@/lib/portal-memberships', () => ({ portalMemberships: mocks.links }));
vi.mock('next/link', () => ({
  default: ({ href, prefetch, children }: { href: string; prefetch?: boolean; children: ReactNode }) => {
    mocks.visited(href, prefetch);
    return createElement('a', { href }, children);
  },
}));

beforeEach(() => { vi.clearAllMocks(); });

it.each([
  ['admin', '/organizer'], ['promoter', '/promoter'], ['checkin', '/checkin'],
  ['attendee', '/profile'], ['unrecognized', '/profile'],
])('keeps the established %s home without membership reads', async (role, home) => {
  mocks.actor.mockResolvedValue({ id: 'account', role });
  await expect(DashboardPage()).rejects.toMatchObject({ digest: expect.stringContaining(';' + home + ';') });
  expect(mocks.actor).toHaveBeenCalledTimes(1);
  expect(mocks.links).not.toHaveBeenCalled();
});

it('disables prefetch for all choices, including the profile and queues that can link accounts', async () => {
  const actor = { id: 'account', role: 'reviewer' };
  mocks.actor.mockResolvedValue(actor);
  mocks.links.mockResolvedValue([
    { kind: 'reviewer', href: '/events/data/reviewer', label: 'Review · Data' },
    { kind: 'sponsor', href: '/sponsor/field', label: 'Field' },
  ]);
  const html = renderToStaticMarkup(await DashboardPage());
  expect(html).toContain('Choose where to go');
  expect(mocks.actor).toHaveBeenCalledTimes(1);
  expect(mocks.links).toHaveBeenCalledWith(actor);
  expect(mocks.visited.mock.calls).toEqual([
    ['/events/data/reviewer', false], ['/sponsor/field', false], ['/profile', false],
  ]);
});

it('renders only a deliberate profile visit when no memberships are available', async () => {
  mocks.actor.mockResolvedValue({ id: 'account', role: 'speaker' });
  mocks.links.mockResolvedValue([]);
  const html = renderToStaticMarkup(await DashboardPage());
  expect(html).toContain('No portal is available');
  expect(mocks.visited.mock.calls).toEqual([['/profile', false]]);
});
