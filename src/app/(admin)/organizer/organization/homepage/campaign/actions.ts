'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { AppError } from '@/lib/errors';
import { revalidatePath } from 'next/cache';
import { requireAuthorized } from '@/lib/authz';
import { withSerializableRetry, SERIALIZABLE_CONFLICT } from '@/lib/prisma-retry';
import {
  CAMPAIGN_PHASE_ADMIN_MAX_ROWS,
  readCampaignPhaseSaveTarget,
  validateCampaignPhaseSaveInput,
  type CampaignPhaseAdminRow,
  type CampaignPhaseSnapshotRow,
} from './campaign-phase-core';

export type SaveCampaignPhasesResult =
  | { ok: false; code: 'ERR_API_006'; status: 409; message: string }
  | { ok: true; rows: CampaignPhaseAdminRow[] }
  | { ok: false; code: 'invalid' | 'not_found' | 'stale'; message: string };

const ROUTE = '/organizer/organization/homepage/campaign';
const STALE_MESSAGE =
  'These campaign phases changed in another tab. Reload the page before saving.';

class StaleCampaignPhaseError extends Error {
  constructor() {
    super(STALE_MESSAGE);
    this.name = 'StaleCampaignPhaseError';
  }
}

function isSameSnapshot(
  current: readonly { id: string; updatedAt: Date }[],
  submitted: readonly CampaignPhaseSnapshotRow[],
): boolean {
  if (current.length !== submitted.length) return false;
  const currentById = new Map(current.map((row) => [row.id, row.updatedAt.toISOString()]));
  return submitted.every((row) => currentById.get(row.id) === row.updatedAt);
}

