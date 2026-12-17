'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { AppError } from '@/lib/errors';
import { revalidatePath, updateTag } from 'next/cache';
import { requireSiteAdmin } from '@/lib/event-permission';
import { ORG_ROOT_BRANDING_CACHE_TAG } from '@/lib/organization-root-branding';
import {
  type OrganizationFieldErrors,
  type OrganizationFormInput,
  normalizeOrganizationInput,
  validateOrganizationInput,
} from '@/lib/organization';
import { withSerializableRetry, SERIALIZABLE_CONFLICT } from '@/lib/prisma-retry';
import { ensureSponsorDealPipeline } from '@/lib/crm/ensure-sponsor-pipeline';

export interface SaveOrganizationResult {
  ok: boolean;
  code?: "ERR_API_006";
  status?: 409;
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
  await requireSiteAdmin();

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
    // Organization has no singleton uniqueness constraint, so concurrent first saves can both observe
    // an empty table. withSerializableRetry lets PostgreSQL reject and retry the conflicting
    // transaction instead of creating two rows.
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
    }, { exhaustion: "typed" });
  } catch (error) {
    if (error instanceof AppError && error.code === 'ERR_API_006') return { ok: false, code: SERIALIZABLE_CONFLICT.code, status: SERIALIZABLE_CONFLICT.status, message: SERIALIZABLE_CONFLICT.error };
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
  // Invalidate the root layout favicon cache with updateTag so this Server Action provides
  // read-your-own-writes behavior.
  updateTag(ORG_ROOT_BRANDING_CACHE_TAG);

  return { ok: true };
}
