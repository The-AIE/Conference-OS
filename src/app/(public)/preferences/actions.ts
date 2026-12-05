'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { getCurrentUser } from '@/lib/auth';
import { assertNotBot } from '@/lib/bot-protection';
import {
  COMM_CATEGORIES,
  COMM_CHANNELS,
  isCommCategory,
  isCommChannel,
  isValidCommEmail,
  normalizeCommEmail,
  upsertCommPreference,
  verifyPreferenceToken,
  type CommCategory,
  type CommChannel,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';
import { prisma } from '@/lib/db';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';
import { normalizePhone } from '@/lib/twilio';

export type SavePreferencesResult =
  | { success: true }
  | { success: false; error: string };

export type PreferenceUpdate = {
  channel: CommChannel;
  category: CommCategory;
  optedIn: boolean;
};

/**
 * Resolve the contact email for a preferences write: signed-in user email
 * or a valid preference token. Token email must match the submitted email
 * when both are present.
 */
async function resolvePreferenceIdentity(input: {
  email?: string;
  token?: string;
}): Promise<
  | { ok: true; email: string; clerkUserId: string | null }
  | { ok: false; error: string }
> {
  const user = await getCurrentUser();
  const tokenEmail = input.token
    ? verifyPreferenceToken(input.token)?.email
    : null;

  if (user?.email && isValidCommEmail(user.email)) {
    const signedIn = normalizeCommEmail(user.email);
    if (input.email && isValidCommEmail(input.email)) {
      const submitted = normalizeCommEmail(input.email);
      if (submitted !== signedIn && !tokenEmail) {
        return {
          ok: false,
          error: 'You can only update preferences for your signed-in email',
        };
      }
    }
    // Token may authorize a different email while signed in (e.g. managing a
    // forwarded unsubscribe link) — prefer explicit token when valid.
    if (tokenEmail) {
      return { ok: true, email: tokenEmail, clerkUserId: user.id };
    }
    return { ok: true, email: signedIn, clerkUserId: user.id };
  }

  if (tokenEmail) {
    return { ok: true, email: tokenEmail, clerkUserId: null };
  }

  return {
    ok: false,
    error:
      'Sign in or open a valid preferences link from your email to manage opt-ins',
  };
}

// server-action-guard: public — /preferences calls assertPublicActionRateLimit public:preferences-save and assertNotBot before a signed-in email or verifyPreferenceToken
export async function saveCommPreferencesAction(input: {
  email?: string;
  token?: string;
  phone?: string | null;
  updates: PreferenceUpdate[];
}): Promise<SavePreferencesResult> {
  if (!input || typeof input !== 'object') {
    return { success: false, error: 'Invalid request' };
  }
  if (!Array.isArray(input.updates) || input.updates.length === 0) {
    return { success: false, error: 'No preference changes to save' };
  }
  if (input.updates.length > COMM_CHANNELS.length * COMM_CATEGORIES.length) {
    return { success: false, error: 'Too many preference updates' };
  }

  const rl = await assertPublicActionRateLimit(
    'public:preferences-save',
    'publicForm'
  );
  if (!rl.ok) return { success: false, error: rl.error };

  const bot = await assertNotBot();
  if (!bot.ok) return { success: false, error: bot.error };

  const identity = await resolvePreferenceIdentity({
    email: input.email,
    token: input.token,
  });
  if (!identity.ok) return { success: false, error: identity.error };

  const phone =
    typeof input.phone === 'string' && input.phone.trim()
      ? normalizePhone(input.phone)
      : null;

  const db = prisma as unknown as CommPreferenceDb;

  for (const update of input.updates) {
    if (!update || typeof update !== 'object') {
      return { success: false, error: 'Invalid preference row' };
    }
    if (!isCommChannel(update.channel) || !isCommCategory(update.category)) {
      return { success: false, error: 'Invalid channel or category' };
    }
    if (typeof update.optedIn !== 'boolean') {
      return { success: false, error: 'Invalid opt-in value' };
    }

    const result = await upsertCommPreference(
      {
        email: identity.email,
        channel: update.channel,
        category: update.category,
        optedIn: update.optedIn,
        phone,
        clerkUserId: identity.clerkUserId,
      },
      db
    );
    if (!result.ok) {
      return { success: false, error: result.error };
    }
  }

  revalidatePath('/preferences');
  return { success: true };
}
