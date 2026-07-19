/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export const ATTRIBUTION_FIRST_COOKIE = "cos_utm_first";
export const ATTRIBUTION_LAST_COOKIE = "cos_utm_last";
export const ATTRIBUTION_VISITOR_COOKIE = "cos_vid";
export const ATTRIBUTION_COOKIE_MAX_AGE = 90 * 24 * 60 * 60;
export const ATTRIBUTION_COOKIE_MAX_LENGTH = 3_800;
export const UTM_VALUE_MAX_LENGTH = 120;

export const UTM_KEYS = [
  "source",
  "medium",
  "campaign",
  "content",
  "term",
] as const;

export type UtmKey = (typeof UTM_KEYS)[number];
export type UtmTouch = Partial<Record<UtmKey, string>>;
export type UtmTouchInput = Partial<Record<UtmKey, unknown>>;

export interface SearchParamReader {
  get(name: string): string | null;
}

export interface RegistrationAttributionData {
  attributionVisitorId: string | null;
  firstTouchUtmSource: string | null;
  firstTouchUtmMedium: string | null;
  firstTouchUtmCampaign: string | null;
  firstTouchUtmContent: string | null;
  firstTouchUtmTerm: string | null;
  lastTouchUtmSource: string | null;
  lastTouchUtmMedium: string | null;
  lastTouchUtmCampaign: string | null;
  lastTouchUtmContent: string | null;
  lastTouchUtmTerm: string | null;
}

function cleanValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = Array.from(
    value
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .trim(),
  )
    .slice(0, UTM_VALUE_MAX_LENGTH)
    .join("");
  return cleaned || undefined;
}

/** Normalize all client-controlled UTM labels before cookies or DB writes. */
export function normalizeUtmTouch(input: UtmTouchInput | null | undefined): UtmTouch {
  const normalized: UtmTouch = {};
  for (const key of UTM_KEYS) {
    const value = cleanValue(input?.[key]);
    if (value) normalized[key] = value;
  }
  return normalized;
}

export function hasUtmTouch(touch: UtmTouch | null | undefined): touch is UtmTouch {
  return Boolean(touch && UTM_KEYS.some((key) => Boolean(touch[key])));
}

export function utmTouchFromSearchParams(params: SearchParamReader): UtmTouch {
  return normalizeUtmTouch(
    Object.fromEntries(
      UTM_KEYS.map((key) => [key, params.get(`utm_${key}`)]),
    ) as UtmTouchInput,
  );
}

function base64UrlEncode(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function base64UrlDecode(value: string): string {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function encodeUtmTouch(touch: UtmTouch): string {
  const bounded = normalizeUtmTouch(touch);
  let encoded = base64UrlEncode(JSON.stringify(bounded));

  // Base64url avoids a second expansion when Next.js serializes the cookie.
  // Still trim the longest UTF-8 field if future limits ever push the complete
  // value beyond the reserved per-cookie budget.
  while (encoded.length > ATTRIBUTION_COOKIE_MAX_LENGTH) {
    const longest = UTM_KEYS.map((key) => [
      key,
      Array.from(bounded[key] ?? ""),
    ] as const).sort(
      ([, left], [, right]) =>
        new TextEncoder().encode(right.join("")).length -
        new TextEncoder().encode(left.join("")).length,
    )[0];
    if (!longest || longest[1].length === 0) break;
    const [key, characters] = longest;
    characters.pop();
    if (characters.length > 0) bounded[key] = characters.join("");
    else delete bounded[key];
    encoded = base64UrlEncode(JSON.stringify(bounded));
  }

  return encoded;
}

export function decodeUtmTouch(value: string | null | undefined): UtmTouch | null {
  if (!value || value.length > ATTRIBUTION_COOKIE_MAX_LENGTH) return null;
  try {
    let parsed: unknown;
    try {
      parsed = JSON.parse(base64UrlDecode(value));
    } catch {
      // Read the percent-encoded format from previews created before the
      // base64url fix; newly written cookies always use the compact format.
      parsed = JSON.parse(decodeURIComponent(value));
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const touch = normalizeUtmTouch(parsed as UtmTouchInput);
    return hasUtmTouch(touch) ? touch : null;
  } catch {
    return null;
  }
}

function field(touch: UtmTouch | null, key: UtmKey): string | null {
  return touch?.[key] ?? null;
}

/**
 * Resolve immutable first touch plus refreshable last touch from trusted
 * first-party cookies. A current URL touch wins only for last touch, and is a
 * fallback for first touch when the tracking request has not completed yet.
 */
export function registrationAttributionDataFromCookies(
  readCookie: (name: string) => string | null | undefined,
  currentInput?: UtmTouchInput,
): RegistrationAttributionData {
  const current = normalizeUtmTouch(currentInput);
  const currentTouch = hasUtmTouch(current) ? current : null;
  const storedFirst = decodeUtmTouch(readCookie(ATTRIBUTION_FIRST_COOKIE));
  const storedLast = decodeUtmTouch(readCookie(ATTRIBUTION_LAST_COOKIE));
  const first = storedFirst ?? currentTouch;
  const last = currentTouch ?? storedLast ?? first;
  const visitorId = cleanValue(readCookie(ATTRIBUTION_VISITOR_COOKIE));

  return {
    attributionVisitorId: visitorId ?? null,
    firstTouchUtmSource: field(first, "source"),
    firstTouchUtmMedium: field(first, "medium"),
    firstTouchUtmCampaign: field(first, "campaign"),
    firstTouchUtmContent: field(first, "content"),
    firstTouchUtmTerm: field(first, "term"),
    lastTouchUtmSource: field(last, "source"),
    lastTouchUtmMedium: field(last, "medium"),
    lastTouchUtmCampaign: field(last, "campaign"),
    lastTouchUtmContent: field(last, "content"),
    lastTouchUtmTerm: field(last, "term"),
  };
}

export function pageViewUtmData(input: UtmTouchInput | null | undefined) {
  const touch = normalizeUtmTouch(input);
  return {
    utmSource: touch.source ?? null,
    utmMedium: touch.medium ?? null,
    utmCampaign: touch.campaign ?? null,
    utmContent: touch.content ?? null,
    utmTerm: touch.term ?? null,
  };
}
