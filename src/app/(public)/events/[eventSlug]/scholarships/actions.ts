'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { randomBytes, randomInt } from 'node:crypto';
import { hostname } from 'node:os';
import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';
import { assertNotDemoEventBySlug, DemoModeMutationError } from '@/lib/demo-mode-guard';
import { assertNotBot } from '@/lib/bot-protection';
import { sendEmail } from '@/lib/resend';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { notifySlackRegistrationConfirmed } from '@/lib/integrations/slack-notifications';
import { notifyDiscordRegistrationConfirmed } from '@/lib/integrations/discord-notifications';
import { httpUrlOrEmptySchema } from '@/lib/url-validation';
import { normalizeOptionalSelfIdValue } from '@/lib/scholarship-self-id';
import { SCHOLARSHIP_LOCATION_CODES } from '@/lib/scholarship-location';
import { escapeHtml } from '@/lib/safe-html';
import { scholarshipDecisionTiming } from '@/lib/scholarship-program-info';
import {
  runInventoryTransaction,
  createRegistrationInInventoryTransaction,
  TicketInventoryError,
} from '@/app/(public)/events/[eventSlug]/register/inventory';
import { assertPublicActionRateLimit } from '@/lib/rate-limit';
import {
  AlreadyRegisteredError,
  assertNoActiveRegistration,
  DUPLICATE_REGISTRATION_ORGANIZER_MESSAGE,
} from '@/lib/registrations/existing';
import {
  assertCanApproveScholarshipGrant,
  PartnerPassBudgetError,
  scholarshipGrantOccupiesSlot,
} from '@/lib/partner-pass-budget';

const log = createLogger("eventslug-scholarships-actions");

/** Optional string fields — empty string accepted and stored as null. */
const optionalSelfIdSchema = z.string().optional();

const scholarshipFormSchema = z.object({
  firstName: z.string().min(2, 'First name must be at least 2 characters'),
  lastName: z.string().min(2, 'Last name must be at least 2 characters'),
  email: z.string().email('Please enter a valid email address'),
  phone: z.string().regex(/^\+?[1-9]\d{1,14}$/, 'Please enter a valid phone number'),
  organization: z.string().min(1, 'Organization is required'),
  homeState: z.enum(SCHOLARSHIP_LOCATION_CODES, {
    message: 'Please choose the state or country where you live',
  }),
  category: z.enum([
    'UNDERREPRESENTED_IN_TECH',
    'VETERAN',
    'MILITARY_FAMILY',
    'STUDENT',
    'CAREER_TRANSITION',
    'NONPROFIT_PARTNER',
  ]),
  categoryDetail: z.string().optional(),
  careerSituation: z
    .string()
    .min(50, 'Please provide at least 50 characters')
    .max(1000, 'Please keep this under 1000 characters'),
  whyAttending: z
    .string()
    .min(50, 'Please provide at least 50 characters')
    .max(1000, 'Please keep this under 1000 characters'),
  linkedinUrl: httpUrlOrEmptySchema('LinkedIn URL'),
  xHandle: z.string().optional(),
  referredBy: z.string().optional(),
  // Keep self-identification and employment fields optional for submission.
  selfIdGender: optionalSelfIdSchema,
  selfIdRaceEthnicity: optionalSelfIdSchema,
  selfIdDisability: optionalSelfIdSchema,
  employmentStatus: optionalSelfIdSchema,
  // Honeypot — bots fill this; humans never see it. Stripped before DB write.
  website: z.string().optional(),
});

type ScholarshipFormData = z.infer<typeof scholarshipFormSchema>;

/**
 * ScholarshipApplication.id uses Prisma's cuid() default. Generate the same
 * cuid v1 shape for a honeypot response without creating a database row.
 */
const CUID_BLOCK = 4;
const CUID_DISCRETE = 36 ** CUID_BLOCK;

