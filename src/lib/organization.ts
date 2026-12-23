/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * Organization — the site identity singleton.
 *
 * Exactly one row per deployment. It exists so the public site's branding is
 * data an organizer edits rather than string literals compiled into
 * src/app/page.tsx, which is what made this codebase serve exactly one
 * conference.
 *
 * Pure form validation lives in organization-form.ts (client-safe). This
 * module re-exports those helpers for server callers and unit tests, and owns
 * the DB accessors that require prisma.
 */

import { createLogger } from "@/lib/logger";
import type { Organization } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withSerializableRetry } from '@/lib/prisma-retry';
import { ensureSponsorDealPipeline } from '@/lib/crm/ensure-sponsor-pipeline';

const log = createLogger("lib-organization");

export {
  ORGANIZATION_TEXT_FIELDS,
  ORGANIZATION_URL_FIELDS,
  ORGANIZATION_IMAGE_URL_FIELDS,
  ORGANIZATION_URL_MAX_LENGTH,
  isValidUrlOrPath,
  organizationUrlFieldError,
  isValidEmail,
  validateOrganizationInput,
  normalizeOrganizationInput,
} from '@/lib/organization-form';

export type {
  OrganizationTextField,
  OrganizationFormInput,
  OrganizationFieldErrors,
} from '@/lib/organization-form';

/**
 * Read the organization singleton and return null for a genuinely missing row or migration drift so
 * public rendering can continue. Callers that offer creation must classify null separately to avoid
 * presenting a create form over an unreadable existing row.
 */
export async function getOrganization(): Promise<Organization | null> {
  try {
    return await prisma.organization.findFirst();
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === 'P2021') {
      log.warn('[organization] table does not exist yet; run the migration. Using defaults.');
      return null;
    }
    if (code === 'P2022') {
      log.warn('[organization] a column is missing (schema drift); run the migration. Using defaults.');
      return null;
    }
    throw error;
  }
}

export type OrganizationAbsenceReason = 'no-row' | 'schema-mismatch';

/**
 * After getOrganization returns null, distinguish an empty table from a live row hidden by a
 * missing table or column migration. Writable callers must never treat schema drift as permission
 * to create a duplicate singleton.
 */
export async function classifyMissingOrganization(): Promise<OrganizationAbsenceReason> {
  try {
    const existing = await prisma.organization.findFirst({ select: { id: true } });
    return existing ? 'schema-mismatch' : 'no-row';
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === 'P2021' || code === 'P2022') return 'schema-mismatch';
    throw error;
  }
}

/**
 * Create the default organization row for admin settings, but surface missing migrations rather
 * than swallowing them. Use Serializable retry around the unconstrained singleton find-then-create
 * so concurrent callers cannot create duplicates.
 */
export async function getOrCreateOrganization(): Promise<Organization> {
  return withSerializableRetry(async (tx) => {
    const existing = await tx.organization.findFirst();
    if (existing) return existing;
    const created = await tx.organization.create({ data: { name: 'ConferenceOS' } });
    await ensureSponsorDealPipeline(tx, created.id);
    return created;
  });
}
