/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sessionFindFirst: vi.fn(),
  eventFindUnique: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    session: { findFirst: mocks.sessionFindFirst },
    // requirePublicEventAccess (session-card-data) loads the event row first.
    event: { findUnique: mocks.eventFindUnique },
  },
}));

/** Public event row returned by resolvePublicEventAccess for happy-path tests. */
function publicEventAccessRow(slug = 'event-one') {
  return {
    id: `evt-${slug}`,
    slug,
    status: 'PUBLISHED',
    visibility: 'PUBLIC' as const,
    accessPasswordHash: null,
  };
}

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));

vi.mock('next/og', () => ({
  ImageResponse: class extends Response {
    constructor() {
      super('rendered-image', {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    }
  },
}));

import SpeakerSharePage, {
  generateMetadata,
} from '../../src/app/(public)/events/[eventSlug]/speakers/[speakerId]/share/page';
import { GET as getSessionCardData } from '../../src/app/api/public/session-card-data/route';
import { GET as getSpeakerCard } from '../../src/app/api/og/speaker-card/route';
import {
  buildSpeakerEmbedCode,
  buildSpeakerShareUrls,
  configuredPublicOrigin,
  formatEventDate,
  normalizeHashtag,
  normalizeXHandle,
  resolveSpeakerCardPhotoUrl,
  speakerCardNameFontSize,
  speakerCardTalkTitleFontSize,
} from '@/lib/speaker-share';

const ENV_SNAPSHOT = { ...process.env };

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in ENV_SNAPSHOT)) delete process.env[key];
  }
  Object.assign(process.env, ENV_SNAPSHOT);
}

function publishedSession(overrides: Record<string, unknown> = {}) {
  return {
    id: 'session-one',
    title: 'Safe AI Systems',
    sessionType: 'TALK',
    speakerName: 'Alex Rivera',
    speakerTitle: 'Engineer',
    speakerCompany: 'Acme Corp',
    speakerPhoto: null as string | null,
    speakerXHandle: '@@alex_rivera',
    startTime: new Date('2026-01-01T01:30:00.000Z'),
    event: {
      name: 'Example Conf',
      slug: 'event-one',
      hashtag: '##ExampleConf',
      xHandle: '@@ExampleConf',
      timezone: 'America/New_York',
      scheduleStatus: 'PUBLISHED',
    },
    ...overrides,
  };
}

