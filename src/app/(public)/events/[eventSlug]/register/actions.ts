'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { UNPAID_ORDER_HOLD_MS } from '@/lib/ticketing/inventory-policy';
import { createLogger } from "@/lib/logger";
import { applyDiscountCents } from '@/lib/ticket-price';
import { prisma } from '@/lib/db';
import { getCurrentUserOrTestIdentity } from '@/lib/test-mode-server';
import { assertNotBot } from '@/lib/bot-protection';
import { assertNotDemoEvent, DemoModeMutationError } from '@/lib/demo-mode-guard';
import { snapshotRegistrationIdentity } from '@/lib/person-avatar';
import { parseRegistrationSmsPreferences } from '@/lib/registration-contact';
import type { DiscountCode, Registration } from '@prisma/client';
import { Prisma } from '@prisma/client';
import {
  createRegistrationInInventoryTransaction,
  runInventoryTransaction,
  TicketInventoryError,
} from './inventory';
import {
  assertDiscountUsable,
  DiscountNotUsableError,
} from '@/lib/discount-usage';
import { nanoid } from 'nanoid';
import {
  validateRegistrationAnswers,
  type RegistrationAnswerInput,
} from '@/lib/registration-questions';
import { toRegistrationAnswerCreateRows } from '@/lib/registration-answer-encryption';
import { registrationAttributionData } from '@/lib/marketing-attribution-server';
import type { UtmTouchInput } from '@/lib/marketing-attribution';
import { notifySlackRegistrationConfirmed } from '@/lib/integrations/slack-notifications';
import { notifyDiscordRegistrationConfirmed } from '@/lib/integrations/discord-notifications';
import { issueAndSendContactVerification } from '@/lib/registration-verify-server';
import { tryAttributeReferralOnRegistration } from '@/lib/referral';
import { readReferralCookieCode } from '@/lib/referral-click-server';
import {
  badgeScanReferenceAtSubmit,
  captureSponsorConsentAfterRegistration,
  loadEventSponsorTierScope,
} from '@/lib/sponsor-consent-server';
import { captureCommunityOptInAfterRegistration } from '@/lib/community-opt-in';
import { generateAccessToken } from '@/lib/access-token';
import { onRegistrationConfirmedForWebinarSync } from '@/lib/esp/webinar-registrant-dispatch';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';
import { settleWithin } from '@/lib/settle-within';
import { nativePaidCheckoutBlockedReason } from '@/lib/external-ticket';
import { ACTIVITY_EVENT_NAMES } from '@/lib/activity-write';
import { recordActivity } from '@/lib/activity-write-server';
import { claimImportedRegistrationsForCurrentUser } from '@/lib/registration-claim';
import {
  AlreadyRegisteredError,
  assertNoActiveRegistration,
} from '@/lib/registrations/existing';
import { respondToDuplicateRegistration } from '@/lib/registrations/duplicate-response';
import { headers } from 'next/headers';
import { resolveConsentSourceIp } from '@/lib/sponsor-consent-server';
import { eventNameForConsent } from '@/lib/consent-event-name';
import {
  assertTermsAccepted,
  createTermsAcceptanceInTransaction,
  resolveTermsSnapshot,
  TermsDocumentStaleError,
} from '@/lib/terms-acceptance';

const log = createLogger("eventslug-register-actions");

interface ValidateDiscountCodeInput {
  eventId: string;
  code: string;
}

interface CreateRegistrationInput {
  eventId: string;
  ticketTypeId: string;
  discountCodeId?: string;
  firstName: string;
  lastName: string;
  email: string;
  phone?: string;
  smsConsent?: boolean;
  /** Optional sponsor data-sharing consent starts unchecked. */
  sponsorDataSharingConsent?: boolean;
  /** \"Don't share my details when sponsors scan my badge\" (badge scans share by default). */
  badgeScanOptOut?: boolean;
  /**
   * Optional community invitation consent starts unchecked. Only explicit true records the
   * email-by-community CommPreference.
   */
  communityInviteConsent?: boolean;
  /** Require explicit Terms of Service acceptance on the server. The UI checkbox starts unchecked. */
  termsAccepted: boolean;
  /**
   * Bind acceptance to the published TERMS updatedAt ISO value, or template for the fallback
   * document. Reject stale tabs when the live document no longer matches.
   */
  termsDocumentUpdatedAt: string;
  answers?: RegistrationAnswerInput;
  attribution?: UtmTouchInput;
}

