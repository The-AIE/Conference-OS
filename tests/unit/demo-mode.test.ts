/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEMO_ROLES,
  DEMO_ROLE_LABELS,
  isDemoRole,
  parseDemoRole,
  isDemoFlagActive,
  getDemoRoleNav,
  getDemoDefaultProfileHref,
  getDemoDefaultProfileLinks,
  projectEventForDemoRole,
  rejectIfDemoMode,
  extractDemoRoleFromRequest,
  DEMO_ROLE_STORAGE_KEY,
  DEMO_SESSION_COOKIE,
  DEMO_EVENT_SLUG_COOKIE,
  DEMO_SESSION_COOKIE_VALUE,
  isDemoSessionCookieActive,
  parseDemoEventSlugCookie,
  shouldSuppressSitewideDemoBar,
  buildDemoSessionCookieWrites,
  buildDemoSessionCookieClears,
  isSecureDemoCookieHost,
  DEMO_PREVIEW_INTERSTITIAL_PATH,
  extractOrganizerEventSlug,
  isEventScopedOrganizerPath,
  isSafeDemoPreviewNextPath,
  buildDemoPreviewInterstitialPath,
} from '@/lib/demo-mode';
import type { Event } from '@prisma/client';

// ─── Mocks ───────────────────────────────────────────────

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  eventUpdate: vi.fn(),
  eventFindMany: vi.fn(),
  eventFindUnique: vi.fn(),
  registrationFindMany: vi.fn(),
  registrationUpdateMany: vi.fn(),
  groupOrderFindMany: vi.fn(),
  groupOrderUpdateMany: vi.fn(),
  transaction: vi.fn(),
  stripeCheckoutSessionsExpire: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: {
      update: mocks.eventUpdate,
      findMany: mocks.eventFindMany,
      findUnique: mocks.eventFindUnique,
    },
    registration: {
      findMany: mocks.registrationFindMany,
      updateMany: mocks.registrationUpdateMany,
    },
    groupOrder: {
      findMany: mocks.groupOrderFindMany,
      updateMany: mocks.groupOrderUpdateMany,
    },
    $transaction: mocks.transaction,
  },
}));
vi.mock('@/lib/stripe', () => ({
  stripe: {
    checkout: {
      sessions: {
        expire: mocks.stripeCheckoutSessionsExpire,
      },
    },
  },
}));
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

// ─── Fixtures ─────────────────────────────────────────────