function cuidPad(value: string, size: number): string {
  const padded = `000000000${value}`;
  return padded.slice(padded.length - size);
}

function cuidFingerprint(): string {
  let host = 'hostname';
  try {
    host = hostname();
  } catch {
    host =
      process.env._CLUSTER_NETWORK_NAME_ ||
      process.env.COMPUTERNAME ||
      'hostname';
  }
  const pid = cuidPad(process.pid.toString(36), 2);
  const hostId = cuidPad(
    host
      .split('')
      .reduce((sum, char) => sum + char.charCodeAt(0), host.length + 36)
      .toString(36),
    2,
  );
  return pid + hostId;
}

const scholarshipFingerprint = cuidFingerprint();
let scholarshipCuidCounter = 0;

function newScholarshipApplicationId(): string {
  scholarshipCuidCounter =
    scholarshipCuidCounter < CUID_DISCRETE ? scholarshipCuidCounter : 0;
  const counter = scholarshipCuidCounter;
  scholarshipCuidCounter += 1;
  const block = () =>
    cuidPad(randomInt(0, CUID_DISCRETE).toString(36), CUID_BLOCK);
  return (
    'c' +
    Date.now().toString(36) +
    cuidPad(counter.toString(36), CUID_BLOCK) +
    scholarshipFingerprint +
    block() +
    block()
  );
}

// server-action-guard: public — public page /events/[eventSlug]/scholarships creates the caller's own application after assertPublicActionRateLimit('public:scholarship-submit') and assertNotBot
export async function submitScholarshipApplication(
  eventSlug: string,
  data: ScholarshipFormData
): Promise<{ success: boolean; applicationId?: string; error?: string }> {
  // Rate-limit before database or email work to prevent email bombing through attacker-supplied
  // recipients.
  const rl = await assertPublicActionRateLimit(
    'public:scholarship-submit',
    'publicBurst'
  );
  if (!rl.ok) {
    return { success: false, error: rl.error };
  }

  // Classify bots before database writes or email delivery.
  const bot = await assertNotBot();
  if (!bot.ok) {
    return { success: false, error: bot.error };
  }

  // Treat a filled hidden honeypot as a decoy success and stop before persistence or email delivery.
  if (typeof data.website === 'string' && data.website.length > 0) {
    return { success: true, applicationId: newScholarshipApplicationId() };
  }

  // Reject demo-event mutations and return their reason through the normal action-result shape.
  // Uncaught Server Action errors would be masked as generic server failures.
  try {
    await assertNotDemoEventBySlug(eventSlug);
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: error.message };
    }
    throw error;
  }

  try {
    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, name: true, scholarshipOpen: true },
    });

    if (!event) {
      return { success: false, error: 'Event not found' };
    }

    if (!event.scholarshipOpen) {
      return {
        success: false,
        error: 'Scholarship applications are currently closed for this event.',
      };
    }

    const validatedData = scholarshipFormSchema.parse(data);

    let decisionTiming: string;
    try {
      decisionTiming = scholarshipDecisionTiming(eventSlug);
    } catch {
      return { success: false, error: 'Scholarship program information is unavailable.' };
    }

    const application = await prisma.scholarshipApplication.create({
      data: {
        eventId: event.id,
        firstName: validatedData.firstName,
        lastName: validatedData.lastName,
        email: validatedData.email,
        phone: validatedData.phone,
        organization: validatedData.organization,
        homeState: validatedData.homeState,
        category: validatedData.category,
        categoryDetail: validatedData.categoryDetail || null,
        careerSituation: validatedData.careerSituation,
        whyAttending: validatedData.whyAttending,
        linkedinUrl: validatedData.linkedinUrl || null,
        xHandle: validatedData.xHandle || null,
        referredBy: validatedData.referredBy || null,
        selfIdGender: normalizeOptionalSelfIdValue(validatedData.selfIdGender),
        selfIdRaceEthnicity: normalizeOptionalSelfIdValue(
          validatedData.selfIdRaceEthnicity
        ),
        selfIdDisability: normalizeOptionalSelfIdValue(
          validatedData.selfIdDisability
        ),
        employmentStatus: normalizeOptionalSelfIdValue(
          validatedData.employmentStatus
        ),
        status: 'PENDING',
      },
    });

    const confirmationHtml = `
      <h2>Thank You for Your Application!</h2>
      <p>Dear ${validatedData.firstName},</p>
      <p>We've received your scholarship application for ${event.name}. Our team will review it carefully. ${escapeHtml(decisionTiming)}</p>
      <p>Here's what we received:</p>
      <ul>
        <li><strong>Name:</strong> ${validatedData.firstName} ${validatedData.lastName}</li>
        <li><strong>Organization:</strong> ${validatedData.organization}</li>
        <li><strong>Category:</strong> ${validatedData.category.replace(/_/g, ' ')}</li>
      </ul>
      <p>Thank you for your interest in our conference!</p>
      <p>Best regards,<br/>The ${event.name} Team</p>
    `;

    await sendEmail({
      to: validatedData.email,
      subject: `Application Received: ${event.name} Scholarship`,
      html: confirmationHtml,
    });

    return { success: true, applicationId: application.id };
  } catch (error) {
    log.error('Error submitting scholarship application:', error);
    if (error instanceof z.ZodError) {
      return { success: false, error: (error as z.ZodError).issues[0]?.message || 'Validation failed' };
    }
    return { success: false, error: 'Failed to submit application. Please try again.' };
  }
}

