'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { revalidatePath } from 'next/cache';
import { EventStatus, EspProvider } from '@prisma/client';

export async function updateEventDetails(
  eventId: string,
  data: {
    name: string;
    slug: string;
    description: string | null;
    startDate: Date;
    endDate: Date;
    status: EventStatus;
    bannerUrl: string | null;
    websiteUrl: string | null;
    xHandle: string | null;
    linkedinUrl: string | null;
    hashtag: string | null;
  }
) {
  await requireAdmin();

  const updated = await prisma.event.update({
    where: { id: eventId },
    data,
  });

  revalidatePath(`/organizer/events/${data.slug}/settings`);
  return updated;
}

export async function updateEventVenue(eventId: string, venueId: string | null) {
  await requireAdmin();

  const updated = await prisma.event.update({
    where: { id: eventId },
    data: { venueId },
    include: {
      venue: {
        include: {
          rooms: { where: { isActive: true }, orderBy: { name: 'asc' } },
        },
      },
    },
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  return updated;
}

export async function createTicketType(
  eventId: string,
  data: {
    name: string;
    description: string | null;
    price: number;
    quantity: number;
    isScholarship: boolean;
    isComped: boolean;
    isVirtual: boolean;
    saleStartsAt: Date | null;
    saleEndsAt: Date | null;
    espTagId: string | null;
  }
) {
  await requireAdmin();

  const ticketType = await prisma.ticketType.create({
    data: {
      eventId,
      ...data,
    },
  });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });

  if (event) {
    revalidatePath(`/organizer/events/${event.slug}/settings`);
  }

  return ticketType;
}

