/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
"use server";

import { createLogger } from "@/lib/logger";
import { nanoid } from "nanoid";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { sendEmail } from "@/lib/resend";
import {
  runInventoryTransaction,
  createRegistrationInInventoryTransaction,
  TicketInventoryError,
} from "../inventory";
import {
  assertDiscountUsable,
  DiscountNotUsableError,
  type UsableDiscount,
} from "@/lib/discount-usage";
import {
  validateRegistrationAnswers,
  type RegistrationAnswerInput,
} from "@/lib/registration-questions";
import { toRegistrationAnswerCreateRows } from "@/lib/registration-answer-encryption";
import {
  groupUnitPrice,
  validateGroupOrderSize,
} from "@/lib/group-registration";
import { registrationAttributionData } from "@/lib/marketing-attribution-server";
import type { UtmTouchInput } from "@/lib/marketing-attribution";
import { notifySlackRegistrationConfirmed } from "@/lib/integrations/slack-notifications";
import { notifyDiscordRegistrationConfirmed } from "@/lib/integrations/discord-notifications";
import {
  captureSponsorConsentAfterRegistration,
  loadEventSponsorTierScope,
} from "@/lib/sponsor-consent-server";
import { captureCommunityOptInAfterRegistration } from "@/lib/community-opt-in";
import { generateAccessToken } from "@/lib/access-token";
import { assertNotBot } from "@/lib/bot-protection";
import { assertPublicActionRateLimit } from "@/lib/rate-limit";
import { nativePaidCheckoutBlockedReason } from "@/lib/external-ticket";
import { assertNotDemoEvent, DemoModeMutationError } from "@/lib/demo-mode-guard";
import { headers } from "next/headers";
import { resolveConsentSourceIp } from "@/lib/sponsor-consent-server";
import {
  assertTermsAccepted,
  createManyTermsAcceptancesInTransaction,
  resolveTermsSnapshot,
  TermsDocumentStaleError,
  type CreateTermsAcceptanceInput,
} from "@/lib/terms-acceptance";
import {
  AlreadyRegisteredError,
  assertNoActiveRegistration,
} from "@/lib/registrations/existing";
import { respondToDuplicateRegistration } from "@/lib/registrations/duplicate-response";
import { getCurrentUserOrTestIdentity } from "@/lib/test-mode-server";

const log = createLogger("register-group-actions");

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY = 24 * 60 * 60 * 1000;

/** Group buyers see one message for a missing or expired free-text code. */
function groupDiscountError(error: DiscountNotUsableError): string {
  if (error.code === "USAGE_LIMIT") return error.message;
  return "Discount code not found or expired";
}

/**
 * A same-key replay can pass the opening read, then lose the cap once the
 * winner commits. That rejection happens before `groupOrder.create`, so the
 * P2002 recovery never runs. Return the committed order for this event, and
 * nothing when the key is unused or belongs to another event.
 */
async function committedGroupOrderToken(
  requestKey: string,
  eventId: string,
): Promise<string | null> {
  const existing = await prisma.groupOrder.findUnique({
    where: { requestKey },
    select: { accessToken: true, eventId: true },
  });
  return existing?.eventId === eventId ? existing.accessToken : null;
}

export interface CreateGroupOrderInput {
  requestKey: string;
  eventId: string;
  eventSlug: string;
  ticketTypeId: string;
  purchaserFirstName: string;
  purchaserLastName: string;
  purchaserEmail: string;
  quantity: number;
  /** Free-text discount code; looked up server-side (never enumerate codes to clients). */
  discountCode?: string;
  paymentMethod: "STRIPE" | "INVOICE";
  claimExpiryDays: number;
  billingCompany?: string;
  billingAddress?: string;
  purchaseOrderNumber?: string;
  /**
   * #20: required Terms of Service clickwrap. Group buyers accept once for
   * the order (F-31); evidence is snapshotted onto every seat registration.
   */
  termsAccepted: boolean;
  /**
   * #20: version binding from form load — published TERMS `updatedAt` ISO, or
   * the literal `"template"` when the page rendered the in-repo fallback.
   */
  termsDocumentUpdatedAt: string;
  attribution?: UtmTouchInput;
}