/**
 * Approves a single application against a specific ticket pool
 * (approvedTicketTypeId — a general ticket type, a specific workshop's own
 * ticket type, or a Day 2 pass, all modeled uniformly as TicketType rows).
 * Creates a real, comped Registration — the same Registration-row-counting
 * enforcement used everywhere else in registration.ts — so approval is what
 * actually "takes it out of the ticket pool," not just a redeemable code.
 * If the application has an affiliateOrganizationId, this also enforces
 * that org's quota (count of its already-APPROVED applications).
 */
class AffiliateQuotaExceededError extends Error {}
class AlreadyApprovedError extends Error {}

async function approveApplication(
  applicationId: string,
  approvedTicketTypeId: string,
  actorId: string,
  message?: string
): Promise<{ success: boolean; error?: string }> {
  const application = await prisma.scholarshipApplication.findUnique({
    where: { id: applicationId },
    include: {
      event: { select: { id: true, name: true } },
      affiliateOrganization: true,
    },
  });

  if (!application) {
    return { success: false, error: 'Application not found' };
  }

  if (application.status === 'APPROVED') {
    return { success: false, error: 'Application is already approved' };
  }

  const ticketType = await prisma.ticketType.findUnique({
    where: { id: approvedTicketTypeId },
    select: { id: true, eventId: true, name: true },
  });

  if (!ticketType || ticketType.eventId !== application.eventId) {
    return { success: false, error: 'Selected ticket type is invalid for this event' };
  }

  // The already-approved guard, the affiliate-org quota check, the ticket
  // inventory check, the registration create, AND the application's
  // status="APPROVED" write all run inside one Serializable transaction —
  // every read this function's decisions depend on is re-taken and every
  // write that "consumes" a resource (a ticket slot, an org's quota, this
  // application itself) happens together, so two concurrent approvals can't
  // both pass their checks before either commits. Writing the status update
  // outside this transaction would reopen the same class of race for the
  // affiliate quota (whose "consumed" signal *is* that status write) even
  // though the ticket inventory itself is protected by
  // createRegistrationInInventoryTransaction.
  let registration;
  try {
    registration = await runInventoryTransaction(async (tx) => {
      const current = await tx.scholarshipApplication.findFirst({
        where: { id: applicationId, eventId: application.eventId },
        select: { status: true, affiliateOrganizationId: true },
      });
      if (!current || current.status === 'APPROVED') {
        throw new AlreadyApprovedError('Application is already approved');
      }

      if (current.affiliateOrganizationId) {
        try {
          await assertCanApproveScholarshipGrant(tx, {
            eventId: application.eventId,
            affiliateOrganizationId: current.affiliateOrganizationId,
          });
        } catch (error) {
          if (error instanceof PartnerPassBudgetError) {
            throw new AffiliateQuotaExceededError(error.message);
          }
          throw error;
        }
      }

      // Reject a second active ticket for an applicant already registered with this email.
      await assertNoActiveRegistration(application.eventId, application.email, tx);

      const reg = await createRegistrationInInventoryTransaction(tx, {
        data: {
          eventId: application.eventId,
          ticketTypeId: approvedTicketTypeId,
          clerkUserId: `scholarship_${nanoid()}`,
          firstName: application.firstName,
          lastName: application.lastName,
          email: application.email,
          organization: application.organization,
          isScholarship: true,
          status: 'CONFIRMED',
        },
      });

      await tx.scholarshipApplication.update({
        where: { id: applicationId },
        data: {
          status: 'APPROVED',
          approvedTicketTypeId,
          registrationId: reg.id,
        },
      });

      await tx.auditLog.create({
        data: {
          actorType: 'HUMAN',
          actorId,
          action: 'scholarship.approve',
          entityType: 'ScholarshipApplication',
          entityId: applicationId,
          diff: {
            previousStatus: application.status,
            status: 'APPROVED',
            approvedTicketTypeId,
            registrationId: reg.id,
            eventId: application.eventId,
            affiliateOrganizationId: current.affiliateOrganizationId,
          },
        },
      });

      return reg;
    });
  } catch (error) {
    if (error instanceof TicketInventoryError) {
      return {
        success: false,
        error:
          error.code === 'TICKET_SOLD_OUT'
            ? `"${ticketType.name}" has no availability left`
            : error.message,
      };
    }
    if (error instanceof AffiliateQuotaExceededError || error instanceof AlreadyApprovedError) {
      return { success: false, error: error.message };
    }
    if (error instanceof AlreadyRegisteredError) {
      return { success: false, error: DUPLICATE_REGISTRATION_ORGANIZER_MESSAGE };
    }
    throw error;
  }

  const approvalHtml = `
    <h2>Congratulations!</h2>
    <p>Dear ${application.firstName},</p>
    <p>We're excited to inform you that your application for the ${application.event.name} scholarship has been approved! You're confirmed for <strong>${ticketType.name}</strong> — no further payment or registration needed.</p>
    ${message ? `<p>${message}</p>` : ''}
    <p>We look forward to seeing you at ${application.event.name}!</p>
    <p>Best regards,<br/>The ${application.event.name} Team</p>
  `;

  await sendEmail({
    to: application.email,
    subject: `Scholarship Approved: ${application.event.name}`,
    html: approvalHtml,
  });

  await notifySlackRegistrationConfirmed({
    eventId: application.eventId,
    sourceKey: `registration:${registration.id}`,
  });
  await notifyDiscordRegistrationConfirmed({
    eventId: application.eventId,
    sourceKey: `registration:${registration.id}`,
  });

  return { success: true };
}

