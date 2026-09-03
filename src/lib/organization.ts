/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
 * Read the singleton.
 *
 * Returns null when the row is absent, when the table itself does not exist
 * (Prisma P2021), or when a selected column is missing (Prisma P2022 schema
 * drift). The Organization migration may not be applied yet, and a fresh
 * install — or a deployment whose DB is behind the code — has to render rather
 * than 500 — the same decision made in src/lib/homepage-data.ts.
 *
 * Callers that offer a writable "create" form must not treat null as "no row":
 * use classifyMissingOrganization() to distinguish a genuinely empty table
 * from a live row a full-column read can't satisfy (see #1820).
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
 * Only meaningful after getOrganization() has returned null. Distinguishes a
 * genuinely empty Organization table from a live row that a full-column read
 * can't satisfy (P2021 table missing, or P2022 schema drift) — callers that
 * offer a writable "create" form need this so they don't render it over data
 * that already exists (see #1820).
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
 * Admin-side accessor: create a default row on first visit so the settings
 * form always has something to edit. Unlike getOrganization this does not
 * swallow P2021 — an organizer opening the settings page needs to know the
 * migration has not been applied, rather than silently editing nothing.
 *
 * Organization is a singleton with no DB-level uniqueness constraint of its
 * own, so this find-then-create is wrapped in withSerializableRetry (#994)
 * — the same guard applied to every other Organization writer in this
 * codebase (saveOrganization, saveFirstRunOrgIdentity) — even though this
 * particular accessor currently has no production caller. It is exported,
 * so a future caller inherits the guard automatically instead of silently
 * reintroducing the race.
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
