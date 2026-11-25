/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
'use server';

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { assertNotDemoEvent } from '@/lib/demo-mode-guard';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import { recordActivity } from '@/lib/activity-write-server';
import { enqueueBeehiivRegistrantPush } from '@/lib/esp/webinar-registrant-dispatch';
import {
  buildWebinarCsvImportPlan,
  parseWebinarCsvDocument,
  suggestWebinarColumnMapping,
  type WebinarCsvColumnMapping,
  type WebinarCsvImportPlan,
  type WebinarCsvTargetField,
} from '@/lib/webinar-csv-import';

const log = createLogger("slug-virtual-csv-import-actions");

export type WebinarCsvPreviewResult =
  | {
      success: true;
      headers: string[];
      mapping: WebinarCsvColumnMapping;
      suggestedMapping: WebinarCsvColumnMapping;
      counts: WebinarCsvImportPlan['counts'];
      malformed: Array<{
        lineNumber: number;
        reason: string;
        rawEmail?: string;
      }>;
      /** Sample of new/update rows for organizer confidence (max 10). */
      sample: Array<{
        action: 'new' | 'update' | 'skip';
        lineNumber: number;
        email: string;
        firstName: string;
        lastName: string;
      }>;
    }
  | {
      success: false;
      error: string;
      code?: string;
      headers?: string[];
      suggestedMapping?: WebinarCsvColumnMapping;
    };

export type WebinarCsvCommitResult =
  | {
      success: true;
      message: string;
      stats: {
        created: number;
        updated: number;
        skipped: number;
        malformed: number;
        beehiivEnqueued: number;
        activityWritten: number;
      };
      malformed: Array<{
        lineNumber: number;
        reason: string;
        rawEmail?: string;
      }>;
    }
  | {
      success: false;
      error: string;
      code?: string;
    };

function isColumnMapping(value: unknown): value is WebinarCsvColumnMapping {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const allowed = new Set([
    'email',
    'firstName',
    'lastName',
    'organization',
    'fullName',
    'ignore',
  ]);
  for (const v of Object.values(value as Record<string, unknown>)) {
    if (typeof v !== 'string' || !allowed.has(v)) return false;
  }
  return true;
}

type ResolvedVirtualSession = {
  event: { id: string; slug: string; name: string };
  virtualSession: {
    id: string;
    provider: string;
    session: { id: string; title: string; eventId: string };
  };
};

async function resolveVirtualSessionForEvent(
  slug: string,
  virtualSessionId: string
): Promise<ResolvedVirtualSession | { error: string }> {
  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
  if (!event) return { error: 'Event not found' };

  const virtualSession = await prisma.virtualSession.findFirst({
    where: {
      id: virtualSessionId,
      session: { eventId: event.id },
    },
    select: {
      id: true,
      provider: true,
      session: {
        select: {
          id: true,
          title: true,
          eventId: true,
        },
      },
    },
  });
  if (!virtualSession) {
    return { error: 'Virtual session not found for this event' };
  }

  return { event, virtualSession };
}

/**
 * Preview a WebinarJam (or compatible) registrant CSV against a virtual session.
 * Does not write. Returns counts + mapping so the organizer can adjust columns.
 */
export async function previewWebinarRegistrantCsvAction(
  slug: string,
  virtualSessionId: string,
  csvText: string,
  mapping?: WebinarCsvColumnMapping | null
): Promise<WebinarCsvPreviewResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const resolved = await resolveVirtualSessionForEvent(slug, virtualSessionId);
    if (!('event' in resolved)) {
      return { success: false, error: resolved.error };
    }
    await assertNotDemoEvent(resolved.event.id);

    if (!csvText || !csvText.trim()) {
      return { success: false, error: 'CSV is empty', code: 'empty' };
    }

    const parsed = parseWebinarCsvDocument(csvText);
    if (!parsed.ok) {
      return {
        success: false,
        error: parsed.error,
        code: parsed.code,
      };
    }

    const suggestedMapping = suggestWebinarColumnMapping(parsed.headers);
    const effectiveMapping =
      mapping && isColumnMapping(mapping) && Object.keys(mapping).length > 0
        ? mapping
        : suggestedMapping;

    const existing = await prisma.virtualRegistration.findMany({
      where: { virtualSessionId: resolved.virtualSession.id },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        organization: true,
      },
    });

    const built = buildWebinarCsvImportPlan({
      csvText,
      existing,
      mapping: effectiveMapping,
    });

    if (!built.ok) {
      return {
        success: false,
        error: built.error,
        code: built.code,
        headers: parsed.headers,
        suggestedMapping,
      };
    }

    const { plan } = built;
    const malformed = plan.rows
      .filter((r) => r.action === 'malformed')
      .slice(0, 50)
      .map((r) =>
        r.action === 'malformed'
          ? {
              lineNumber: r.lineNumber,
              reason: r.reason,
              rawEmail: r.rawEmail,
            }
          : { lineNumber: 0, reason: '' }
      );

    const sample = plan.rows
      .filter(
        (r): r is Extract<typeof r, { action: 'new' | 'update' | 'skip' }> =>
          r.action === 'new' || r.action === 'update' || r.action === 'skip'
      )
      .slice(0, 10)
      .map((r) => ({
        action: r.action,
        lineNumber: r.lineNumber,
        email: r.registrant.email,
        firstName: r.registrant.firstName,
        lastName: r.registrant.lastName,
      }));

    return {
      success: true,
      headers: plan.headers,
      mapping: plan.mapping,
      suggestedMapping,
      counts: plan.counts,
      malformed,
      sample,
    };
  } catch (error) {
    log.error('previewWebinarRegistrantCsvAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to preview CSV import',
    };
  }
}

