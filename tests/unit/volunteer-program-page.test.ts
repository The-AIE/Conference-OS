/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  needFindMany: vi.fn(),
  resolveEventAccessGate: vi.fn(),
  getPublicVolunteerProgram: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    volunteerNeed: { findMany: mocks.needFindMany },
  },
}));

vi.mock('@/lib/event-access-server', () => ({
  resolveEventAccessGate: mocks.resolveEventAccessGate,
}));

vi.mock('@/lib/volunteer-program-service', () => ({
  getPublicVolunteerProgram: mocks.getPublicVolunteerProgram,
  submitVolunteerApplication: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  redirect: mocks.redirect,
  notFound: mocks.notFound,
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children?: ReactNode;
    [key: string]: unknown;
  }) => createElement('a', { href, ...props }, children),
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: () => undefined })),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

import { buildRecordingPhotoReleaseText } from '../../src/lib/recording-release-consent';
import VolunteersPublicPage, {
  generateMetadata,
} from '../../src/app/(public)/events/[eventSlug]/volunteers/page';

const HASH = 'HASH_SENTINEL_do_not_leak';
const EVENT_ID = 'EVENT_ID_SENTINEL';
const PRIVATE_NOTE = 'PRIVATE_NOTE_SENTINEL';

const eventRow = {
  id: 'event_1',
  name: 'Summit',
  slug: 'summit',
  timezone: 'America/New_York',
  startDate: new Date('2027-06-02T13:00:00.000Z'),
  endDate: new Date('2027-06-04T21:00:00.000Z'),
  visibility: 'PRIVATE',
  accessPasswordHash: HASH,
};

function program(overrides: Record<string, unknown> = {}) {
  return {
    event: {
      id: EVENT_ID,
      name: 'Summit',
      slug: 'summit',
      startDate: '2027-06-02T13:00:00.000Z',
      endDate: '2027-06-04T21:00:00.000Z',
    },
    enabled: true,
    signupOpen: true,
    acceptingApplications: true,
    deadline: null,
    intro: 'Tell us how you would like to help.',
    eligibility: 'Organizers review each application.',
    interests: [
      { id: 'check-in', label: 'Check-in and registration' },
      { id: 'other', label: 'Other' },
    ],
    benefits: [
      {
        id: 'general-conference-pass',
        label: 'Free general conference pass',
        conditions: 'The organizer issues the general conference pass.',
      },
    ],
    waiver: null,
    internalNotes: PRIVATE_NOTE,
    draftWaiverText: 'DRAFT_WAIVER_SENTINEL',
    ...overrides,
  };
}

