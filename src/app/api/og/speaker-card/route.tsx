/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { ImageResponse } from 'next/og';
import type { NextRequest } from 'next/server';
import {
  configuredPublicOrigin,
  formatEventDate,
  isPublicShareIdentifier,
  resolveSpeakerCardPhotoUrl,
  speakerCardNameFontSize,
  speakerCardTalkTitleFontSize,
  speakerInitials,
} from '@/lib/speaker-share';

export const runtime = 'edge';

/**
 * GET /api/og/speaker-card?eventSlug=<slug>&sessionId=<id>
 *
 * Generates a 1200×630 OG image for a speaker's "I'm speaking at" social
 * share card in the night-sky template (#706): deterministic nebula +
 * star field + one traced constellation on #050710, a glow-ringed avatar
 * (same-origin portrait when available — Space Jam painted cast in #725 —
 * else initials), and the monospace "I'm speaking at" treatment. Uses
 * @vercel/og (built into next/og) — no extra package needed.
 *
 * Query params:
 *   eventSlug  — required; binds the card to its owning event
 *   sessionId  — required; the Session.id
 */

const CARD_W = 1200;
const CARD_H = 630;

// Deterministic RNG so the background is identical on every render — the
// same seed the approved Speaker Card Generator artifact used.
function mulberry32(seed: number) {
  let a = seed | 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface CardStar {
  x: number;
  y: number;
  r: number;
  a: number;
  bright: boolean;
}

function buildSky() {
  const rng = mulberry32(20260724);
  const rand = (min: number, max: number) => min + rng() * (max - min);

  const stars: CardStar[] = [];
  for (let i = 0; i < 130; i++) {
    stars.push({
      x: rand(0, 1),
      y: rand(0, 1),
      r: rand(0.9, 2.4),
      a: rand(0.35, 0.9),
      bright: rng() < 0.14,
    });
  }

  // One fixed, already-traced constellation for texture — stars scattered
  // across the right two-thirds, clear of the avatar column, chained
  // nearest-neighbor like the hero animation settles them.
  const candidates: number[] = [];
  for (let i = 0; i < stars.length; i++) {
    if (stars[i].x > 0.34) candidates.push(i);
  }
  candidates.sort(() => rng() - 0.5);
  const picked = candidates.slice(0, 7);
  const remaining = picked.slice();
  const chain = [remaining.shift() as number];
  while (remaining.length) {
    const last = stars[chain[chain.length - 1]];
    let bestI = 0;
    let bestD = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const s = stars[remaining[i]];
      const d = Math.hypot(s.x - last.x, s.y - last.y);
      if (d < bestD) {
        bestD = d;
        bestI = i;
      }
    }
    chain.push(remaining[bestI]);
    remaining.splice(bestI, 1);
  }

  return { stars, chain };
}

const SKY = buildSky();
const CONSTELLATION_POINTS = SKY.chain
  .map((i) => `${(SKY.stars[i].x * CARD_W).toFixed(1)},${(SKY.stars[i].y * CARD_H).toFixed(1)}`)
  .join(' ');

async function loadFont(origin: string, path: string): Promise<ArrayBuffer | null> {
  try {
    const res = await fetch(new URL(path, origin));
    return res.ok ? await res.arrayBuffer() : null;
  } catch {
    return null;
  }
}

/**
 * Resolve a loadable same-origin portrait URL for Satori compositing.
 * Untrusted / external / missing photos return null → initials fallback.
 * Preflight keeps ImageResponse from failing the whole card on a 404 asset.
 */
