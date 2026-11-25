'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import {
  parseVendorInput,
  type VendorFormInput,
} from '@/lib/vendors-core';

const log = createLogger("slug-vendors-actions");

interface ActionResult {
  success: boolean;
  error?: string;
  id?: string;
}

async function resolveEventBySlug(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
}

function refresh(slug: string) {
  revalidatePath(`/organizer/events/${slug}/vendors`);
  revalidatePath(`/organizer/events/${slug}/expenses`);
}

export async function createVendorAction(
  slug: string,
  eventId: string,
  input: VendorFormInput
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventId });
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }

    const parsed = parseVendorInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    const vendor = await prisma.vendor.create({
      data: {
        eventId: event.id,
        name: parsed.value.name,
        contactName: parsed.value.contactName ?? null,
        contactEmail: parsed.value.contactEmail ?? null,
        contactPhone: parsed.value.contactPhone ?? null,
        website: parsed.value.website ?? null,
        quoteAmountCents: parsed.value.quoteAmountCents ?? null,
        quoteReference: parsed.value.quoteReference ?? null,
        quoteUrl: parsed.value.quoteUrl ?? null,
        notes: parsed.value.notes ?? null,
      },
      select: { id: true },
    });

    refresh(slug);
    return { success: true, id: vendor.id };
  } catch (error) {
    log.error('createVendorAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create vendor',
    };
  }
}

export async function updateVendorAction(
  slug: string,
  vendorId: string,
  input: VendorFormInput
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const existing = await prisma.vendor.findFirst({
      where: { id: vendorId, eventId: event.id },
      select: { id: true },
    });
    if (!existing) {
      return { success: false, error: 'Vendor not found for this event' };
    }

    const parsed = parseVendorInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    await prisma.vendor.update({
      where: { id: vendorId },
      data: {
        name: parsed.value.name,
        contactName: parsed.value.contactName ?? null,
        contactEmail: parsed.value.contactEmail ?? null,
        contactPhone: parsed.value.contactPhone ?? null,
        website: parsed.value.website ?? null,
        quoteAmountCents: parsed.value.quoteAmountCents ?? null,
        quoteReference: parsed.value.quoteReference ?? null,
        quoteUrl: parsed.value.quoteUrl ?? null,
        notes: parsed.value.notes ?? null,
      },
    });

    refresh(slug);
    return { success: true, id: vendorId };
  } catch (error) {
    log.error('updateVendorAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update vendor',
    };
  }
}

export async function deleteVendorAction(
  slug: string,
  vendorId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const result = await prisma.vendor.deleteMany({
      where: { id: vendorId, eventId: event.id },
    });
    if (result.count === 0) {
      return { success: false, error: 'Vendor not found for this event' };
    }

    refresh(slug);
    return { success: true };
  } catch (error) {
    log.error('deleteVendorAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete vendor',
    };
  }
}
