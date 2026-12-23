/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const db = vi.hoisted(() => ({
  event: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() },
  organizationLegalDocument: { findUnique: vi.fn() },
  session: { findMany: vi.fn() },
  sponsor: { findMany: vi.fn() },
  organization: { findFirst: vi.fn() },
  post: { findMany: vi.fn() },
  eventTestimonial: { findMany: vi.fn() },
  userProfile: { findMany: vi.fn() },
}));
vi.mock('@/lib/db', () => ({ prisma: db }));
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  requireAdminOrDemoSessionForOrganizerHome: async () => ({ mode: 'demo', readOnly: true }),
  requireCheckinAdminOrDemoSession: async () => ({ mode: 'demo', readOnly: true }),
}));
import DemoEventsPage from '@/app/(admin)/organizer/events/page';
import DemoCheckinPage from '@/app/(public)/checkin/page';
import { sponsorsInboxEventAccessWhere } from '@/lib/support/unrouted-inbound';
import { publicEventListingWhere } from '@/lib/public-event-listing';
import sitemap from '@/app/sitemap';
import { getTermsDocumentUpdatedAtForForm, resolveTermsSnapshot } from '@/lib/terms-acceptance';
import { getFeaturedEventRefundDeadlineLabel } from '@/lib/legal-documents-db';
import { GET as llmsFull } from '@/app/llms-full.txt/route';
import { GET as nextEvent } from '@/app/api/public/next-event/route';
import { fetchAllPublishedSpeakerSessions } from '@/lib/speaker-directory';
import { loadLinkedSpeakerProfiles } from '@/lib/speaker-linked-profiles';
import { loadTestimonialsData } from '@/lib/homepage-testimonials';
import { loadCrossEventHighlightedTestimonials } from '@/lib/testimonials';
import { getDemoEnabledEvents, resolveRepresentativeDemoEventSponsor } from '@/lib/demo-mode-server';
import { loadHomepageData } from '@/lib/homepage-data';
import {
  loadPastEventsPage, loadPastSpeakerSessionsPreview,
  loadSitewideSponsorsPreview, loadSpeakerWallSessions,
} from '@/lib/public-preview-queries';