/**
 * Denies an application. If the event has
 * scholarshipDenialDiscountPercent configured, generates a single-use
 * consolation DiscountCode at that percent and includes it in the email —
 * otherwise sends the plain denial email (today's behavior).
 */
async function denyApplication(
  applicationId: string,
  actorId: string,
  message?: string
): Promise<{ success: boolean; error?: string }> {
  const application = await prisma.scholarshipApplication.findUnique({
    where: { id: applicationId },
    include: { event: { select: { id: true, name: true, scholarshipDenialDiscountPercent: true } } },
  });

  if (!application) {
    return { success: false, error: 'Application not found' };
  }

  let code: string | null = null;
  let discountCodeId: string | null = null;

  if (application.event.scholarshipDenialDiscountPercent) {
    code = `SORRY-${randomBytes(6).toString('hex').toUpperCase()}`;
    const discountCode = await prisma.discountCode.create({
      data: {
        code,
        discountPercent: application.event.scholarshipDenialDiscountPercent,
        maxUses: 1,
        isScholarship: true,
        eventId: application.eventId,
      },
    });
    discountCodeId = discountCode.id;
  }

  await prisma.scholarshipApplication.update({
    where: { id: applicationId },
    data: { status: 'DENIED', discountCodeId },
  });

  await prisma.auditLog.create({
    data: {
      actorType: 'HUMAN',
      actorId,
      action: 'scholarship.deny',
      entityType: 'ScholarshipApplication',
      entityId: applicationId,
      diff: {
        previousStatus: application.status,
        status: 'DENIED',
        eventId: application.eventId,
        discountCodeId,
        consolationPercent: application.event.scholarshipDenialDiscountPercent,
      },
    },
  });

  const denialHtml = `
    <h2>Scholarship Application Update</h2>
    <p>Dear ${application.firstName},</p>
    <p>Thank you for applying for the ${application.event.name} scholarship. After careful review, we've decided not to move forward with your application at this time.</p>
    ${message ? `<p>${message}</p>` : ''}
    ${
      code
        ? `<p>As a thank-you for applying, here's a discount code for ${application.event.scholarshipDenialDiscountPercent}% off registration:</p>
    <h3 style="background-color: #f3f4f6; padding: 12px; border-radius: 6px; font-family: monospace; text-align: center;">${code}</h3>`
        : ''
    }
    <p>We encourage you to apply again in the future. If you have any questions, please don't hesitate to reach out.</p>
    <p>Best regards,<br/>The ${application.event.name} Team</p>
  `;

  await sendEmail({
    to: application.email,
    subject: `Scholarship Application Update: ${application.event.name}`,
    html: denialHtml,
  });

  return { success: true };
}

