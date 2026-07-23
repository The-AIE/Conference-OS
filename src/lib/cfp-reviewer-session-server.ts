/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';
import { cookies } from 'next/headers';
import {
  CFP_REVIEWER_SESSION_COOKIE,
  CFP_REVIEWER_SESSION_TTL_MS,
  issueCfpReviewerSessionToken,
  verifyCfpReviewerSessionToken,
  type CfpReviewerSessionPayload,
} from '@/lib/cfp-reviewer-invite';

/**
 * Set httpOnly scoped session cookie after a successful magic-link claim.
 */
export async function setCfpReviewerSessionCookie(input: {
  reviewerId: string;
  eventId: string;
}): Promise<void> {
  const issued = issueCfpReviewerSessionToken({
    reviewerId: input.reviewerId,
    eventId: input.eventId,
  });
  const store = await cookies();
  store.set(CFP_REVIEWER_SESSION_COOKIE, issued.token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: Math.floor(CFP_REVIEWER_SESSION_TTL_MS / 1000),
  });
}

export async function clearCfpReviewerSessionCookie(): Promise<void> {
  const store = await cookies();
  store.delete(CFP_REVIEWER_SESSION_COOKIE);
}

export async function readCfpReviewerSessionPayload(): Promise<CfpReviewerSessionPayload | null> {
  try {
    const store = await cookies();
    const raw = store.get(CFP_REVIEWER_SESSION_COOKIE)?.value;
    if (!raw) return null;
    return verifyCfpReviewerSessionToken(raw);
  } catch {
    return null;
  }
}
