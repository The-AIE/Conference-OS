'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  normalizeCampaignSlug,
  parseCampaignLandingSections,
  type CampaignLandingSections,
} from "@/lib/campaign-landing-page";
import { UTM_VALUE_MAX_LENGTH } from "@/lib/marketing-attribution";
import { requireOrganizerEventAccess } from "./_shared";

export type CampaignPageStatus = "DRAFT" | "PUBLISHED" | "ARCHIVED";

export type CampaignPageInput = {
  eventId: string;
  slug: string;
  pageId?: string;
  pageSlug: string;
  title: string;
  audienceLabel: string;
  utmCampaignDefault?: string;
  adAssetSetId?: string;
  sections?: unknown;
  status?: CampaignPageStatus;
};

type ActionResult =
  | { success: true; id: string }
  | { success: false; error: string };

function cleanOptional(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim().slice(0, max);
  return cleaned || null;
}

function parseInput(input: CampaignPageInput):
  | { ok: false; error: string }
  | {
      ok: true;
      pageSlug: string;
      title: string;
      audienceLabel: string;
      sections: CampaignLandingSections;
      utmCampaignDefault: string | null;
      adAssetSetId: string | null;
      status: CampaignPageStatus | undefined;
    } {
  const pageSlug = normalizeCampaignSlug(input.pageSlug);
  const title = typeof input.title === "string" ? input.title.trim().slice(0, 200) : "";
  const audienceLabel =
    typeof input.audienceLabel === "string"
      ? input.audienceLabel.trim().slice(0, 120)
      : "";
  if (!pageSlug) {
    return { ok: false, error: "Slug must be lowercase letters, numbers, and hyphens." };
  }
  if (!title) {
    return { ok: false, error: "Title is required." };
  }
  const sections = parseCampaignLandingSections(input.sections);
  const utmCampaignDefault = cleanOptional(
    input.utmCampaignDefault,
    UTM_VALUE_MAX_LENGTH,
  );
  const adAssetSetId = cleanOptional(input.adAssetSetId, 64);
  const status = input.status;
  if (status && !["DRAFT", "PUBLISHED", "ARCHIVED"].includes(status)) {
    return { ok: false, error: "Invalid status." };
  }
  return {
    ok: true,
    pageSlug,
    title,
    audienceLabel,
    sections,
    utmCampaignDefault,
    adAssetSetId,
    status,
  };
}

async function assertAssetSet(
  eventId: string,
  adAssetSetId: string | null,
): Promise<string | null> {
  if (!adAssetSetId) return null;
  const set = await prisma.adAssetSet.findFirst({
    where: { id: adAssetSetId, eventId },
    select: { id: true },
  });
  if (!set) return "Ad asset set not found for this event.";
  return null;
}

function uniqueSlugError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "P2002"
  );
}

export async function createCampaignLandingPage(
  input: CampaignPageInput,
): Promise<ActionResult> {
  const access = await requireOrganizerEventAccess({
    eventId: input.eventId,
    slug: input.slug,
  });
  if (!access.ok) return { success: false, error: access.error };

  const parsed = parseInput(input);
  if (!parsed.ok) return { success: false, error: parsed.error };

  const assetError = await assertAssetSet(
    access.event.id,
    parsed.adAssetSetId,
  );
  if (assetError) return { success: false, error: assetError };

  try {
    const created = await prisma.campaignLandingPage.create({
      data: {
        eventId: access.event.id,
        slug: parsed.pageSlug,
        title: parsed.title,
        audienceLabel: parsed.audienceLabel,
        sections: parsed.sections as Prisma.InputJsonValue,
        utmCampaignDefault: parsed.utmCampaignDefault,
        adAssetSetId: parsed.adAssetSetId,
        status: "DRAFT",
      },
      select: { id: true },
    });
    revalidatePath(`/organizer/events/${access.event.slug}/promotions`);
    return { success: true, id: created.id };
  } catch (error) {
    if (uniqueSlugError(error)) {
      return { success: false, error: "A campaign page with that slug already exists." };
    }
    throw error;
  }
}

export async function updateCampaignLandingPage(
  input: CampaignPageInput,
): Promise<ActionResult> {
  const access = await requireOrganizerEventAccess({
    eventId: input.eventId,
    slug: input.slug,
  });
  if (!access.ok) return { success: false, error: access.error };
  if (!input.pageId) return { success: false, error: "Page id is required." };

  const parsed = parseInput(input);
  if (!parsed.ok) return { success: false, error: parsed.error };

  const existing = await prisma.campaignLandingPage.findFirst({
    where: { id: input.pageId, eventId: access.event.id },
    select: { id: true, status: true },
  });
  if (!existing) return { success: false, error: "Campaign page not found." };

  const assetError = await assertAssetSet(
    access.event.id,
    parsed.adAssetSetId,
  );
  if (assetError) return { success: false, error: assetError };

  const nextStatus = parsed.status ?? existing.status;

  try {
    await prisma.campaignLandingPage.update({
      where: { id: existing.id },
      data: {
        slug: parsed.pageSlug,
        title: parsed.title,
        audienceLabel: parsed.audienceLabel,
        sections: parsed.sections as Prisma.InputJsonValue,
        utmCampaignDefault: parsed.utmCampaignDefault,
        adAssetSetId: parsed.adAssetSetId,
        status: nextStatus,
      },
    });
    revalidatePath(`/organizer/events/${access.event.slug}/promotions`);
    return { success: true, id: existing.id };
  } catch (error) {
    if (uniqueSlugError(error)) {
      return { success: false, error: "A campaign page with that slug already exists." };
    }
    throw error;
  }
}

export async function setCampaignLandingPageStatus(input: {
  eventId: string;
  slug: string;
  pageId: string;
  status: CampaignPageStatus;
}): Promise<ActionResult> {
  const access = await requireOrganizerEventAccess({
    eventId: input.eventId,
    slug: input.slug,
  });
  if (!access.ok) return { success: false, error: access.error };
  if (!["DRAFT", "PUBLISHED", "ARCHIVED"].includes(input.status)) {
    return { success: false, error: "Invalid status." };
  }

  const existing = await prisma.campaignLandingPage.findFirst({
    where: { id: input.pageId, eventId: access.event.id },
    select: { id: true },
  });
  if (!existing) return { success: false, error: "Campaign page not found." };

  await prisma.campaignLandingPage.update({
    where: { id: existing.id },
    data: { status: input.status },
  });
  revalidatePath(`/organizer/events/${access.event.slug}/promotions`);
  return { success: true, id: existing.id };
}

export type { CampaignLandingSections };