describe('speaker share helpers', () => {
  it('accepts only an explicit, clean HTTP(S) configured origin', () => {
    expect(configuredPublicOrigin('https://events.example/')).toBe('https://events.example');
    expect(configuredPublicOrigin('http://localhost:3000')).toBe('http://localhost:3000');
    expect(configuredPublicOrigin('https://events.example/base')).toBeNull();
    expect(configuredPublicOrigin('https://user:pass@events.example')).toBeNull();
    expect(configuredPublicOrigin('javascript:alert(1)')).toBeNull();
  });

  it('builds event-scoped card URLs and channel-specific UTM links', () => {
    const urls = buildSpeakerShareUrls('https://events.example', 'event-one', 'session-one');
    expect(urls.cardImage).toBe(
      'https://events.example/api/og/speaker-card?eventSlug=event-one&sessionId=session-one',
    );
    expect(new URL(urls.x).searchParams.get('utm_source')).toBe('x');
    expect(new URL(urls.linkedin).searchParams.get('utm_source')).toBe('linkedin');
    expect(new URL(urls.direct).searchParams.get('utm_source')).toBe('speaker_kit');
    expect(new URL(urls.embed).searchParams.get('utm_source')).toBe('speaker_embed');
    expect(new URL(urls.x).pathname).toBe('/events/event-one/schedule/session-one');
  });

  it('normalizes stored handle prefixes and formats in the event timezone', () => {
    expect(normalizeXHandle('@@ExampleConf')).toBe('@ExampleConf');
    expect(normalizeXHandle('https://x.com/alex_rivera')).toBe('@alex_rivera');
    expect(normalizeHashtag('###ExampleConf')).toBe('#ExampleConf');
    expect(formatEventDate('2026-01-01T01:30:00.000Z', 'America/New_York')).toBe(
      'Wednesday, December 31, 2025',
    );
  });

  it('escapes every dynamic embed attribute, including URLs and apostrophes', () => {
    const embed = buildSpeakerEmbedCode({
      href: 'https://events.example/session?a=1&b="two"',
      imageSrc: 'https://events.example/card?name=O\'Neil&kind=speaker',
      speakerName: 'Ada "Danger" O\'Neil <script>',
      eventName: 'AI & Friends',
    });
    expect(embed).toContain('a=1&amp;b=&quot;two&quot;');
    expect(embed).toContain('name=O&#39;Neil&amp;kind=speaker');
    expect(embed).toContain('Ada &quot;Danger&quot; O&#39;Neil &lt;script&gt; speaking at AI &amp; Friends');
    expect(embed).not.toContain('<script>');
  });

  it('resolves only same-origin portraits for card compositing', () => {
    const origin = 'https://events.example';
    expect(resolveSpeakerCardPhotoUrl(origin, '/avatars/space-jam/dr-nebula-vex.webp')).toBe(
      'https://events.example/avatars/space-jam/dr-nebula-vex.webp',
    );
    expect(
      resolveSpeakerCardPhotoUrl(origin, 'https://events.example/avatars/space-jam/lyra-kest.webp'),
    ).toBe('https://events.example/avatars/space-jam/lyra-kest.webp');
    // External placeholders and SSRF bait stay out of the edge fetch path.
    expect(
      resolveSpeakerCardPhotoUrl(
        origin,
        'https://api.dicebear.com/9.x/bottts/png?seed=Missing%20Avatar',
      ),
    ).toBeNull();
    expect(resolveSpeakerCardPhotoUrl(origin, 'https://untrusted.invalid/photo.jpg')).toBeNull();
    expect(resolveSpeakerCardPhotoUrl(origin, '//evil.example/x.webp')).toBeNull();
    expect(resolveSpeakerCardPhotoUrl(origin, '/avatars/../../../etc/passwd')).toBeNull();
    expect(resolveSpeakerCardPhotoUrl(origin, null)).toBeNull();
    expect(resolveSpeakerCardPhotoUrl(origin, '   ')).toBeNull();
  });

  it('steps talk and name sizes down for long composite labels', () => {
    expect(speakerCardTalkTitleFontSize('Short talk')).toBe(38);
    expect(
      speakerCardTalkTitleFontSize(
        'Opening Keynote: Let the Agents Run Check-In And Also Refill The Coffee',
      ),
    ).toBe(30);
    expect(
      speakerCardTalkTitleFontSize(
        'A'.repeat(91),
      ),
    ).toBe(26);
    expect(speakerCardNameFontSize('Ada')).toBe(32);
    expect(speakerCardNameFontSize('Dr. Nebula Vex Extra Long Name')).toBe(26); // 30 chars
    expect(speakerCardNameFontSize('A slightly longer name!!')).toBe(28); // 24 chars
    expect(speakerCardNameFontSize('Commander Supercalifragilistic')).toBe(26);
  });
});