function makeEvent(overrides: Partial<Event> = {}): Event {
  return {
    id: 'evt-1',
    name: 'Test Conf 2027',
    slug: 'test-conf-2027',
    description: 'A test conference',
    startDate: new Date('2027-03-22'),
    endDate: new Date('2027-03-23'),
    venueId: null,
    bannerUrl: null,
    logoUrl: null,
    websiteUrl: null,
    xHandle: null,
    linkedinUrl: null,
    hashtag: null,
    status: 'PUBLISHED',
    scheduleStatus: 'PUBLISHED',
    schedulePublishedAt: null,
    timezone: 'America/New_York',
    totalCapacity: 500,
    agentEnabled: true,
    agentName: 'Aiden',
    agentContext: null,
    agentGreeting: null,
    agentAvatarUrl: null,
    supportEmail: null,
    espProvider: null,
    espListId: null,
    espEnabled: false,
    cfpOpen: false,
    cfpCloseDate: null,
    scholarshipOpen: false,
    scholarshipDenialDiscountPercent: null,
    ticketSaleOpen: false,
    externalTicketUrl: null,
    ticketTransfersEnabled: false,
    ticketTransferCutoffAt: null,
    codeOfConduct: null,
    refundPolicy: null,
    privacyPolicy: null,
    termsOfService: null,
    photoPolicy: null,
    accessibilityPolicy: null,
    eventFormat: 'IN_PERSON',
    eventType: 'CONFERENCE',
    reviewIcon: null,
    themePrimaryColor: null,
    themeAccentColor: null,
    themeDarkBg: null,
    themeFont: null,
    themeButtonStyle: null,
    gaMeasurementId: null,
    metaPixelId: null,
    linkedinPartnerId: null,
    customHeadScripts: null,
    webinarProvider: null,
    webinarAccountId: null,
    webinarApiKey: null,
    earlyAccessEmails: [],
    demoMode: false,
    seedBatch: null,
    showProspectusAvailability: false,
    // #726: event-wide session sign-up product default (off).
    sessionSignupsEnabled: false,
    // #116: public vs private visibility
    visibility: 'PUBLIC',
    accessPasswordHash: null,
    // #3 custom domain; null = default /[slug] path.
    customDomain: null,
    // Product feature flags map (schema-delta §Y); null = all off.
    features: null,
    // #454 peer messaging daily cap; null = default
    peerMessageDailyLimit: null,
    // #917 per-event sizzle reel
    sizzleVideoUrl: null,
    sizzlePosterUrl: null,
    pressKitBoilerplate: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeEventWithRelations(overrides: Partial<Event> = {}) {
  return {
    ...makeEvent(overrides),
    venue: { name: 'Convention Center', city: 'Durham', state: 'NC' },
    tracks: [
      { id: 'track-1', name: 'AI & Society' },
      { id: 'track-2', name: 'DevOps' },
    ],
    sessions: [
      {
        id: 'sess-1',
        title: 'Keynote: AI in Practice',
        startTime: new Date('2027-03-22T09:00:00Z'),
        endTime: new Date('2027-03-22T10:00:00Z'),
        trackId: 'track-1',
        isPublished: true,
        room: { name: 'Main Hall' },
        sessionType: 'KEYNOTE',
      },
      {
        id: 'sess-2',
        title: 'Draft Session (should be filtered)',
        startTime: new Date('2027-03-22T11:00:00Z'),
        endTime: new Date('2027-03-22T12:00:00Z'),
        trackId: null,
        isPublished: false,
        room: null,
        sessionType: 'TALK',
      },
    ],
  };
}

// ─── Tests ───────────────────────────────────────────────

describe('Demo Mode — toggle authorization (issue #236)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.registrationFindMany.mockResolvedValue([]);
    mocks.registrationUpdateMany.mockResolvedValue({ count: 0 });
    // #1569 group sweep: default to no open group orders (a no-op) so the
    // single-sweep assertions here are unaffected.
    mocks.groupOrderFindMany.mockResolvedValue([]);
    mocks.groupOrderUpdateMany.mockResolvedValue({ count: 0 });
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn({
        groupOrder: { updateMany: mocks.groupOrderUpdateMany },
        registration: { updateMany: mocks.registrationUpdateMany },
      })
    );
    mocks.stripeCheckoutSessionsExpire.mockResolvedValue(null);
  });

  it('updateDemoMode calls requireAdmin before updating', { timeout: 20_000 }, async () => {
    mocks.requireAdmin.mockResolvedValue('user-admin');
    mocks.eventUpdate.mockResolvedValue({ ...makeEvent({ demoMode: true }), slug: 'test-conf-2027' });

    const { updateDemoMode } = await import('../../src/app/(admin)/organizer/events/[slug]/settings/actions');
    await updateDemoMode('evt-1', true);

    expect(mocks.requireAdmin).toHaveBeenCalledTimes(1);
    expect(mocks.eventUpdate).toHaveBeenCalledWith({
      where: { id: 'evt-1' },
      data: { demoMode: true },
    });
  });

  it('updateDemoMode never reaches the DB if requireAdmin throws', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));

    const { updateDemoMode } = await import('../../src/app/(admin)/organizer/events/[slug]/settings/actions');

    await expect(updateDemoMode('evt-1', true)).rejects.toThrow('Unauthorized');
    expect(mocks.eventUpdate).not.toHaveBeenCalled();
  });
});

