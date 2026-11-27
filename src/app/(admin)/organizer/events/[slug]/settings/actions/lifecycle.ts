'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma, type EventVisibility } from "@prisma/client";
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { stripe } from "@/lib/stripe";
import { createLogger } from "@/lib/logger";
import { withSerializableRetry } from "@/lib/prisma-retry";
import { deleteUploadThingFiles } from "@/lib/uploadthing-cleanup";
import { revalidatePath } from "next/cache";
import { hashEventAccessPassword } from "@/lib/event-access";
import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';

const log = createLogger('event-settings-actions');

/**
 * Volunteer program, profile, waiver, and grant rows use onDelete: Restrict.
 * A saved config alone is enough. Disabling the program does not lift this.
 */
const VOLUNTEER_RECORDS_BLOCK_DELETE =
  'This event cannot be deleted because volunteer program records are preserved. A saved program, profile, waiver version, acceptance, or benefit grant stays with the event. Disabling applications does not remove those records.';

const VOLUNTEER_FK_MARKERS = [
  'VolunteerProgram',
  'VolunteerProfile',
  'VolunteerWaiverVersion',
  'VolunteerWaiverAcceptance',
  'VolunteerBenefitGrant',
] as const;

export type DeleteEventResult =
  | { ok: true }
  | { ok: false; code: 'volunteer_records'; message: string };

/** Thrown inside the delete transaction so Prisma rolls the transaction back. */
class VolunteerRecordsPreventDeletion extends Error {
  readonly code = 'volunteer_records' as const;

  constructor() {
    super(VOLUNTEER_RECORDS_BLOCK_DELETE);
    this.name = 'VolunteerRecordsPreventDeletion';
  }
}

function foreignKeyText(error: unknown): string | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return null;
  if (error.code !== 'P2003') return null;
  const chunks: string[] = [error.message];
  const meta = error.meta;
  if (meta && typeof meta === 'object') {
    for (const value of Object.values(meta)) {
      if (typeof value === 'string') chunks.push(value);
      else if (Array.isArray(value)) chunks.push(value.map((part) => String(part)).join(' '));
    }
  }
  return chunks.join(' ');
}

function isVolunteerForeignKeyViolation(error: unknown): boolean {
  const text = foreignKeyText(error);
  if (text === null) return false;
  return VOLUNTEER_FK_MARKERS.some((marker) => text.includes(marker));
}

async function eventHasPreservedVolunteerRecords(
  tx: Prisma.TransactionClient,
  eventId: string,
): Promise<boolean> {
  const [program, profile, version, acceptance, grant] = await Promise.all([
    tx.volunteerProgram.findUnique({
      where: { eventId },
      select: { id: true },
    }),
    tx.volunteerProfile.findFirst({
      where: { eventId },
      select: { id: true },
    }),
    tx.volunteerWaiverVersion.findFirst({
      where: { eventId },
      select: { id: true },
    }),
    tx.volunteerWaiverAcceptance.findFirst({
      where: { eventId },
      select: { id: true },
    }),
    tx.volunteerBenefitGrant.findFirst({
      where: { profile: { eventId } },
      select: { id: true },
    }),
  ]);
  return Boolean(program || profile || version || acceptance || grant);
}

