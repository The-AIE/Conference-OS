'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { assertNotDemoEvent, DemoModeMutationError } from '@/lib/demo-mode-guard';
import { createLogger } from '@/lib/logger';
import { sanitizeFreeText } from '@/lib/input-security';
import { normalizeOptionalHttpUrl, HttpUrlValidationError } from '@/lib/url-validation';
import {
  isMediaResourceFileKind,
  type MediaResourceFileKind,
} from '@/lib/media-resources';

const log = createLogger('media-resources-kit');

const BOILERPLATE_MAX = 8_000;
const FILENAME_MAX = 200;

interface ActionResult {
  success: boolean;
  error?: string;
  id?: string;
}

async function loadOwnedEvent(slug: string) {
  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
  if (!event) return null;
  await assertNotDemoEvent(event.id);
  return event;
}

function refresh(slug: string) {
  revalidatePath(`/organizer/events/${slug}/media`);
}

export async function updatePressKitBoilerplate(
  slug: string,
  boilerplate: string
): Promise<ActionResult> {
  try {
    try {
      await requireEventPermission('event:manage', { eventSlug: slug });
    } catch {
      return { success: false, error: 'Unauthorized' };
    }
    const event = await loadOwnedEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const cleaned = sanitizeFreeText(boilerplate).slice(0, BOILERPLATE_MAX);
    await prisma.event.update({
      where: { id: event.id },
      data: { pressKitBoilerplate: cleaned.length > 0 ? cleaned : null },
    });
    refresh(slug);
    return { success: true };
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: error.message };
    }
    log.error('updatePressKitBoilerplate failed');
    return { success: false, error: 'Failed to save boilerplate.' };
  }
}

export async function addMediaResourceFile(
  slug: string,
  input: { url: string; filename: string; kind: string }
): Promise<ActionResult> {
  try {
    try {
      await requireEventPermission('event:manage', { eventSlug: slug });
    } catch {
      return { success: false, error: 'Unauthorized' };
    }
    const event = await loadOwnedEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    let url: string;
    try {
      const normalized = normalizeOptionalHttpUrl(input.url, {
        label: 'File URL',
      });
      if (!normalized) {
        return { success: false, error: 'A file URL is required.' };
      }
      url = normalized;
    } catch (error) {
      if (error instanceof HttpUrlValidationError) {
        return { success: false, error: error.message };
      }
      throw error;
    }

    const filename = sanitizeFreeText(input.filename).slice(0, FILENAME_MAX);
    if (!filename) {
      return { success: false, error: 'A filename is required.' };
    }

    const kind: MediaResourceFileKind = isMediaResourceFileKind(input.kind)
      ? input.kind
      : 'other';

    const created = await prisma.mediaResourceFile.create({
      data: {
        eventId: event.id,
        url,
        filename,
        kind,
        isPublished: true,
      },
      select: { id: true },
    });
    refresh(slug);
    return { success: true, id: created.id };
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: error.message };
    }
    log.error('addMediaResourceFile failed');
    return { success: false, error: 'Failed to add file.' };
  }
}

export async function setMediaResourceFilePublished(
  slug: string,
  fileId: string,
  isPublished: boolean
): Promise<ActionResult> {
  try {
    try {
      await requireEventPermission('event:manage', { eventSlug: slug });
    } catch {
      return { success: false, error: 'Unauthorized' };
    }
    const event = await loadOwnedEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const result = await prisma.mediaResourceFile.updateMany({
      where: { id: fileId, eventId: event.id },
      data: { isPublished },
    });
    if (result.count !== 1) {
      return { success: false, error: 'File not found' };
    }
    refresh(slug);
    return { success: true, id: fileId };
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: error.message };
    }
    log.error('setMediaResourceFilePublished failed');
    return { success: false, error: 'Failed to update file.' };
  }
}

export async function deleteMediaResourceFile(
  slug: string,
  fileId: string
): Promise<ActionResult> {
  try {
    try {
      await requireEventPermission('event:manage', { eventSlug: slug });
    } catch {
      return { success: false, error: 'Unauthorized' };
    }
    const event = await loadOwnedEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const result = await prisma.mediaResourceFile.deleteMany({
      where: { id: fileId, eventId: event.id },
    });
    if (result.count !== 1) {
      return { success: false, error: 'File not found' };
    }
    refresh(slug);
    return { success: true };
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { success: false, error: error.message };
    }
    log.error('deleteMediaResourceFile failed');
    return { success: false, error: 'Failed to delete file.' };
  }
}
