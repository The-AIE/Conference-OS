/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ getOrganization: vi.fn(), getDemoEnabledEvents: vi.fn(), loadHomepageCampaignState: vi.fn() }));
vi.mock('@/lib/organization', () => ({ getOrganization: mocks.getOrganization }));
vi.mock('@/lib/demo-mode-server', () => ({ getDemoEnabledEvents: mocks.getDemoEnabledEvents }));
vi.mock('@/lib/homepage-campaign-server', () => ({ loadHomepageCampaignState: mocks.loadHomepageCampaignState }));
vi.mock('@/components/events-directory', () => ({ EventsDirectory: ({ mode }: { mode: string }) => createElement('div', { 'data-directory-mode': mode }) }));
vi.mock('@/lib/public-app-url', () => ({ resolvePublicAppOrigin: () => 'https://events.example.org', publicAppUrl: (p: string) => 'https://events.example.org' + p }));
import UpcomingEvents from '@/app/(public)/upcoming-events/page';
import PastEvents from '@/app/(public)/past-events/page';
import { EventDirectoryPage } from '@/components/event-directory-page';

describe('standalone event listings (#2167)', () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.getOrganization.mockResolvedValue({ name: 'Example community', logoUrl: null, blurb: null }); });
  it('upcoming listing has its own route without replacing the homepage', () => {
    expect(UpcomingEvents().type).toBe(EventDirectoryPage);
    expect(UpcomingEvents().props.mode).toBe('upcoming');
  });
  it('archive selects past without occupying the event-slug namespace', () => {
    expect(PastEvents().type).toBe(EventDirectoryPage);
    expect(PastEvents().props.mode).toBe('past');
  });
  it.each(['upcoming', 'past'] as const)('renders branded %s with links to both lists and no event campaign', async (mode) => {
    const html = renderToStaticMarkup(await EventDirectoryPage({ mode }));
    expect(html).toContain('Example community');
    expect(html).toContain(`data-directory-mode="${mode}"`);
    expect(html).toContain('href="/upcoming-events"');
    expect(html).toContain('href="/past-events"');
    expect(html).not.toContain('All Things AI');
    expect(html).not.toContain('href="/events/');
    expect(html).not.toContain('<main');
    expect(mocks.loadHomepageCampaignState).not.toHaveBeenCalled();
  });
  it('renders a fresh deployment without made-up organization identity', async () => {
    mocks.getOrganization.mockResolvedValue(null);
    const html = renderToStaticMarkup(await EventDirectoryPage({ mode: 'upcoming' }));
    expect(html).toContain('Upcoming events');
    expect(html).not.toContain('application/ld+json');
  });
});
