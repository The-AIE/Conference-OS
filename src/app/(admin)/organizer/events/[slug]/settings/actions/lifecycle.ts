'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { STRIPE_INVOICE_ORDER_WHERE } from '@/lib/ticketing/inventory-policy';
import { voidStripeInvoiceForOrder, assertInvoiceCancellationReady } from '@/lib/payments/ticket-invoice';
import { publicEventListingWhere } from '@/lib/public-event-listing';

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

class UnrelatedForeignKeyPreventsDeletion extends Error {
  constructor() { super('Failed to delete event.'); }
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

  if (await eventHasPreservedVolunteerRecords(prisma, eventId)) {
    return { ok: false, code: 'volunteer_records', message: VOLUNTEER_RECORDS_BLOCK_DELETE };
  }
  const invoiceOrders = await prisma.ticketOrder.findMany({ where: { eventId, ...STRIPE_INVOICE_ORDER_WHERE }, select: { id: true } });
  const voided = new Map<string, string | null>();
  for (const order of invoiceOrders) voided.set(order.id, await voidStripeInvoiceForOrder(order.id));

  // Collect all attachment keys and delete the event in one SERIALIZABLE transaction so racing upload
  // inserts cannot lose their cleanup keys; allow a bounded 30 seconds for the cascade while
  // retaining the normal connection wait limit. Check preserved volunteer records inside that
  // transaction, and clean provider files or invalidate caches only after commit, treating unrelated
  // foreign-key failures generically rather than blaming volunteer data.
  let fileKeys: Array<string | null>;
  try {
    fileKeys = await withSerializableRetry(
      async (tx) => {
        if (await eventHasPreservedVolunteerRecords(tx, eventId)) {
          throw new VolunteerRecordsPreventDeletion();
        }
        const issuing = await tx.ticketOrder.findMany({ where: { eventId, ...STRIPE_INVOICE_ORDER_WHERE }, select: { id: true } });
        for (const order of issuing) await assertInvoiceCancellationReady(tx, order.id, voided.get(order.id) ?? null);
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
            throw new UnrelatedForeignKeyPreventsDeletion();
          }
          throw error;
        }
        return attachments.map((a) => a.fileKey);
      },
      { timeout: 30_000 },
    );
  } catch (error) {
    if (error instanceof UnrelatedForeignKeyPreventsDeletion) {
      log.error('deleteEvent rolled back on an unrelated foreign key', undefined, { name: 'UnrelatedForeignKeyPreventsDeletion', code: 'ERR_DB_002' });
    }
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

/**
 * When demo mode is enabled, cancel pending single-ticket registrations before expiring their
 * Stripe sessions. Recheck demoMode in the write predicate and expire a session only after a
 * successful cancellation so a concurrent toggle-off cannot invalidate a legitimate checkout.
 * Exclude group seats; the group-order sweep handles them separately.
 */
async function sweepOpenDemoCheckoutSessions(eventId: string) {
  const pending = await prisma.registration.findMany({
    where: {
      eventId,
      status: 'PENDING',
      ticketOrderId: null,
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
    // Log checkout-expiration failures so operators can investigate sessions that remain payable after
    // cancellation.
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
 * When demo mode is enabled, cancel pending group orders and their pending seats before expiring
 * Stripe sessions. Recheck demoMode in the write predicate and expire only successfully cancelled
 * orders so a concurrent toggle-off leaves legitimate pending checkout untouched.
 */

async function sweepOpenDemoGroupCheckoutSessions(eventId: string) {
  const pending = await prisma.groupOrder.findMany({
    where: {
      eventId,
      status: 'PENDING',
      ticketOrderId: null,
      stripeCheckoutSessionId: { not: null },
    },
    select: { id: true, stripeCheckoutSessionId: true },
  });

  for (const order of pending) {
    const sessionId = order.stripeCheckoutSessionId;
    if (!sessionId) continue;
    // Cancel the group order and its pending seats atomically, rechecking demoMode at write time so a
    // concurrent toggle-off cannot cancel valid inventory. Expire Stripe only after commit; if that
    // fails, the terminal-order webhook path refunds later payments without leaving seats
    // inconsistently reserved.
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
    // Log failed Stripe expiration because the cancelled order will no longer appear in pending sweeps.
    // The webhook backstop refunds later payments, but operators still need the failure signal.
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
 * Keep demoMode per event under the site-administration control, with discovery and mutation guards
 * reading the same flag. Disabling it clears dependent preview sessions through the shared cookie
 * readers so stale banners cannot remain active.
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
            where: { AND: [publicEventListingWhere(), { demoMode: true }] },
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
 * Store optional shared event passwords only as bcrypt hashes. Never return the password or hash to
 * the client.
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