export async function updateScholarshipStatus(
  applicationId: string,
  status: 'APPROVED' | 'DENIED' | 'PENDING',
  message?: string,
  approvedTicketTypeId?: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const actorId = await requireAdmin();

    if (status === 'APPROVED') {
      if (!approvedTicketTypeId) {
        return { success: false, error: 'Pick a ticket type/pool to approve this scholarship against' };
      }
      return await approveApplication(applicationId, approvedTicketTypeId, actorId, message);
    }

    if (status === 'DENIED') {
      return await denyApplication(applicationId, actorId, message);
    }

    await prisma.scholarshipApplication.update({ where: { id: applicationId }, data: { status } });
    return { success: true };
  } catch (error) {
    log.error('Error updating scholarship status:', error);
    return { success: false, error: 'Failed to update status. Please try again.' };
  }
}

export async function bulkUpdateStatus(
  applicationIds: string[],
  status: 'APPROVED' | 'DENIED' | 'PENDING',
  approvedTicketTypeId?: string
): Promise<{ success: boolean; error?: string; updatedCount?: number; errors?: string[] }> {
  try {
    const actorId = await requireAdmin();

    if (status === 'PENDING') {
      const result = await prisma.scholarshipApplication.updateMany({
        where: { id: { in: applicationIds } },
        data: { status },
      });
      return { success: true, updatedCount: result.count };
    }

    if (status === 'APPROVED' && !approvedTicketTypeId) {
      return { success: false, error: 'Pick a ticket type/pool to approve these scholarships against' };
    }

    // Sequential, not Promise.all — each approval must see the previous
    // one's inventory/quota decrement before checking availability, or a
    // batch could over-approve past a pool's real capacity.
    let updatedCount = 0;
    const errors: string[] = [];
    for (const id of applicationIds) {
      const result =
        status === 'APPROVED'
          ? await approveApplication(id, approvedTicketTypeId!, actorId)
          : await denyApplication(id, actorId);
      if (result.success) {
        updatedCount++;
      } else {
        errors.push(`${id}: ${result.error}`);
      }
    }

    return { success: errors.length === 0, updatedCount, errors: errors.length ? errors : undefined };
  } catch (error) {
    log.error('Error bulk updating scholarship statuses:', error);
    return { success: false, error: 'Failed to update statuses. Please try again.' };
  }
}