async function loadSpeakerPortraitUrl(
  origin: string,
  photo: string | null | undefined,
): Promise<string | null> {
  const url = resolveSpeakerCardPhotoUrl(origin, photo);
  if (!url) return null;
  try {
    const res = await fetch(url, { cache: 'force-cache' });
    if (!res.ok) return null;
    const contentType = (res.headers.get('content-type') || '').split(';')[0]?.trim().toLowerCase();
    if (!contentType || !contentType.startsWith('image/')) return null;
    return url;
  } catch {
    return null;
  }
}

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
    speakerPhoto: string | null;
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
  const talkTitleSize = speakerCardTalkTitleFontSize(talkTitle);
  const nameSize = speakerCardNameFontSize(speakerName);
  const displayHost = new URL(configuredOrigin).host;

  // The correct static-weight TTF twins of the site's woff2 webfonts —
  // Satori cannot decode woff2. Fonts degrade gracefully: any that fail to
  // load simply fall out of the list and Satori substitutes what it has.
  // Portrait load is same-origin only (#725); external photos become initials.
  const [mono500, mono700, sans400, sans600, portraitUrl] = await Promise.all([
    loadFont(configuredOrigin, '/fonts/jetbrains-mono-500.ttf'),
    loadFont(configuredOrigin, '/fonts/jetbrains-mono-700.ttf'),
    loadFont(configuredOrigin, '/fonts/montserrat-400.ttf'),
    loadFont(configuredOrigin, '/fonts/montserrat-600.ttf'),
    loadSpeakerPortraitUrl(configuredOrigin, data.speakerPhoto),
  ]);
  const fonts = [
    mono500 && { name: 'JetBrains Mono', data: mono500, weight: 500 as const, style: 'normal' as const },
    mono700 && { name: 'JetBrains Mono', data: mono700, weight: 700 as const, style: 'normal' as const },
    sans400 && { name: 'Montserrat', data: sans400, weight: 400 as const, style: 'normal' as const },
    sans600 && { name: 'Montserrat', data: sans600, weight: 600 as const, style: 'normal' as const },
  ].filter((f): f is NonNullable<typeof f> => Boolean(f));

  const mono = 'JetBrains Mono, monospace';
  const sans = 'Montserrat, sans-serif';

  return new ImageResponse(
    (
      <div
        style={{
          width: `${CARD_W}px`,
          height: `${CARD_H}px`,
          background: '#050710',
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
          fontFamily: sans,
          overflow: 'hidden',
        }}
      >
        {/* Nebula — fixed radial-gradient blobs, deep indigo / sky blue / violet */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'radial-gradient(circle 400px at 24% 62%, rgba(28,63,102,0.8) 0%, rgba(28,63,102,0) 70%)',
          }}
        />
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'radial-gradient(circle 360px at 78% 28%, rgba(28,63,102,0.65) 0%, rgba(28,63,102,0) 70%)',
          }}
        />
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'radial-gradient(circle 360px at 68% 70%, rgba(125,211,252,0.38) 0%, rgba(125,211,252,0) 70%)',
          }}
        />
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'radial-gradient(circle 280px at 18% 22%, rgba(125,211,252,0.3) 0%, rgba(125,211,252,0) 70%)',
          }}
        />
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'radial-gradient(circle 220px at 50% 50%, rgba(167,139,250,0.16) 0%, rgba(167,139,250,0) 70%)',
          }}
        />

        {/* Star field + traced constellation — deterministic, same every render */}
        <svg
          width={CARD_W}
          height={CARD_H}
          viewBox={`0 0 ${CARD_W} ${CARD_H}`}
          style={{ position: 'absolute', top: 0, left: 0 }}
        >
          <polyline
            points={CONSTELLATION_POINTS}
            fill="none"
            stroke="rgba(125,211,252,0.28)"
            strokeWidth={1.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {SKY.stars.map((s, i) => (
            <circle
              key={i}
              cx={(s.x * CARD_W).toFixed(1)}
              cy={(s.y * CARD_H).toFixed(1)}
              r={s.bright ? s.r + 0.6 : s.r}
              fill={`rgba(234,244,255,${s.a.toFixed(2)})`}
            />
          ))}
        </svg>

        {/* Scrim so text stays legible over the nebula, then edge vignette */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'linear-gradient(90deg, rgba(5,7,16,0) 24%, rgba(5,7,16,0.35) 45%, rgba(5,7,16,0.5) 100%)',
          }}
        />
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'radial-gradient(ellipse at center, rgba(5,7,16,0) 45%, rgba(5,7,16,0.55) 100%)',
          }}
        />

        {/* Main content */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            flex: 1,
            padding: '48px 72px 0',
          }}
        >
          {/* Eyebrow: I'm speaking at {event} */}
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span
              style={{
                fontFamily: mono,
                fontWeight: 700,
                fontSize: '24px',
                letterSpacing: '0.04em',
                color: 'rgba(125,211,252,0.9)',
              }}
            >
              I&apos;m speaking at {eventName}
            </span>
            {dateStr && (
              <span
                style={{
                  fontFamily: mono,
                  fontWeight: 500,
                  fontSize: '15px',
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                  color: '#6c84a0',
                  marginTop: '8px',
                }}
              >
                {dateStr}
              </span>
            )}
          </div>

          {/* Avatar + talk/speaker block */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '52px',
              flex: 1,
              marginTop: '12px',
            }}
          >
            <div
              aria-label={speakerName}
              style={{
                width: '220px',
                height: '220px',
                borderRadius: '50%',
                border: '2px solid rgba(125,211,252,0.6)',
                boxShadow: '0 0 42px rgba(125,211,252,0.45)',
                background: 'radial-gradient(circle at 50% 40%, #1b2434 0%, #0e1420 100%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontFamily: mono,
                fontWeight: 700,
                fontSize: '72px',
                color: 'rgba(125,211,252,0.8)',
                flexShrink: 0,
                overflow: 'hidden',
              }}
            >
              {portraitUrl ? (
                // Satori ImageResponse requires a plain <img>, not next/image.
                // eslint-disable-next-line @next/next/no-img-element -- Satori requires plain img
                <img
                  src={portraitUrl}
                  width={220}
                  height={220}
                  alt=""
                  style={{
                    width: '220px',
                    height: '220px',
                    objectFit: 'cover',
                    borderRadius: '50%',
                  }}
                />
              ) : (
                initials
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
              <span
                style={{
                  fontFamily: mono,
                  fontWeight: 500,
                  fontSize: '14px',
                  letterSpacing: '0.14em',
                  textTransform: 'uppercase',
                  color: 'rgba(125,211,252,0.75)',
                }}
              >
                {sessionType}
              </span>
              <span
                style={{
                  fontFamily: sans,
                  fontWeight: 600,
                  fontSize: `${talkTitleSize}px`,
                  lineHeight: 1.2,
                  color: '#e7f1fb',
                  marginTop: '10px',
                  maxWidth: '780px',
                }}
              >
                {talkTitle}
              </span>
              <span
                style={{
                  fontFamily: mono,
                  fontWeight: 700,
                  fontSize: `${nameSize}px`,
                  letterSpacing: '0.03em',
                  textTransform: 'uppercase',
                  color: '#f2f8ff',
                  marginTop: '26px',
                }}
              >
                {speakerName}
              </span>
              {speakerTitle && (
                <span
                  style={{
                    fontFamily: sans,
                    fontWeight: 400,
                    fontSize: '19px',
                    color: '#9db4cc',
                    marginTop: '8px',
                  }}
                >
                  {speakerTitle}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Bottom branding strip */}
        <div
          style={{
            background: 'rgba(5,7,16,0.6)',
            borderTop: '1px solid rgba(125,211,252,0.14)',
            padding: '16px 72px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span
            style={{
              fontFamily: mono,
              fontWeight: 500,
              fontSize: '13px',
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              color: '#6c84a0',
            }}
          >
            Powered by ConferenceOS
          </span>
          <span
            style={{
              fontFamily: mono,
              fontWeight: 500,
              fontSize: '13px',
              letterSpacing: '0.06em',
              color: 'rgba(108,132,160,0.8)',
            }}
          >
            {displayHost}
          </span>
        </div>
      </div>
    ),
    {
      width: CARD_W,
      height: CARD_H,
      ...(fonts.length ? { fonts } : {}),
    }
  );
}