function serializeCampaignPhase(row: {
  id: string;
  key: string;
  label: string;
  startsAt: Date;
  ctaText: string | null;
  ctaHref: string | null;
  altText: string | null;
  altHref: string | null;
  showKeys: string[];
  hideKeys: string[];
  updatedAt: Date;
}): CampaignPhaseAdminRow {
  return {
    ...row,
    startsAt: row.startsAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function databaseErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null;
  return String((error as { code: unknown }).code);
}

/**
 * Atomically replace the complete campaign-phase set for the Organization's
 * featured event. Every read and write is inside one serializable transaction.
 */
export async function saveCampaignPhases(input: unknown): Promise<SaveCampaignPhasesResult> {
  // Authenticate before parsing so validation differences cannot become an
  // oracle for unauthorized callers.
  await requireAuthorized('organizer:admin', ROUTE);

  const target = readCampaignPhaseSaveTarget(input);
  if (!target) {
    return { ok: false, code: 'invalid', message: 'Invalid campaign phase payload.' };
  }

  try {
    const result = await withSerializableRetry(async (tx): Promise<SaveCampaignPhasesResult> => {
      const organization = await tx.organization.findUnique({
        where: { id: target.organizationId },
        select: { featuredEventId: true },
      });
      if (!organization) {
        return { ok: false, code: 'not_found', message: 'Organization not found.' };
      }
      if (organization.featuredEventId !== target.eventId) {
        return { ok: false, code: 'stale', message: STALE_MESSAGE };
      }

      const event = await tx.event.findUnique({
        where: { id: target.eventId },
        select: { id: true, slug: true },
      });
      if (!event) {
        return { ok: false, code: 'stale', message: STALE_MESSAGE };
      }

      const homepageSections = await tx.homepageSection.findMany({
        where: { organizationId: target.organizationId },
        select: { key: true },
        orderBy: { key: 'asc' },
        take: CAMPAIGN_PHASE_ADMIN_MAX_ROWS + 1,
      });
      const current = await tx.campaignPhase.findMany({
        where: { eventId: event.id },
        select: {
          id: true,
          key: true,
          label: true,
          startsAt: true,
          ctaText: true,
          ctaHref: true,
          altText: true,
          altHref: true,
          showKeys: true,
          hideKeys: true,
          updatedAt: true,
        },
        orderBy: [{ startsAt: 'asc' }, { key: 'asc' }],
        take: CAMPAIGN_PHASE_ADMIN_MAX_ROWS + 1,
      });

      if (
        homepageSections.length > CAMPAIGN_PHASE_ADMIN_MAX_ROWS ||
        current.length > CAMPAIGN_PHASE_ADMIN_MAX_ROWS
      ) {
        return {
          ok: false,
          code: 'invalid',
          message: `The editor supports at most ${CAMPAIGN_PHASE_ADMIN_MAX_ROWS} homepage sections and campaign phases.`,
        };
      }

      const parsed = validateCampaignPhaseSaveInput(input, {
        eventSlug: event.slug,
        homepageKeys: homepageSections.map((row) => row.key),
      });
      if (!parsed.ok) {
        return { ok: false, code: 'invalid', message: parsed.message };
      }
      if (
        parsed.value.organizationId !== target.organizationId ||
        parsed.value.eventId !== event.id ||
        !isSameSnapshot(current, parsed.value.snapshot)
      ) {
        return { ok: false, code: 'stale', message: STALE_MESSAGE };
      }

      const currentById = new Map(current.map((row) => [row.id, row]));
      for (const row of parsed.value.rows) {
        if (row.id !== null && currentById.get(row.id)?.key !== row.key) {
          return {
            ok: false,
            code: 'invalid',
            message: 'An existing campaign phase key cannot be changed.',
          };
        }
      }

      const desiredIds = new Set(
        parsed.value.rows.flatMap((row) => (row.id === null ? [] : [row.id])),
      );
      for (const row of current) {
        if (desiredIds.has(row.id)) continue;
        const deleted = await tx.campaignPhase.deleteMany({
          where: { id: row.id, eventId: event.id, updatedAt: row.updatedAt },
        });
        if (deleted.count !== 1) throw new StaleCampaignPhaseError();
      }

      for (const row of parsed.value.rows) {
        const data = {
          label: row.label,
          startsAt: new Date(row.startsAt),
          ctaText: row.ctaText,
          ctaHref: row.ctaHref,
          altText: row.altText,
          altHref: row.altHref,
          showKeys: row.showKeys,
          hideKeys: row.hideKeys,
        };
        if (row.id === null || row.updatedAt === null) {
          await tx.campaignPhase.create({
            data: { eventId: event.id, key: row.key, ...data },
          });
          continue;
        }
        const updated = await tx.campaignPhase.updateMany({
          where: {
            id: row.id,
            eventId: event.id,
            updatedAt: new Date(row.updatedAt),
          },
          data,
        });
        if (updated.count !== 1) throw new StaleCampaignPhaseError();
      }

      const saved = await tx.campaignPhase.findMany({
        where: { eventId: event.id },
        select: {
          id: true,
          key: true,
          label: true,
          startsAt: true,
          ctaText: true,
          ctaHref: true,
          altText: true,
          altHref: true,
          showKeys: true,
          hideKeys: true,
          updatedAt: true,
        },
        orderBy: [{ startsAt: 'asc' }, { key: 'asc' }],
      });
      return { ok: true, rows: saved.map(serializeCampaignPhase) };
    }, { exhaustion: "typed" });

    if (result.ok) {
      revalidatePath('/');
      revalidatePath(ROUTE);
    }
    return result;
  } catch (error) {
    if (error instanceof AppError && error.code === 'ERR_API_006') return { ok: false, code: SERIALIZABLE_CONFLICT.code, status: SERIALIZABLE_CONFLICT.status, message: SERIALIZABLE_CONFLICT.error };
    if (error instanceof StaleCampaignPhaseError || databaseErrorCode(error) === 'P2002') {
      return { ok: false, code: 'stale', message: STALE_MESSAGE };
    }
    throw error;
  }
}