describe('Demo Mode — retroactive checkout sweep (issue #1464)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('user-admin');
    mocks.eventUpdate.mockResolvedValue({
      ...makeEvent({ demoMode: true }),
      slug: 'test-conf-2027',
    });
    mocks.registrationFindMany.mockResolvedValue([]);
    // Default to "cancel succeeded" so the happy-path test below expires the
    // session; the toggle-off-race test overrides this to `{ count: 0 }`.
    mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });
    // #1569 group sweep: default to no open group orders (a no-op) so the
    // single-sweep assertions here are unaffected.
    mocks.groupOrderFindMany.mockResolvedValue([]);
    mocks.groupOrderUpdateMany.mockResolvedValue({ count: 0 });
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn({
        groupOrder: { updateMany: mocks.groupOrderUpdateMany },
        registration: { updateMany: mocks.registrationUpdateMany },
      })
    );
    mocks.stripeCheckoutSessionsExpire.mockResolvedValue(null);
  });

  it('turning demoMode on expires open single-ticket sessions and cancels PENDING rows', async () => {
    const pendingWithSessions = [
      {
        id: 'reg-a',
        stripeCheckoutSessionId: 'cs_a',
        groupSeat: null,
      },
      {
        id: 'reg-b',
        stripeCheckoutSessionId: 'cs_b',
        groupSeat: null,
      },
    ];
    const groupLinked = {
      id: 'reg-group',
      stripeCheckoutSessionId: 'cs_group',
      groupSeat: { id: 'seat-1' },
    };
    mocks.registrationFindMany.mockResolvedValue(pendingWithSessions);

    const { updateDemoMode } = await import(
      '../../src/app/(admin)/organizer/events/[slug]/settings/actions'
    );
    await updateDemoMode('evt-1', true);

    expect(mocks.registrationFindMany).toHaveBeenCalledWith({
      where: {
        eventId: 'evt-1',
        status: 'PENDING',
        stripeCheckoutSessionId: { not: null },
        groupSeat: null,
      },
      select: {
        id: true,
        stripeCheckoutSessionId: true,
      },
    });
    expect(mocks.registrationUpdateMany).toHaveBeenCalledWith({
      where: { id: 'reg-a', status: 'PENDING', event: { demoMode: true } },
      data: { status: 'CANCELLED' },
    });
    expect(mocks.registrationUpdateMany).toHaveBeenCalledWith({
      where: { id: 'reg-b', status: 'PENDING', event: { demoMode: true } },
      data: { status: 'CANCELLED' },
    });
    expect(mocks.stripeCheckoutSessionsExpire).toHaveBeenCalledTimes(2);
    expect(mocks.stripeCheckoutSessionsExpire).toHaveBeenCalledWith('cs_a');
    expect(mocks.stripeCheckoutSessionsExpire).toHaveBeenCalledWith('cs_b');
    expect(mocks.stripeCheckoutSessionsExpire).not.toHaveBeenCalledWith(
      groupLinked.stripeCheckoutSessionId
    );
  });

  it('re-checks demoMode at cancel time and never expires a session whose cancel did not take effect', async () => {
    // Regression for two review findings on #1464: (round 1) request A finds
    // PENDING rows while demoMode is ON, then a concurrent request B flips it
    // OFF before A's cancel runs — the cancel's own `where` must require
    // `event.demoMode: true` so the DB, not app-level timing, decides whether
    // the cancellation is still valid; (round 4) the Stripe session must only
    // be expired AFTER that cancel actually took effect, or a real customer's
    // still-legitimate checkout session gets killed for no reason.
    mocks.registrationFindMany.mockResolvedValue([
      { id: 'reg-a', stripeCheckoutSessionId: 'cs_a', groupSeat: null },
    ]);
    // Simulates the DB seeing demoMode already flipped back to false: the
    // conditional update matches nothing, exactly as Prisma would against a
    // real toggled-off row.
    mocks.registrationUpdateMany.mockResolvedValue({ count: 0 });

    const { updateDemoMode } = await import(
      '../../src/app/(admin)/organizer/events/[slug]/settings/actions'
    );
    await updateDemoMode('evt-1', true);

    expect(mocks.registrationUpdateMany).toHaveBeenCalledWith({
      where: { id: 'reg-a', status: 'PENDING', event: { demoMode: true } },
      data: { status: 'CANCELLED' },
    });
    expect(mocks.stripeCheckoutSessionsExpire).not.toHaveBeenCalled();
  });

  it('turning demoMode off does not expire sessions or sweep registrations', async () => {
    mocks.eventUpdate.mockResolvedValue({
      ...makeEvent({ demoMode: false }),
      slug: 'test-conf-2027',
    });

    const { updateDemoMode } = await import(
      '../../src/app/(admin)/organizer/events/[slug]/settings/actions'
    );
    await updateDemoMode('evt-1', false);

    expect(mocks.stripeCheckoutSessionsExpire).not.toHaveBeenCalled();
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
    expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
  });
});

describe('Demo Mode — default-off behavior', () => {
  it('new events default to demoMode = false', () => {
    const event = makeEvent();
    expect(event.demoMode).toBe(false);
  });

  it('isDemoFlagActive returns false when no demo param present', () => {
    expect(isDemoFlagActive(null)).toBe(false);
    expect(isDemoFlagActive(undefined)).toBe(false);
    expect(isDemoFlagActive({})).toBe(false);
  });

  it('isDemoFlagActive returns true when demo param present (any value)', () => {
    expect(isDemoFlagActive({ demo: '' })).toBe(true);
    expect(isDemoFlagActive({ demo: 'attendee' })).toBe(true);
    expect(isDemoFlagActive({ demo: ['organizer'] })).toBe(true);
  });
});

