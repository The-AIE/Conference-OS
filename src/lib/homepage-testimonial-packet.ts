/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { isAllowedTestimonialMediaUrl } from "@/lib/testimonial-media-upload";

const MAX_ID_LENGTH = 200;
const MAX_AUTHOR_NAME_LENGTH = 300;
const MAX_QUOTE_LENGTH = 8_000;
const MAX_ASSET_URL_LENGTH = 2_048;
const TESTIMONIAL_VIDEO_CONTENT_TYPES = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
] as const);

export type TestimonialVideoContentType =
  "video/mp4" | "video/webm" | "video/quicktime";

export interface HomepageTestimonialVideo {
  readonly src: string;
  readonly contentType: TestimonialVideoContentType;
  readonly captionsSrc: string;
  readonly posterSrc: string | null;
}

export interface HomepageTestimonial {
  readonly id: string;
  readonly authorName: string;
  readonly quote: string;
  readonly video: HomepageTestimonialVideo | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function boundedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLength ? trimmed : null;
}

function safeAssetUrl(value: unknown): string | null {
  try {
    const raw = boundedString(value, MAX_ASSET_URL_LENGTH);
    if (!raw || /\s|[\u0000-\u001f\u007f-\u009f]/u.test(raw)) return null;
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.pathname === "/" ||
      url.search ||
      url.hash ||
      !isAllowedTestimonialMediaUrl(raw)
    ) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}

function videoContentType(value: unknown): TestimonialVideoContentType | null {
  return typeof value === "string" &&
    TESTIMONIAL_VIDEO_CONTENT_TYPES.has(value as TestimonialVideoContentType)
    ? (value as TestimonialVideoContentType)
    : null;
}

function normalizeVideoPacket(value: unknown): HomepageTestimonialVideo | null {
  try {
    if (!isRecord(value)) return null;
    const src = safeAssetUrl(Reflect.get(value, "src"));
    const contentType = videoContentType(Reflect.get(value, "contentType"));
    const captionsSrc = safeAssetUrl(Reflect.get(value, "captionsSrc"));
    const rawPoster = Reflect.get(value, "posterSrc");
    const posterSrc = rawPoster === null ? null : safeAssetUrl(rawPoster);
    if (
      !src ||
      !contentType ||
      !captionsSrc ||
      (rawPoster !== null && !posterSrc)
    ) {
      return null;
    }
    return Object.freeze({ src, contentType, captionsSrc, posterSrc });
  } catch {
    return null;
  }
}

function normalizeDatabaseVideo(
  row: Record<string, unknown>,
): HomepageTestimonialVideo | null {
  try {
    const mediaUrl = Reflect.get(row, "mediaUrl");
    if (mediaUrl === null) return null;
    const src = safeAssetUrl(mediaUrl);
    const contentType = videoContentType(Reflect.get(row, "mediaType"));
    const captionsSrc = safeAssetUrl(Reflect.get(row, "captionsUrl"));
    const rawPoster = Reflect.get(row, "mediaPosterUrl");
    const posterSrc = rawPoster === null ? null : safeAssetUrl(rawPoster);
    if (
      !src ||
      !contentType ||
      !captionsSrc ||
      (rawPoster !== null && !posterSrc)
    ) {
      return null;
    }
    return Object.freeze({ src, contentType, captionsSrc, posterSrc });
  } catch {
    return null;
  }
}

function normalizeDatabaseRow(value: unknown): HomepageTestimonial | null {
  try {
    if (!isRecord(value)) return null;
    if (
      Reflect.get(value, "status") !== "APPROVED" ||
      !(Reflect.get(value, "consentedAt") instanceof Date)
    ) {
      return null;
    }
    const consentedAt = Reflect.get(value, "consentedAt") as Date;
    if (!Number.isFinite(consentedAt.getTime())) return null;

    const id = boundedString(Reflect.get(value, "id"), MAX_ID_LENGTH);
    const authorName = boundedString(
      Reflect.get(value, "authorName"),
      MAX_AUTHOR_NAME_LENGTH,
    );
    const quote = boundedString(Reflect.get(value, "quote"), MAX_QUOTE_LENGTH);
    if (!id || !authorName || !quote) return null;

    return Object.freeze({
      id,
      authorName,
      quote,
      video: normalizeDatabaseVideo(value),
    });
  } catch {
    return null;
  }
}

/** Apply the consent boundary again after the database filter and strip it from public data. */
export function prepareHomepageTestimonials(
  rows: readonly unknown[],
): readonly HomepageTestimonial[] {
  if (!Array.isArray(rows)) return Object.freeze([]);
  return Object.freeze(
    rows.flatMap((row) => {
      const testimonial = normalizeDatabaseRow(row);
      return testimonial ? [testimonial] : [];
    }),
  );
}

export function normalizeRenderedTestimonial(
  value: unknown,
): HomepageTestimonial | null {
  try {
    if (!isRecord(value)) return null;
    const id = boundedString(Reflect.get(value, "id"), MAX_ID_LENGTH);
    const authorName = boundedString(
      Reflect.get(value, "authorName"),
      MAX_AUTHOR_NAME_LENGTH,
    );
    const quote = boundedString(Reflect.get(value, "quote"), MAX_QUOTE_LENGTH);
    const rawVideo = Reflect.get(value, "video");
    if (!id || !authorName || !quote) return null;
    return Object.freeze({
      id,
      authorName,
      quote,
      video: rawVideo === null ? null : normalizeVideoPacket(rawVideo),
    });
  } catch {
    return null;
  }
}
