'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";
import { HttpUrlValidationError, normalizeOptionalHttpUrl } from "@/lib/url-validation";
import { settingsRefusal } from "@/lib/settings-contract";
import { DEFAULT_VISUAL_TEMPLATE, isVisualTemplateId, mergeVisualTemplateIntoFeatures } from "@/lib/visual-templates";

export async function updateBranding(
  eventId: string,
  data: {
    logoUrl: string | null;
    themePrimaryColor: string | null;
    themeAccentColor: string | null;
    themeDarkBg: string | null;
    themeFont: string | null;
    themeButtonStyle: string | null;
    /** Persist Orbit or Broadside in Event.features.visual_template. */
    visualTemplate?: 'orbit' | 'broadside';
  }
) {
  await requireEventPermission("event:manage", { eventId });

  // Accept a site-relative logo path or HTTPS CDN URL. Derive the favicon from logoUrl at request
  // time instead of maintaining a separate field.
  let logoParsed: string | null;
  try {
    logoParsed = (() => {
      const raw = data.logoUrl?.trim() ?? '';
      if (!raw) return null;
      if (raw.includes('\\')) throw new HttpUrlValidationError('Invalid logo path');
      if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
      return normalizeOptionalHttpUrl(raw, {
        label: 'Event logo URL',
        kind: 'image',
      });
    })();
  } catch (error) {
    if (error instanceof HttpUrlValidationError) return settingsRefusal('branding_url');
    throw error;
  }

  const existing = await prisma.event.findUnique({
    where: { id: eventId },
    select: { features: true },
  });
  if (!existing) return settingsRefusal('not_saved');

  const template = isVisualTemplateId(data.visualTemplate)
    ? data.visualTemplate
    : DEFAULT_VISUAL_TEMPLATE;
  const features = mergeVisualTemplateIntoFeatures(
    existing.features,
    template
  ) as Prisma.InputJsonValue;

  const updated = await prisma.event.update({
    where: { id: eventId },
    data: {
      themePrimaryColor: data.themePrimaryColor,
      themeAccentColor: data.themeAccentColor,
      themeDarkBg: data.themeDarkBg,
      themeFont: data.themeFont,
      themeButtonStyle: data.themeButtonStyle,
      logoUrl: logoParsed,
      features,
    },
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  revalidatePath(`/events/${updated.slug}`);
  revalidatePath(`/${updated.slug}`);
  revalidatePath(`/api/public/brand`);
  return updated;
}