async function resolveTermsRequestMeta(): Promise<{
  ip: string | null;
  userAgent: string | null;
}> {
  const ip = (await resolveConsentSourceIp()) ?? null;
  let userAgent: string | null = null;
  try {
    const requestHeaders = await headers();
    const raw = requestHeaders.get("user-agent")?.trim();
    if (raw) userAgent = raw.slice(0, 1024);
  } catch {
    // headers() unavailable outside a request context (e.g. some tests).
  }
  return { ip, userAgent };
}

// server-action-guard: public — /events/[eventSlug]/register/group rate-limits public:group-order and calls assertNotBot
export async function createGroupOrder(input: CreateGroupOrderInput) {
  const rl = await assertPublicActionRateLimit(
    "public:group-order",
    "publicForm",
  );
  if (!rl.ok) return { error: rl.error };

  // #951: additive bot classification, checked before any DB write.
  const bot = await assertNotBot();
  if (!bot.ok) return { error: bot.error };

  // Demo Mode: reject group purchases against demo-enabled events before
  // any inventory write or Stripe Checkout Session. Reads the server-side
  // `demoMode` flag — not a client-supplied parameter.
  // #1666: return the normal action-result shape rather than letting the
  // error propagate — a Server Action masks an uncaught throw to a generic
  // 500 with no useful message for the caller.
  try {
    await assertNotDemoEvent(input.eventId);
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { error: error.message };
    }
    throw error;
  }

  try {
    const firstName = input.purchaserFirstName.trim();
    const lastName = input.purchaserLastName.trim();
    const email = input.purchaserEmail.trim().toLowerCase();
    if (!firstName || !lastName || !EMAIL.test(email))
      return { error: "Enter a valid purchaser name and email" };
    // #20: Terms of Service clickwrap — same message as single-ticket register.
    const termsGate = assertTermsAccepted(input.termsAccepted);
    if (!termsGate.ok) return { error: termsGate.error };
    const sizeError = validateGroupOrderSize(
      input.quantity,
      input.claimExpiryDays,
    );
    if (sizeError) return { error: sizeError };
    if (!input.requestKey || input.requestKey.length > 100)
      return { error: "Invalid request key" };
    if (
      input.paymentMethod === "INVOICE" &&
      (!input.billingCompany?.trim() || !input.billingAddress?.trim())
    ) {
      return { error: "Company and billing address are required for invoices" };
    }

    // #784: refuse new native group orders when third-party ticketing is on.
    const eventGate = await prisma.event.findUnique({
      where: { id: input.eventId },
      select: { externalTicketUrl: true },
    });
    if (!eventGate) return { error: "Event not found" };
    const externalBlock = nativePaidCheckoutBlockedReason(
      eventGate.externalTicketUrl,
    );
    if (externalBlock) return { error: externalBlock };

    const existing = await prisma.groupOrder.findUnique({
      where: { requestKey: input.requestKey },
      select: { accessToken: true, eventId: true },
    });
    if (existing)
      return existing.eventId === input.eventId
        ? { data: { accessToken: existing.accessToken } }
        : { error: "Request key already used" };

    const attribution = await registrationAttributionData(input.attribution, input.eventId);
    const termsRequestMeta = await resolveTermsRequestMeta();
    const now = new Date();
    const ticket = await prisma.ticketType.findFirst({
      where: {
        id: input.ticketTypeId,
        eventId: input.eventId,
        // Public group purchase must not use comp/scholarship inventory.
        isComped: false,
        isScholarship: false,
        quantity: { gt: 0 },
      },
      select: { price: true, name: true },
    });
    if (!ticket) return { error: "Ticket type not found" };

    const codeText = input.discountCode?.trim().toUpperCase() || "";
    // Advisory price read. Each seat counts as one use (`seats: quantity`).
    // The transaction below re-checks before the order insert (#410).
    let discount: UsableDiscount | null = null;
    if (codeText) {
      try {
        discount = await assertDiscountUsable(prisma, {
          eventId: input.eventId,
          code: codeText,
          seats: input.quantity,
          now,
        });
      } catch (error) {
        if (error instanceof DiscountNotUsableError) {
          const accessToken = await committedGroupOrderToken(
            input.requestKey,
            input.eventId,
          );
          if (accessToken) return { data: { accessToken } };
          return { error: groupDiscountError(error) };
        }
        throw error;
      }
      if (!discount) return { error: "Discount code not found or expired" };
    }

    const unitPriceCents = groupUnitPrice(ticket.price, discount);
    const amountCents = unitPriceCents * input.quantity;
    if (
      input.paymentMethod === "STRIPE" &&
      amountCents > 0 &&
      !process.env.STRIPE_SECRET_KEY
    ) {
      return {
        error:
          "Card payment is not configured; choose invoice or contact the organizer",
      };
    }
    const claimExpiresAt = new Date(
      now.getTime() + input.claimExpiryDays * DAY,
    );
    const inventoryExpiresAt =
      input.paymentMethod === "INVOICE"
        ? new Date(now.getTime() + 30 * DAY)
        : new Date(now.getTime() + DAY);

    const result = await runInventoryTransaction(async (tx) => {
      // #410: each seat occupies one use. Reject the whole order before any
      // insert when occupied + quantity exceeds maxUses. Per-seat checks
      // inside createRegistrationInInventoryTransaction repeat the cap.
      if (codeText) {
        const reserved = await assertDiscountUsable(tx, {
          eventId: input.eventId,
          code: codeText,
          seats: input.quantity,
          now,
        });
        if (!reserved || reserved.id !== discount?.id) {
          throw new DiscountNotUsableError(
            "NOT_FOUND",
            "Discount code not found",
          );
        }
      }
      // #20: one TERMS snapshot for the whole group purchase (buyer accepts once).
      // Bound to the version the form loaded; mismatch rejects (stale tab).
      const termsSnapshot = await resolveTermsSnapshot(
        tx,
        input.termsDocumentUpdatedAt,
      );
      const groupOrder = await tx.groupOrder.create({
        data: {
          requestKey: input.requestKey,
          // Crypto-random URL secret (#507); do not rely on cuid() default.
          accessToken: generateAccessToken(),
          eventId: input.eventId,
          ticketTypeId: input.ticketTypeId,
          purchaserFirstName: firstName,
          purchaserLastName: lastName,
          purchaserEmail: email,
          quantity: input.quantity,
          unitPriceCents,
          amountCents,
          paymentMethod: input.paymentMethod,
          paymentStatus: amountCents === 0 ? "PAID" : "PENDING",
          status: amountCents === 0 ? "ACTIVE" : "PENDING",
          discountCodeId: discount?.id,
          claimExpiresAt,
        },
      });
      let ticketOrderId: string | undefined;
      let invoiceToken: string | undefined;
      if (input.paymentMethod === "INVOICE" && amountCents > 0) {
        const invoiceNumber = `COS-${now.getUTCFullYear()}-${nanoid(10).toUpperCase()}`;
        const ticketOrder = await tx.ticketOrder.create({
          data: {
            requestKey: `group:${input.requestKey}`,
            eventId: input.eventId,
            purchaserFirstName: firstName,
            purchaserLastName: lastName,
            purchaserEmail: email,
            billingCompany: input.billingCompany!.trim(),
            billingContactName: `${firstName} ${lastName}`,
            billingEmail: email,
            billingAddress: input.billingAddress!.trim(),
            purchaseOrderNumber: input.purchaseOrderNumber?.trim() || null,
            amountCents,
            dueAt: inventoryExpiresAt,
            invoice: {
              create: {
                number: invoiceNumber,
                // Crypto-random URL secret (#507); do not rely on cuid() default.
                accessToken: generateAccessToken(),
                amountCents,
                dueAt: inventoryExpiresAt,
              },
            },
          },
          include: { invoice: { select: { accessToken: true } } },
        });
        ticketOrderId = ticketOrder.id;
        invoiceToken = ticketOrder.invoice!.accessToken;
        await tx.groupOrder.update({
          where: { id: groupOrder.id },
          data: { ticketOrderId },
        });
      }
      // Accumulate seat acceptances; one createMany after the loop keeps the
      // SERIALIZABLE inventory transaction short under concurrent buyers.
      const termsAcceptanceRows: CreateTermsAcceptanceInput[] = [];
      for (let index = 0; index < input.quantity; index += 1) {
        const registration = await createRegistrationInInventoryTransaction(
          tx,
          {
            requireTicketSalesOpen: true,
            now,
            data: {
              eventId: input.eventId,
              ticketTypeId: input.ticketTypeId,
              ticketOrderId,
              discountCodeId: discount?.id,
              clerkUserId: `group_${groupOrder.id}_${index}`,
              firstName: "Unclaimed",
              lastName: `Seat ${index + 1}`,
              email,
              ...attribution,
              status: amountCents === 0 ? "GROUP_RESERVED" : "PENDING",
              inventoryExpiresAt,
            },
          },
        );
        await tx.groupSeat.create({
          data: {
            groupOrderId: groupOrder.id,
            registrationId: registration.id,
          },
        });
        termsAcceptanceRows.push({
          registrationId: registration.id,
          contentSnapshot: termsSnapshot.contentSnapshot,
          documentUpdatedAt: termsSnapshot.documentUpdatedAt,
          docType: termsSnapshot.docType,
          ip: termsRequestMeta.ip,
          userAgent: termsRequestMeta.userAgent,
          stripeSessionId: null,
        });
      }
      await createManyTermsAcceptancesInTransaction(tx, termsAcceptanceRows);
      return {
        groupOrderId: groupOrder.id,
        accessToken: groupOrder.accessToken,
        invoiceToken,
        registrationIds: termsAcceptanceRows.map((row) => row.registrationId),
      };
    });
    // #1313: after the group inventory transaction commits. One contact
    // per purchaser email; mixed attendee names in the same order are
    // not collisions.
    try {
      const { linkGroupOrderRegistrationsToCrmSafe } = await import(
        "@/lib/crm/contact-spine"
      );
      await linkGroupOrderRegistrationsToCrmSafe({
        eventId: input.eventId,
        purchaserEmail: email,
        purchaserFirstName: firstName,
        purchaserLastName: lastName,
        registrationIds: result.registrationIds,
      });
    } catch (crmError) {
      log.error(
        "CRM contact link after group order failed (order still complete):",
        crmError instanceof Error ? crmError.name : "unknown",
      );
    }
    if (amountCents === 0) {
      await notifySlackRegistrationConfirmed({
        eventId: input.eventId,
        sourceKey: `group-order:${result.groupOrderId}`,
        registrationCount: input.quantity,
      });
      await notifyDiscordRegistrationConfirmed({
        eventId: input.eventId,
        sourceKey: `group-order:${result.groupOrderId}`,
        registrationCount: input.quantity,
      });
    }
    return {
      data: {
        accessToken: result.accessToken,
        invoiceToken: result.invoiceToken,
      },
    };
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      const existing = await prisma.groupOrder.findUnique({
        where: { requestKey: input.requestKey },
        select: { accessToken: true, eventId: true },
      });
      if (existing?.eventId === input.eventId)
        return { data: { accessToken: existing.accessToken } };
    }
    if (error instanceof TermsDocumentStaleError) {
      return { error: error.message };
    }
    if (error instanceof TicketInventoryError) return { error: error.message };
    if (error instanceof DiscountNotUsableError) {
      const accessToken = await committedGroupOrderToken(
        input.requestKey,
        input.eventId,
      );
      if (accessToken) return { data: { accessToken } };
      return { error: groupDiscountError(error) };
    }
    log.error("Error creating group order:", error instanceof Error ? error.message : "unknown");
    return { error: "Failed to create group order" };
  }
}