/** Best-effort request metadata for TermsAcceptance evidence. */
async function resolveTermsRequestMeta(): Promise<{
  ip: string | null;
  userAgent: string | null;
}> {
  const ip = (await resolveConsentSourceIp()) ?? null;
  let userAgent: string | null = null;
  try {
    const requestHeaders = await headers();
    const raw = requestHeaders.get('user-agent')?.trim();
    if (raw) userAgent = raw.slice(0, 1024);
  } catch {
    // headers() unavailable outside a request context (e.g. some tests).
  }
  return { ip, userAgent };
}

interface RequestInvoiceInput extends CreateRegistrationInput {
  requestKey: string;
  billingCompany: string;
  billingContactName: string;
  billingEmail: string;
  billingAddress: string;
  purchaseOrderNumber?: string;
  taxId?: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type InvoiceRegistrationResult = { registrationId: string; invoiceToken: string };

/** The committed order for this requestKey, for idempotent invoice retries. */
async function findInvoiceReplay(
  db: Pick<Prisma.TransactionClient, 'ticketOrder'>,
  requestKey: string,
  eventId: string
): Promise<InvoiceRegistrationResult | null> {
  const existing = await db.ticketOrder.findUnique({
    where: { requestKey },
    include: { invoice: { select: { accessToken: true } }, registrations: { select: { id: true } } },
  });
  if (!existing?.invoice || existing.eventId !== eventId) return null;
  return {
    registrationId: existing.registrations[0]?.id ?? '',
    invoiceToken: existing.invoice.accessToken,
  };
}

async function createRegistrationAndAnswers(
  input: Parameters<typeof createRegistrationInInventoryTransaction>[1],
  answers: RegistrationAnswerInput,
  termsMeta: {
    ip: string | null;
    userAgent: string | null;
    /** Form-bound TERMS version token (ISO or "template"). */
    termsDocumentUpdatedAt: string;
  }
) {
  return runInventoryTransaction(async (tx) => {
    const questions = await tx.registrationQuestion.findMany({
      where: { eventId: input.data.eventId, active: true },
      orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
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
      input.data.ticketTypeId,
      answers
    );
    if (!validation.ok) throw new Error(`REGISTRATION_ANSWERS:${validation.error}`);
    // Check duplicates after validating answers so missing answers produce the same error regardless of
    // registration status. Run the check and create in the same serializable transaction to prevent
    // double-submit duplicates.
    await assertNoActiveRegistration(input.data.eventId, input.data.email, tx);
    // Enforce the discount cap inside the insert transaction. createRegistrationInInventoryTransaction
    // checks it again at the write.
    if (input.data.discountCodeId) {
      await assertDiscountUsable(tx, {
        eventId: input.data.eventId,
        discountCodeId: input.data.discountCodeId,
        seats: 1,
        now: input.now,
      });
    }
    // Snapshot the accepted terms in the registration transaction so evidence commits atomically with
    // inventory occupancy. Reject when the form's document version is stale.
    const termsSnapshot = await resolveTermsSnapshot(
      tx,
      termsMeta.termsDocumentUpdatedAt
    );
    const registration = await createRegistrationInInventoryTransaction(tx, input);
    if (validation.values.length > 0) {
      await tx.registrationAnswer.createMany({
        data: toRegistrationAnswerCreateRows(
          registration.id,
          validation.values,
          questions
        ),
      });
    }
    await createTermsAcceptanceInTransaction(tx, {
      registrationId: registration.id,
      contentSnapshot: termsSnapshot.contentSnapshot,
      documentUpdatedAt: termsSnapshot.documentUpdatedAt,
      docType: termsSnapshot.docType,
      ip: termsMeta.ip,
      userAgent: termsMeta.userAgent,
      // stripeSessionId is null at accept time — registration precedes checkout.
      stripeSessionId: null,
    });
    return registration;
  });
}

function discountedPrice(
  price: number,
  discount: Pick<DiscountCode, 'discountPercent' | 'discountAmount'> | null
) {
  // Use ticket-price.ts as the single rounding authority for quotes, charges, and receipts.
  return applyDiscountCents(price, discount);
}

type ValidateDiscountCodeResult = {
  data?: Pick<DiscountCode, 'id' | 'discountPercent' | 'discountAmount'>;
  error?: string;
};

/**
 * A code check answers within this server-side deadline (below the form's own
 * 15s wait). Server Actions run one at a time in the browser, so a check that
 * never answered would hold registration behind it.
 */
const VALIDATE_DISCOUNT_DEADLINE_MS = 8_000;
const VALIDATE_DISCOUNT_TIMEOUT_ERROR =
  "We couldn't check that code. Try again, or register without it.";

// server-action-guard: public — /events/[eventSlug]/register rate-limits public:register-validate-discount (publicBurst)
export async function validateDiscountCode(
  input: ValidateDiscountCodeInput
): Promise<ValidateDiscountCodeResult> {
  return settleWithin(
    (signal) => checkDiscountCode(input, signal),
    VALIDATE_DISCOUNT_DEADLINE_MS,
    { error: VALIDATE_DISCOUNT_TIMEOUT_ERROR },
    {
      onTimeout: () =>
        log.warn('validateDiscountCode timed out', {
          eventId: input.eventId,
          deadlineMs: VALIDATE_DISCOUNT_DEADLINE_MS,
        }),
    }
  );
}

async function checkDiscountCode(
  input: ValidateDiscountCodeInput,
  signal: AbortSignal
): Promise<ValidateDiscountCodeResult> {
  const rl = await assertPublicActionRateLimit(
    'public:register-validate-discount',
    'publicBurst'
  );
  if (!rl.ok) return { error: rl.error };
  // The caller already answered; a slow limiter must not start the lookup.
  if (signal.aborted) return { error: VALIDATE_DISCOUNT_TIMEOUT_ERROR };

  try {
    const discountCode = await assertDiscountUsable(prisma, {
      eventId: input.eventId,
      code: input.code,
      seats: 1,
    });
    if (!discountCode) {
      return { error: 'Discount code not found' };
    }

    return {
      data: {
        id: discountCode.id,
        discountPercent: discountCode.discountPercent,
        discountAmount: discountCode.discountAmount,
      },
    };
  } catch (error) {
    if (error instanceof DiscountNotUsableError) {
      return { error: error.message };
    }
    log.error('Error validating discount code:', error);
    return { error: 'Failed to validate discount code' };
  }
}

// server-action-guard: public — /events/[eventSlug]/register rate-limits public:register and calls assertNotBot
export async function createRegistration(
  input: CreateRegistrationInput
): Promise<{
  data?: {
    id: string;
    status: Registration['status'];
    confirmationToken: string | null;
    offerKarmaStep: boolean;
  };
  error?: string;
  code?: 'ALREADY_REGISTERED';
}> {
  const rl = await assertPublicActionRateLimit(
    'public:register',
    'publicForm'
  );
  if (!rl.ok) return { error: rl.error };

  // Classify bots before database writes and before any consent lock.
  const bot = await assertNotBot();
  if (!bot.ok) return { error: bot.error };

  // Take the submit time and the badge-scan reference before any write. A badge-scan choice stamped
  // after the reference was made after this submit, and consent capture dates a lost opt-out's retry
  // from submittedAt.
  const submittedAt = new Date();
  const choicesBefore = await badgeScanReferenceAtSubmit({
    eventId: input.eventId,
    attendeeEmail: input.email,
    badgeScanOptOut: input.badgeScanOptOut,
  });

  // Reject demo-event mutations before writes using the server-side demoMode flag rather than client
  // input. Return the normal action-result shape so Next.js does not mask the reason as a generic
  // server error.
  try {
    await assertNotDemoEvent(input.eventId);
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { error: error.message };
    }
    throw error;
  }

  try {
    const firstName = input.firstName?.trim();
    const lastName = input.lastName?.trim();
    const email = input.email?.trim().toLowerCase();
    if (!firstName || !lastName || !email || !EMAIL.test(email)) {
      return { error: 'Enter a valid name and email address' };
    }

    // Require Terms of Service acceptance before any purchase write.
    const termsGate = assertTermsAccepted(input.termsAccepted);
    if (!termsGate.ok) {
      return { error: termsGate.error };
    }

    // Reject native catalog registration when the event uses third-party ticketing. Administrative
    // comped registration flows do not call this action.
    const eventGate = await prisma.event.findUnique({
      where: { id: input.eventId },
      select: { externalTicketUrl: true },
    });
    if (!eventGate) {
      return { error: 'Event not found' };
    }
    const externalBlock = nativePaidCheckoutBlockedReason(
      eventGate.externalTicketUrl
    );
    if (externalBlock) {
      return { error: externalBlock };
    }

    const smsPreferences = parseRegistrationSmsPreferences(
      input.phone,
      input.smsConsent
    );
    if (!smsPreferences.ok) {
      return { error: smsPreferences.error };
    }

    // Read pricing here for the payment decision. Capacity is checked again
    // atomically inside createRegistrationWithInventory.
    // Public purchase paths must never sell comp/scholarship inventory.
    const ticketType = await prisma.ticketType.findFirst({
      where: {
        id: input.ticketTypeId,
        eventId: input.eventId,
        isComped: false,
        isScholarship: false,
        quantity: { gt: 0 },
      },
      select: { price: true },
    });

    if (!ticketType) {
      return { error: 'Ticket type not found' };
    }

    // Read discount eligibility for the quote, then recheck it inside the inventory transaction where
    // the cap is enforced at commit.
    let discountCode: Awaited<ReturnType<typeof assertDiscountUsable>> = null;
    if (input.discountCodeId) {
      try {
        discountCode = await assertDiscountUsable(prisma, {
          eventId: input.eventId,
          discountCodeId: input.discountCodeId,
          seats: 1,
        });
      } catch (error) {
        if (error instanceof DiscountNotUsableError) {
          return { error: error.message };
        }
        throw error;
      }
      if (!discountCode) {
        return { error: 'Discount code not found' };
      }
    }

    // Compute final price (after discount) to decide payment flow
    const finalPrice = discountedPrice(ticketType.price, discountCode);

    // Free tickets are confirmed immediately; paid tickets stay PENDING
    // until the Stripe webhook confirms payment.
    const currentUser = await getCurrentUserOrTestIdentity().catch(() => null);
    const identity = snapshotRegistrationIdentity(
      currentUser,
      `anon_${nanoid()}`
    );
    const attribution = await registrationAttributionData(input.attribution, input.eventId);
    const termsRequestMeta = await resolveTermsRequestMeta();
    let registration: Registration;
    try {
      registration = await createRegistrationAndAnswers(
        {
          requireTicketSalesOpen: true,
          data: {
            eventId: input.eventId,
            ticketTypeId: input.ticketTypeId,
            discountCodeId: input.discountCodeId,
            firstName,
            lastName,
            email,
            ...smsPreferences.value,
            ...identity,
            ...attribution,
            status: finalPrice === 0 ? 'CONFIRMED' : 'PENDING',
          },
        },
        input.answers ?? {},
        {
          ...termsRequestMeta,
          termsDocumentUpdatedAt: input.termsDocumentUpdatedAt,
        }
      );
    } catch (error) {
      if (error instanceof TicketInventoryError) {
        return { error: error.message };
      }
      if (error instanceof DiscountNotUsableError) {
        return { error: error.message };
      }
      if (error instanceof AlreadyRegisteredError) {
        // Everyone gets the plain message and the registrant is emailed.
        // Claiming unowned or imported rows still requires the verified owner.
        const response = respondToDuplicateRegistration(error, currentUser, email);
        if (response.verifiedOwner) {
          await claimImportedRegistrationsForCurrentUser().catch((claimError: unknown) => {
            log.error('Claim after duplicate registration failed:', claimError instanceof Error ? claimError.name : 'unknown');
          });
        }
        return { error: response.error, code: response.code };
      }
      if (error instanceof TermsDocumentStaleError) {
        return { error: error.message };
      }
      throw error;
    }

    // Link the registration to CRM only after the inventory transaction commits. CRM failure must never
    // fail or retry payment.
    try {
      const { linkPublicRegistrationToCrmSafe } = await import(
        '@/lib/crm/contact-spine'
      );
      await linkPublicRegistrationToCrmSafe({
        email: registration.email,
        eventId: registration.eventId,
        registrationId: registration.id,
        firstName: registration.firstName,
        lastName: registration.lastName,
        companyName: registration.organization,
        phone: registration.phone,
      });
    } catch (crmError) {
      log.error(
        'CRM contact link after public registration failed (registration still complete):',
        crmError instanceof Error ? crmError.name : 'unknown',
      );
    }

    // After native registration succeeds, claim unowned imported history only for the signed-in user's
    // verified email. Anonymous callers remain a no-op.
    try {
      await claimImportedRegistrationsForCurrentUser();
    } catch (claimError) {
      log.error('Imported registration claim failed (registration still complete):', claimError instanceof Error ? claimError.name : 'unknown');
    }

    if (finalPrice === 0) {
      await notifySlackRegistrationConfirmed({
        eventId: registration.eventId,
        sourceKey: `registration:${registration.id}`,
      });
      await notifyDiscordRegistrationConfirmed({
        eventId: registration.eventId,
        sourceKey: `registration:${registration.id}`,
      });

      // Record completed free registration in the organizer feed. recordActivity handles failures and
      // deduplicates retries by registration ID.
      const regName = `${registration.firstName} ${registration.lastName}`.trim();
      await recordActivity({
        eventId: registration.eventId,
        name: ACTIVITY_EVENT_NAMES.registrationCompleted,
        summary: regName
          ? `${regName} registered`
          : 'Registration completed',
        subject: { kind: 'registration', id: registration.id },
        fields: {
          email: registration.email,
          firstName: registration.firstName,
          lastName: registration.lastName,
          attendeeName: regName || null,
          ticketTypeId: registration.ticketTypeId,
          status: registration.status,
          source: 'public_register_free',
        },
        actorType: 'SYSTEM',
        idempotencyKey: `${ACTIVITY_EVENT_NAMES.registrationCompleted}:${registration.id}`,
      });

      // Attribute the referral when the free registration is immediately confirmed.
      try {
        const cookieCode = await readReferralCookieCode();
        await tryAttributeReferralOnRegistration({
          registrationId: registration.id,
          eventId: registration.eventId,
          convertingClerkUserId: registration.clerkUserId,
          cookieCode,
          lastTouchUtmContent: registration.lastTouchUtmContent,
          firstTouchUtmContent: registration.firstTouchUtmContent,
        });
      } catch (referralError) {
        log.error('Referral conversion attribution failed (registration still complete):', referralError instanceof Error ? referralError.name : 'unknown');
      }

      // Enroll virtual ticket holders in webinars and await dispatch so serverless execution cannot
      // freeze before inngest.send completes. Dispatch failures must not invalidate registration.
      try {
        await onRegistrationConfirmedForWebinarSync(registration.id);
      } catch (webinarSyncError) {
        log.error('Webinar registrant sync dispatch failed (registration still complete):', webinarSyncError instanceof Error ? webinarSyncError.name : 'unknown');
      }
    }

    // Attempt contact verification; the service records unavailable issuance without identifiers.
    // Verification failures must not invalidate completed registration.
    try {
      await issueAndSendContactVerification({
        registrationId: registration.id,
      });
    } catch (verifyError) {
      log.error('Contact verification issue failed (registration still complete):', verifyError instanceof Error ? verifyError.name : 'unknown');
    }

    // Capture sponsor consent after registration; evidence-capture failures must not invalidate the
    // completed registration. The registration has committed, so nothing here may skip the capture: a
    // failed event-name lookup falls back to generic wording.
    const tierScope = await loadEventSponsorTierScope(input.eventId);
    await captureSponsorConsentAfterRegistration({
      eventId: input.eventId,
      eventName: await eventNameForConsent(input.eventId),
      attendeeEmail: email,
      clerkUserId: registration.clerkUserId,
      sponsorDataSharingConsent: input.sponsorDataSharingConsent === true,
      badgeScanOptOut: input.badgeScanOptOut,
      registrationId: registration.id,
      submittedAt,
      choicesBefore,
      sponsorTierIds: tierScope,
    });

    // Record an explicit community preference after registration without making registration depend on
    // invitation delivery.
    await captureCommunityOptInAfterRegistration({
      attendeeEmail: email,
      communityInviteConsent: input.communityInviteConsent === true,
      phone: smsPreferences.value.phone,
      clerkUserId: registration.clerkUserId,
    });

    // Signed confirmation capability for the public confirmation page.
    // Bare Registration.id must not alone unlock attendee PII.
    const { issueConfirmationToken } = await import('@/lib/confirmation-token');
    const eventSlugRow = await prisma.event.findUnique({
      where: { id: registration.eventId },
      select: { slug: true },
    });
    const confirmationToken =
      eventSlugRow?.slug
        ? issueConfirmationToken(registration.id, eventSlugRow.slug, undefined, undefined, undefined, registration.transferCount)
        : null;

    if (confirmationToken) {
      try {
        const { cookies } = await import('next/headers');
        const {
          confirmationCapabilityCookieName,
          CONFIRMATION_TOKEN_TTL_MS,
        } = await import('@/lib/confirmation-token');
        const store = await cookies();
        store.set(
          confirmationCapabilityCookieName(registration.id),
          confirmationToken,
          {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            path: '/',
            maxAge: Math.floor(CONFIRMATION_TOKEN_TTL_MS / 1000),
          }
        );
      } catch {
        // cookies() throws outside a request; tests may omit set().
      }
    }

    return {
      data: {
        id: registration.id,
        status: registration.status,
        confirmationToken,
        // Offer the account-scoped karma step only to signed-in registrants. For anonymous registrants,
        // postRegistrationPath goes straight to confirmation when a token was issued; without one it uses
        // the karma route; confirmation still requires the owner when there is no capability.
        offerKarmaStep: currentUser !== null,
      },
    };
  } catch (error) {
    if (error instanceof TermsDocumentStaleError) {
      return { error: error.message };
    }
    if (error instanceof Error && error.message.startsWith('REGISTRATION_ANSWERS:')) {
      return { error: error.message.slice('REGISTRATION_ANSWERS:'.length) };
    }
    log.error('Error creating registration:', error);
    return { error: 'Failed to create registration' };
  }
}

// server-action-guard: public — /events/[eventSlug]/register rate-limits public:register-invoice and calls assertNotBot
export async function requestInvoiceRegistration(
  input: RequestInvoiceInput
): Promise<{
  data?: { registrationId: string; invoiceToken: string };
  error?: string;
  code?: 'ALREADY_REGISTERED';
}> {
  const rl = await assertPublicActionRateLimit(
    'public:register-invoice',
    'publicForm'
  );
  if (!rl.ok) return { error: rl.error };

  // Classify bots before creating invoice orders, reserving inventory or taking a consent lock. The
  // client challenge for /register also requires this server-side enforcement.
  const bot = await assertNotBot();
  if (!bot.ok) return { error: bot.error };

  // Take the submit time and the badge-scan reference before any write, as createRegistration does.
  const submittedAt = new Date();
  const choicesBefore = await badgeScanReferenceAtSubmit({
    eventId: input.eventId,
    attendeeEmail: input.email,
    badgeScanOptOut: input.badgeScanOptOut,
  });

  // Reject demo-event mutations and return their reason through the normal action-result shape.
  // Uncaught Server Action errors would be masked as generic server failures.
  try {
    await assertNotDemoEvent(input.eventId);
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { error: error.message };
    }
    throw error;
  }