describe('public session-card data route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: public event passes requirePublicEventAccess.
    mocks.eventFindUnique.mockImplementation(
      async ({ where }: { where: { slug: string } }) =>
        publicEventAccessRow(where.slug),
    );
  });

  it.each([
    'http://localhost/api/public/session-card-data',
    'http://localhost/api/public/session-card-data?sessionId=session-one',
    'http://localhost/api/public/session-card-data?eventSlug=event-one',
  ])('requires both valid route identifiers: %s', async (url) => {
    const response = await getSessionCardData(new NextRequest(url));
    expect(response.status).toBe(422);
    expect(mocks.sessionFindFirst).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('binds the session to its event and returns only published card fields', async () => {
    mocks.sessionFindFirst.mockResolvedValue(publishedSession());
    const response = await getSessionCardData(
      new NextRequest(
        'http://localhost/api/public/session-card-data?eventSlug=event-one&sessionId=session-one',
      ),
    );
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(mocks.eventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { slug: 'event-one' } }),
    );
    expect(mocks.sessionFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'session-one',
          isPublished: true,
          OR: [{ speakerName: { not: null } }, { speakers: { some: {} } }],
          sessionType: { notIn: ['BREAK', 'LUNCH', 'NETWORKING'] },
          event: { slug: 'event-one' },
        },
      }),
    );
    expect(body.eventSlug).toBe('event-one');
    expect(body.eventTimezone).toBe('America/New_York');
    // Portrait is public schedule data; OG compositing needs it (#725).
    expect(body).toHaveProperty('speakerPhoto', null);
  });

  it('returns the same-origin Space Jam portrait path for demo speakers', async () => {
    mocks.sessionFindFirst.mockResolvedValue(
      publishedSession({
        speakerName: 'Dr. Nebula Vex',
        speakerTitle: 'Chief Agent Architect',
        speakerCompany: 'Mission Control',
        speakerPhoto: '/avatars/space-jam/dr-nebula-vex.webp',
        title: 'Opening Keynote: Let the Agents Run Check-In',
        event: {
          name: 'AI Space Jam 2027',
          slug: 'ai-space-jam',
          hashtag: '#AISpaceJam',
          xHandle: '@AISpaceJam',
          timezone: 'America/New_York',
          scheduleStatus: 'PUBLISHED',
        },
      }),
    );
    const response = await getSessionCardData(
      new NextRequest(
        'http://localhost/api/public/session-card-data?eventSlug=ai-space-jam&sessionId=session-one',
      ),
    );
    const body = (await response.json()) as Record<string, unknown>;
    expect(response.status).toBe(200);
    expect(body.speakerPhoto).toBe('/avatars/space-jam/dr-nebula-vex.webp');
    expect(body.speakerName).toBe('Dr. Nebula Vex');
    expect(body.eventSlug).toBe('ai-space-jam');
  });

  it('returns 404 for a draft schedule even when the session row exists', async () => {
    mocks.sessionFindFirst.mockResolvedValue(
      publishedSession({
        event: { ...publishedSession().event, scheduleStatus: 'DRAFT' },
      }),
    );
    const response = await getSessionCardData(
      new NextRequest(
        'http://localhost/api/public/session-card-data?eventSlug=event-one&sessionId=session-one',
      ),
    );
    expect(response.status).toBe(404);
  });

  it('returns 404 when the event-scoped database lookup has no match', async () => {
    mocks.sessionFindFirst.mockResolvedValue(null);
    const response = await getSessionCardData(
      new NextRequest(
        'http://localhost/api/public/session-card-data?eventSlug=event-two&sessionId=session-one',
      ),
    );
    expect(response.status).toBe(404);
  });

  it('returns 401 when a password-gated private event has no unlock cookie', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'evt-private',
      slug: 'private-event',
      status: 'PUBLISHED',
      visibility: 'PRIVATE',
      accessPasswordHash: '$2a$10$placeholderhashforprivategate',
    });
    const response = await getSessionCardData(
      new NextRequest(
        'http://localhost/api/public/session-card-data?eventSlug=private-event&sessionId=session-one',
      ),
    );
    expect(response.status).toBe(401);
    expect(mocks.sessionFindFirst).not.toHaveBeenCalled();
  });
});