export async function setScholarshipAffiliateOrganization(
  eventId: string,
  applicationId: string,
  affiliateOrganizationId: string | null
): Promise<{ success: boolean; error?: string }> {
  try {
    await requireAdmin();
    await runInventoryTransaction(async (tx) => {
      const application = await tx.scholarshipApplication.findFirst({
        where: { id: applicationId, eventId },
        select: {
          eventId: true,
          status: true,
          affiliateOrganizationId: true,
          registrationId: true,
          registration: { select: { status: true } },
        },
      });
      if (!application) {
        throw new PartnerPassBudgetError('Application not found');
      }
      if (affiliateOrganizationId) {
        const org = await tx.affiliateOrganization.findFirst({
          where: { id: affiliateOrganizationId, eventId },
          select: { id: true },
        });
        if (!org) {
          throw new PartnerPassBudgetError(
            'Affiliate organization not found for this event.',
          );
        }
      }
      if (
        affiliateOrganizationId &&
        scholarshipGrantOccupiesSlot({
          status: application.status,
          registrationId: application.registrationId,
          registrationStatus: application.registration?.status,
        }) &&
        application.affiliateOrganizationId !== affiliateOrganizationId
      ) {
        await assertCanApproveScholarshipGrant(tx, {
          eventId,
          affiliateOrganizationId,
        });
      }
      await tx.scholarshipApplication.updateMany({
        where: { id: applicationId, eventId },
        data: { affiliateOrganizationId },
      });
    });
    return { success: true };
  } catch (error) {
    if (error instanceof PartnerPassBudgetError) {
      return { success: false, error: error.message };
    }
    log.error('Error setting affiliate organization:', error);
    return { success: false, error: 'Failed to update affiliated organization' };
  }
}

export async function createAffiliateOrganization(
  eventId: string,
  data: { name: string; contactName?: string; contactEmail?: string; quota: number; notes?: string }
): Promise<{ success: boolean; error?: string; id?: string }> {
  try {
    await requireAdmin();
    if (!data.name.trim()) return { success: false, error: 'Name is required' };
    if (!Number.isFinite(data.quota) || data.quota < 0) {
      return { success: false, error: 'Quota must be a non-negative number' };
    }
    const org = await prisma.affiliateOrganization.create({
      data: {
        eventId,
        name: data.name.trim(),
        contactName: data.contactName?.trim() || null,
        contactEmail: data.contactEmail?.trim() || null,
        quota: data.quota,
        notes: data.notes?.trim() || null,
      },
    });
    return { success: true, id: org.id };
  } catch (error) {
    log.error('Error creating affiliate organization:', error);
    return { success: false, error: 'Failed to create organization (name may already exist for this event)' };
  }
}

export async function updateScholarshipDenialDiscountPercent(
  eventId: string,
  percent: number | null
): Promise<{ success: boolean; error?: string }> {
  try {
    await requireAdmin();
    if (percent !== null && (!Number.isFinite(percent) || percent < 0 || percent > 100)) {
      return { success: false, error: 'Percent must be between 0 and 100' };
    }
    await prisma.event.update({
      where: { id: eventId },
      data: { scholarshipDenialDiscountPercent: percent },
    });
    return { success: true };
  } catch (error) {
    log.error('Error updating denial discount percent:', error);
    return { success: false, error: 'Failed to update setting' };
  }
}
