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
import {
  BROADCAST_COMM_CATEGORY,
  getOptedOutEmails,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';
import {
  buildInviteClaimUrl,
  decideInviteSend,
  filterNewInvitees,
  isValidInviteEmail,
  issueInviteClaimToken,
  normalizeInviteEmail,
  parseInviteeCsv,
} from '@/lib/invite-lists';
import { isResendConfigured, sendEmail } from '@/lib/resend';

const log = createLogger("slug-invites-actions");

interface ActionResult {
  success: boolean;
  error?: string;
  id?: string;
  message?: string;
  stats?: Record<string, number>;
}

async function resolveEventBySlug(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
}

function refresh(slug: string, listId?: string) {
  revalidatePath(`/organizer/events/${slug}/invites`);
  if (listId) {
    revalidatePath(`/organizer/events/${slug}/invites/${listId}`);
  }
}

export async function createInviteListAction(
  slug: string,
  eventId: string,
  input: { name: string; source?: string | null }
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    await assertNotDemoEvent(event.id);

    const name = input.name?.trim() ?? '';
    if (!name || name.length > 200) {
      return { success: false, error: 'List name is required (max 200 characters)' };
    }

    const source =
      input.source?.trim() === 'csv' ||
      input.source?.trim() === 'manual' ||
      input.source?.trim() === 'beehiiv_segment'
        ? input.source.trim()
        : 'manual';

    const list = await prisma.inviteList.create({
      data: {
        eventId: event.id,
        name,
        source,
      },
      select: { id: true },
    });

    refresh(slug);
    return { success: true, id: list.id };
  } catch (error) {
    log.error('createInviteListAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create list',
    };
  }
}

export async function renameInviteListAction(
  slug: string,
  listId: string,
  name: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const trimmed = name?.trim() ?? '';
    if (!trimmed || trimmed.length > 200) {
      return { success: false, error: 'List name is required (max 200 characters)' };
    }

    const existing = await prisma.inviteList.findFirst({
      where: { id: listId, eventId: event.id },
      select: { id: true },
    });
    if (!existing) return { success: false, error: 'Invite list not found' };

    await prisma.inviteList.update({
      where: { id: listId },
      data: { name: trimmed },
    });

    refresh(slug, listId);
    return { success: true, id: listId };
  } catch (error) {
    log.error('renameInviteListAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to rename list',
    };
  }
}

export async function deleteInviteListAction(
  slug: string,
  listId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const existing = await prisma.inviteList.findFirst({
      where: { id: listId, eventId: event.id },
      select: { id: true },
    });
    if (!existing) return { success: false, error: 'Invite list not found' };

    await prisma.inviteList.delete({ where: { id: listId } });
    refresh(slug);
    return { success: true };
  } catch (error) {
    log.error('deleteInviteListAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete list',
    };
  }
}

export async function addInviteeAction(
  slug: string,
  listId: string,
  input: { email: string; name?: string | null }
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const list = await prisma.inviteList.findFirst({
      where: { id: listId, eventId: event.id },
      select: { id: true },
    });
    if (!list) return { success: false, error: 'Invite list not found' };

    if (!isValidInviteEmail(input.email)) {
      return { success: false, error: 'Enter a valid email address' };
    }
    const email = normalizeInviteEmail(input.email);
    const name = input.name?.trim() ? input.name.trim().slice(0, 200) : null;

    try {
      const invitee = await prisma.invitee.create({
        data: {
          inviteListId: list.id,
          email,
          name,
          status: 'INVITED',
        },
        select: { id: true },
      });
      refresh(slug, listId);
      return { success: true, id: invitee.id };
    } catch (err) {
      // Unique constraint on [inviteListId, email]
      if (
        err &&
        typeof err === 'object' &&
        'code' in err &&
        (err as { code: string }).code === 'P2002'
      ) {
        return { success: false, error: 'That email is already on this list' };
      }
      throw err;
    }
  } catch (error) {
    log.error('addInviteeAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to add invitee',
    };
  }
}

export async function importInviteesCsvAction(
  slug: string,
  listId: string,
  csvText: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const list = await prisma.inviteList.findFirst({
      where: { id: listId, eventId: event.id },
      select: { id: true },
    });
    if (!list) return { success: false, error: 'Invite list not found' };

    if (!csvText || csvText.trim().length === 0) {
      return { success: false, error: 'CSV is empty' };
    }
    if (csvText.length > 2_000_000) {
      return { success: false, error: 'CSV is too large (max ~2MB)' };
    }

    const parsed = parseInviteeCsv(csvText);
    if (parsed.rows.length === 0) {
      return {
        success: false,
        error: 'No valid email rows found. Include an email column.',
      };
    }

    const existing = await prisma.invitee.findMany({
      where: { inviteListId: list.id },
      select: { email: true },
    });
    const { toAdd, alreadyOnList } = filterNewInvitees(
      existing.map((e) => e.email),
      parsed.rows
    );

    if (toAdd.length > 0) {
      // createMany skips duplicates if any race; unique on list+email
      await prisma.invitee.createMany({
        data: toAdd.map((row) => ({
          inviteListId: list.id,
          email: row.email,
          name: row.name,
          status: 'INVITED',
        })),
        skipDuplicates: true,
      });
    }

    // Mark list source as csv when import ran
    await prisma.inviteList.update({
      where: { id: list.id },
      data: { source: 'csv' },
    });

    refresh(slug, listId);
    return {
      success: true,
      message: `Imported ${toAdd.length} invitee(s)`,
      stats: {
        added: toAdd.length,
        alreadyOnList,
        skippedDuplicateInCsv: parsed.skippedDuplicate,
        skippedInvalid: parsed.skippedInvalid,
        totalParsed: parsed.totalParsed,
      },
    };
  } catch (error) {
    log.error('importInviteesCsvAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to import CSV',
    };
  }
}

