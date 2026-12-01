/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { eventAccessCookieName } from '@/lib/event-access';
import { ImageResponse } from 'next/og';
import type { NextRequest } from 'next/server';
import {
  isValidPullQuoteId,
  pullQuotePublicOrigin,
} from '@/lib/pull-quotes';
import {
  isPublicShareIdentifier,
  speakerInitials,
} from '@/lib/speaker-share';

// The canonical event-cookie helper uses Node cryptography.
export const runtime = 'nodejs';

/** Launchpad / product defaults when event theme is unset. */
const DEFAULT_PRIMARY = '#307fe2';
const DEFAULT_ACCENT = '#ef8b39';
const DEFAULT_DARK = '#0f0f23';

const HEX = /^#([0-9a-f]{6})$/i;

function safeHex(value: string | null | undefined, fallback: string): string {
  return value && HEX.test(value) ? value : fallback;
}

/**
 * Serve a branded 1200×630 pull-quote card at GET /api/og/quote-card?eventSlug=<slug>&quoteId=<id>,
 * reusing the speaker-card ImageResponse pattern without another image-generation dependency.
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const eventSlug = searchParams.get('eventSlug');
  const quoteId = searchParams.get('quoteId');

  if (!isPublicShareIdentifier(eventSlug) || !isValidPullQuoteId(quoteId)) {
    return new Response('valid eventSlug and quoteId are required', { status: 400 });
  }

  const configuredOrigin = pullQuotePublicOrigin(process.env.NEXT_PUBLIC_APP_URL);
  if (!configuredOrigin) {
    return new Response('Quote card origin is not configured', { status: 503 });
  }

  const dataUrl = new URL('/api/public/quote-card-data', configuredOrigin);
  dataUrl.searchParams.set('eventSlug', eventSlug);
  dataUrl.searchParams.set('quoteId', quoteId);
  // The configured first-party origin needs only the event unlock and Clerk session.
  // Do not forward unrelated cookies from a custom event domain.
  const cookie = dataUrl.protocol !== 'https:' ? '' : [eventAccessCookieName(eventSlug), '__session']
    .map((name) => req.cookies.get(name)).filter((value) => value !== undefined)
    .map(({ name, value }) => `${name}=${value}`).join('; ');
  const apiRes = await fetch(dataUrl, { cache: 'no-store', headers: { cookie } });

  interface QuoteCardData {
    quoteText: string;
    speakerName: string;
    speakerTitle: string | null;
    speakerCompany: string | null;
    sessionTitle: string;
    eventName: string;
    eventSlug: string;
    themePrimaryColor: string | null;
    themeAccentColor: string | null;
    hashtag: string | null;
  }

  if (!apiRes.ok) {
    return new Response('Quote card data unavailable', {
      status: [401, 404].includes(apiRes.status) ? apiRes.status : 502,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  }

  const data = (await apiRes.json()) as QuoteCardData;
  if (data.eventSlug !== eventSlug) {
    return new Response('Quote card data unavailable', { status: 404 });
  }

  const primary = safeHex(data.themePrimaryColor, DEFAULT_PRIMARY);
  const accent = safeHex(data.themeAccentColor, DEFAULT_ACCENT);
  const speakerName = data.speakerName;
  const roleLine = [data.speakerTitle, data.speakerCompany]
    .filter(Boolean)
    .join(' · ');
  const quote = data.quoteText;
  const quoteSize =
    quote.length > 180 ? 28 : quote.length > 120 ? 34 : quote.length > 80 ? 40 : 48;
  const initials = speakerInitials(speakerName);
  const displayHost = new URL(configuredOrigin).host;
  const hashtag = data.hashtag?.replace(/^#/, '') ?? null;

  return new ImageResponse(
    (
      <div
        style={{
          width: '1200px',
          height: '630px',
          background: `linear-gradient(135deg, ${DEFAULT_DARK} 0%, #1a1a3e 55%, #0f1729 100%)`,
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
          fontFamily: 'system-ui, sans-serif',
          overflow: 'hidden',
        }}
      >
        {/* Accent corner glow */}
        <div
          style={{
            position: 'absolute',
            right: '-80px',
            top: '-80px',
            width: '320px',
            height: '320px',
            borderRadius: '50%',
            background: accent,
            opacity: 0.18,
          }}
        />
        <div
          style={{
            position: 'absolute',
            left: '-60px',
            bottom: '-60px',
            width: '240px',
            height: '240px',
            borderRadius: '50%',
            background: primary,
            opacity: 0.2,
          }}
        />

        {/* Left accent bar */}
        <div
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            bottom: 0,
            width: '8px',
            background: `linear-gradient(to bottom, ${accent}, ${primary})`,
          }}
        />

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            flex: 1,
            padding: '52px 72px 40px 80px',
          }}
        >
          {/* Event label */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '28px' }}>
            <span
              style={{
                color: accent,
                fontSize: '16px',
                fontWeight: 700,
                letterSpacing: '0.12em',
                textTransform: 'uppercase',
              }}
            >
              Pull quote
            </span>
            <span style={{ color: 'rgba(255,255,255,0.35)', fontSize: '16px' }}>·</span>
            <span style={{ color: 'rgba(255,255,255,0.75)', fontSize: '18px', fontWeight: 600 }}>
              {data.eventName}
            </span>
            {hashtag && (
              <span style={{ color: primary, fontSize: '16px', fontWeight: 600, marginLeft: '8px' }}>
                #{hashtag}
              </span>
            )}
          </div>

          {/* Quote mark + text */}
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
            <span
              style={{
                color: accent,
                fontSize: '72px',
                fontWeight: 800,
                lineHeight: 0.8,
                marginBottom: '8px',
              }}
            >
              “
            </span>
            <div
              style={{
                color: 'white',
                fontSize: `${quoteSize}px`,
                fontWeight: 700,
                lineHeight: 1.25,
                maxWidth: '1000px',
              }}
            >
              {quote}
            </div>
          </div>

          {/* Attribution */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '18px',
              marginTop: '28px',
            }}
          >
            <div
              style={{
                width: '64px',
                height: '64px',
                borderRadius: '50%',
                border: `3px solid ${primary}`,
                background: 'rgba(255,255,255,0.08)',
                color: 'white',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '22px',
                fontWeight: 800,
              }}
            >
              {initials}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              <span style={{ color: 'white', fontSize: '22px', fontWeight: 700 }}>
                {speakerName}
              </span>
              {roleLine ? (
                <span style={{ color: 'rgba(255,255,255,0.55)', fontSize: '15px', marginTop: '2px' }}>
                  {roleLine}
                </span>
              ) : null}
              <span style={{ color: 'rgba(255,255,255,0.4)', fontSize: '14px', marginTop: '4px' }}>
                {data.sessionTitle}
              </span>
            </div>
          </div>
        </div>

        <div
          style={{
            background: 'rgba(255,255,255,0.06)',
            borderTop: '1px solid rgba(255,255,255,0.1)',
            padding: '12px 80px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span style={{ color: 'rgba(255,255,255,0.4)', fontSize: '13px' }}>
            Powered by ConferenceOS
          </span>
          <span style={{ color: 'rgba(255,255,255,0.3)', fontSize: '12px' }}>
            {displayHost}
          </span>
        </div>
      </div>
    ),
    {
      width: 1200,
      height: 630,
      headers: { 'Cache-Control': 'private, no-store' },
    },
  );
}
