/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { type McpAuthContext } from "../../mcp-acl";
import {
  buildOrganizationHomepageData,
  ORGANIZATION_HOMEPAGE_TEXT_FIELDS,
  writeOrganizationHomepage,
  type OrganizationHomepagePatchInput,
} from "../../organization-homepage-write";
import { audit } from "../_shared";
import { optTextOrNull } from "./page-config";

/**
 * Best-effort ISR invalidation for the surfaces that render Organization
 * homepage fields: the root page, the organizer form, and the featured
 * event's page (which renders the composed homepage plan, #1973) — both the
 * new and the previous featured event, since the old one stops composing.
 */
async function revalidateOrganizationHomepage(
  slugs: readonly (string | null)[]
): Promise<void> {
  try {
    const { revalidatePath } = await import("next/cache");
    revalidatePath("/");
    revalidatePath("/organizer/organization");
    for (const slug of new Set(slugs)) {
      if (slug) revalidatePath(`/events/${slug}`);
    }
  } catch {
    // ISR fallback covers it.
  }
}

export async function updateOrganizationHomepageTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  _eventId: string | null
) {
  const provided: string[] = [];
  const input: OrganizationHomepagePatchInput = { text: {} };
  for (const key of ORGANIZATION_HOMEPAGE_TEXT_FIELDS) {
    const v = optTextOrNull(params, key);
    if (v !== undefined) {
      input.text[key] = v;
      provided.push(key);
    }
  }
  const featuredEventId = optTextOrNull(params, "featuredEventId");
  if (featuredEventId !== undefined) {
    input.featuredEventId = featuredEventId;
    provided.push("featuredEventId");
  }
  if (params.featuredSpeakerNames !== undefined) {
    // null un-curates, same as an empty list.
    input.featuredSpeakerNames =
      params.featuredSpeakerNames === null ? [] : params.featuredSpeakerNames;
    provided.push("featuredSpeakerNames");
  }
  if (provided.length === 0) {
    throw new Error("No updatable organization homepage fields provided");
  }

  const built = buildOrganizationHomepageData(input);
  if ("errors" in built) {
    throw new Error(
      Object.entries(built.errors)
        .map(([field, message]) => `${field}: ${message}`)
        .join("; ")
    );
  }

  const org = await writeOrganizationHomepage(built.data);
  await revalidateOrganizationHomepage([
    org.featuredEvent?.slug ?? null,
    org.previousFeaturedEventSlug,
  ]);
  await audit(ctx, "MCP_UPDATE_ORGANIZATION_HOMEPAGE", "organization", org.id, {
    fields: provided,
  });

  return {
    id: org.id,
    heroHeadline: org.heroHeadline,
    heroSubhead: org.heroSubhead,
    sizzleVideoUrl: org.sizzleVideoUrl,
    sizzlePosterUrl: org.sizzlePosterUrl,
    heroBackgroundImageUrl: org.heroBackgroundImageUrl,
    heroBackgroundVideoUrl: org.heroBackgroundVideoUrl,
    heroBackgroundPosterUrl: org.heroBackgroundPosterUrl,
    parentSiteUrl: org.parentSiteUrl,
    parentSiteName: org.parentSiteName,
    featuredEventId: org.featuredEventId,
    featuredEventSlug: org.featuredEvent?.slug ?? null,
    featuredSpeakerNames: org.featuredSpeakerNames,
  };
}