export async function removeInviteeAction(
  slug: string,
  listId: string,
  inviteeId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const invitee = await prisma.invitee.findFirst({
      where: {
        id: inviteeId,
        inviteListId: listId,
        inviteList: { eventId: event.id },
      },
      select: { id: true },
    });
    if (!invitee) return { success: false, error: 'Invitee not found' };

    await prisma.invitee.delete({ where: { id: inviteeId } });
    refresh(slug, listId);
    return { success: true };
  } catch (error) {
    log.error('removeInviteeAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to remove invitee',
    };
  }
}

/**
 * Send invites for a list: for each non-suppressed, not-yet-invited invitee,
 * check CommPreference opt-out (event_updates / email). Opted-out → mark
 * suppressed. Else issue claim token (store hash only), set invitedAt, and
 * attempt Resend email when configured (never crash if unconfigured).
 */
export async function sendInviteListAction(
  slug: string,
  listId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const list = await prisma.inviteList.findFirst({
      where: { id: listId, eventId: event.id },
      select: {
        id: true,
        name: true,
        invitees: {
          select: {
            id: true,
            email: true,
            name: true,
            status: true,
            suppressed: true,
            invitedAt: true,
            claimTokenHash: true,
          },
        },
      },
    });
    if (!list) return { success: false, error: 'Invite list not found' };

    const candidates = list.invitees;
    const emails = candidates.map((c) => c.email);
    const optedOut = await getOptedOutEmails(
      emails,
      'email',
      BROADCAST_COMM_CATEGORY,
      prisma as unknown as CommPreferenceDb
    );

    let sent = 0;
    let emailed = 0;
    let emailSkipped = 0;
    let suppressed = 0;
    let skipped = 0;
    const resendReady = isResendConfigured();

    for (const invitee of candidates) {
      const decision = decideInviteSend({
        email: invitee.email,
        suppressed: invitee.suppressed,
        status: invitee.status,
        invitedAt: invitee.invitedAt,
        claimTokenHash: invitee.claimTokenHash,
        optedOutEmails: optedOut,
      });

      if (decision.action === 'skip') {
        skipped += 1;
        continue;
      }

      if (decision.action === 'suppress') {
        if (decision.reason === 'opted_out') {
          await prisma.invitee.update({
            where: { id: invitee.id },
            data: {
              suppressed: true,
              status: 'SUPPRESSED',
            },
          });
          suppressed += 1;
        } else {
          skipped += 1;
        }
        continue;
      }

      // action === 'send'
      const issued = issueInviteClaimToken();
      await prisma.invitee.update({
        where: { id: invitee.id },
        data: {
          claimTokenHash: issued.tokenHash,
          claimTokenExpiresAt: issued.expiresAt,
          invitedAt: new Date(),
          status: 'INVITED',
        },
      });
      sent += 1;

      const claimUrl = buildInviteClaimUrl(event.slug, issued.token);
      if (resendReady) {
        try {
          const result = await sendEmail({
            to: invitee.email,
            subject: `You're invited: ${event.name}`,
            html: inviteEmailHtml({
              eventName: event.name,
              inviteeName: invitee.name,
              claimUrl,
              listName: list.name,
            }),
            text: [
              invitee.name ? `Hi ${invitee.name},` : 'Hello,',
              '',
              `You're invited to ${event.name}.`,
              `Register here: ${claimUrl}`,
              '',
              'This link is personal and may expire.',
            ].join('\n'),
            idempotencyKey: `invitee-invite:${invitee.id}`,
          });
          if (result.success) {
            emailed += 1;
          } else {
            emailSkipped += 1;
          }
        } catch (err) {
          // Never crash the send batch on email failure
          log.error('Invite email send failed (non-fatal):', err instanceof Error ? err.message : 'unknown');
          emailSkipped += 1;
        }
      } else {
        emailSkipped += 1;
      }
    }

    refresh(slug, listId);
    const emailNote = resendReady
      ? `${emailed} email(s) delivered`
      : 'Resend not configured — claim links generated without email delivery';
    return {
      success: true,
      message: `Tokens issued for ${sent} invitee(s). ${emailNote}. ${suppressed} suppressed (opt-out). ${skipped} skipped.`,
      stats: {
        sent,
        emailed,
        emailSkipped,
        suppressed,
        skipped,
      },
    };
  } catch (error) {
    log.error('sendInviteListAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to send invites',
    };
  }
}

function inviteEmailHtml(input: {
  eventName: string;
  inviteeName: string | null;
  claimUrl: string;
  listName: string;
}): string {
  const greeting = input.inviteeName
    ? `Hi ${escapeHtml(input.inviteeName)},`
    : 'Hello,';
  return `<!DOCTYPE html><html><body style="font-family:system-ui,sans-serif;line-height:1.5;color:#111">
<p>${greeting}</p>
<p>You're invited to <strong>${escapeHtml(input.eventName)}</strong>.</p>
<p><a href="${escapeHtml(input.claimUrl)}" style="display:inline-block;background:#2563eb;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:600">Register now</a></p>
<p style="font-size:14px;color:#555">Or copy this link: ${escapeHtml(input.claimUrl)}</p>
<p style="font-size:12px;color:#888">This invitation is personal and may expire. List: ${escapeHtml(input.listName)}</p>
</body></html>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
