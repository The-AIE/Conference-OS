'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";
import { normalizeOptionalHttpUrl } from "@/lib/url-validation";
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
    /** #661: Orbit | Broadside — stored on Event.features.visual_template. */
    visualTemplate?: 'orbit' | 'broadside';
  }
) {
  await requireAdmin();

  // Logo may be a site-relative path (seeded /events/.../logo.svg) or HTTPS CDN.
  // Favicon is derived from logoUrl at request time (#746) — no separate field.
  const logoParsed = (() => {
    const raw = data.logoUrl?.trim() ?? '';
    if (!raw) return null;
    if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
    return normalizeOptionalHttpUrl(raw, {
      label: 'Event logo URL',
      kind: 'image',
    });
  })();

  const existing = await prisma.event.findUnique({
    where: { id: eventId },
    select: { features: true },
  });
  if (!existing) {
    throw new Error('Event not found');
  }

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