describe('speaker share page and metadata', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_APP_URL = 'https://self-hosted.example/';
    mocks.eventFindUnique.mockImplementation(async ({ where }: { where: { slug: string } }) => publicEventAccessRow(where.slug));
  });

  afterEach(restoreEnv);

  it('renders event-bound links, normalized copy, timezone date, and per-channel UTM', async () => {
    mocks.sessionFindFirst.mockResolvedValue(publishedSession());
    const result = (await SpeakerSharePage({
      params: Promise.resolve({ eventSlug: 'event-one', speakerId: 'session-one' }),
    })) as ReactElement<Record<string, unknown>>;

    expect(renderToStaticMarkup(result)).toContain('View your session →');
    expect(result.props.cardImageUrl).toBe(
      'https://self-hosted.example/api/og/speaker-card?eventSlug=event-one&sessionId=session-one',
    );
    expect(result.props.canonicalSessionUrl).toBe(
      'https://self-hosted.example/events/event-one/schedule/session-one',
    );
    expect(result.props.twitterText).toContain('@alex_rivera is speaking at @ExampleConf!');
    expect(result.props.twitterText).toContain('utm_source=x');
    expect(result.props.linkedinText).toContain('utm_source=linkedin');
    expect(result.props.eventDate).toBe('Wednesday, December 31, 2025');
  });

  it('uses the same scoped loader and event-bound OG route in metadata', async () => {
    mocks.sessionFindFirst.mockResolvedValue(publishedSession());
    const metadata = await generateMetadata({
      params: Promise.resolve({ eventSlug: 'event-one', speakerId: 'session-one' }),
    });
    const openGraph = metadata.openGraph as {
      images: Array<{ url: string }>;
    };

    expect(openGraph.images[0]?.url).toContain('eventSlug=event-one&sessionId=session-one');
    expect(metadata.alternates).toEqual({
      canonical: 'https://self-hosted.example/events/event-one/schedule/session-one',
    });
    expect(mocks.sessionFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ event: { slug: 'event-one' } }) }),
    );
  });

  it('404s the page for a draft schedule', async () => {
    mocks.sessionFindFirst.mockResolvedValue(
      publishedSession({
        id: 'draft-session',
        event: { ...publishedSession().event, scheduleStatus: 'DRAFT' },
      }),
    );
    await expect(
      SpeakerSharePage({
        params: Promise.resolve({ eventSlug: 'event-one', speakerId: 'draft-session' }),
      }),
    ).rejects.toMatchObject({ digest: 'NEXT_HTTP_ERROR_FALLBACK;404' });
  });
});

