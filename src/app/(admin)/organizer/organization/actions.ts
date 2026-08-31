'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { revalidatePath, updateTag } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import {
  ORGANIZATION_TEXT_FIELDS,
  type OrganizationFieldErrors,
  type OrganizationFormInput,
  normalizeOrganizationInput,
  validateOrganizationInput,
} from '@/lib/organization';
import { withSerializableRetry } from '@/lib/prisma-retry';
import { ensureSponsorDealPipeline } from '@/lib/crm/ensure-sponsor-pipeline';

export interface SaveOrganizationResult {
  ok: boolean;
  /** Field-level errors so the form can mark the offending input. */
  errors?: OrganizationFieldErrors;
  /** Set only when something failed that is not attributable to one field. */
  message?: string;
}

/**
 * Save the site identity singleton.
 *
 * Returns errors rather than throwing: a validation failure is an ordinary
 * outcome of a form submission, not an exception, and the caller needs the
 * per-field detail to be useful.
 */
export async function saveOrganization(
  input: OrganizationFormInput
): Promise<SaveOrganizationResult> {
  await requireAdmin();

  const errors = validateOrganizationInput(input);
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  const data = normalizeOrganizationInput(input);

  // Empty string from a <select> means "None" — store null, not "".
  const featuredEventId =
    input.featuredEventId && input.featuredEventId !== '' ? input.featuredEventId : null;
  const sponsorshipInboxEventId =
    input.sponsorshipInboxEventId && input.sponsorshipInboxEventId !== ''
      ? input.sponsorshipInboxEventId
      : null;

  try {
    // Organization is a singleton with no DB-level uniqueness constraint of
    // its own (it's identified by "the only row", not a natural key), so a
    // plain find-then-create-or-update is racy under concurrent saves — two
    // requests can each observe no row and both create one (#994).
    // withSerializableRetry (src/lib/prisma-retry.ts, already used for this
    // exact read-then-write shape by the first-run wizard's own identity
    // save, src/app/setup/actions.ts) makes Postgres itself detect and
    // reject the losing concurrent transaction instead of silently
    // producing two Organization rows.
    await withSerializableRetry(async (tx) => {
      const existing = await tx.organization.findFirst({ select: { id: true } });

      if (existing) {
        await tx.organization.update({
          where: { id: existing.id },
          data: { ...data, featuredEventId, sponsorshipInboxEventId },
        });
      } else {
        // Organization is a singleton; the first save creates it.
        const created = await tx.organization.create({
          data: {
            ...data,
            name: data.name ?? 'ConferenceOS',
            featuredEventId,
            sponsorshipInboxEventId,
          },
        });
        await ensureSponsorDealPipeline(tx, created.id);
      }
    });
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === 'P2021') {
      return {
        ok: false,
        message:
          'The Organization table does not exist yet. Apply the pending database migration, then try again.',
      };
    }
    if (code === 'P2003' || code === 'P2025') {
      return { ok: false, message: 'That event no longer exists. Pick another, or choose None.' };
    }
    throw error;
  }

  // The homepage reads this record, so refresh it immediately rather than
  // leaving the organizer to wonder whether the save took.
  revalidatePath('/');
  revalidatePath('/organizer/organization');
  revalidatePath('/organizer/support/sponsors');
  // Root layout caches Organization.faviconUrl for <link rel="icon"> (#746).
  // updateTag: Server Action read-your-own-writes (Next 16 cache API).
  updateTag('organization-favicon');

  return { ok: true };
}

/** Field list re-exported so the client form and the action cannot drift. */
export const EDITABLE_FIELDS = ORGANIZATION_TEXT_FIELDS;
