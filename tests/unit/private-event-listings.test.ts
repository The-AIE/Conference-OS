/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  event: { findMany: vi.fn(), findFirst: vi.fn() },
  session: { findMany: vi.fn() },
  sponsor: { findMany: vi.fn() },
  organization: { findFirst: vi.fn() },
  post: { findMany: vi.fn() },
  eventTestimonial: { findMany: vi.fn() },
  userProfile: { findMany: vi.fn() },
}));
vi.mock('@/lib/db', () => ({ prisma: db }));
import { fetchAllPublishedSpeakerSessions } from '@/lib/speaker-directory';
import { loadLinkedSpeakerProfiles } from '@/lib/speaker-linked-profiles';
import { loadTestimonialsData } from '@/lib/homepage-testimonials';
import { loadCrossEventHighlightedTestimonials } from '@/lib/testimonials';
import { getDemoEnabledEvents } from '@/lib/demo-mode-server';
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
    const actual = row[key];
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      const predicate = value as Record<string, unknown>;
      if ('some' in predicate) return (actual as Record<string, unknown>[]).some((v) => matches(v, predicate.some as Record<string, unknown>));
      if ('in' in predicate) return (predicate.in as unknown[]).includes(actual);
      if ('notIn' in predicate) return !(predicate.notIn as unknown[]).includes(actual);
      if ('not' in predicate) return actual !== predicate.not;
      if ('gt' in predicate || 'gte' in predicate) return true;
      return matches(actual as Record<string, unknown>, predicate);
    }
    return actual === value;
  });
}
const events = [null, 'PUBLIC', 'PRIVATE'].map((visibility, i) => ({
  id: `event-${i}`, slug: `event-${i}`, name: `Event ${i}`, visibility,
  status: 'COMPLETED', scheduleStatus: 'PUBLISHED',
  startDate: new Date('2026-01-01'), endDate: new Date('2026-01-03'),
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
  db.session.findMany.mockImplementation(async ({ where }) => sessions.filter((s) => matches(s, where)));
  db.organization.findFirst.mockResolvedValue(null);
  db.post.findMany.mockResolvedValue([]);
  db.sponsor.findMany.mockResolvedValue([]);
  db.userProfile.findMany.mockResolvedValue([]);
});
describe('private events stay out of site-wide listings (#528)', () => {
  it('filters private testimonials from both cross-event quote loaders', async () => {
    db.eventTestimonial.findMany.mockImplementation(async ({ where }) => events.map((event, i) => ({
      id: `quote-${i}`, event, status: 'APPROVED', isHighlighted: true, consentedAt: new Date(),
      authorName: 'Attendee', quote: 'A useful event.', rating: 5, createdAt: new Date(),
    })).filter((q) => matches(q, where)));
    expect((await loadCrossEventHighlightedTestimonials()).map((q) => q.id)).toEqual(['quote-0', 'quote-1']);
    const data = await loadTestimonialsData({ orgId: 'org', featuredEventId: null, campaignPhase: null } as Parameters<typeof loadTestimonialsData>[0]);
    expect(data.testimonials?.map((q) => q.id)).toEqual(['quote-0', 'quote-1']);
  });
  it('does not reveal private events through demo discovery', async () => {
    db.event.findMany.mockImplementation(async ({ where }) => events.map((e) => ({ ...e, status: 'PUBLISHED', demoMode: true })).filter((e) => matches(e, where)));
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
      id: `sponsor-${i}`, companyName: `Company ${i}`, logoUrl: '/logo.png', events: [{ event }],
    })).filter((s) => matches(s, where)));
    expect((await loadSitewideSponsorsPreview()).items.map((s) => s.id)).toEqual(['sponsor-0', 'sponsor-1']);
  });
  it('excludes private speaker companies and a curated private featured event', async () => {
    db.organization.findFirst.mockResolvedValue({ featuredSpeakerNames: [], featuredEvent: events[2] });
    const data = await loadHomepageData();
    expect(data.speakerCompanyRows.map((s) => s.speakerCompany)).toEqual(['Company 0', 'Company 1']);
    expect(data.organization?.featuredEvent).toBeNull();
  });
});
