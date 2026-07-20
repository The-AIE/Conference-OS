/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { ImageResponse } from 'next/og';
import { NextRequest } from 'next/server';
import {
  configuredPublicOrigin,
  formatEventDate,
  isPublicShareIdentifier,
  speakerInitials,
} from '@/lib/speaker-share';

export const runtime = 'edge';

/**
 * GET /api/og/speaker-card?eventSlug=<slug>&sessionId=<id>
 *
 * Generates a 1200×630 OG image for a speaker's "I'm speaking at" social
 * share card. Uses @vercel/og (built into next/og) — no extra package needed.
 *
 * Query params:
 *   eventSlug  — required; binds the card to its owning event
 *   sessionId  — required; the Session.id
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const eventSlug = searchParams.get('eventSlug');
  const sessionId = searchParams.get('sessionId');

  if (!isPublicShareIdentifier(eventSlug) || !isPublicShareIdentifier(sessionId)) {
    return new Response('valid eventSlug and sessionId are required', { status: 400 });
  }

  const configuredOrigin = configuredPublicOrigin(process.env.NEXT_PUBLIC_APP_URL);
  if (!configuredOrigin) {
    return new Response('Speaker card origin is not configured', { status: 503 });
  }

  // Edge runtime cannot use Prisma. Fetch only the explicitly configured app
  // origin; never trust the request Host header as an SSRF destination.
  const dataUrl = new URL('/api/public/session-card-data', configuredOrigin);
  dataUrl.searchParams.set('eventSlug', eventSlug);
  dataUrl.searchParams.set('sessionId', sessionId);
  const apiRes = await fetch(dataUrl, { cache: 'no-store' });

  interface SessionCardData {
    speakerName: string | null;
    speakerTitle: string | null;
    speakerCompany: string | null;
    title: string;
    sessionType: string;
    startTime: string | null;
    eventName: string;
    eventSlug: string;
    eventTimezone: string;
  }

  if (!apiRes.ok) {
    return new Response('Speaker card data unavailable', {
      status: apiRes.status === 404 ? 404 : 502,
    });
  }

  const data = (await apiRes.json()) as SessionCardData;
  if (data.eventSlug !== eventSlug) {
    return new Response('Speaker card data unavailable', { status: 404 });
  }

  const speakerName = data.speakerName ?? 'Speaker';
  const speakerTitle = [data.speakerTitle, data.speakerCompany]
    .filter(Boolean)
    .join(' · ') || '';
  const talkTitle = data.title;
  const eventName = data.eventName;
  const sessionType = data.sessionType;
  const dateStr = formatEventDate(data.startTime, data.eventTimezone);
  const initials = speakerInitials(speakerName);
  const displayHost = new URL(configuredOrigin).host;

  const badgeColors: Record<string, string> = {
    KEYNOTE: '#f59e0b',
    WORKSHOP: '#8b5cf6',
    PANEL: '#06b6d4',
    LIGHTNING: '#f97316',
    TALK: '#6366f1',
  };
  const badgeColor = badgeColors[sessionType] ?? '#6366f1';

  return new ImageResponse(
    (
      <div
        style={{
          width: '1200px',
          height: '630px',
          background: 'linear-gradient(135deg, #0f0f23 0%, #1a1a3e 50%, #0f1729 100%)',
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
          fontFamily: 'system-ui, sans-serif',
          overflow: 'hidden',
        }}
      >
        {/* Decorative star dots */}
        {[20, 80, 150, 320, 500, 700, 900, 1050, 1150].map((x, i) => (
          <div
            key={i}
            style={{
              position: 'absolute',
              left: `${x}px`,
              top: `${[30, 80, 200, 50, 300, 100, 250, 400, 60][i]}px`,
              width: `${[2, 3, 2, 3, 2, 3, 2, 3, 2][i]}px`,
              height: `${[2, 3, 2, 3, 2, 3, 2, 3, 2][i]}px`,
              borderRadius: '50%',
              background: 'rgba(255,255,255,0.6)',
            }}
          />
        ))}

        {/* Left accent bar */}
        <div
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            bottom: 0,
            width: '6px',
            background: `linear-gradient(to bottom, ${badgeColor}, #6366f1)`,
          }}
        />

        {/* Main content */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            flex: 1,
            padding: '56px 72px 48px 80px',
          }}
        >
          {/* Top: "I'm speaking at" + event name */}
          <div style={{ display: 'flex', flexDirection: 'column', marginBottom: '32px' }}>
            <span
              style={{
                color: badgeColor,
                fontSize: '18px',
                fontWeight: 600,
                letterSpacing: '0.1em',
                textTransform: 'uppercase',
                marginBottom: '8px',
              }}
            >
              I&apos;m speaking at
            </span>
            <span
              style={{
                color: 'white',
                fontSize: '28px',
                fontWeight: 700,
              }}
            >
              {eventName}
            </span>
            {dateStr && (
              <span style={{ color: 'rgba(255,255,255,0.5)', fontSize: '18px', marginTop: '6px' }}>
                {dateStr}
              </span>
            )}
          </div>

          {/* Session type badge */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '12px',
              marginBottom: '20px',
            }}
          >
            <div
              style={{
                background: badgeColor,
                borderRadius: '6px',
                padding: '4px 12px',
                color: 'white',
                fontSize: '14px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
              }}
            >
              {sessionType}
            </div>
          </div>

          {/* Talk title */}
          <div
            style={{
              color: 'white',
              fontSize: talkTitle.length > 60 ? '32px' : '42px',
              fontWeight: 800,
              lineHeight: 1.15,
              maxWidth: '1000px',
              marginBottom: '36px',
            }}
          >
            {talkTitle}
          </div>

          {/* Speaker info */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '20px', marginTop: 'auto' }}>
            <div
              aria-label={speakerName}
              style={{
                width: '80px',
                height: '80px',
                borderRadius: '50%',
                border: `3px solid ${badgeColor}`,
                background: 'rgba(255,255,255,0.1)',
                color: 'white',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '28px',
                fontWeight: 800,
              }}
            >
              {initials}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              <span style={{ color: 'white', fontSize: '24px', fontWeight: 700 }}>
                {speakerName}
              </span>
              {speakerTitle && (
                <span style={{ color: 'rgba(255,255,255,0.6)', fontSize: '16px', marginTop: '4px' }}>
                  {speakerTitle}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Bottom branding strip */}
        <div
          style={{
            background: 'rgba(255,255,255,0.06)',
            borderTop: '1px solid rgba(255,255,255,0.1)',
            padding: '14px 80px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span style={{ color: 'rgba(255,255,255,0.4)', fontSize: '14px' }}>
            Powered by ConferenceOS
          </span>
          <span style={{ color: 'rgba(255,255,255,0.3)', fontSize: '13px' }}>
            {displayHost}
          </span>
        </div>
      </div>
    ),
    {
      width: 1200,
      height: 630,
    }
  );
}
