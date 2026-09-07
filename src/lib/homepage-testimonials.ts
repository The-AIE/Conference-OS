/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import type { Prisma } from "@prisma/client";
import {
  prepareHomepageTestimonials,
  type HomepageTestimonial,
} from "@/lib/homepage-testimonial-packet";
import { prisma } from "@/lib/db";
import type {
  SectionData,
  SectionDataLoader,
} from "@/lib/homepage-section-data";
import { createLogger } from "@/lib/logger";

const MAX_ORGANIZATION_ID_LENGTH = 200;
const MAX_HOMEPAGE_TESTIMONIALS = 100;
const log = createLogger("homepage-testimonials");

declare module "@/lib/homepage-section-data" {
  interface SectionData {
    testimonials?: readonly HomepageTestimonial[];
  }
}

const TESTIMONIAL_SELECT = {
  id: true,
  authorName: true,
  quote: true,
  status: true,
  isHighlighted: true,
  consentedAt: true,
  mediaUrl: true,
  mediaType: true,
  captionsUrl: true,
  mediaPosterUrl: true,
} satisfies Prisma.EventTestimonialSelect;

function boundedOrganizationId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_ORGANIZATION_ID_LENGTH
    ? trimmed
    : null;
}

function databaseErrorCode(error: unknown): string | null {
  try {
    if (
      error === null ||
      typeof error !== "object" ||
      !Object.prototype.hasOwnProperty.call(error, "code")
    ) {
      return null;
    }
    const code = Reflect.get(error, "code");
    return typeof code === "string" ? code : null;
  } catch {
    return null;
  }
}

/**
 * The public site has one Organization singleton and Event has no tenant key.
 * A valid singleton id therefore gates the site-wide testimonial read, while
 * consent, moderation status, and the explicit homepage/social-proof feature
 * flag constrain every returned row. The established cross-event social-proof
 * loader also treats isHighlighted as the publication opt-in without filtering
 * Event.visibility, preserving explicitly curated historical testimonials.
 */
export const loadTestimonialsData: SectionDataLoader = async ({ orgId }) => {
  const empty = Object.freeze([]) as readonly HomepageTestimonial[];
  if (!boundedOrganizationId(orgId)) {
    return { testimonials: empty } satisfies Partial<SectionData>;
  }

  try {
    const rows = await prisma.eventTestimonial.findMany({
      where: {
        status: "APPROVED",
        isHighlighted: true,
        consentedAt: { not: null },
      },
      orderBy: [{ orderIndex: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      take: MAX_HOMEPAGE_TESTIMONIALS,
      select: TESTIMONIAL_SELECT,
    });

    return {
      testimonials: prepareHomepageTestimonials(rows),
    } satisfies Partial<SectionData>;
  } catch (error) {
    const code = databaseErrorCode(error);
    if (code === "P2021" || code === "P2022") {
      log.warn("testimonial storage unavailable", { code });
      return {};
    }
    throw error;
  }
};
