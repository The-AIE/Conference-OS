'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { revalidatePath, updateTag } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  ORGANIZATION_TEXT_FIELDS,
  type OrganizationFieldErrors,
  type OrganizationFormInput,
  normalizeOrganizationInput,
  validateOrganizationInput,
} from '@/lib/organization';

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

  try {
    const existing = await prisma.organization.findFirst({ select: { id: true } });

    if (existing) {
      await prisma.organization.update({
        where: { id: existing.id },
        data: { ...data, featuredEventId },
      });
    } else {
      // Organization is a singleton; the first save creates it.
      await prisma.organization.create({
        data: {
          ...data,
          name: data.name ?? 'ConferenceOS',
          featuredEventId,
        },
      });
    }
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
  // Root layout caches Organization.faviconUrl for <link rel="icon"> (#746).
  // updateTag: Server Action read-your-own-writes (Next 16 cache API).
  updateTag('organization-favicon');

  return { ok: true };
}

/** Field list re-exported so the client form and the action cannot drift. */
export const EDITABLE_FIELDS = ORGANIZATION_TEXT_FIELDS;