export async function deleteEvent(eventId: string): Promise<DeleteEventResult> {
  await requireEventPermission("event:manage", { eventId });

  // Collect every attachment's fileKey across every task under every
  // project under this event BEFORE the cascade removes those rows, so the
  // provider-side files can be cleaned up too (#972 round 3 review,
  // BLOCKER — this was the exact orphan risk `deleteTaskAction` already
  // fixed in round 2, just unhandled here). ProjectTaskAttachment ->
  // ProjectTask carries `eventId` directly (see prisma/schema.prisma), so a
  // single join covers every project/task under the event without walking
  // Project rows individually.
  //
  // Read-then-delete inside ONE SERIALIZABLE transaction, same pattern as
  // `deleteTaskAction`: a plain pre-read followed by a separate delete
  // would leave a window where an in-flight UploadThing callback (also
  // SERIALIZABLE — src/app/api/uploadthing/core.ts) could insert a new
  // attachment row after the read but before the event delete's cascade
  // removed it, orphaning that file's provider copy forever with no record
  // of its key. Postgres SSI detects the read-write conflict and aborts one
  // side for retry, so the key list this transaction commits with is
  // always the true, final set.
  //
  // #972 round 10 review, HIGH finding: this transaction has no explicit
  // `timeout`, so it inherited Prisma's 5000ms interactive-transaction
  // default. `tx.event.delete` here fires the FULL cascade delete for the
  // event — every Project, ProjectTask, ProjectTaskNote,
  // ProjectTaskAttachment row, plus every other `onDelete: Cascade` child
  // table reachable from Event (prisma/schema.prisma) — all inside this one
  // transaction. A sufficiently populated event (many projects/tasks/
  // attachments/notes) can take longer than 5s to cascade, and once it does,
  // the transaction ALWAYS times out and rolls back: the event becomes
  // permanently undeletable with no path to success short of manually
  // deleting rows out from under it first. `timeout: 30_000` (30s) is a
  // deliberately generous but bounded ceiling — six times Prisma's default,
  // enough headroom for a "large but not absurd" event's full cascade
  // (hundreds to low thousands of rows across a handful of child tables),
  // while still failing loudly (rather than hanging indefinitely) if
  // something is genuinely stuck (e.g. lock contention). `maxWait` is left
  // at Prisma's default (2000ms) — this transaction's actual expense is
  // cascade-delete row count, not waiting for a pool connection, so widening
  // that knob would not help and would only delay surfacing a real pool-
  // exhaustion problem.
  //
  // Volunteer program rows Restrict event deletion, including a saved
  // config with no applicants. Detect them in this same transaction. A
  // concurrent insert still fails the foreign key; that path rolls back and
  // must not clean provider files or invalidate caches. An unrelated foreign
  // key is a generic failure, not a volunteer-specific claim.
  let fileKeys: Array<string | null>;
  try {
    fileKeys = await withSerializableRetry(
      async (tx) => {
        if (await eventHasPreservedVolunteerRecords(tx, eventId)) {
          throw new VolunteerRecordsPreventDeletion();
        }
        const attachments = await tx.projectTaskAttachment.findMany({
          where: { task: { eventId } },
          select: { fileKey: true },
        });
        try {
          await tx.event.delete({ where: { id: eventId } });
        } catch (error) {
          if (isVolunteerForeignKeyViolation(error)) {
            throw new VolunteerRecordsPreventDeletion();
          }
          if (foreignKeyText(error) !== null) {
            log.error(
              'deleteEvent rolled back on an unrelated foreign key',
              error,
              { eventId },
            );
            throw new Error('Failed to delete event.');
          }
          throw error;
        }
        return attachments.map((a) => a.fileKey);
      },
      { timeout: 30_000 },
    );
  } catch (error) {
    if (error instanceof VolunteerRecordsPreventDeletion) {
      return {
        ok: false,
        code: 'volunteer_records',
        message: VOLUNTEER_RECORDS_BLOCK_DELETE,
      };
    }
    throw error;
  }

  // Attachment rows were cascade-deleted with the event; delete the
  // provider copies too. Best-effort with logged failure (never blocks the
  // event delete, which has already committed) — see uploadthing-cleanup.ts.
  // Reached only after the transaction commits. A refused delete returns
  // above and must not remove provider files.
  await deleteUploadThingFiles(fileKeys).catch(() => undefined);

  invalidatePublicTicketRemainingCounts();
  revalidatePath('/organizer/events');
  return { ok: true };
}