async function renderPage() {
  return renderToStaticMarkup(
    await VolunteersPublicPage({
      params: Promise.resolve({ eventSlug: 'summit' }),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.eventFindUnique.mockResolvedValue(eventRow);
  mocks.needFindMany.mockResolvedValue([]);
  mocks.resolveEventAccessGate.mockResolvedValue({ allowed: true });
  mocks.getPublicVolunteerProgram.mockResolvedValue({
    ok: true,
    value: program(),
  });
});

describe('public volunteer page', () => {
  it('redirects a locked event before loading needs or the program', async () => {
    mocks.resolveEventAccessGate.mockResolvedValue({ allowed: false });

    await expect(renderPage()).rejects.toThrow('REDIRECT:/events/summit/access');

    expect(mocks.resolveEventAccessGate).toHaveBeenCalledWith({
      visibility: 'PRIVATE',
      accessPasswordHash: HASH,
      eventSlug: 'summit',
      isAccessPath: false,
    });
    expect(mocks.needFindMany).not.toHaveBeenCalled();
    expect(mocks.getPublicVolunteerProgram).not.toHaveBeenCalled();
  });

  it('shows interest with zero published needs and omits private fields and hardcoded perks', async () => {
    const html = await renderPage();

    expect(html).toContain('Tell us how you would like to help.');
    expect(html).toContain('Organizers review each application.');
    expect(html).toContain('Free general conference pass');
    expect(html).toContain('The organizer issues the general conference pass.');
    expect(html).toContain('Check-in and registration');
    expect(html).toContain('Submit interest');
    expect(html).toContain('does not assign a role');
    expect(html).not.toContain(HASH);
    expect(html).not.toContain(EVENT_ID);
    expect(html).not.toContain(PRIVATE_NOTE);
    expect(html).not.toContain('DRAFT_WAIVER_SENTINEL');
    expect(html).not.toContain('Volunteer t-shirt');
    expect(html).not.toContain('Meals during your assigned shifts');
    expect(html).not.toContain('Behind-the-scenes');
    expect(html).not.toContain('18+');
    expect(html).not.toContain('Sign up for a specific need');
  });

  it('explains a closed program and does not render a submit control', async () => {
    mocks.getPublicVolunteerProgram.mockResolvedValue({
      ok: true,
      value: program({
        signupOpen: false,
        acceptingApplications: false,
        benefits: [],
      }),
    });

    const html = await renderPage();

    expect(html).toContain('Volunteer interest applications are closed.');
    expect(html).not.toContain('Submit interest');
    expect(html).not.toContain('type="submit"');
    expect(html).not.toContain('Free general conference pass');
  });

  it('explains an expired deadline without a submit control', async () => {
    mocks.getPublicVolunteerProgram.mockResolvedValue({
      ok: true,
      value: program({
        acceptingApplications: false,
        deadline: '2020-01-01T00:00:00.000Z',
        benefits: [],
      }),
    });

    const html = await renderPage();

    expect(html).toContain('The volunteer interest deadline has passed.');
    expect(html).toContain('Interest deadline');
    expect(html).toContain('Tell us how you would like to help.');
    expect(html).toContain('Organizers review each application.');
    expect(html).not.toContain('Submit interest');
  });

  it('shows an honest empty state when the program is off and no needs are published', async () => {
    mocks.getPublicVolunteerProgram.mockResolvedValue({
      ok: true,
      value: program({
        enabled: false,
        signupOpen: false,
        acceptingApplications: false,
        intro: '',
        eligibility: '',
        interests: [],
        benefits: [],
      }),
    });

    const html = await renderPage();

    expect(html).toContain(
      'There are no open volunteer opportunities for Summit right now.',
    );
    expect(html).not.toContain('Submit interest');
    expect(html).not.toContain('Volunteer t-shirt');
    expect(html).not.toContain(HASH);
  });

  it('hides saved interest terms when the program is off and a need is published', async () => {
    mocks.needFindMany.mockResolvedValue([
      {
        id: 'need_1',
        title: 'Registration desk',
        description: 'Welcome attendees at the published need.',
        slotsNeeded: 2,
        location: 'Lobby',
        startTime: null,
        endTime: null,
        signups: [],
      },
    ]);
    mocks.getPublicVolunteerProgram.mockResolvedValue({
      ok: true,
      value: program({
        enabled: false,
        signupOpen: false,
        acceptingApplications: false,
        deadline: '2027-05-01T16:00:00.000Z',
        intro: 'DISABLED_INTRO_SENTINEL',
        eligibility: 'DISABLED_ELIGIBILITY_SENTINEL',
        interests: [],
        benefits: [
          {
            id: 'saved-offer',
            label: 'DISABLED_OFFER_SENTINEL',
            conditions: 'DISABLED_OFFER_CONDITIONS_SENTINEL',
          },
        ],
      }),
    });

    const html = await renderPage();

    expect(html).toContain('Registration desk');
    expect(html).toContain('Welcome attendees at the published need.');
    expect(html).toContain('Sign up for a specific need');
    expect(html).toContain('name="needId"');
    expect(html).toContain(buildRecordingPhotoReleaseText('Summit', 'volunteer_signup'));
    expect(html).not.toContain('DISABLED_INTRO_SENTINEL');
    expect(html).not.toContain('DISABLED_ELIGIBILITY_SENTINEL');
    expect(html).not.toContain('DISABLED_OFFER_SENTINEL');
    expect(html).not.toContain('DISABLED_OFFER_CONDITIONS_SENTINEL');
    expect(html).not.toContain('Interest deadline');
    expect(html).not.toContain('Configured offers');
    expect(html).not.toContain('Submit interest');
    expect(html).not.toContain('>Eligibility<');
  });

  it('keeps published needs available beside general interest', async () => {
    mocks.needFindMany.mockResolvedValue([
      {
        id: 'need_1',
        title: 'Registration desk',
        description: 'Welcome attendees.',
        slotsNeeded: 2,
        location: 'Lobby',
        startTime: null,
        endTime: null,
        signups: [],
      },
    ]);

    const html = await renderPage();

    expect(html).toContain('Submit interest');
    expect(html).toContain('Sign up for a specific need');
    expect(html).toContain('Registration desk');
    expect(html).toContain('name="needId"');
  });

  it('does not select the access hash for metadata', async () => {
    mocks.eventFindUnique.mockResolvedValueOnce({ name: 'Summit' });

    await generateMetadata({
      params: Promise.resolve({ eventSlug: 'summit' }),
    });

    expect(mocks.eventFindUnique).toHaveBeenCalledWith({
      where: { slug: 'summit' },
      select: { name: true },
    });
  });
});
