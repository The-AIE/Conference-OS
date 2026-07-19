/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { ImageResponse } from 'next/og';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';

export const runtime = 'edge';

/**
 * GET /api/og/speaker-card?sessionId=<id>
 *
 * Generates a 1200×630 OG image for a speaker's "I'm speaking at" social
 * share card. Uses @vercel/og (built into next/og) — no extra package needed.
 *
 * Query params:
 *   sessionId  — required; the Session.id
 *
 * Falls back gracefully to a minimal card if the session or speaker data
 * is missing.
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const sessionId = searchParams.get('sessionId');

  if (!sessionId) {
    return new Response('sessionId is required', { status: 400 });
  }

  // Edge runtime can't use Prisma — fetch from our own public API instead
  const baseUrl = req.nextUrl.origin;
  const apiRes = await fetch(
    `${baseUrl}/api/public/session-card-data?sessionId=${encodeURIComponent(sessionId)}`,
    { next: { revalidate: 300 } }
  );

  interface SessionCardData {
    speakerName: string | null;
    speakerTitle: string | null;
    speakerCompany: string | null;
    speakerPhoto: string | null;
    title: string;
    sessionType: string;
    startTime: string | null;
    eventName: string;
    eventSlug: string;
  }

  let data: SessionCardData | null = null;
  if (apiRes.ok) {
    data = await apiRes.json();
  }

  const speakerName = data?.speakerName ?? 'Speaker';
  const speakerTitle = [data?.speakerTitle, data?.speakerCompany]
    .filter(Boolean)
    .join(' · ') || '';
  const talkTitle = data?.title ?? 'Session';
  const eventName = data?.eventName ?? 'ConferenceOS Event';
  const sessionType = data?.sessionType ?? 'TALK';

  // Format date string
  let dateStr = '';
  if (data?.startTime) {
    try {
      dateStr = new Date(data.startTime).toLocaleDateString('en-US', {
        month: 'long',
        day: 'numeric',
        year: 'numeric',
      });
    } catch {
      dateStr = '';
    }
  }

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
              maxWidth: data?.speakerPhoto ? '700px' : '1000px',
              marginBottom: '36px',
            }}
          >
            {talkTitle}
          </div>

          {/* Speaker info */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '20px', marginTop: 'auto' }}>
            {data?.speakerPhoto && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={data.speakerPhoto}
                width={80}
                height={80}
                style={{
                  borderRadius: '50%',
                  objectFit: 'cover',
                  border: `3px solid ${badgeColor}`,
                }}
                alt={speakerName}
              />
            )}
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
            conference-os-vercel.vercel.app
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