// server-action-guard: public — /events/[eventSlug]/register/group rate-limits public:group-claim and calls assertNotBot
export async function claimGroupSeat(
  claimToken: string,
  input: {
    firstName: string;
    lastName: string;
    email: string;
    answers?: RegistrationAnswerInput;
    /** Optional sponsor data-sharing opt-in (#200). Unchecked by default. */
    sponsorDataSharingConsent?: boolean;
    /**
     * Optional community / Beehiiv community invite opt-in (#579).
     * Unchecked by default — only true writes CommPreference email×community.
     */
    communityInviteConsent?: boolean;
  },
) {
  const rl = await assertPublicActionRateLimit(
    "public:group-claim",
    "publicForm",
  );
  if (!rl.ok) return { error: rl.error };

  // #951: additive bot classification, checked before any DB write.
  const bot = await assertNotBot();
  if (!bot.ok) return { error: bot.error };

  try {
    const firstName = input.firstName.trim();
    const lastName = input.lastName.trim();
    const email = input.email.trim().toLowerCase();
    if (!firstName || !lastName || !EMAIL.test(email))
      return { error: "Enter a valid name and email" };
    const result = await runInventoryTransaction(async (tx) => {
      const seat = await tx.groupSeat.findUnique({
        where: { claimToken },
        include: { groupOrder: true },
      });
      if (!seat || !seat.registrationId) throw new Error("SEAT:Seat not found");
      if (seat.revokedAt) throw new Error("SEAT:This claim link was revoked");
      if (seat.claimedAt)
        throw new Error("SEAT:This seat has already been claimed");
      if (
        seat.groupOrder.status !== "ACTIVE" ||
        seat.groupOrder.paymentStatus !== "PAID"
      )
        throw new Error("SEAT:This group order is not ready for claims");
      if (seat.groupOrder.claimExpiresAt <= new Date())
        throw new Error("SEAT:This claim link has expired");
      // #2001: the claimant already holds a ticket on this email. The seat's
      // own unclaimed placeholder is excluded by the guard.
      await assertNoActiveRegistration(seat.groupOrder.eventId, email, tx);
      const questions = await tx.registrationQuestion.findMany({
        where: { eventId: seat.groupOrder.eventId, active: true },
        select: {
          id: true,
          label: true,
          helpText: true,
          type: true,
          options: true,
          required: true,
          displayOrder: true,
          ticketTypeIds: true,
          conditionalQuestionId: true,
          conditionalEquals: true,
        },
      });
      const validation = validateRegistrationAnswers(
        questions,
        seat.groupOrder.ticketTypeId,
        input.answers ?? {},
      );
      if (!validation.ok) throw new Error(`SEAT:${validation.error}`);
      const clerkUserId = `group_claim_${seat.id}`;
      await tx.registration.update({
        where: { id: seat.registrationId },
        data: {
          firstName,
          lastName,
          email,
          clerkUserId,
          status: "CONFIRMED",
        },
      });
      if (validation.values.length)
        await tx.registrationAnswer.createMany({
          data: toRegistrationAnswerCreateRows(
            seat.registrationId!,
            validation.values,
            questions
          ),
        });
      const claimed = await tx.groupSeat.updateMany({
        where: { id: seat.id, claimedAt: null, revokedAt: null },
        data: { claimedAt: new Date(), inviteEmail: email },
      });
      if (claimed.count !== 1)
        throw new Error("SEAT:This seat changed while it was being claimed");
      return {
        registrationId: seat.registrationId,
        eventId: seat.groupOrder.eventId,
        clerkUserId,
      };
    });

    // #200: consent evidence after successful claim; never fails the seat.
    const eventForConsent = await prisma.event.findUnique({
      where: { id: result.eventId },
      select: { name: true },
    });
    const tierScope = await loadEventSponsorTierScope(result.eventId);
    await captureSponsorConsentAfterRegistration({
      eventId: result.eventId,
      eventName: eventForConsent?.name ?? "this event",
      attendeeEmail: email,
      clerkUserId: result.clerkUserId,
      sponsorDataSharingConsent: input.sponsorDataSharingConsent === true,
      sponsorTierIds: tierScope,
    });

    // #579: community invite opt-in after successful claim; never fails seat.
    await captureCommunityOptInAfterRegistration({
      attendeeEmail: email,
      communityInviteConsent: input.communityInviteConsent === true,
      clerkUserId: result.clerkUserId,
    });

    const { issueConfirmationToken } = await import("@/lib/confirmation-token");
    const eventSlugRow = await prisma.event.findUnique({
      where: { id: result.eventId },
      select: { slug: true },
    });
    const confirmationToken =
      eventSlugRow?.slug && result.registrationId
        ? issueConfirmationToken(result.registrationId, eventSlugRow.slug)
        : null;

    return {
      data: {
        confirmationToken,
      },
    };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("SEAT:"))
      return { error: error.message.slice(5) };
    if (error instanceof AlreadyRegisteredError) {
      // #2001: a claim token doesn't prove the typed email is the caller's.
      // Plain message plus the recovery email; claiming a seat never needs
      // ownership of the existing registration, so no claim runs here.
      const actor = await getCurrentUserOrTestIdentity().catch(() => null);
      const { error: message, code } = respondToDuplicateRegistration(error, actor, input.email);
      return { error: message, code };
    }
    log.error("Error claiming group seat:", error instanceof Error ? error.message : "unknown");
    return { error: "Failed to claim seat" };
  }
}