/**
 * Commit a WebinarJam registrant CSV import into VirtualRegistration.
 * Upserts by (virtualSessionId, email). New rows enqueue Beehiiv push
 * (consent checked inside the push path) and write activity rows.
 */
export async function commitWebinarRegistrantCsvAction(
  slug: string,
  virtualSessionId: string,
  csvText: string,
  mapping?: WebinarCsvColumnMapping | null
): Promise<WebinarCsvCommitResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const resolved = await resolveVirtualSessionForEvent(slug, virtualSessionId);
    if (!('event' in resolved)) {
      return { success: false, error: resolved.error };
    }
    await assertNotDemoEvent(resolved.event.id);

    if (!csvText || !csvText.trim()) {
      return { success: false, error: 'CSV is empty', code: 'empty' };
    }

    const effectiveMapping =
      mapping && isColumnMapping(mapping) ? mapping : null;

    const existing = await prisma.virtualRegistration.findMany({
      where: { virtualSessionId: resolved.virtualSession.id },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        organization: true,
        espSynced: true,
      },
    });

    const built = buildWebinarCsvImportPlan({
      csvText,
      existing,
      mapping: effectiveMapping,
    });
    if (!built.ok) {
      return { success: false, error: built.error, code: built.code };
    }

    const { plan } = built;
    if (
      plan.counts.new === 0 &&
      plan.counts.updated === 0 &&
      plan.counts.malformed === 0
    ) {
      // Pure no-op re-import is success.
      revalidatePath(`/organizer/events/${slug}/virtual`);
      return {
        success: true,
        message: `No changes — ${plan.counts.skipped} row(s) already match.`,
        stats: {
          created: 0,
          updated: 0,
          skipped: plan.counts.skipped,
          malformed: 0,
          beehiivEnqueued: 0,
          activityWritten: 0,
        },
        malformed: [],
      };
    }

    let created = 0;
    let updated = 0;
    let beehiivEnqueued = 0;
    let activityWritten = 0;
    const malformed: Array<{
      lineNumber: number;
      reason: string;
      rawEmail?: string;
    }> = [];

    const sessionTitle = resolved.virtualSession.session.title;
    const eventId = resolved.event.id;
    const vsId = resolved.virtualSession.id;

    for (const row of plan.rows) {
      if (row.action === 'malformed') {
        malformed.push({
          lineNumber: row.lineNumber,
          reason: row.reason,
          rawEmail: row.rawEmail,
        });
        continue;
      }
      if (row.action === 'skip') {
        continue;
      }

      if (row.action === 'new') {
        let regId: string;
        try {
          const createdRow = await prisma.virtualRegistration.create({
            data: {
              virtualSessionId: vsId,
              firstName: row.registrant.firstName,
              lastName: row.registrant.lastName,
              email: row.registrant.email,
              organization: row.registrant.organization,
              joinedAt: null,
              leftAt: null,
              watchTimeSeconds: 0,
              espSynced: false,
            },
            select: { id: true },
          });
          regId = createdRow.id;
          created += 1;
        } catch (err) {
          // Race on unique (virtualSessionId, email) — treat as skip.
          if (
            err &&
            typeof err === 'object' &&
            'code' in err &&
            (err as { code: string }).code === 'P2002'
          ) {
            continue;
          }
          throw err;
        }

        const enqueued = await enqueueBeehiivRegistrantPush(regId);
        if (enqueued) beehiivEnqueued += 1;
        const beehiivSyncStatus = enqueued ? 'enqueued' : 'enqueue_failed';
        const fullName =
          `${row.registrant.firstName} ${row.registrant.lastName}`.trim();

        const activity = await recordActivity({
          eventId,
          name: ACTIVITY_EVENT_NAMES.webinarRegistrantImported,
          summary: fullName
            ? `${fullName} imported from WebinarJam CSV`
            : 'Webinar registrant imported from CSV',
          subject: { kind: 'virtual_registration', id: regId },
          fields: {
            email: row.registrant.email,
            firstName: row.registrant.firstName,
            lastName: row.registrant.lastName,
            organization: row.registrant.organization,
            source: 'webinarjam_csv',
            virtualSessionId: vsId,
            sessionId: resolved.virtualSession.session.id,
            sessionTitle,
            beehiivSyncStatus,
            lineNumber: row.lineNumber,
          },
          actorType: 'HUMAN',
          idempotencyKey: `${ACTIVITY_EVENT_NAMES.webinarRegistrantImported}:csv:${vsId}:${row.registrant.email}`,
        });
        if (activity.ok) activityWritten += 1;
        continue;
      }

      // update
      if (!row.existingId) continue;
      await prisma.virtualRegistration.update({
        where: { id: row.existingId },
        data: {
          firstName: row.registrant.firstName,
          lastName: row.registrant.lastName,
          organization: row.registrant.organization,
        },
      });
      updated += 1;

      const prior = existing.find((e) => e.id === row.existingId);
      // Re-enqueue push only when never synced (same as public re-register path).
      let beehiivSyncStatus = prior?.espSynced
        ? 'already_synced'
        : 'not_enqueued';
      if (prior && !prior.espSynced) {
        const enqueued = await enqueueBeehiivRegistrantPush(row.existingId);
        if (enqueued) {
          beehiivEnqueued += 1;
          beehiivSyncStatus = 'enqueued';
        } else {
          beehiivSyncStatus = 'enqueue_failed';
        }
      }

      const fullName =
        `${row.registrant.firstName} ${row.registrant.lastName}`.trim();
      const activity = await recordActivity({
        eventId,
        name: ACTIVITY_EVENT_NAMES.virtualRegistrationUpdated,
        summary: fullName
          ? `${fullName} updated from WebinarJam CSV`
          : 'Webinar registrant updated from CSV',
        subject: { kind: 'virtual_registration', id: row.existingId },
        fields: {
          email: row.registrant.email,
          firstName: row.registrant.firstName,
          lastName: row.registrant.lastName,
          organization: row.registrant.organization,
          source: 'webinarjam_csv',
          virtualSessionId: vsId,
          sessionId: resolved.virtualSession.session.id,
          sessionTitle,
          beehiivSyncStatus,
          lineNumber: row.lineNumber,
        },
        actorType: 'HUMAN',
        idempotencyKey: `${ACTIVITY_EVENT_NAMES.virtualRegistrationUpdated}:csv:${vsId}:${row.registrant.email}:${row.lineNumber}`,
      });
      if (activity.ok) activityWritten += 1;
    }

    revalidatePath(`/organizer/events/${slug}/virtual`);
    revalidatePath(`/organizer/events/${slug}/activity`);

    const malformedNote =
      malformed.length > 0
        ? ` ${malformed.length} malformed row(s) reported (not imported).`
        : '';

    return {
      success: true,
      message: `Imported ${created} new, updated ${updated}, skipped ${plan.counts.skipped}.${malformedNote}`,
      stats: {
        created,
        updated,
        skipped: plan.counts.skipped,
        malformed: malformed.length,
        beehiivEnqueued,
        activityWritten,
      },
      malformed: malformed.slice(0, 50),
    };
  } catch (error) {
    log.error('commitWebinarRegistrantCsvAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to import CSV',
    };
  }
}

/** Exported for UI select options (serializable). */
// server-action-guard: public — organizer virtual CSV import panel (webinar-csv-import-panel.tsx) shows these static column labels; this action reads no row and writes nothing
export async function getWebinarCsvTargetFieldOptions(): Promise<
  Array<{ value: WebinarCsvTargetField; label: string }>
> {
  return [
    { value: 'email', label: 'Email' },
    { value: 'firstName', label: 'First name' },
    { value: 'lastName', label: 'Last name' },
    { value: 'organization', label: 'Organization' },
    { value: 'fullName', label: 'Full name (split)' },
    { value: 'ignore', label: 'Ignore' },
  ];
}