// Interpret the small Prisma predicate subset used by these reads, so omission of
// a visibility restriction changes returned data rather than just a call count.
function matches(row: Record<string, unknown>, where: Record<string, unknown> = {}): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'AND') return (value as Record<string, unknown>[]).every((v) => matches(row, v));
    if (key === 'OR') return (value as Record<string, unknown>[]).some((v) => matches(row, v));
    if (key === 'NOT') return !matches(row, value as Record<string, unknown>);
    const actual = row[key];
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      const predicate = value as Record<string, unknown>;
      if ('some' in predicate) return (actual as Record<string, unknown>[]).some((v) => matches(v, predicate.some as Record<string, unknown>));
      if ('in' in predicate) return (predicate.in as unknown[]).includes(actual);
      if ('notIn' in predicate) return !(predicate.notIn as unknown[]).includes(actual);
      if ('endsWith' in predicate) return typeof actual === 'string' && actual.endsWith(String(predicate.endsWith));
      if ('not' in predicate) return actual !== predicate.not;
      if ('gt' in predicate || 'gte' in predicate) return true;
      return matches(actual as Record<string, unknown>, predicate);
    }
    return actual === value;
  });
}
const events = [null, 'PUBLIC', 'PRIVATE', 'PUBLIC', 'PUBLIC', 'PUBLIC'].map((visibility, i) => ({
  id: `event-${i}`, slug: `event-${i}`, name: `Event ${i}`, visibility,
  timezone: 'UTC', status: ['COMPLETED', 'COMPLETED', 'COMPLETED', 'DRAFT', 'COMING_SOON', 'CANCELLED'][i], scheduleStatus: 'PUBLISHED',
  startDate: new Date('2026-01-01'), endDate: new Date('2026-01-03'),
  _count: { faqItems: 0 },
}));
const sessions = events.map((event, i) => ({
  id: `talk-${i}`, title: `Talk ${i}`, event, eventId: event.id,
  speakerName: `Speaker ${i}`, speakerCompany: `Company ${i}`, speakerPhoto: '/photo.png',
  speakerClerkUserId: `account-${i}`, sessionType: 'TALK', isPublished: true,
  startTime: new Date('2026-01-02T10:00:00Z'), endTime: new Date('2026-01-02T11:00:00Z'),
  cfpSubmission: null,
}));
beforeEach(() => {
  vi.clearAllMocks();
  db.event.findMany.mockImplementation(async ({ where }) => events.filter((e) => matches(e, where)));
  db.event.findFirst.mockResolvedValue(null);
  db.organizationLegalDocument.findUnique.mockResolvedValue({ body: 'Transfers close on {{REFUND_DEADLINE}}.', isPublished: true, updatedAt: new Date('2026-01-01') });
  db.session.findMany.mockImplementation(async ({ where }) => sessions.filter((s) => matches(s, where)));
  db.organization.findFirst.mockResolvedValue(null);
  db.post.findMany.mockResolvedValue([]);
  db.sponsor.findMany.mockResolvedValue([]);
  db.userProfile.findMany.mockResolvedValue([]);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe('private events stay out of site-wide listings (#528)', () => {
  it('requires published status and preserves visibility when composed with a search OR (#528)', () => {
    for (const visibility of [null, 'PUBLIC', 'PRIVATE']) {
      for (const status of ['DRAFT', 'COMING_SOON', 'PUBLISHED', 'COMPLETED', 'CANCELLED']) {
        const where = { AND: [publicEventListingWhere(), { OR: [{ name: 'Match' }] }] };
        expect(matches({ visibility, status, name: 'Match' }, where)).toBe(visibility !== 'PRIVATE' && ['PUBLISHED', 'COMPLETED'].includes(status));
      }
    }
  });
  it.each(events)('filters featured and legal event $id with status $status', async (event) => {
    db.organization.findFirst.mockImplementation(async (args) => ({ id: 'organization', featuredEventId: event.id, featuredEvent: matches(event, args?.include?.featuredEvent?.where) ? event : null }));
    db.event.findFirst.mockImplementation(async ({ where }) => where.id && matches(event, where) ? event : null);
    const data = await loadHomepageData();
    db.event.findUnique.mockImplementation(async ({ where }) => matches(event, where) ? event : null);
    const deadline = await getFeaturedEventRefundDeadlineLabel();
    const terms = await resolveTermsSnapshot(db, await getTermsDocumentUpdatedAtForForm(db));
    if (event.id === 'event-0' || event.id === 'event-1') {
      expect(data.organization?.featuredEventId).toBe(event.id);
      expect(deadline).toBe('December 25, 2025');
      expect(terms.contentSnapshot).toBe('Transfers close on December 25, 2025.');
    } else {
      expect(data.organization?.featuredEventId).toBeNull();
      expect(deadline).toBeNull();
      expect(terms.contentSnapshot).toBe('Transfers close on one week before the event start date.');
    }
  });
  it('keeps private events out of sitemap URLs while retaining public speakers and sessions links', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://events.example');
    const urls = (await sitemap()).map((entry) => entry.url);
    expect(urls.some((url) => url.includes('event-2'))).toBe(false);
    for (const slug of ['event-0', 'event-1']) {
      expect(urls).toContain(`https://events.example/events/${slug}/speakers`);
      expect(urls).toContain(`https://events.example/events/${slug}/schedule`);
    }
  });
  it('omits private content from llms-full and never fetches its pages', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://events.example');
    const fetchPage = vi.fn(async () => new Response('<main>Published talk and quote</main>', {
      headers: { 'content-type': 'text/html' },
    }));
    vi.stubGlobal('fetch', fetchPage);
    const response = await llmsFull();
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain('Event 0');
    expect(text).toContain('Event 1');
    expect(text).not.toContain('Event 2');
    expect(text).toContain('Published talk and quote');
    expect(JSON.stringify(fetchPage.mock.calls)).not.toContain('event-2');
  });
  it('keeps a private next event out of the public countdown API', async () => {
    for (const event of events) {
      db.event.findFirst.mockImplementation(async ({ where }) => {
        const row = { ...event, status: 'PUBLISHED', eventType: 'CONFERENCE' };
        return matches(row, where) ? row : null;
      });
      const payload = await (await nextEvent()).json();
      if (event.visibility === 'PRIVATE') expect(payload).toBeNull();
      else expect(payload.slug).toBe(event.slug);
    }
  });
  it('filters private testimonials from both cross-event quote loaders', async () => {
    db.eventTestimonial.findMany.mockImplementation(async ({ where }) => events.map((event, i) => ({
      id: `quote-${i}`, event, status: 'APPROVED', isHighlighted: true, consentedAt: new Date(),
      authorName: 'Attendee', quote: 'A useful event.', rating: 5, createdAt: new Date(),
    })).filter((q) => matches(q, where)));
    expect((await loadCrossEventHighlightedTestimonials()).map((q) => q.id)).toEqual(['quote-0', 'quote-1']);
    const data = await loadTestimonialsData({ orgId: 'org', featuredEventId: null, campaignPhase: null } as Parameters<typeof loadTestimonialsData>[0]);
    expect(data.testimonials?.map((q) => q.id)).toEqual(['quote-0', 'quote-1']);
  });
  it('omits private demos from organizer, checkin and sponsor-support cross-event listings', async () => {
    const demoEvents = events.slice(0, 3).map((event) => ({ ...event, status: 'PUBLISHED', demoMode: true }));
    db.event.findMany.mockImplementation(async ({ where }) => demoEvents.filter((event) => matches(event, where)));
    for (const page of [DemoEventsPage, DemoCheckinPage]) {
      const html = renderToStaticMarkup(await page());
      expect(html).not.toContain('Event 2');
      expect(html).toContain('Event 0');
      expect(html).toContain('Event 1');
    }
    expect(demoEvents.filter((event) => matches(event, sponsorsInboxEventAccessWhere(true))).map((event) => event.id))
      .toEqual(['event-0', 'event-1']);
  });
  it('does not select sponsors from a private demo event', async () => {
    for (const event of events) {
      db.event.findMany.mockImplementation(async ({ where }) => {
        const row = { ...event, status: 'PUBLISHED', demoMode: true, sponsors: [{
          id: 'demo-sponsor', sponsor: { companyName: 'Demo sponsor' }, tier: null, _count: { benefitStatuses: 0 },
        }] };
        return matches(row, where) ? [row] : [];
      });
      for (const slug of [undefined, event.slug]) {
        const result = await resolveRepresentativeDemoEventSponsor(slug);
        if (event.visibility === 'PRIVATE') expect(result).toBeNull();
        else expect(result?.eventSlug).toBe(event.slug);
      }
    }
  });
  it('does not reveal private events through demo discovery', async () => {
    db.event.findMany.mockImplementation(async ({ where }) => events.slice(0, 3).map((e) => ({ ...e, status: 'PUBLISHED', demoMode: true })).filter((e) => matches(e, where)));
    expect((await getDemoEnabledEvents()).map((e) => e.id)).toEqual(['event-0', 'event-1']);
  });
  it('does not load private speaker sessions or their linked account profiles', async () => {
    const rows = await fetchAllPublishedSpeakerSessions();
    await loadLinkedSpeakerProfiles(rows.map((r) => r.speakerClerkUserId));
    expect(rows.map((r) => r.id)).toEqual(['talk-0', 'talk-1']);
    expect(db.userProfile.findMany.mock.calls[0][0].where.clerkUserId.in).toEqual(['account-0', 'account-1']);
  });
  it('excludes private completed events from the archive', async () => {
    expect((await loadPastEventsPage()).items.map((e) => e.id)).toEqual(['event-0', 'event-1']);
  });
  it('excludes private speakers from both curated and alphabetical previews', async () => {
    expect((await loadPastSpeakerSessionsPreview()).map((s) => s.id)).toEqual(['talk-0', 'talk-1']);
    expect((await loadPastSpeakerSessionsPreview(['Speaker 2'])).map((s) => s.id)).toEqual(['talk-0', 'talk-1']);
  });
  it('excludes private years and speakers from the homepage wall', async () => {
    const rows = await loadSpeakerWallSessions([], 12);
    expect(rows.flatMap((r) => r.rows.map((s) => s.id))).toEqual(['talk-0', 'talk-1']);
  });
  it('excludes sponsors associated only with private events', async () => {
    db.sponsor.findMany.mockImplementation(async ({ where }) => events.map((event, i) => ({
      id: `sponsor-${i}`, companyName: `Company ${i}`, contactEmail: `sponsor-${i}@example.com`, logoUrl: '/logo.png', events: [{ event }],
    })).concat([
      { id: 'orphan', companyName: 'No event', contactEmail: 'orphan@example.com', logoUrl: '/logo.png', events: [] },
      { id: 'tombstone', companyName: 'Retired partner', contactEmail: 'retired-es-1@tombstone.invalid', logoUrl: '/logo.png', events: [{ event: events[0] }] },
    ]).filter((s) => matches(s, where)));
    expect((await loadSitewideSponsorsPreview()).items.map((s) => s.id)).toEqual(['sponsor-0', 'sponsor-1']);
  });
  it('excludes private speaker companies and a curated private featured event', async () => {
    db.organization.findFirst.mockImplementation(async ({ include }) => ({ featuredSpeakerNames: [], featuredEventId: events[2].id, featuredEvent: matches(events[2], include.featuredEvent.where) ? events[2] : null }));
    const data = await loadHomepageData();
    expect(data.speakerCompanyRows.map((s) => s.speakerCompany)).toEqual(['Company 0', 'Company 1']);
    expect(data.organization?.featuredEvent).toBeNull();
    expect(data.organization?.featuredEventId).toBeNull();
  });
});
