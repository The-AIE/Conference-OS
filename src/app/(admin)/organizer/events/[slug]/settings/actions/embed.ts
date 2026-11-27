'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { generateEmbedToken, normalizeCidrList, normalizeDomainList, toEmbedConfigDto, type EmbedConfigDto } from "@/lib/embed-config";

export async function listEmbedConfigs(
  eventId: string,
): Promise<EmbedConfigDto[]> {
  await requireEventPermission("event:manage", { eventId });
  const configs = await prisma.embedConfig.findMany({
    where: { eventId },
    orderBy: { createdAt: 'desc' },
  });
  return configs.map((c) => toEmbedConfigDto(c));
}

export async function createEmbedConfig(
  eventId: string,
  data: {
    allowedDomains: string[] | string;
    allowedCidrs?: string[] | string;
    enabled?: boolean;
  },
): Promise<
  | { success: true; config: EmbedConfigDto }
  | { success: false; error: string }
> {
  const userId = await requireEventPermission("event:manage", { eventId });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) return { success: false, error: 'Event not found' };

  const allowedDomains = normalizeDomainList(data.allowedDomains);
  const allowedCidrs = normalizeCidrList(data.allowedCidrs ?? []);

  if (allowedDomains.length === 0 && allowedCidrs.length === 0) {
    return {
      success: false,
      error:
        'Add at least one allowed domain or CIDR. Empty allowlists deny all embeds.',
    };
  }

  const config = await prisma.embedConfig.create({
    data: {
      eventId,
      kind: 'SCHEDULE',
      token: generateEmbedToken(),
      allowedDomains,
      allowedCidrs,
      enabled: data.enabled !== false,
      createdBy: userId,
    },
  });

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  return { success: true, config: toEmbedConfigDto(config) };
}

export async function updateEmbedConfig(
  embedId: string,
  data: {
    allowedDomains?: string[] | string;
    allowedCidrs?: string[] | string;
    enabled?: boolean;
  },
): Promise<
  | { success: true; config: EmbedConfigDto }
  | { success: false; error: string }
> {
  await requireEventPermission("event:manage", { resource: "embed", id: embedId });

  const existing = await prisma.embedConfig.findUnique({
    where: { id: embedId },
    include: { event: { select: { slug: true } } },
  });
  if (!existing) return { success: false, error: 'Embed not found' };

  const allowedDomains =
    data.allowedDomains !== undefined
      ? normalizeDomainList(data.allowedDomains)
      : existing.allowedDomains;
  const allowedCidrs =
    data.allowedCidrs !== undefined
      ? normalizeCidrList(data.allowedCidrs)
      : existing.allowedCidrs;

  if (allowedDomains.length === 0 && allowedCidrs.length === 0) {
    return {
      success: false,
      error:
        'Add at least one allowed domain or CIDR. Empty allowlists deny all embeds.',
    };
  }

  const config = await prisma.embedConfig.update({
    where: { id: embedId },
    data: {
      allowedDomains,
      allowedCidrs,
      ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
    },
  });

  revalidatePath(`/organizer/events/${existing.event.slug}/settings`);
  return { success: true, config: toEmbedConfigDto(config) };
}

export async function deleteEmbedConfig(
  embedId: string,
): Promise<{ success: true } | { success: false; error: string }> {
  await requireEventPermission("event:manage", { resource: "embed", id: embedId });

  const existing = await prisma.embedConfig.findUnique({
    where: { id: embedId },
    include: { event: { select: { slug: true } } },
  });
  if (!existing) return { success: false, error: 'Embed not found' };

  await prisma.embedConfig.delete({ where: { id: embedId } });
  revalidatePath(`/organizer/events/${existing.event.slug}/settings`);
  return { success: true };
}

export async function rotateEmbedToken(
  embedId: string,
): Promise<
  | { success: true; config: EmbedConfigDto }
  | { success: false; error: string }
> {
  await requireEventPermission("event:manage", { resource: "embed", id: embedId });

  const existing = await prisma.embedConfig.findUnique({
    where: { id: embedId },
    include: { event: { select: { slug: true } } },
  });
  if (!existing) return { success: false, error: 'Embed not found' };

  const config = await prisma.embedConfig.update({
    where: { id: embedId },
    data: { token: generateEmbedToken() },
  });

  revalidatePath(`/organizer/events/${existing.event.slug}/settings`);
  return { success: true, config: toEmbedConfigDto(config) };
}

// ---------------------------------------------------------------------------
// #1062: "Convince Your Boss" justification letter configuration
// ---------------------------------------------------------------------------
