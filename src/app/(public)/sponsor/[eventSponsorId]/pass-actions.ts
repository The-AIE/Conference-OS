'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { revalidatePath } from 'next/cache';
import { getCurrentUser, requireAuthOrDemoEventSponsor } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { checkRateLimitPreset } from '@/lib/rate-limit';
import { sponsorAccessForUser } from '@/lib/sponsor-access';
import { changeSponsorPass } from '@/lib/services/sponsor-pass-assignment';
import { deliverSponsorPass } from '@/lib/services/sponsor-pass-delivery';

const unavailable = { success: false, status: 'unavailable',
  error: 'Could not confirm this change. Refresh the sponsor dashboard and check the pass.' } as const;
const conflict = { success: false, status: 'conflict',
  error: 'Refresh the dashboard and check access and the current pass before trying again.' } as const;
const retry = { success: false, status: 'retry',
  error: 'Delivery was not confirmed. Check the recipient and resend on this pass.' } as const;
const limited = { success: false, status: 'limited',
  error: 'Wait a moment before sending another pass.' } as const;

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[^A-Za-z0-9_-]/.test(value);
}

// Only the seat version and operation-specific fields travel from the browser.
// The service strictly parses the assembled command and locks the exact grant.
export async function changeSponsorPassAction(eventSponsorId: string, input: unknown) {
  if (!validId(eventSponsorId)) return unavailable;
  const path = '/sponsor/' + eventSponsorId;
  try {
    const portal = await requireAuthOrDemoEventSponsor(eventSponsorId, path);
    if (portal.mode !== 'user' || portal.readOnly !== false || !portal.userId) return unavailable;
    const actor = await getCurrentUser();
    if (!actor || actor.id !== portal.userId) return unavailable;
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        !('id' in input) || !validId(input.id) || !('operation' in input) ||
        !('expectedVersion' in input) || typeof input.expectedVersion !== 'number' ||
        !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) return unavailable;
    const { operation } = input;
    const recipient = operation === 'assign' || operation === 'reassign';
    if (!recipient && operation !== 'revoke' && operation !== 'resend') return unavailable;
    const allowed = recipient ? ['id', 'operation', 'expectedVersion', 'email', 'name'] :
      ['id', 'operation', 'expectedVersion'];
    if (Object.keys(input).some(key => !allowed.includes(key))) return unavailable;
    if (recipient && (!('email' in input) || typeof input.email !== 'string' ||
        !('name' in input) || (input.name !== null && typeof input.name !== 'string'))) return unavailable;

    const grant = actor.role === 'admin' ? { id: eventSponsorId } :
      (await sponsorAccessForUser(actor.id, actor.email, { id: eventSponsorId }))
        .find(row => row.id === eventSponsorId);
    if (!grant) return unavailable;
    const sponsorship = await prisma.eventSponsor.findUnique({
      where: grant, select: { eventId: true, event: { select: { demoMode: true } } },
    });
    if (!sponsorship || sponsorship.event.demoMode !== false) return unavailable;
    if (operation !== 'revoke') {
      const limit = await checkRateLimitPreset('sponsor:pass-delivery', actor.id, 'publicForm');
      if (!limit.allowed || limit.backendError) return limited;
    }
    const result = await changeSponsorPass(actor, {
      ...input, eventId: sponsorship.eventId, eventSponsorId,
    }, deliverSponsorPass);
    // A receipt can race another change. Reload even if this attempt lost.
    revalidatePath(path);
    if (result === 'sent' || result === 'revoked') return { success: true, status: result } as const;
    if (result === 'retry') return retry;
    return conflict;
  } catch {
    // Database, provider and identity exceptions may contain private fields.
    return unavailable;
  }
}