async function sweepOpenDemoCheckoutSessions(eventId: string) {
  const pending = await prisma.registration.findMany({
    where: {
      eventId,
      status: 'PENDING',
      stripeCheckoutSessionId: { not: null },
      groupSeat: null,
    },
    select: {
      id: true,
      stripeCheckoutSessionId: true,
    },
  });

  for (const registration of pending) {
    const sessionId = registration.stripeCheckoutSessionId;
    if (!sessionId) continue;
    const cancelled = await prisma.registration.updateMany({
      where: {
        id: registration.id,
        status: 'PENDING',
        event: { demoMode: true },
      },
      data: { status: 'CANCELLED' },
    });
    if (cancelled.count === 0) continue;
    // Codex #1583 (parity with the group sweep): surface a failed expire loudly.
    try {
      await stripe.checkout.sessions.expire(sessionId);
    } catch (err) {
      createLogger('event-settings-actions').error(
        'Failed to expire open Checkout Session during demo-mode sweep',
        err,
        {
          code: 'ERR_PAY_LOG_DEMO_SWEEP_EXPIRE_FAILED',
          eventId,
          registrationId: registration.id,
          sessionId,
        }
      );
    }
  }
}

/**
 * #1569: group-order twin of sweepOpenDemoCheckoutSessions. When demo mode turns
 * on, expire+cancel any open GROUP-order checkout session for the event so a
 * pre-toggle group Checkout URL can never be paid after the toggle (the exact race
 * this issue is about). Same race-safe ordering as the single sweep: transition the
 * DB FIRST under a write-time `demoMode: true` re-check, and only expire the Stripe
 * session when that cancel actually took effect — so a toggle-OFF that lands mid-
 * sweep cannot expire a legitimately-PENDING order's still-valid session. The
 * order's still-PENDING seats are cancelled with it, scoped to this order only.
 * Not exported: an internal step of updateDemoMode, not an action.
 */

