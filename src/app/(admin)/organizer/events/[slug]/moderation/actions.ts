'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  MessageSafetyError,
  resolveMessageReport,
  type MessageReportActionTaken,
  type MessageSafetyDb,
} from '@/lib/message-safety';

const log = createLogger("slug-moderation-actions");

const ALLOWED_ACTIONS: MessageReportActionTaken[] = [
  'DISMISS',
  'WARN',
  'DISABLE_SENDER',
  'REMOVE_MESSAGE',
];

export type ModerationActionResult =
  | { ok: true; status: string; action: string }
  | { ok: false; error: string; code?: string };

/**
 * Resolve an open peer-message report (organizer only).
 */
export async function resolvePeerMessageReportAction(input: {
  eventSlug: string;
  reportId: string;
  action: MessageReportActionTaken;
  resolutionNote?: string | null;
}): Promise<ModerationActionResult> {
  try {
    const clerkUserId = await requireAdmin();
    if (!ALLOWED_ACTIONS.includes(input.action)) {
      return { ok: false, error: 'Invalid action.', code: 'bad_action' };
    }

    const event = await prisma.event.findUnique({
      where: { slug: input.eventSlug },
      select: { id: true, slug: true },
    });
    if (!event) {
      return { ok: false, error: 'Event not found.', code: 'not_found' };
    }

    const reportId = String(input.reportId ?? '').trim();
    if (!reportId) {
      return { ok: false, error: 'Missing report.', code: 'missing_report' };
    }

    const result = await resolveMessageReport(
      prisma as unknown as MessageSafetyDb,
      {
        eventId: event.id,
        reportId,
        action: input.action,
        actorClerkId: clerkUserId,
        resolutionNote: input.resolutionNote,
      }
    );

    revalidatePath(`/organizer/events/${event.slug}/moderation`);
    return {
      ok: true,
      status: result.status,
      action: result.action,
    };
  } catch (err) {
    if (err instanceof MessageSafetyError) {
      return { ok: false, error: err.message, code: err.code };
    }
    log.error('[message-safety] resolvePeerMessageReportAction failed:', err instanceof Error ? err.name : 'unknown');
    return {
      ok: false,
      error: 'Could not resolve report. Please try again.',
      code: 'unexpected',
    };
  }
}
