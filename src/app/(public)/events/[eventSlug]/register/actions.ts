'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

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
  occupyingInventoryWhere,
  runInventoryTransaction,
  TicketInventoryError,
} from './inventory';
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
  /** Optional sponsor data-sharing opt-in (#200). Unchecked by default. */
  sponsorDataSharingConsent?: boolean;
  /** \"Don't share my details when sponsors scan my badge\" (badge scans share by default). */
  badgeScanOptOut?: boolean;
  /**
   * Optional community / Beehiiv community invite opt-in (#579).
   * Unchecked by default — only true writes CommPreference email×community.
   */
  communityInviteConsent?: boolean;
  /**
   * #20: required Terms of Service clickwrap. Must be true — checkbox is
   * unchecked by default in the UI. Rejected server-side when not true.
   */
  termsAccepted: boolean;
  /**
   * #20: version binding from form load — published TERMS `updatedAt` ISO, or
   * the literal `"template"` when the page rendered the in-repo fallback.
   * Rejected when the live document no longer matches (stale tab).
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
    // #2001: after answer validation, so a missing answer gets its own error
    // whether or not the email is registered. Same serializable tx as the
    // create, so a double submit can't produce two active registrations.
    await assertNoActiveRegistration(input.data.eventId, input.data.email, tx);
    // Snapshot TERMS content inside the same transaction as the registration
    // write so acceptance evidence is atomic with inventory occupancy (#20).
    // Bound to the version the form loaded; mismatch rejects (stale tab).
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
  // Single rounding authority for quote/charge/receipt (#1329). This is the
  // former inline body, verbatim, now shared via ticket-price.ts.
  return applyDiscountCents(price, discount);
}

// server-action-guard: public — /events/[eventSlug]/register rate-limits public:register-validate-discount (publicBurst)
export async function validateDiscountCode(
  input: ValidateDiscountCodeInput
): Promise<{
  data?: Pick<DiscountCode, 'id' | 'discountPercent' | 'discountAmount'>;
  error?: string;
}> {
  const rl = await assertPublicActionRateLimit(
    'public:register-validate-discount',
    'publicBurst'
  );
  if (!rl.ok) return { error: rl.error };

  try {
    const discountCode = await prisma.discountCode.findFirst({
      where: {
        code: input.code.toUpperCase(),
        eventId: input.eventId,
      },
      include: {
        _count: {
          select: {
            registrations: {
              where: occupyingInventoryWhere({}, new Date()),
            },
          },
        },
      },
    });

    if (!discountCode) {
      return { error: 'Discount code not found' };
    }

    if (discountCode.expiresAt && discountCode.expiresAt < new Date()) {
      return { error: 'This discount code has expired' };
    }

    if (
      discountCode.maxUses &&
      discountCode._count.registrations >= discountCode.maxUses
    ) {
      return { error: 'This discount code has reached its usage limit' };
    }

    return {
      data: {
        id: discountCode.id,
        discountPercent: discountCode.discountPercent,
        discountAmount: discountCode.discountAmount,
      },
    };
  } catch (error) {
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

  // The submit (#329): taken together with an opt-out's reference point,
  // before the bot check and before anything is written. A badge-scan choice
  // stamped after the reference was made after this submit; consent capture
  // also dates a lost opt-out's retry from submittedAt.
  const submittedAt = new Date();
  const choicesBefore = await badgeScanReferenceAtSubmit({
    eventId: input.eventId,
    attendeeEmail: input.email,
    badgeScanOptOut: input.badgeScanOptOut,
  });

  // #951: additive bot classification, checked before any DB write.
  const bot = await assertNotBot();
  if (!bot.ok) return { error: bot.error };

  // Demo Mode: reject all mutations against demo-enabled events before any
  // DB write. The check reads the server-side `demoMode` flag — not any
  // client-supplied parameter — so it cannot be forged.
  // #1666: a Server Action cannot carry a custom HTTP status for a thrown
  // error — Next.js masks an uncaught throw to a generic 500 that never
  // reaches the caller with a useful message, so this returns the normal
  // action-result shape instead of letting it propagate.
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

    // #20: Terms of Service clickwrap — hard gate before any purchase write.
    const termsGate = assertTermsAccepted(input.termsAccepted);
    if (!termsGate.ok) {
      return { error: termsGate.error };
    }

    // #784: public paid/free catalog registration is native checkout — refuse
    // when the event sells tickets on a third-party page. Comped admin paths
    // (media, staff, volunteers) do not call this action.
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

    // Verify discount code if provided
    let discountCode:
      | (DiscountCode & { _count: { registrations: number } })
      | null = null;
    if (input.discountCodeId) {
      discountCode = await prisma.discountCode.findFirst({
        where: { id: input.discountCodeId, eventId: input.eventId },
        include: {
          _count: {
            select: {
              registrations: {
                where: occupyingInventoryWhere({}, new Date()),
              },
            },
          },
        },
      });

      if (!discountCode) {
        return { error: 'Discount code not found' };
      }

      if (discountCode.expiresAt && discountCode.expiresAt < new Date()) {
        return { error: 'This discount code has expired' };
      }

      if (
        discountCode.maxUses &&
        discountCode._count.registrations >= discountCode.maxUses
      ) {
        return { error: 'This discount code has reached its usage limit' };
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

    // #1313: CRM contact spine — after the inventory transaction commits.
    // Best-effort; a CRM failure must never fail or retry payment.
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

    // #1180: after a successful native create, attach any unowned imported
    // history for this signed-in user's verified email (no-op when anon).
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

      // #789: free registration completion → organizer activity feed.
      // recordActivity never throws; retries are idempotent on registration id.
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

      // #246: free registration is confirmed immediately — award referrer.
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

      // #469: virtual ticket → auto-enroll Beehiiv webinars + enqueue push.
      // Await so serverless cannot freeze before inngest.send; never fails registration.
      try {
        await onRegistrationConfirmedForWebinarSync(registration.id);
      } catch (webinarSyncError) {
        log.error('Webinar registrant sync dispatch failed (registration still complete):', webinarSyncError instanceof Error ? webinarSyncError.name : 'unknown');
      }
    }

    // Email/phone verification is async and non-blocking: tokens are stored
    // even when Resend/Twilio are unconfigured; send failures never fail
    // registration completion (#290).
    try {
      await issueAndSendContactVerification({
        registrationId: registration.id,
      });
    } catch (verifyError) {
      log.error('Contact verification issue failed (registration still complete):', verifyError instanceof Error ? verifyError.name : 'unknown');
    }

    // #200: consent evidence is additive and never fails registration. The
    // registration has committed, so nothing here may skip the capture: a
    // failed name lookup falls back to generic wording (#329, CodeRabbit review 6051129517).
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

    // #579: community invite opt-in (explicit CommPreference; never fails reg).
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
        ? issueConfirmationToken(registration.id, eventSlugRow.slug)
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
        // The karma step (#1066) is account-scoped; anonymous registrants go
        // straight to confirmation (see postRegistrationPath).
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

  // The submit (#329): taken together with an opt-out's reference point,
  // before the bot check and before anything is written. A badge-scan choice
  // stamped after the reference was made after this submit; consent capture
  // also dates a lost opt-out's retry from submittedAt.
  const submittedAt = new Date();
  const choicesBefore = await badgeScanReferenceAtSubmit({
    eventId: input.eventId,
    attendeeEmail: input.email,
    badgeScanOptOut: input.badgeScanOptOut,
  });

  // #963: additive bot classification, checked before any DB write — this
  // action's sibling createRegistration already has this; it was missing
  // here, leaving invoice registration (which also creates an order,
  // invoice, and reserves inventory) unprotected despite `/register`
  // already being in BOTID_PROTECTED_PATHS for the client-side challenge.
  const bot = await assertNotBot();
  if (!bot.ok) return { error: bot.error };

  // Demo Mode: reject all mutations against demo-enabled events.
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

    // #20: Terms of Service clickwrap — same hard gate as createRegistration.
    const termsGate = assertTermsAccepted(input.termsAccepted);
    if (!termsGate.ok) {
      return { error: termsGate.error };
    }

    // #784: invoice checkout is native paid path — refuse when external tickets.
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

    const [ticketType, discountCode] = await Promise.all([
      prisma.ticketType.findFirst({
        where: {
          id: input.ticketTypeId,
          eventId: input.eventId,
          isComped: false,
          isScholarship: false,
          quantity: { gt: 0 },
        },
        select: { price: true },
      }),
      input.discountCodeId
        ? prisma.discountCode.findFirst({
            where: { id: input.discountCodeId, eventId: input.eventId },
            include: {
              _count: {
                select: {
                  registrations: { where: occupyingInventoryWhere({}, new Date()) },
                },
              },
            },
          })
        : Promise.resolve(null),
    ]);
    if (!ticketType) return { error: 'Ticket type not found' };
    if (input.discountCodeId && !discountCode) return { error: 'Discount code not found' };
    if (discountCode?.expiresAt && discountCode.expiresAt < new Date()) {
      return { error: 'This discount code has expired' };
    }
    if (discountCode?.maxUses && discountCode._count.registrations >= discountCode.maxUses) {
      return { error: 'This discount code has reached its usage limit' };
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
      // #2001: a concurrent retry with this requestKey may have committed
      // since the pre-check; replay it before the duplicate guard sees its
      // registration and refuses.
      const replay = await findInvoiceReplay(tx, input.requestKey, input.eventId);
      if (replay) return { ...replay, replayed: true };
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
      // #2001: after answer validation, matching createRegistration.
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
              // Crypto-random URL secret (#507); do not rely on cuid() default.
              accessToken: generateAccessToken(),
              amountCents,
              dueAt,
            },
          },
        },
        include: { invoice: { select: { accessToken: true } } },
      });
      // #20: snapshot TERMS inside the same transaction as the registration.
      // Bound to the version the form loaded; mismatch rejects (stale tab).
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
          inventoryExpiresAt: dueAt,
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

    // #1313: CRM link after the invoice inventory transaction commits.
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

    // #200: evidence on first create only (idempotent requestKey replay skips).
    if (createdFresh) {
      // The invoice has committed, so a failed lookup here must not skip the
      // capture: a replay with the same requestKey returns before reaching it
      // (#329, CodeRabbit review 6051129517).
      const tierScope = await loadEventSponsorTierScope(input.eventId);
      let reg: { clerkUserId: string | null } | null = null;
      if (result.registrationId) {
        try {
          reg = await prisma.registration.findUnique({
            where: { id: result.registrationId },
            select: { clerkUserId: true },
          });
        } catch (lookupError) {
          log.warn('Registration lookup for consent capture failed; capturing without an account', {
            errorName: lookupError instanceof Error ? lookupError.name : 'unknown',
          });
        }
      }
      await captureSponsorConsentAfterRegistration({
        eventId: input.eventId,
        eventName: await eventNameForConsent(input.eventId),
        attendeeEmail: email,
        clerkUserId: reg?.clerkUserId,
        sponsorDataSharingConsent: input.sponsorDataSharingConsent === true,
        badgeScanOptOut: input.badgeScanOptOut,
        registrationId: result.registrationId ?? null,
        submittedAt,
        choicesBefore,
        sponsorTierIds: tierScope,
      });

      // #579: community invite opt-in on first create only.
      await captureCommunityOptInAfterRegistration({
        attendeeEmail: email,
        communityInviteConsent: input.communityInviteConsent === true,
        phone: smsPreferences.value.phone,
        clerkUserId: reg?.clerkUserId,
      });
    }

    return { data: result };
  } catch (error) {
    if (error instanceof TermsDocumentStaleError) {
      return { error: error.message };
    }
    if (error instanceof TicketInventoryError) return { error: error.message };
    if (error instanceof Error && error.message.startsWith('REGISTRATION_ANSWERS:')) {
      return { error: error.message.slice('REGISTRATION_ANSWERS:'.length) };
    }
    log.error('Error requesting invoice:', error instanceof Error ? error.message : 'unknown');
    return { error: 'Failed to request invoice' };
  }
}