async function sweepOpenDemoGroupCheckoutSessions(eventId: string) {
  const pending = await prisma.groupOrder.findMany({
    where: {
      eventId,
      status: 'PENDING',
      stripeCheckoutSessionId: { not: null },
    },
    select: { id: true, stripeCheckoutSessionId: true },
  });

  for (const order of pending) {
    const sessionId = order.stripeCheckoutSessionId;
    if (!sessionId) continue;
    // Codex #1583: the order-cancel and its seat-cancel must be ATOMIC. As two
    // autocommit writes, a throw (or process death) between them left the order
    // CANCELLED with seats stuck PENDING and no way to re-sweep (findMany scans
    // PENDING orders only). One transaction: both commit or neither. The write-
    // time `demoMode: true` re-check keeps a mid-sweep toggle-OFF from cancelling
    // a legitimately-PENDING order. Stripe expiry is AFTER commit (it cannot live
    // in a DB transaction); if it fails the order+seats are still consistently
    // cancelled and the webhook already-cancelled backstop refunds any payment.
    const cancelledCount = await prisma.$transaction(async (tx) => {
      const res = await tx.groupOrder.updateMany({
        where: {
          id: order.id,
          status: 'PENDING',
          event: { demoMode: true },
        },
        data: { status: 'CANCELLED' },
      });
      if (res.count === 0) return 0;
      // Cancel the order's still-PENDING seats (scoped to THIS order only, never
      // unrelated registrations).
      await tx.registration.updateMany({
        where: { groupSeat: { groupOrderId: order.id }, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });
      return res.count;
    });
    if (cancelledCount === 0) continue;
    // Codex #1583: a failed expire must be LOUD, not silently swallowed. The DB
    // order is already CANCELLED, so a subsequent sweep (which scans PENDING)
    // won't retry this session — the webhook already-cancelled backstop refunds
    // any payment that still lands on it, but an operator needs the signal.
    try {
      await stripe.checkout.sessions.expire(sessionId);
    } catch (err) {
      createLogger('event-settings-actions').error(
        'Failed to expire open group Checkout Session during demo-mode sweep',
        err,
        {
          code: 'ERR_PAY_LOG_DEMO_SWEEP_EXPIRE_FAILED',
          eventId,
          groupOrderId: order.id,
          sessionId,
        }
      );
    }
  }
}

/**
 * Toggle Event.demoMode (#741). Admin-only — the control lives under Site
 * Administration (`/organizer/admin/demo-mode`), not organizer event settings.
 * Flag stays per-event (no schema change); public demo discovery and mutation
 * guards still read this column.
 *
 * #1210: turning demo mode OFF ends any active preview session that depended
 * on this event (matching event-slug cookie, or a slug-less session when no
 * other demoMode events remain). Banner + readers share that invalidation
 * via clearDemoSessionCookiesServer / readDemoSessionCookies.
 */

export async function updateDemoMode(eventId: string, demoMode: boolean) {
  await requireEventPermission("event:manage", { eventId });

  const updated = await prisma.event.update({
    where: { id: eventId },
    data: { demoMode },
  });

  if (demoMode === true) {
    await sweepOpenDemoCheckoutSessions(eventId);
    await sweepOpenDemoGroupCheckoutSessions(eventId);
  }

  if (!demoMode) {
    try {
      const { cookies } = await import('next/headers');
      const {
        DEMO_SESSION_COOKIE,
        DEMO_EVENT_SLUG_COOKIE,
        isDemoSessionCookieActive,
        parseDemoEventSlugCookie,
      } = await import('@/lib/demo-mode');
      const { clearDemoSessionCookiesServer } = await import(
        '@/lib/demo-mode-session-server'
      );
      const store = await cookies();
      const sessionActive = isDemoSessionCookieActive(
        store.get(DEMO_SESSION_COOKIE)?.value
      );
      if (sessionActive) {
        const sessionSlug = parseDemoEventSlugCookie(
          store.get(DEMO_EVENT_SLUG_COOKIE)?.value
        );
        let shouldClear = false;
        if (sessionSlug === updated.slug) {
          shouldClear = true;
        } else if (!sessionSlug) {
          const remaining = await prisma.event.findFirst({
            where: { demoMode: true },
            select: { id: true },
          });
          shouldClear = remaining == null;
        }
        if (shouldClear) {
          await clearDemoSessionCookiesServer();
        }
      }
    } catch {
      // Cookie write unavailable — layout readDemoSessionCookies will still
      // report inactive once demoMode is false on the next request.
    }
  }

  revalidatePath(`/organizer/admin/demo-mode`);
  revalidatePath(`/organizer/admin`);
  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  revalidatePath(`/`);
  revalidatePath(`/events/${updated.slug}`);
  invalidatePublicTicketRemainingCounts();
  return updated;
}

/**
 * #116: organizer visibility + optional shared access password.
 * Password is hashed with bcrypt before storage; never returned to the client.
 */

export async function updateEventVisibility(
  eventId: string,
  data: {
    visibility: EventVisibility;
    /** New plaintext password; null/empty = leave existing hash unchanged. */
    password?: string | null;
    /** Explicitly remove the stored password hash. */
    clearPassword?: boolean;
  }
): Promise<{ visibility: EventVisibility; hasAccessPassword: boolean; slug: string }> {
  await requireEventPermission("event:manage", { eventId });

  if (data.visibility !== 'PUBLIC' && data.visibility !== 'PRIVATE') {
    throw new Error('Invalid visibility');
  }

  const existing = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true, accessPasswordHash: true },
  });
  if (!existing) {
    throw new Error('Event not found');
  }

  let accessPasswordHash: string | null | undefined = undefined;
  if (data.visibility === 'PUBLIC' || data.clearPassword) {
    accessPasswordHash = null;
  } else if (data.password && data.password.trim().length > 0) {
    const trimmed = data.password.trim();
    if (trimmed.length < 4) {
      throw new Error('Access password must be at least 4 characters');
    }
    if (trimmed.length > 200) {
      throw new Error('Access password is too long');
    }
    accessPasswordHash = await hashEventAccessPassword(trimmed);
  }

  const updated = await prisma.event.update({
    where: { id: eventId },
    data: {
      visibility: data.visibility,
      ...(accessPasswordHash !== undefined ? { accessPasswordHash } : {}),
    },
    select: {
      slug: true,
      visibility: true,
      accessPasswordHash: true,
    },
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  revalidatePath(`/`);
  revalidatePath(`/events`);
  revalidatePath(`/events/${updated.slug}`);
  revalidatePath('/sitemap.xml');
  invalidatePublicTicketRemainingCounts();

  return {
    visibility: updated.visibility ?? 'PUBLIC',
    hasAccessPassword: Boolean(updated.accessPasswordHash),
    slug: updated.slug,
  };
}

// ─── CUSTOM DOMAIN (#3) ────────────────────────────────────