describe('Demo Mode — role selection (#741)', () => {
  it('DEMO_ROLES is the full persona set in display order', () => {
    expect([...DEMO_ROLES]).toEqual([
      'organizer',
      'staff',
      'volunteer',
      'sponsor',
      'attendee',
    ]);
    expect(DEMO_ROLE_LABELS.organizer).toBe('Organizer');
    expect(DEMO_ROLE_LABELS.staff).toBe('Staff');
    expect(DEMO_ROLE_LABELS.volunteer).toBe('Volunteer');
    expect(DEMO_ROLE_LABELS.sponsor).toBe('Sponsor');
    expect(DEMO_ROLE_LABELS.attendee).toBe('Attendee');
  });

  it('admin is NOT a demo role — admins are never impersonated', () => {
    expect(DEMO_ROLES).not.toContain('admin');
  });

  it('isDemoRole validates known roles', () => {
    expect(isDemoRole('attendee')).toBe(true);
    expect(isDemoRole('organizer')).toBe(true);
    expect(isDemoRole('staff')).toBe(true);
    expect(isDemoRole('volunteer')).toBe(true);
    expect(isDemoRole('sponsor')).toBe(true);
  });

  it('isDemoRole rejects unknown / retired demo roles', () => {
    expect(isDemoRole('admin')).toBe(false);
    expect(isDemoRole('speaker')).toBe(false);
    expect(isDemoRole('reviewer')).toBe(false);
    expect(isDemoRole('promoter')).toBe(false);
    expect(isDemoRole('superuser')).toBe(false);
    expect(isDemoRole('')).toBe(false);
    expect(isDemoRole(null)).toBe(false);
    expect(isDemoRole(undefined)).toBe(false);
    expect(isDemoRole(123)).toBe(false);
  });

  it('parseDemoRole returns the role for valid input', () => {
    expect(parseDemoRole('attendee')).toBe('attendee');
    expect(parseDemoRole('sponsor')).toBe('sponsor');
    expect(parseDemoRole('organizer')).toBe('organizer');
    expect(parseDemoRole('staff')).toBe('staff');
    expect(parseDemoRole('volunteer')).toBe('volunteer');
  });

  it('parseDemoRole returns null for invalid input', () => {
    expect(parseDemoRole('admin')).toBe(null);
    expect(parseDemoRole('speaker')).toBe(null);
    expect(parseDemoRole('')).toBe(null);
    expect(parseDemoRole(null)).toBe(null);
    expect(parseDemoRole(undefined)).toBe(null);
  });

  it('getDemoRoleNav returns role-specific navigation items', () => {
    const attendeeNav = getDemoRoleNav('attendee');
    expect(attendeeNav.items.some((i) => i.label.includes('Register'))).toBe(true);

    const organizerNav = getDemoRoleNav('organizer');
    expect(organizerNav.items.some((i) => i.label.includes('overview'))).toBe(
      true
    );

    const staffNav = getDemoRoleNav('staff');
    expect(staffNav.items.some((i) => i.label.includes('Check-in'))).toBe(true);

    const volunteerNav = getDemoRoleNav('volunteer');
    expect(volunteerNav.items.some((i) => i.label.includes('Volunteer'))).toBe(
      true
    );

    const sponsorNav = getDemoRoleNav('sponsor');
    expect(
      sponsorNav.items.some((i) => i.label.toLowerCase().includes('sponsor'))
    ).toBe(true);
  });

  it('every role has a non-empty nav projection', () => {
    for (const role of DEMO_ROLES) {
      const nav = getDemoRoleNav(role);
      expect(nav.items.length).toBeGreaterThan(0);
    }
  });

  it('default profile links cover every role for an event (#1116 homes)', () => {
    const slug = 'conferenceos-demo';
    const links = getDemoDefaultProfileLinks(slug);
    expect(links.map((l) => l.role)).toEqual([...DEMO_ROLES]);
    // Organizer: cross-event home, not a single event workspace.
    expect(getDemoDefaultProfileHref('organizer', slug)).toBe('/organizer');
    // Staff: check-in staff home (event picker), not a single tool.
    expect(getDemoDefaultProfileHref('staff', slug)).toBe('/checkin');
    // Volunteer: event volunteer shifts surface (no personal portal yet).
    expect(getDemoDefaultProfileHref('volunteer', slug)).toBe(
      `/events/${slug}/volunteers?demo=volunteer`
    );
    // Sponsor without id: resolver route; with id: company portal.
    expect(getDemoDefaultProfileHref('sponsor', slug)).toBe(
      `/demo/role?role=sponsor&event=${encodeURIComponent(slug)}`
    );
    expect(
      getDemoDefaultProfileHref('sponsor', slug, {
        eventSponsorId: 'clxxxxxxxxsponsor01',
      })
    ).toBe('/sponsor/clxxxxxxxxsponsor01');
    // Attendee: private profile hub (real Clerk gate — demo does not mint a session).
    expect(getDemoDefaultProfileHref('attendee', slug)).toBe('/profile');
  });
});

describe('Demo Mode — ?demo query flag', () => {
  it('isDemoFlagActive detects the flag from search params', () => {
    expect(isDemoFlagActive({ demo: 'attendee' })).toBe(true);
    expect(isDemoFlagActive({ demo: '' })).toBe(true);
    expect(isDemoFlagActive({ demo: ['staff'] })).toBe(true);
  });

  it('isDemoFlagActive returns false without the flag', () => {
    expect(isDemoFlagActive({})).toBe(false);
    expect(isDemoFlagActive(null)).toBe(false);
    expect(isDemoFlagActive(undefined)).toBe(false);
    expect(isDemoFlagActive({} as { demo?: string })).toBe(false);
  });
});

