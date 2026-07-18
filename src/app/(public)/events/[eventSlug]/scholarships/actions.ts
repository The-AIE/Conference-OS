'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';
import { sendEmail } from '@/lib/resend';
import { z } from 'zod';

const scholarshipFormSchema = z.object({
  firstName: z.string().min(2, 'First name must be at least 2 characters'),
  lastName: z.string().min(2, 'Last name must be at least 2 characters'),
  email: z.string().email('Please enter a valid email address'),
  phone: z.string().regex(/^\+?[1-9]\d{1,14}$/, 'Please enter a valid phone number'),
  organization: z.string().min(1, 'Organization is required'),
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
  linkedinUrl: z.string().url('Please enter a valid URL').optional().or(z.literal('')),
  xHandle: z.string().optional(),
  referredBy: z.string().optional(),
});

type ScholarshipFormData = z.infer<typeof scholarshipFormSchema>;

export async function submitScholarshipApplication(
  eventSlug: string,
  data: ScholarshipFormData
): Promise<{ success: boolean; error?: string }> {
  try {
    // Validate the data
    const validatedData = scholarshipFormSchema.parse(data);

    // Get the event
    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, name: true },
    });

    if (!event) {
      return { success: false, error: 'Event not found' };
    }

    // Create the scholarship application
    const application = await prisma.scholarshipApplication.create({
      data: {
        eventId: event.id,
        firstName: validatedData.firstName,
        lastName: validatedData.lastName,
        email: validatedData.email,
        phone: validatedData.phone,
        organization: validatedData.organization,
        category: validatedData.category,
        categoryDetail: validatedData.categoryDetail || null,
        careerSituation: validatedData.careerSituation,
        whyAttending: validatedData.whyAttending,
        linkedinUrl: validatedData.linkedinUrl || null,
        xHandle: validatedData.xHandle || null,
        referredBy: validatedData.referredBy || null,
        status: 'PENDING',
      },
    });

    // Send confirmation email
    const confirmationHtml = `
      <h2>Thank You for Your Application!</h2>
      <p>Dear ${validatedData.firstName},</p>
      <p>We've received your scholarship application for ${event.name}. Our team will review it carefully and get back to you within 5 business days.</p>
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

    return { success: true };
  } catch (error) {
    console.error('Error submitting scholarship application:', error);
    if (error instanceof z.ZodError) {
      return { success: false, error: (error as z.ZodError).issues[0]?.message || 'Validation failed' };
    }
    return { success: false, error: 'Failed to submit application. Please try again.' };
  }
}

export async function updateScholarshipStatus(
  applicationId: string,
  status: 'APPROVED' | 'DENIED' | 'PENDING',
  message?: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await requireAdmin();

    // Get the application
    const application = await prisma.scholarshipApplication.findUnique({
      where: { id: applicationId },
      include: { event: { select: { id: true, name: true } } },
    });

    if (!application) {
      return { success: false, error: 'Application not found' };
    }

    // Update the status
    const updated = await prisma.scholarshipApplication.update({
      where: { id: applicationId },
      data: { status },
    });

    // If approved, generate a discount code and send approval email
    if (status === 'APPROVED') {
      // Generate a unique code
      const code = `SCHOLAR-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

      // Create discount code
      await prisma.discountCode.create({
        data: {
          code,
          discountPercent: 100,
          maxUses: 1,
          isScholarship: true,
          eventId: application.eventId,
        },
      });

      // Send approval email with code
      const approvalHtml = `
        <h2>Congratulations!</h2>
        <p>Dear ${application.firstName},</p>
        <p>We're excited to inform you that your application for the ${application.event.name} scholarship has been approved!</p>
        <p>Your exclusive scholarship code is:</p>
        <h3 style="background-color: #f3f4f6; padding: 12px; border-radius: 6px; font-family: monospace; text-align: center;">
          ${code}
        </h3>
        <p>Use this code when registering for the conference to claim your free admission.</p>
        ${message ? `<p>${message}</p>` : ''}
        <p>We look forward to seeing you at ${application.event.name}!</p>
        <p>Best regards,<br/>The ${application.event.name} Team</p>
      `;

      await sendEmail({
        to: application.email,
        subject: `Scholarship Approved: ${application.event.name}`,
        html: approvalHtml,
      });
    } else if (status === 'DENIED') {
      // Send denial email
      const denialHtml = `
        <h2>Scholarship Application Update</h2>
        <p>Dear ${application.firstName},</p>
        <p>Thank you for applying for the ${application.event.name} scholarship. After careful review, we've decided not to move forward with your application at this time.</p>
        ${message ? `<p>${message}</p>` : ''}
        <p>We encourage you to apply again in the future. If you have any questions, please don't hesitate to reach out.</p>
        <p>Best regards,<br/>The ${application.event.name} Team</p>
      `;

      await sendEmail({
        to: application.email,
        subject: `Scholarship Application Update: ${application.event.name}`,
        html: denialHtml,
      });
    }

    return { success: true };
  } catch (error) {
    console.error('Error updating scholarship status:', error);
    return { success: false, error: 'Failed to update status. Please try again.' };
  }
}

export async function bulkUpdateStatus(
  applicationIds: string[],
  status: 'APPROVED' | 'DENIED' | 'PENDING'
): Promise<{ success: boolean; error?: string; updatedCount?: number }> {
  try {
    await requireAdmin();

    const result = await prisma.scholarshipApplication.updateMany({
      where: {
        id: {
          in: applicationIds,
        },
      },
      data: { status },
    });

    // If approving, generate codes for each application
    if (status === 'APPROVED') {
      const applications = await prisma.scholarshipApplication.findMany({
        where: { id: { in: applicationIds } },
        include: { event: { select: { id: true, name: true } } },
      });

      for (const app of applications) {
        const code = `SCHOLAR-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

        await prisma.discountCode.create({
          data: {
            code,
            discountPercent: 100,
            maxUses: 1,
            isScholarship: true,
            eventId: app.eventId,
          },
        });

        const approvalHtml = `
          <h2>Congratulations!</h2>
          <p>Dear ${app.firstName},</p>
          <p>We're excited to inform you that your application for the ${app.event.name} scholarship has been approved!</p>
          <p>Your exclusive scholarship code is:</p>
          <h3 style="background-color: #f3f4f6; padding: 12px; border-radius: 6px; font-family: monospace; text-align: center;">
            ${code}
          </h3>
          <p>Use this code when registering for the conference to claim your free admission.</p>
          <p>We look forward to seeing you at ${app.event.name}!</p>
          <p>Best regards,<br/>The ${app.event.name} Team</p>
        `;

        await sendEmail({
          to: app.email,
          subject: `Scholarship Approved: ${app.event.name}`,
          html: approvalHtml,
        });
      }
    }

    return { success: true, updatedCount: result.count };
  } catch (error) {
    console.error('Error bulk updating scholarship statuses:', error);
    return { success: false, error: 'Failed to update statuses. Please try again.' };
  }
}
