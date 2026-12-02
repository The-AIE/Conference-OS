/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest'; import { createElement } from 'react'; import { renderToStaticMarkup } from 'react-dom/server';
const mocks = vi.hoisted(() => ({ user: vi.fn(), enabled: vi.fn() }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('not found'); }, redirect: (path: string) => { throw new Error(path); } })); vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.user }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: async () => ({ id: 'event', slug: 'gated', name: 'Fixture' }) }, organization: { findFirst: async () => null } } })); vi.mock('@/lib/karma', () => ({ karmaScore: async () => 0 }));
vi.mock('@/lib/karma-signup', () => ({ hasSignupKarmaStep: mocks.enabled, listSignupKarmaActivities: async () => [{ key: 'follow' }] })); vi.mock('@/lib/meetup-member-link', () => ({ readMeetupLinkForUser: async () => null, toMeetupLinkPublicView: () => ({}) }));
vi.mock('@/lib/meetup', () => ({ isMeetupProConfigured: () => false })); vi.mock('@/app/(public)/events/[eventSlug]/register/karma/karma-step-client', () => ({ KarmaGrowStepClient: ({ continueHref }: { continueHref: string }) => createElement('a', { href: continueHref }, 'Skip for now') }));
import KarmaPage from '@/app/(public)/events/[eventSlug]/register/karma/page'; const render = async () => renderToStaticMarkup(await KarmaPage({ params: Promise.resolve({ eventSlug: 'gated' }), searchParams: Promise.resolve({ registrationId: 'reg' }) }));
beforeEach(() => { mocks.user.mockResolvedValue({ id: 'owner' }); mocks.enabled.mockResolvedValue(true); });
it('keeps signed-in karma optional and continues through authenticated ownership without a bearer (#528)', async () => {
  const html = await render(); expect(html).toContain('grow your karma'); expect(html).toContain('Skip anytime');
  expect(html).toContain('href="/events/gated/confirmation?registrationId=reg"'); expect(html).not.toContain('?token=');
});
it.each([true, false])('preserves the no-activity or anonymous skip without minting capabilities: %s (#528)', async (anonymous) => {
  if (anonymous) mocks.user.mockResolvedValue(null); else mocks.enabled.mockResolvedValue(false);
  await expect(render()).rejects.toThrow('/confirmation?registrationId=reg');
});
