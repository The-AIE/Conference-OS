/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isNextControlFlowError, parseBody } from '@/lib/api-validation';
import { getCurrentUser } from '@/lib/auth';
import { assertNotBot } from '@/lib/bot-protection';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';
import {
  isValidCommEmail,
  normalizeCommEmail,
  verifyPreferenceToken,
} from '@/lib/comm-preferences';
import { prisma } from '@/lib/db';
import {
  asPushSubscriptionDb,
  deleteOwnedPushSubscription,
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
  email?: string | null;
  token?: string | null;
  registrationId?: string | null;
};

const pushBodySchema = z
  .object({
    endpoint: z.string().optional(),
    keys: z
      .object({
        p256dh: z.string().optional(),
        auth: z.string().optional(),
      })
      .passthrough()
      .optional(),
    expirationTime: z.number().nullable().optional(),
    email: z.string().nullish(),
    token: z.string().nullish(),
    registrationId: z.string().nullable().optional(),
  })
  .passthrough();

const deleteBodySchema = z
  .object({
    endpoint: z.string().optional(),
    email: z.string().nullish(),
    token: z.string().nullish(),
  })
  .passthrough();

async function parsePushBody(request: Request): Promise<Body | Response> {
  return parseBody(pushBodySchema, request);
}

async function parseDeleteBody(request: Request): Promise<Body | Response> {
  return parseBody(deleteBodySchema, request);
}

async function resolveIdentity(input: {
  email?: string | null;
  token?: string | null;
}): Promise<
  | {
      ok: true;
      email: string | undefined;
      clerkUserId: string | null;
      claimUnlinkedClerkId: boolean;
    }
  | { ok: false; error: string; status: number }
> {
  const user = await getCurrentUser();
  const tokenEmailRaw = input.token
    ? verifyPreferenceToken(input.token)?.email
    : null;
  const tokenEmail = tokenEmailRaw ? normalizeCommEmail(tokenEmailRaw) : null;

  if (user?.email && isValidCommEmail(user.email)) {
    const signedIn = normalizeCommEmail(user.email);
    if (tokenEmail) {
      // A forwarded token authorizes that email. Bind this Clerk id onto an
      // unlinked row only when the token email is the signed-in account's own.
      return {
        ok: true,
        email: tokenEmail,
        clerkUserId: user.id,
        claimUnlinkedClerkId: tokenEmail === signedIn,
      };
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
    return {
      ok: true,
      email: signedIn,
      clerkUserId: user.id,
      claimUnlinkedClerkId: true,
    };
  }

  if (tokenEmail) {
    return {
      ok: true,
      email: tokenEmail,
      clerkUserId: user?.id ?? null,
      claimUnlinkedClerkId: false,
    };
  }

  if (user?.id) {
    // No verified primary email. Keep the Clerk id so this caller can
    // refresh and delete rows they already own. Leave email undefined so
    // it cannot match a null or empty stored email.
    return {
      ok: true,
      email: undefined,
      clerkUserId: user.id,
      claimUnlinkedClerkId: false,
    };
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
  try {
    const ip = clientIpFromRequest(request);
    const rl = await checkRateLimitPreset('public:push-subscribe', ip, 'publicBurst');
    if (!rl.allowed) {
      return rateLimitResponse(rl);
    }

    if (!isWebPushConfigured()) {
      return errorResponse('ERR_INT_001', { message: 'Web push is not configured' });
    }

    // Classify bots before identity resolution or writes on subscription creation.
    const bot = await assertNotBot();
    if (!bot.ok) {
      return errorResponse('ERR_AUTH_002', { message: bot.error });
    }

    const parsed = await parsePushBody(request);
    if (parsed instanceof Response) return parsed;
    const body = parsed as Body;

    const identity = await resolveIdentity({
      email: body.email,
      token: body.token,
    });
    if (!identity.ok) {
      return errorResponse(
        identity.status === 401 ? 'ERR_AUTH_001' : 'ERR_AUTH_002',
        { message: identity.error }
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
        claimUnlinkedClerkId: identity.claimUnlinkedClerkId,
        registrationId: body.registrationId ?? null,
        userAgent: request.headers.get('user-agent'),
      },
      asPushSubscriptionDb(prisma)
    );

    if (!result.ok) {
      if ('reason' in result) {
        if (result.reason === 'persistence_failure') {
          return errorResponse('ERR_API_004');
        }
        return NextResponse.json(
          { ok: true },
          { status: 200, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      return errorResponse('ERR_API_001', { message: result.error });
    }

    return NextResponse.json(
      { ok: true },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}

/**
 * Remove a push subscription for the authorized contact.
 */
export async function DELETE(request: NextRequest) {
  try {
    const parsed = await parseDeleteBody(request);
    if (parsed instanceof Response) return parsed;
    const body = parsed as Body;

    const identity = await resolveIdentity({
      email: body.email,
      token: body.token,
    });
    if (!identity.ok) {
      return errorResponse(
        identity.status === 401 ? 'ERR_AUTH_001' : 'ERR_AUTH_002',
        { message: identity.error }
      );
    }

    const endpoint = body.endpoint?.trim() ?? '';
    if (!endpoint) {
      return errorResponse('ERR_API_001', { message: 'endpoint is required' });
    }

    const removed = await deleteOwnedPushSubscription(prisma, {
      endpoint,
      email: identity.email,
      clerkUserId: identity.clerkUserId,
    });

    return NextResponse.json(
      { ok: true, removed },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