// server-action-guard: public — /events/[eventSlug]/register/group rate-limits public:group-seat-update and calls assertNotBot
export async function updateGroupSeat(
  accessToken: string,
  seatId: string,
  action: "revoke" | "restore" | "resend",
  inviteEmail?: string,
) {
  const rl = await assertPublicActionRateLimit(
    "public:group-seat-update",
    "publicForm",
  );
  if (!rl.ok) return { error: rl.error };

  // #963: additive bot classification, checked before any DB write — this
  // action (revoke/restore/resend a group seat, incl. sending an invite
  // email on resend) had neither rate-limiting nor a bot check at all,
  // unlike its siblings createGroupOrder/claimGroupSeat in this same file.
  const bot = await assertNotBot();
  if (!bot.ok) return { error: bot.error };

  const order = await prisma.groupOrder.findUnique({
    where: { accessToken },
    include: { event: { select: { slug: true, name: true } }, seats: true },
  });
  const seat = order?.seats.find((candidate) => candidate.id === seatId);
  if (!order || !seat || seat.claimedAt || order.claimExpiresAt <= new Date())
    return { error: "Seat cannot be changed" };
  if (action === "revoke" || action === "restore") {
    const changed = await prisma.groupSeat.updateMany({
      where: {
        id: seat.id,
        groupOrderId: order.id,
        claimedAt: null,
        ...(action === "restore"
          ? { revokedAt: { not: null } }
          : { revokedAt: null }),
      },
      data: { revokedAt: action === "revoke" ? new Date() : null },
    });
    return changed.count === 1
      ? { success: true }
      : { error: "Seat changed before the request completed" };
  }
  const email = inviteEmail?.trim().toLowerCase();
  if (!email || !EMAIL.test(email) || seat.revokedAt)
    return { error: "Enter a valid email for an active seat" };
  await prisma.groupSeat.update({
    where: { id: seat.id },
    data: { inviteEmail: email },
  });
  const url = `${process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"}/events/${order.event.slug}/register/group/claim/${seat.claimToken}`;
  const sent = await sendEmail({
    to: email,
    subject: `Claim your seat for ${order.event.name}`,
    html: `<p>You have been invited to ${order.event.name}.</p><p><a href="${url}">Claim your conference seat</a></p>`,
  });
  return sent.success ? { success: true } : { error: sent.error };
}
