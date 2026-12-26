'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requirePageActor } from '@/lib/auth';
import { createLogger } from '@/lib/logger';
import { isPrismaSerializationConflict } from '@/lib/prisma-retry';
import {
  addSponsorContact,
  removeSponsorContact,
  updateSponsorContact,
  type SponsorContactInput,
  type SponsorContactResult,
} from '@/lib/sponsor-contact-management';
import { SponsorContactScopeError } from '@/lib/sponsor-contact-revocation';

type ActionResult = { success: boolean; error?: string; warning?: string | null };

const log = createLogger('sponsor-contacts');
const id = z.string().trim().min(1).max(128);
const shown = z.string().min(1).max(400);
const contact = z.object({
  name: z.string().max(400), email: z.string().max(400), role: z.string().max(40), isPrimary: z.boolean(),
}).strict();
const unavailable = 'Contact management is unavailable. Refresh your sponsorship and try again.';
const messages = {
  denied: unavailable,
  missing: 'That contact is no longer on file. Refresh and try again.',
  invalid: 'Check the contact name, email and role.',
  last: 'Add another contact before removing the only one.',
  primary: 'Ask an organizer to change the primary contact for a company with multiple sponsorships.',
  grant: 'This contact can’t be added here. Ask the event organizer to add them.',
} as const;

async function respond(eventSponsorId: string, run: () => Promise<SponsorContactResult>): Promise<ActionResult> {
  try {
    const result = await run();
    if (!result.ok) return { success: false, error: result.error ?? messages[result.reason] };
    revalidatePath('/sponsor');
    revalidatePath('/sponsor/' + eventSponsorId);
    return { success: true, warning: result.warning };
  } catch (error) {
    if (error instanceof SponsorContactScopeError) return { success: false, error: error.message };
    // Error messages can contain contact data; log only a fixed class.
    log.warn('Sponsor contact action failed', {
      errorClass: isPrismaSerializationConflict(error) ? 'SerializationConflict' : error instanceof Error ? 'Error' : 'Unknown',
    });
    return { success: false, error: unavailable };
  }
}

export async function addSponsorContactAction(eventSponsorId: string, input: SponsorContactInput): Promise<ActionResult> {
  const actor = await requirePageActor('/sponsor').catch(() => null);
  const parsed = contact.safeParse(input);
  if (!actor || !id.safeParse(eventSponsorId).success) return { success: false, error: unavailable };
  if (!parsed.success) return { success: false, error: messages.invalid };
  return respond(eventSponsorId, () => addSponsorContact(eventSponsorId, actor.id, parsed.data));
}

export async function updateSponsorContactAction(
  eventSponsorId: string, contactId: string, input: SponsorContactInput, seenEmail: string,
): Promise<ActionResult> {
  const actor = await requirePageActor('/sponsor').catch(() => null);
  const parsed = contact.safeParse(input);
  if (!actor || !id.safeParse(eventSponsorId).success) return { success: false, error: unavailable };
  if (!id.safeParse(contactId).success || !shown.safeParse(seenEmail).success) return { success: false, error: messages.missing };
  if (!parsed.success) return { success: false, error: messages.invalid };
  return respond(eventSponsorId, () => updateSponsorContact(eventSponsorId, actor.id, contactId, parsed.data, seenEmail));
}

export async function removeSponsorContactAction(
  eventSponsorId: string, contactId: string, seenEmail: string,
): Promise<ActionResult> {
  const actor = await requirePageActor('/sponsor').catch(() => null);
  if (!actor || !id.safeParse(eventSponsorId).success) return { success: false, error: unavailable };
  if (!id.safeParse(contactId).success || !shown.safeParse(seenEmail).success) return { success: false, error: messages.missing };
  return respond(eventSponsorId, () => removeSponsorContact(eventSponsorId, actor.id, contactId, seenEmail));
}
