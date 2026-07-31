/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { assertNotBot } from '@/lib/bot-protection';
import {
  isValidCommEmail,
  normalizeCommEmail,
  verifyPreferenceToken,
} from '@/lib/comm-preferences';
import { prisma } from '@/lib/db';
import {
  asPushSubscriptionDb,
  deletePushSubscriptionByEndpoint,
  upsertPushSubscription,
} from '@/lib/push-subscriptions';
import { isWebPushConfigured } from '@/lib/web-push';
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from '@/lib/rate-limit';

type Body = {
  endpoint?: string;
  keys?: { p256dh?: string; auth?: string };
  expirationTime?: number | null;
  email?: string;
  token?: string;
  registrationId?: string | null;
};

async function resolveIdentity(input: {
  email?: string;
  token?: string;
}): Promise<
  | { ok: true; email: string; clerkUserId: string | null }
  | { ok: false; error: string; status: number }
> {
  const user = await getCurrentUser();
  const tokenEmail = input.token
    ? verifyPreferenceToken(input.token)?.email
    : null;

  if (user?.email && isValidCommEmail(user.email)) {
    const signedIn = normalizeCommEmail(user.email);
    if (tokenEmail) {
      return { ok: true, email: tokenEmail, clerkUserId: user.id };
    }
    if (input.email && isValidCommEmail(input.email)) {
      const submitted = normalizeCommEmail(input.email);
      if (submitted !== signedIn) {
        return {
          ok: false,
          error: 'You can only manage push for your signed-in email',
          status: 403,
        };
      }
    }
    return { ok: true, email: signedIn, clerkUserId: user.id };
  }

  if (tokenEmail) {
    return { ok: true, email: tokenEmail, clerkUserId: null };
  }

  return {
    ok: false,
    error:
      'Sign in or open a valid preferences link to manage push subscriptions',
    status: 401,
  };
}

/**
 * Capture a browser PushSubscription for the authenticated contact.
 * Prompting for permission is client-side only after opt-in.
 */
export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  const rl = await checkRateLimitPreset('public:push-subscribe', ip, 'publicBurst');
  if (!rl.allowed) {
    return rateLimitResponse(rl);
  }

  if (!isWebPushConfigured()) {
    return NextResponse.json(
      { error: 'Web push is not configured' },
      { status: 503 }
    );
  }

  // #963 item 4 / #965 finding 3: additive bot classification, checked
  // before any identity resolution or DB write. DELETE is not gated here —
  // it already requires the same identity check plus row ownership, which
  // a bot without valid credentials cannot clear anyway.
  const bot = await assertNotBot();
  if (!bot.ok) {
    return NextResponse.json({ error: bot.error }, { status: 403 });
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const identity = await resolveIdentity({
    email: body.email,
    token: body.token,
  });
  if (!identity.ok) {
    return NextResponse.json(
      { error: identity.error },
      { status: identity.status }
    );
  }

  const result = await upsertPushSubscription(
    {
      endpoint: body.endpoint ?? '',
      keys: {
        p256dh: body.keys?.p256dh ?? '',
        auth: body.keys?.auth ?? '',
      },
      expirationTime: body.expirationTime ?? null,
      email: identity.email,
      clerkUserId: identity.clerkUserId,
      registrationId: body.registrationId ?? null,
      userAgent: request.headers.get('user-agent'),
    },
    asPushSubscriptionDb(prisma)
  );

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }

  return NextResponse.json(
    { ok: true, id: result.id },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}

/**
 * Remove a push subscription for the authorized contact.
 */
export async function DELETE(request: NextRequest) {
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const identity = await resolveIdentity({
    email: body.email,
    token: body.token,
  });
  if (!identity.ok) {
    return NextResponse.json(
      { error: identity.error },
      { status: identity.status }
    );
  }

  const endpoint = body.endpoint?.trim() ?? '';
  if (!endpoint) {
    return NextResponse.json({ error: 'endpoint is required' }, { status: 400 });
  }

  // Only delete if the row belongs to this identity (or has no email yet).
  const existing = await prisma.pushSubscription.findUnique({
    where: { endpoint },
    select: { email: true, clerkUserId: true },
  });
  if (!existing) {
    return NextResponse.json({ ok: true, removed: 0 });
  }
  if (
    existing.email &&
    normalizeCommEmail(existing.email) !== identity.email &&
    existing.clerkUserId !== identity.clerkUserId
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const removed = await deletePushSubscriptionByEndpoint(
    endpoint,
    asPushSubscriptionDb(prisma)
  );

  return NextResponse.json(
    { ok: true, removed },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
