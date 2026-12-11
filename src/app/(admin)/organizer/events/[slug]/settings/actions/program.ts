'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { settingsWriteFailure } from "../action-result";
import { requireEventPermission } from "@/lib/event-permission";
import { createTrackRecord, updateTrackRecord } from "@/lib/track-write-service";
import { prisma } from "@/lib/db";
import { cfpPublicRevalidationPaths } from "@/lib/cfp-public-copy";
import { revalidatePath } from "next/cache";

export async function updateCfpConfig(
  eventId: string,
  data: {
    cfpOpen: boolean;
    cfpCloseDate: Date | null;
    scholarshipOpen: boolean;
  }
) {
  await requireEventPermission("event:manage", { eventId });

  const updated = await prisma.event.update({
    select: { slug: true },
    where: { id: eventId },
    data: {
      cfpOpen: data.cfpOpen,
      cfpCloseDate: data.cfpCloseDate,
      scholarshipOpen: data.scholarshipOpen,
    },
  }).catch(settingsWriteFailure);
  if ('ok' in updated) return updated;

  for (const path of cfpPublicRevalidationPaths(updated.slug)) revalidatePath(path);
  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  return { ok: true as const, data: null };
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
  await requireEventPermission("event:manage", { eventId });

  await createTrackRecord(eventId, data);

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });

  if (event) {
    revalidatePath(`/organizer/events/${event.slug}/settings`);
  }

  return { ok: true as const, data: null };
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
  await requireEventPermission("event:manage", { resource: "track", id: trackId });

  const result = await updateTrackRecord(trackId, data, { authorize: () => {} });
  const track = result.row;
  if (result.changed) {
    revalidatePath(`/organizer/events/${track.event.slug}/settings`);
    if (result.renamed) {
      revalidatePath("/");
      revalidatePath(`/events/${track.event.slug}`, "layout");
    }
  }
  return track;
}

export async function deleteTrack(trackId: string) {
  await requireEventPermission("event:manage", { resource: "track", id: trackId });

  const track = await prisma.track.delete({
    where: { id: trackId },
    include: { event: { select: { slug: true } } },
  }).catch(settingsWriteFailure);
  if ('ok' in track) return track;

  revalidatePath(`/organizer/events/${track.event.slug}/settings`);
  return { ok: true as const, data: null };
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
  await requireEventPermission("event:manage", { eventId });

  const updated = await prisma.event.update({
    select: { slug: true },
    where: { id: eventId },
    data: {
      termsOfService: data.termsOfService,
      codeOfConduct: data.codeOfConduct,
      refundPolicy: data.refundPolicy,
      privacyPolicy: data.privacyPolicy,
      photoPolicy: data.photoPolicy,
      accessibilityPolicy: data.accessibilityPolicy,
    },
  }).catch(settingsWriteFailure);
  if ('ok' in updated) return updated;

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  return { ok: true as const, data: null };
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
  await requireEventPermission("event:manage", { eventId });

  await prisma.eventPolicy.create({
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

  return { ok: true as const, data: null };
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
  await requireEventPermission("event:manage", { resource: "policy", id: policyId });

  const policy = await prisma.eventPolicy.update({
    where: { id: policyId },
    data,
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${policy.event.slug}/settings`);
  return policy;
}

export async function deleteCustomPolicy(policyId: string) {
  await requireEventPermission("event:manage", { resource: "policy", id: policyId });

  const policy = await prisma.eventPolicy.delete({
    where: { id: policyId },
    include: { event: { select: { slug: true } } },
  }).catch(settingsWriteFailure);
  if ('ok' in policy) return policy;

  revalidatePath(`/organizer/events/${policy.event.slug}/settings`);
  return { ok: true as const, data: null };
}