describe('Demo Mode — session cookies (UI-only sitewide signal)', () => {
  it('exposes stable cookie names', () => {
    expect(DEMO_SESSION_COOKIE).toBe('cos-demo-session');
    expect(DEMO_EVENT_SLUG_COOKIE).toBe('cos-demo-event-slug');
    expect(DEMO_SESSION_COOKIE_VALUE).toBe('1');
  });

  it('isDemoSessionCookieActive is true only for known truthy values', () => {
    expect(isDemoSessionCookieActive('1')).toBe(true);
    expect(isDemoSessionCookieActive('true')).toBe(true);
    expect(isDemoSessionCookieActive('YES')).toBe(true);
    expect(isDemoSessionCookieActive('0')).toBe(false);
    expect(isDemoSessionCookieActive('')).toBe(false);
    expect(isDemoSessionCookieActive(null)).toBe(false);
    expect(isDemoSessionCookieActive(undefined)).toBe(false);
    expect(isDemoSessionCookieActive('admin')).toBe(false);
  });

  it('parseDemoEventSlugCookie accepts kebab-case slugs only', () => {
    expect(parseDemoEventSlugCookie('ai-space-jam-2027')).toBe(
      'ai-space-jam-2027'
    );
    expect(parseDemoEventSlugCookie('  conf-2027  ')).toBe('conf-2027');
    expect(parseDemoEventSlugCookie('Bad Slug')).toBe(null);
    expect(parseDemoEventSlugCookie('../etc')).toBe(null);
    expect(parseDemoEventSlugCookie('')).toBe(null);
    expect(parseDemoEventSlugCookie(null)).toBe(null);
  });

  it('shouldSuppressSitewideDemoBar hides on the previewed event paths', () => {
    expect(
      shouldSuppressSitewideDemoBar(
        '/organizer/events/ai-space-jam-2027/analytics',
        'ai-space-jam-2027'
      )
    ).toBe(true);
    expect(
      shouldSuppressSitewideDemoBar('/events/ai-space-jam-2027', 'ai-space-jam-2027')
    ).toBe(true);
    // Sitewide backend — show compact bar
    expect(shouldSuppressSitewideDemoBar('/organizer', 'ai-space-jam-2027')).toBe(
      false
    );
    expect(
      shouldSuppressSitewideDemoBar('/organizer/venues', 'ai-space-jam-2027')
    ).toBe(false);
    expect(
      shouldSuppressSitewideDemoBar('/organizer/reviews', 'ai-space-jam-2027')
    ).toBe(false);
    // Different event path with known cookie slug — keep compact bar
    expect(
      shouldSuppressSitewideDemoBar('/events/other-conf', 'ai-space-jam-2027')
    ).toBe(false);
  });

  it('buildDemoSessionCookieWrites / Clears are path-scoped UI cookies', () => {
    const writes = buildDemoSessionCookieWrites('ai-space-jam-2027');
    expect(writes.session).toContain(`${DEMO_SESSION_COOKIE}=1`);
    expect(writes.session).toContain('path=/');
    expect(writes.eventSlug).toContain(
      `${DEMO_EVENT_SLUG_COOKIE}=ai-space-jam-2027`
    );
    const clears = buildDemoSessionCookieClears();
    expect(clears.session).toContain('max-age=0');
    expect(clears.eventSlug).toContain('max-age=0');
  });

  it('isSecureDemoCookieHost is true only for non-localhost hosts', () => {
    expect(isSecureDemoCookieHost('conference-os-vercel.vercel.app')).toBe(
      true
    );
    expect(isSecureDemoCookieHost('example.com')).toBe(true);
    expect(isSecureDemoCookieHost('localhost')).toBe(false);
    expect(isSecureDemoCookieHost('127.0.0.1')).toBe(false);
    expect(isSecureDemoCookieHost('LOCALHOST')).toBe(false);
    expect(isSecureDemoCookieHost(null)).toBe(false);
    expect(isSecureDemoCookieHost(undefined)).toBe(false);
    expect(isSecureDemoCookieHost('')).toBe(false);
  });

  it('buildDemoSessionCookieWrites includes Secure when secure=true', () => {
    const writes = buildDemoSessionCookieWrites('ai-space-jam-2027', {
      secure: true,
    });
    expect(writes.session).toMatch(/;\s*Secure\b/);
    expect(writes.eventSlug).toMatch(/;\s*Secure\b/);
    expect(writes.session).toContain('samesite=lax');
    expect(writes.session).toContain('path=/');
  });

  it('buildDemoSessionCookieWrites omits Secure when secure=false or omitted', () => {
    const insecure = buildDemoSessionCookieWrites('ai-space-jam-2027', {
      secure: false,
    });
    const omitted = buildDemoSessionCookieWrites('ai-space-jam-2027');
    expect(insecure.session).not.toMatch(/;\s*Secure\b/i);
    expect(insecure.eventSlug).not.toMatch(/;\s*Secure\b/i);
    expect(omitted.session).not.toMatch(/;\s*Secure\b/i);
    expect(omitted.eventSlug).not.toMatch(/;\s*Secure\b/i);
  });

  it('buildDemoSessionCookieClears includes Secure when secure=true', () => {
    const clears = buildDemoSessionCookieClears({ secure: true });
    expect(clears.session).toMatch(/;\s*Secure\b/);
    expect(clears.eventSlug).toMatch(/;\s*Secure\b/);
    expect(clears.session).toContain('max-age=0');
  });

  it('buildDemoSessionCookieClears omits Secure when secure=false or omitted', () => {
    const insecure = buildDemoSessionCookieClears({ secure: false });
    const omitted = buildDemoSessionCookieClears();
    expect(insecure.session).not.toMatch(/;\s*Secure\b/i);
    expect(insecure.eventSlug).not.toMatch(/;\s*Secure\b/i);
    expect(omitted.session).not.toMatch(/;\s*Secure\b/i);
    expect(omitted.eventSlug).not.toMatch(/;\s*Secure\b/i);
  });
});