  try {
    const firstName = input.firstName?.trim();
    const lastName = input.lastName?.trim();
    const email = input.email?.trim().toLowerCase();
    const billingCompany = input.billingCompany?.trim();
    const billingContactName = input.billingContactName?.trim();
    const billingEmail = input.billingEmail?.trim().toLowerCase();
    const billingAddress = input.billingAddress?.trim();
    if (
      !firstName || !lastName || !email || !EMAIL.test(email) ||
      !billingCompany || !billingContactName || !billingEmail ||
      !EMAIL.test(billingEmail) || !billingAddress ||
      !/^[a-zA-Z0-9-]{16,80}$/.test(input.requestKey)
    ) {
      return { error: 'Complete all required attendee and billing fields' };
    }

    // Require the same explicit Terms of Service acceptance as single-ticket registration.
    const termsGate = assertTermsAccepted(input.termsAccepted);
    if (!termsGate.ok) {
      return { error: termsGate.error };
    }

    // Reject native invoice checkout when the event uses external ticketing.
    const eventGate = await prisma.event.findUnique({
      where: { id: input.eventId },
      select: { externalTicketUrl: true },
    });
    if (!eventGate) {
      return { error: 'Event not found' };
    }
    const externalBlock = nativePaidCheckoutBlockedReason(
      eventGate.externalTicketUrl
    );
    if (externalBlock) {
      return { error: externalBlock };
    }

    const smsPreferences = parseRegistrationSmsPreferences(input.phone, input.smsConsent);
    if (!smsPreferences.ok) return { error: smsPreferences.error };

    const ticketType = await prisma.ticketType.findFirst({
      where: {
        id: input.ticketTypeId,
        eventId: input.eventId,
        isComped: false,
        isScholarship: false,
        quantity: { gt: 0 },
      },
      select: { price: true },
    });
    if (!ticketType) return { error: 'Ticket type not found' };
    // Read discount eligibility for the quote and recheck it in the transaction before inserting the
    // order.
    let discountCode: Awaited<ReturnType<typeof assertDiscountUsable>> = null;
    if (input.discountCodeId) {
      try {
        discountCode = await assertDiscountUsable(prisma, {
          eventId: input.eventId,
          discountCodeId: input.discountCodeId,
          seats: 1,
        });
      } catch (error) {
        if (error instanceof DiscountNotUsableError) {
          return { error: error.message };
        }
        throw error;
      }
      if (!discountCode) return { error: 'Discount code not found' };
    }

    const amountCents = discountedPrice(ticketType.price, discountCode);
    if (amountCents <= 0) {
      return { error: 'Free registrations do not require an invoice' };
    }

    const now = new Date();
    const dueAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    const currentUser = await getCurrentUserOrTestIdentity().catch(() => null);
    const identity = snapshotRegistrationIdentity(currentUser, `anon_${nanoid()}`);
    const invoiceNumber = `INV-${now.toISOString().slice(0, 10).replaceAll('-', '')}-${nanoid(8).toUpperCase()}`;

    const existingOrder = await findInvoiceReplay(prisma, input.requestKey, input.eventId);
    if (existingOrder) return { data: existingOrder };

    const attribution = await registrationAttributionData(input.attribution, input.eventId);
    const termsRequestMeta = await resolveTermsRequestMeta();

    const create = () => runInventoryTransaction(async (tx) => {
      const now = new Date();
      // Recheck requestKey replay inside the transaction before duplicate-registration detection. A
      // concurrent retry may have committed since the earlier lookup.
      const replay = await findInvoiceReplay(tx, input.requestKey, input.eventId);
      if (replay) return { ...replay, replayed: true };
      // Check the discount cap before creating an order. A committed invoice replay returns above without
      // consuming another use.
      if (input.discountCodeId) {
        await assertDiscountUsable(tx, {
          eventId: input.eventId,
          discountCodeId: input.discountCodeId,
          seats: 1,
          now,
        });
      }
      const questions = await tx.registrationQuestion.findMany({
        where: { eventId: input.eventId, active: true },
        select: {
          id: true, label: true, helpText: true, type: true, options: true,
          required: true, displayOrder: true, ticketTypeIds: true,
          conditionalQuestionId: true, conditionalEquals: true,
        },
      });
      const validation = validateRegistrationAnswers(
        questions,
        input.ticketTypeId,
        input.answers ?? {}
      );
      if (!validation.ok) throw new Error(`REGISTRATION_ANSWERS:${validation.error}`);
      // Validate answers before checking for an active registration, matching the single-ticket creation
      // flow.
      await assertNoActiveRegistration(input.eventId, email, tx);
      const order = await tx.ticketOrder.create({
        data: {
          requestKey: input.requestKey,
          eventId: input.eventId,
          purchaserFirstName: firstName,
          purchaserLastName: lastName,
          purchaserEmail: email,
          billingCompany,
          billingContactName,
          billingEmail,
          billingAddress,
          purchaseOrderNumber: input.purchaseOrderNumber?.trim() || null,
          taxId: input.taxId?.trim() || null,
          amountCents,
          dueAt,
          invoice: {
            create: {
              number: invoiceNumber,
              // Generate a cryptographically random URL secret rather than relying on the cuid() default.
              accessToken: generateAccessToken(),
              amountCents,
              dueAt,
            },
          },
        },
        include: { invoice: { select: { accessToken: true } } },
      });
      // Snapshot terms within the registration transaction and bind them to the version the form loaded.
      // Reject stale versions before committing.
      const termsSnapshot = await resolveTermsSnapshot(
        tx,
        input.termsDocumentUpdatedAt
      );
      const registration = await createRegistrationInInventoryTransaction(tx, {
        requireTicketSalesOpen: true,
        now,
        data: {
          eventId: input.eventId,
          ticketTypeId: input.ticketTypeId,
          ticketOrderId: order.id,
          discountCodeId: input.discountCodeId,
          firstName,
          lastName,
          email,
          ...smsPreferences.value,
          ...identity,
          ...attribution,
          status: 'PENDING',
          inventoryExpiresAt: new Date(now.getTime() + UNPAID_ORDER_HOLD_MS),
        },
      });
      if (validation.values.length > 0) {
        await tx.registrationAnswer.createMany({
          data: toRegistrationAnswerCreateRows(
            registration.id,
            validation.values,
            questions
          ),
        });
      }
      await createTermsAcceptanceInTransaction(tx, {
        registrationId: registration.id,
        contentSnapshot: termsSnapshot.contentSnapshot,
        documentUpdatedAt: termsSnapshot.documentUpdatedAt,
        docType: termsSnapshot.docType,
        ip: termsRequestMeta.ip,
        userAgent: termsRequestMeta.userAgent,
        stripeSessionId: null,
      });
      return {
        registrationId: registration.id,
        invoiceToken: order.invoice!.accessToken,
        replayed: false,
      };
    });

    let result: InvoiceRegistrationResult;
    let createdFresh = false;
    try {
      const { replayed, ...created } = await create();
      result = created;
      createdFresh = !replayed;
    } catch (error) {
      const isRequestKeyRace =
        (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') ||
        error instanceof AlreadyRegisteredError;
      const replay = isRequestKeyRace
        ? await findInvoiceReplay(prisma, input.requestKey, input.eventId)
        : null;
      if (replay) {
        result = replay;
      } else if (error instanceof AlreadyRegisteredError) {
        const response = respondToDuplicateRegistration(error, currentUser, email);
        return { error: response.error, code: response.code };
      } else {
        throw error;
      }
    }

    // Link CRM only after a fresh invoice inventory transaction commits.
    if (createdFresh && result.registrationId) {
      try {
        const { linkPublicRegistrationToCrmSafe } = await import(
          '@/lib/crm/contact-spine'
        );
        await linkPublicRegistrationToCrmSafe({
          email,
          eventId: input.eventId,
          registrationId: result.registrationId,
          firstName,
          lastName,
        });
      } catch (crmError) {
        log.error(
          'CRM contact link after invoice registration failed (registration still complete):',
          crmError instanceof Error ? crmError.name : 'unknown',
        );
      }
    }

    // Capture consent evidence only on first creation; requestKey replays must not duplicate it.
    if (createdFresh) {
      // Use the account this insert wrote, not a lookup that can fail after the commit.
      const tierScope = await loadEventSponsorTierScope(input.eventId);
      await captureSponsorConsentAfterRegistration({
        eventId: input.eventId,
        eventName: await eventNameForConsent(input.eventId),
        attendeeEmail: email,
        clerkUserId: identity.clerkUserId,
        sponsorDataSharingConsent: input.sponsorDataSharingConsent === true,
        badgeScanOptOut: input.badgeScanOptOut,
        registrationId: result.registrationId ?? null,
        submittedAt,
        choicesBefore,
        sponsorTierIds: tierScope,
      });

      // Capture community invitation consent only on first creation.
      await captureCommunityOptInAfterRegistration({
        attendeeEmail: email,
        communityInviteConsent: input.communityInviteConsent === true,
        phone: smsPreferences.value.phone,
        clerkUserId: identity.clerkUserId,
      });
    }

    return { data: result };
  } catch (error) {
    if (error instanceof TermsDocumentStaleError) {
      return { error: error.message };
    }
    if (error instanceof TicketInventoryError) return { error: error.message };
    if (error instanceof DiscountNotUsableError) return { error: error.message };
    if (error instanceof Error && error.message.startsWith('REGISTRATION_ANSWERS:')) {
      return { error: error.message.slice('REGISTRATION_ANSWERS:'.length) };
    }
    log.error('Error requesting invoice:', error instanceof Error ? error.message : 'unknown');
    return { error: 'Failed to request invoice' };
  }
}