describe('speaker OG route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', mocks.fetch);
  });

  afterEach(() => {
    restoreEnv();
    vi.unstubAllGlobals();
  });

  it('requires eventSlug and sessionId before making a server-side request', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://self-hosted.example';
    const response = await getSpeakerCard(
      new NextRequest('https://attacker.invalid/api/og/speaker-card?sessionId=session-one'),
    );
    expect(response.status).toBe(400);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('self-fetches only the configured origin and never an external speaker photo', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://self-hosted.example';
    mocks.fetch.mockResolvedValue(
      Response.json({
        speakerName: 'Alex Rivera',
        speakerTitle: 'Engineer',
        speakerCompany: 'Acme Corp',
        speakerPhoto: 'https://untrusted.invalid/photo.jpg',
        title: 'Safe AI Systems',
        sessionType: 'TALK',
        startTime: '2026-01-01T01:30:00.000Z',
        eventName: 'Example Conf',
        eventSlug: 'event-one',
        eventTimezone: 'America/New_York',
      }),
    );

    const response = await getSpeakerCard(
      new NextRequest(
        'https://attacker.invalid/api/og/speaker-card?eventSlug=event-one&sessionId=session-one',
      ),
    );
    const fetchUrls = mocks.fetch.mock.calls.map((call) => String(call[0]));
    const origin = 'https://self-hosted.example';

    expect(response.status).toBe(200);
    expect(fetchUrls.length).toBeGreaterThan(0);
    // Isolation contract: every self-fetch (session data + fonts + optional
    // same-origin portrait) stays on the configured origin — never external
    // photo hosts. Missing/untrusted avatars fall back to initials.
    for (const url of fetchUrls) {
      expect(url.startsWith(origin)).toBe(true);
      expect(url).not.toContain('untrusted.invalid');
    }
    expect(fetchUrls).toContain(
      `${origin}/api/public/session-card-data?eventSlug=event-one&sessionId=session-one`,
    );
  });

  it('preflights a same-origin Space Jam portrait during compositing', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://self-hosted.example';
    const portraitPath = '/avatars/space-jam/dr-nebula-vex.webp';
    mocks.fetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/public/session-card-data')) {
        return Response.json({
          speakerName: 'Dr. Nebula Vex',
          speakerTitle: 'Chief Agent Architect',
          speakerCompany: 'Mission Control',
          speakerPhoto: portraitPath,
          title: 'Opening Keynote: Let the Agents Run Check-In',
          sessionType: 'KEYNOTE',
          startTime: '2027-06-15T13:00:00.000Z',
          eventName: 'AI Space Jam 2027',
          eventSlug: 'ai-space-jam',
          eventTimezone: 'America/New_York',
        });
      }
      if (url.endsWith(portraitPath)) {
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          status: 200,
          headers: { 'Content-Type': 'image/webp' },
        });
      }
      // Font loads (or anything else) — empty ok body is fine under the mock.
      return new Response(new Uint8Array(), {
        status: 200,
        headers: { 'Content-Type': 'font/ttf' },
      });
    });

    const response = await getSpeakerCard(
      new NextRequest(
        'https://attacker.invalid/api/og/speaker-card?eventSlug=ai-space-jam&sessionId=session-nebula',
      ),
    );
    const fetchUrls = mocks.fetch.mock.calls.map((call) => String(call[0]));
    const origin = 'https://self-hosted.example';

    expect(response.status).toBe(200);
    expect(fetchUrls).toContain(
      `${origin}/api/public/session-card-data?eventSlug=ai-space-jam&sessionId=session-nebula`,
    );
    expect(fetchUrls).toContain(`${origin}${portraitPath}`);
    for (const url of fetchUrls) {
      expect(url.startsWith(origin)).toBe(true);
    }
  });

  it('falls back to initials when the speaker has no avatar', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://self-hosted.example';
    mocks.fetch.mockResolvedValue(
      Response.json({
        speakerName: 'No Photo Speaker',
        speakerTitle: null,
        speakerCompany: null,
        speakerPhoto: null,
        title: 'A talk without a headshot',
        sessionType: 'TALK',
        startTime: null,
        eventName: 'AI Space Jam 2027',
        eventSlug: 'ai-space-jam',
        eventTimezone: 'America/New_York',
      }),
    );

    const response = await getSpeakerCard(
      new NextRequest(
        'https://self-hosted.example/api/og/speaker-card?eventSlug=ai-space-jam&sessionId=session-no-photo',
      ),
    );
    const fetchUrls = mocks.fetch.mock.calls.map((call) => String(call[0]));

    expect(response.status).toBe(200);
    // No portrait preflight when speakerPhoto is null.
    expect(fetchUrls.some((u) => u.includes('/avatars/'))).toBe(false);
  });

  it('fails safely when no valid application origin is configured', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'file:///tmp/conference-os';
    const response = await getSpeakerCard(
      new NextRequest(
        'https://request-host.example/api/og/speaker-card?eventSlug=event-one&sessionId=session-one',
      ),
    );
    expect(response.status).toBe(503);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});

describe('speaker share middleware exposure', () => {
  afterEach(restoreEnv);

  it('allows only the exact share surfaces while Clerk is unavailable', async () => {
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    mocks.eventFindUnique.mockResolvedValue(publicEventAccessRow());
    vi.resetModules();
    const [{ default: middleware }, { NextRequest: FreshNextRequest }] = await Promise.all([
      import('../../src/middleware'),
      import('next/server'),
    ]);

    const share = await middleware(
      new FreshNextRequest('http://localhost/events/event-one/speakers/session-one/share'),
    );
    const og = await middleware(
      new FreshNextRequest(
        'http://localhost/api/og/speaker-card?eventSlug=event-one&sessionId=session-one',
      ),
    );
    const adjacentOg = await middleware(
      new FreshNextRequest('http://localhost/api/og/private-card'),
    );
    const adjacentShare = await middleware(
      new FreshNextRequest('http://localhost/events/event-one/speakers/session-one/share/private'),
    );

    expect(share.status).toBe(200);
    expect(og.status).toBe(200);
    // #385: unknown adjacent paths fall through to Next (404), not
    // setup-required / sign-in. Only known protected prefixes redirect.
    expect(adjacentOg.status).toBe(200);
    expect(adjacentOg.headers.get('location')).toBeNull();
    expect(adjacentShare.status).toBe(200);
    expect(adjacentShare.headers.get('location')).toBeNull();
  });
});