describe('Demo Mode — field redaction (projection)', () => {
  it('projectEventForDemoRole only returns allowlisted fields', () => {
    const event = makeEventWithRelations({ demoMode: true });
    const projection = projectEventForDemoRole(event, 'attendee');

    // Allowlisted fields present
    expect(projection).toHaveProperty('id');
    expect(projection).toHaveProperty('slug');
    expect(projection).toHaveProperty('name');
    expect(projection).toHaveProperty('description');
    expect(projection).toHaveProperty('startDate');
    expect(projection).toHaveProperty('endDate');
    expect(projection).toHaveProperty('venue');
    expect(projection).toHaveProperty('tracks');
    expect(projection).toHaveProperty('sessions');
    expect(projection).toHaveProperty('roleNav');
    expect(projection).toHaveProperty('demoRegistrationsCount');
  });

  it('projectEventForDemoRole NEVER exposes sensitive fields', () => {
    const event = makeEventWithRelations({
      demoMode: true,
      espListId: 'secret-list-id',
      espProvider: 'BEEHIIV',
      webinarApiKey: 'webinar-secret-key',
    });
    const projection = projectEventForDemoRole(event, 'attendee');

    // Sensitive fields must NOT be in the projection
    expect(projection).not.toHaveProperty('espListId');
    expect(projection).not.toHaveProperty('espProvider');
    expect(projection).not.toHaveProperty('webinarApiKey');
    expect(projection).not.toHaveProperty('webinarAccountId');
    expect(projection).not.toHaveProperty('supportEmail');
    expect(projection).not.toHaveProperty('customHeadScripts');
    expect(projection).not.toHaveProperty('gaMeasurementId');
    expect(projection).not.toHaveProperty('metaPixelId');
    expect(projection).not.toHaveProperty('linkedinPartnerId');
  });

  it('projectEventForDemoRole filters out unpublished sessions', () => {
    const event = makeEventWithRelations();
    const projection = projectEventForDemoRole(event, 'attendee');

    expect(projection.sessions).toHaveLength(1);
    expect(projection.sessions[0].id).toBe('sess-1');
    expect(projection.sessions[0].title).toBe('Keynote: AI in Practice');
  });

  it('projectEventForDemoRole returns synthetic (not real) registration count', () => {
    const event = makeEventWithRelations();
    const projection = projectEventForDemoRole(event, 'attendee');

    expect(projection.demoRegistrationsCount).toBe(0);
  });

  it('projectEventForDemoRole redacts venue to only name, city, state', () => {
    const event = makeEventWithRelations();
    const projection = projectEventForDemoRole(event, 'attendee');

    expect(projection.venue).toEqual({
      name: 'Convention Center',
      city: 'Durham',
      state: 'NC',
    });
    // No address, zip, wifi, emergency contact, etc.
    expect(projection.venue).not.toHaveProperty('address');
    expect(projection.venue).not.toHaveProperty('zip');
    expect(projection.venue).not.toHaveProperty('wifiPassword');
  });

  it('projectEventForDemoRole redacts tracks to only id and name', () => {
    const event = makeEventWithRelations();
    const projection = projectEventForDemoRole(event, 'attendee');

    expect(projection.tracks).toEqual([
      { id: 'track-1', name: 'AI & Society' },
      { id: 'track-2', name: 'DevOps' },
    ]);
  });

  it('projectEventForDemoRole redacts sessions — no speaker PII, no private notes', () => {
    const event = makeEventWithRelations();
    const projection = projectEventForDemoRole(event, 'attendee');

    const session = projection.sessions[0];
    expect(session).toHaveProperty('id');
    expect(session).toHaveProperty('title');
    expect(session).toHaveProperty('startTime');
    expect(session).toHaveProperty('endTime');
    expect(session).toHaveProperty('trackId');
    expect(session).toHaveProperty('roomName');
    expect(session).toHaveProperty('sessionType');

    // No speaker PII
    expect(session).not.toHaveProperty('speakerName');
    expect(session).not.toHaveProperty('speakerEmail');
    expect(session).not.toHaveProperty('speakerBio');
    expect(session).not.toHaveProperty('description');
  });
});