export async function updateTicketType(
  ticketTypeId: string,
  data: Partial<{
    name: string;
    description: string | null;
    price: number;
    quantity: number;
    isScholarship: boolean;
    isComped: boolean;
    isVirtual: boolean;
    saleStartsAt: Date | null;
    saleEndsAt: Date | null;
    espTagId: string | null;
  }>
) {
  await requireAdmin();

  const ticketType = await prisma.ticketType.update({
    where: { id: ticketTypeId },
    data,
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${ticketType.event.slug}/settings`);
  return ticketType;
}

export async function deleteTicketType(ticketTypeId: string) {
  await requireAdmin();

  const ticketType = await prisma.ticketType.delete({
    where: { id: ticketTypeId },
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${ticketType.event.slug}/settings`);
  return ticketType;
}

export async function updateEventTicketConfig(
  eventId: string,
  data: {
    totalCapacity: number | null;
    ticketSaleOpen: boolean;
    ticketTransfersEnabled: boolean;
    ticketTransferCutoffAt: Date | null;
  }
) {
  await requireAdmin();

  if (
    data.ticketTransfersEnabled &&
    (!data.ticketTransferCutoffAt ||
      Number.isNaN(data.ticketTransferCutoffAt.getTime()))
  ) {
    throw new Error('Set a valid ticket transfer cutoff before enabling transfers');
  }

  const updated = await prisma.event.update({
    where: { id: eventId },
    data,
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  return updated;
}

export async function updateCfpConfig(
  eventId: string,
  data: {
    cfpOpen: boolean;
    cfpCloseDate: Date | null;
    scholarshipOpen: boolean;
  }
) {
  await requireAdmin();

  const updated = await prisma.event.update({
    where: { id: eventId },
    data,
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  return updated;
}

export async function createTrack(
  eventId: string,
  data: {
    name: string;
    description: string | null;
    color: string | null;
    roomId: string | null;
  }
) {
  await requireAdmin();

  const track = await prisma.track.create({
    data: {
      eventId,
      ...data,
    },
  });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });

  if (event) {
    revalidatePath(`/organizer/events/${event.slug}/settings`);
  }

  return track;
}

export async function updateTrack(
  trackId: string,
  data: Partial<{
    name: string;
    description: string | null;
    color: string | null;
    roomId: string | null;
  }>
) {
  await requireAdmin();

  const track = await prisma.track.update({
    where: { id: trackId },
    data,
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${track.event.slug}/settings`);
  return track;
}

export async function deleteTrack(trackId: string) {
  await requireAdmin();

  const track = await prisma.track.delete({
    where: { id: trackId },
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${track.event.slug}/settings`);
  return track;
}

export async function updatePolicies(
  eventId: string,
  data: {
    termsOfService: string | null;
    codeOfConduct: string | null;
    refundPolicy: string | null;
    privacyPolicy: string | null;
    photoPolicy: string | null;
    accessibilityPolicy: string | null;
  }
) {
  await requireAdmin();

  const updated = await prisma.event.update({
    where: { id: eventId },
    data,
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  return updated;
}

export async function createCustomPolicy(
  eventId: string,
  data: {
    title: string;
    body: string;
    isPublished: boolean;
    displayOrder: number;
  }
) {
  await requireAdmin();

  const policy = await prisma.eventPolicy.create({
    data: {
      eventId,
      ...data,
    },
  });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });

  if (event) {
    revalidatePath(`/organizer/events/${event.slug}/settings`);
  }

  return policy;
}

export async function updateCustomPolicy(
  policyId: string,
  data: Partial<{
    title: string;
    body: string;
    isPublished: boolean;
    displayOrder: number;
  }>
) {
  await requireAdmin();

  const policy = await prisma.eventPolicy.update({
    where: { id: policyId },
    data,
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${policy.event.slug}/settings`);
  return policy;
}

export async function deleteCustomPolicy(policyId: string) {
  await requireAdmin();

  const policy = await prisma.eventPolicy.delete({
    where: { id: policyId },
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${policy.event.slug}/settings`);
  return policy;
}

export async function updateEspIntegration(
  eventId: string,
  data: {
    espProvider: EspProvider | null;
    espListId: string | null;
    espEnabled: boolean;
  }
) {
  await requireAdmin();

  const updated = await prisma.event.update({
    where: { id: eventId },
    data,
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  return updated;
}

export async function updateAiAgent(
  eventId: string,
  data: {
    agentEnabled: boolean;
    agentName: string;
    agentContext: string | null;
    agentGreeting: string | null;
    agentAvatarUrl: string | null;
    supportEmail: string | null;
  }
) {
  await requireAdmin();

  const updated = await prisma.event.update({
    where: { id: eventId },
    data,
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  return updated;
}

export async function deleteEvent(eventId: string) {
  await requireAdmin();

  await prisma.event.delete({
    where: { id: eventId },
  });

  revalidatePath('/organizer/events');
}

export async function updateBranding(
  eventId: string,
  data: {
    logoUrl: string | null;
    themePrimaryColor: string | null;
    themeAccentColor: string | null;
    themeDarkBg: string | null;
    themeFont: string | null;
    themeButtonStyle: string | null;
  }
) {
  await requireAdmin();

  const updated = await prisma.event.update({
    where: { id: eventId },
    data,
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  revalidatePath(`/${updated.slug}`);
  return updated;
}

export async function updateTracking(
  eventId: string,
  data: {
    gaMeasurementId: string | null;
    metaPixelId: string | null;
    linkedinPartnerId: string | null;
    customHeadScripts: string | null;
  }
) {
  await requireAdmin();

  const updated = await prisma.event.update({
    where: { id: eventId },
    data,
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  revalidatePath(`/${updated.slug}`);
  return updated;
}

// ─── KNOWLEDGE BASE (FAQ) ──────────────────────────────────
// These items are the editable knowledge the AI support agent draws on, and
// they also power any public FAQ list. Only published items reach the agent.

export async function createFaqItem(
  eventId: string,
  data: {
    question: string;
    answer: string;
    category: string | null;
    displayOrder: number;
    isPublished: boolean;
  }
) {
  await requireAdmin();

  const faqItem = await prisma.faqItem.create({
    data: { eventId, ...data },
  });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });

  if (event) {
    revalidatePath(`/organizer/events/${event.slug}/settings`);
  }

  return faqItem;
}

export async function updateFaqItem(
  faqItemId: string,
  data: Partial<{
    question: string;
    answer: string;
    category: string | null;
    displayOrder: number;
    isPublished: boolean;
  }>
) {
  await requireAdmin();

  const faqItem = await prisma.faqItem.update({
    where: { id: faqItemId },
    data,
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${faqItem.event.slug}/settings`);
  return faqItem;
}

export async function deleteFaqItem(faqItemId: string) {
  await requireAdmin();

  const faqItem = await prisma.faqItem.delete({
    where: { id: faqItemId },
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${faqItem.event.slug}/settings`);
  return faqItem;
}
