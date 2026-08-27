'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";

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
    data: {
      cfpOpen: data.cfpOpen,
      cfpCloseDate: data.cfpCloseDate,
      scholarshipOpen: data.scholarshipOpen,
    },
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
    data: {
      termsOfService: data.termsOfService,
      codeOfConduct: data.codeOfConduct,
      refundPolicy: data.refundPolicy,
      privacyPolicy: data.privacyPolicy,
      photoPolicy: data.photoPolicy,
      accessibilityPolicy: data.accessibilityPolicy,
    },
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

/**
 * @deprecated (#658) ESP binding is deployment-wide on SiteIntegrationSettings.
 * Rejects writes so stale clients cannot mutate deprecated Event columns.
 */