describe('Demo Mode — mutation denial', () => {
  it('rejectIfDemoMode rejects when a demo role is active', () => {
    const result = rejectIfDemoMode('attendee');
    expect(result.rejected).toBe(true);
    if (result.rejected) {
      expect(result.status).toBe(403);
      expect(result.message).toContain('Demo Mode');
    }
  });

  it('rejectIfDemoMode rejects for every demo role', () => {
    for (const role of DEMO_ROLES) {
      const result = rejectIfDemoMode(role);
      expect(result.rejected).toBe(true);
    }
  });

  it('rejectIfDemoMode allows mutations when no demo role is active', () => {
    expect(rejectIfDemoMode(null).rejected).toBe(false);
  });

  it('extractDemoRoleFromRequest detects demo role from demoRole param', () => {
    expect(extractDemoRoleFromRequest({ demoRole: 'staff' })).toBe('staff');
    expect(extractDemoRoleFromRequest({ demoRole: 'admin' })).toBe(null);
    expect(extractDemoRoleFromRequest({ demoRole: 'speaker' })).toBe(null);
    expect(extractDemoRoleFromRequest({ demoRole: null })).toBe(null);
  });

  it('extractDemoRoleFromRequest detects demo role from demo flag', () => {
    expect(extractDemoRoleFromRequest({ demo: 'attendee' })).toBe('attendee');
    expect(extractDemoRoleFromRequest({ demo: 'invalid' })).toBe(null);
  });

  it('extractDemoRoleFromRequest returns null when no demo params present', () => {
    expect(extractDemoRoleFromRequest({})).toBe(null);
    expect(extractDemoRoleFromRequest({ demoRole: null, demo: null })).toBe(null);
  });
});

describe('Demo Mode — cross-event isolation', () => {
  it('projectEventForDemoRole only projects the event passed to it', () => {
    const eventA = makeEventWithRelations({ id: 'evt-A', slug: 'event-a' });
    const eventB = makeEventWithRelations({ id: 'evt-B', slug: 'event-b' });

    const projectionA = projectEventForDemoRole(eventA, 'attendee');
    const projectionB = projectEventForDemoRole(eventB, 'attendee');

    expect(projectionA.id).toBe('evt-A');
    expect(projectionA.slug).toBe('event-a');
    expect(projectionB.id).toBe('evt-B');
    expect(projectionB.slug).toBe('event-b');
  });

  it('getDemoRoleNav does not carry event-scoped state across calls', () => {
    const nav1 = getDemoRoleNav('attendee');
    const nav2 = getDemoRoleNav('organizer');

    // Different roles produce different nav, no cross-contamination
    expect(nav1.items).not.toEqual(nav2.items);
    expect(nav1.items.length).toBeGreaterThan(0);
    expect(nav2.items.length).toBeGreaterThan(0);
  });
});

describe('Demo Mode — no real-role/session changes', () => {
  it('DEMO_ROLE_STORAGE_KEY is a client-side localStorage key, not a cookie', () => {
    expect(DEMO_ROLE_STORAGE_KEY).toBe('cos-demo-role');
    expect(DEMO_ROLE_STORAGE_KEY).not.toContain('auth');
    expect(DEMO_ROLE_STORAGE_KEY).not.toContain('session');
    expect(DEMO_ROLE_STORAGE_KEY).not.toContain('clerk');
  });

  it('rejectIfDemoMode returns 403, never 200 or redirect', () => {
    const result = rejectIfDemoMode('attendee');
    expect(result.rejected).toBe(true);
    if (result.rejected) {
      expect(result.status).toBe(403);
    }
  });

  it('parseDemoRole never returns "admin" — admin is never a demo role', () => {
    expect(parseDemoRole('admin')).toBe(null);
  });

  it('demo projection never includes Clerk user ID or role metadata', () => {
    const event = makeEventWithRelations();
    const projection = projectEventForDemoRole(event, 'attendee');

    expect(projection).not.toHaveProperty('userId');
    expect(projection).not.toHaveProperty('clerkId');
    expect(projection).not.toHaveProperty('publicMetadata');
    expect(projection).not.toHaveProperty('sessionToken');
  });

  it('event landing banner uses a gated published-session count, not the teaser length', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/app/(public)/events/[eventSlug]/page.tsx'),
      'utf8'
    );
    expect(source).toContain('countEventPublishedSessions');
    expect(source).toMatch(
      /validDemoRole\s*\n\s*\? countEventPublishedSessions\(event\.id\)/
    );
    expect(source).toContain(
      'Showing {demoPublishedSessionCount} published sessions.'
    );
    expect(source).not.toContain('demoProjection.sessions.length');
    expect(source).not.toMatch(
      /Showing \{featuredSessions\.length\} published sessions/
    );
  });
});

describe('Demo Mode — deep-link interstitial helpers (#1068)', () => {
  it('extractOrganizerEventSlug reads nested organizer paths and rejects list/new', () => {
    expect(extractOrganizerEventSlug('/organizer/events/ai-space-jam/checkin')).toBe(
      'ai-space-jam'
    );
    expect(extractOrganizerEventSlug('/organizer/events/ai-space-jam')).toBe(
      'ai-space-jam'
    );
    expect(extractOrganizerEventSlug('/organizer/events')).toBe(null);
    expect(extractOrganizerEventSlug('/organizer/events/new')).toBe(null);
    expect(extractOrganizerEventSlug('/organizer/venues')).toBe(null);
    expect(extractOrganizerEventSlug('/events/ai-space-jam')).toBe(null);
  });

  it('isEventScopedOrganizerPath matches only event workspace paths', () => {
    expect(isEventScopedOrganizerPath('/organizer/events/ai-space-jam/revenue')).toBe(
      true
    );
    expect(isEventScopedOrganizerPath('/organizer/events/new')).toBe(false);
    expect(isEventScopedOrganizerPath('/organizer/events')).toBe(false);
  });

  it('isSafeDemoPreviewNextPath enforces same-event organizer prefix (open redirect defense)', () => {
    const slug = 'ai-space-jam';
    expect(isSafeDemoPreviewNextPath(`/organizer/events/${slug}/checkin`, slug)).toBe(
      true
    );
    expect(
      isSafeDemoPreviewNextPath(`/organizer/events/${slug}/checkin?tab=a`, slug)
    ).toBe(true);
    expect(isSafeDemoPreviewNextPath(`/organizer/events/${slug}`, slug)).toBe(true);
    expect(isSafeDemoPreviewNextPath('/organizer/events/other/checkin', slug)).toBe(
      false
    );
    // #1116 role homes
    expect(isSafeDemoPreviewNextPath('/organizer', slug)).toBe(true);
    expect(isSafeDemoPreviewNextPath('/organizer/events', slug)).toBe(true);
    expect(isSafeDemoPreviewNextPath('/organizer/venues', slug)).toBe(false);
    expect(isSafeDemoPreviewNextPath('/checkin', slug)).toBe(true);
    expect(isSafeDemoPreviewNextPath(`/checkin/${slug}`, slug)).toBe(true);
    expect(isSafeDemoPreviewNextPath('/checkin/other-event', slug)).toBe(false);
    expect(isSafeDemoPreviewNextPath('/sponsor/clxxxxxxxxsponsor01', slug)).toBe(
      true
    );
    expect(isSafeDemoPreviewNextPath('/profile', slug)).toBe(true);
    expect(
      isSafeDemoPreviewNextPath(`/events/${slug}/volunteers`, slug)
    ).toBe(true);
    expect(isSafeDemoPreviewNextPath('//evil.com', slug)).toBe(false);
    expect(isSafeDemoPreviewNextPath('https://evil.com', slug)).toBe(false);
    expect(isSafeDemoPreviewNextPath('/sign-in', slug)).toBe(false);
    expect(isSafeDemoPreviewNextPath(null, slug)).toBe(false);
  });

  it('buildDemoPreviewInterstitialPath preserves safe next and falls back for unsafe', () => {
    const path = buildDemoPreviewInterstitialPath(
      'ai-space-jam',
      '/organizer/events/ai-space-jam/checkin'
    );
    expect(path.startsWith(DEMO_PREVIEW_INTERSTITIAL_PATH + '?')).toBe(true);
    expect(path).toContain('event=ai-space-jam');
    expect(path).toContain('next=%2Forganizer%2Fevents%2Fai-space-jam%2Fcheckin');

    const unsafe = buildDemoPreviewInterstitialPath(
      'ai-space-jam',
      'https://evil.example/phish'
    );
    expect(unsafe).toContain('event=ai-space-jam');
    expect(unsafe).toContain('next=%2Forganizer%2Fevents%2Fai-space-jam');
    expect(unsafe).not.toContain('evil');
  });
});
