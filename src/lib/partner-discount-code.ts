/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Partner portal: a community partner's own discount code, shown in the partner
 * portal. Pure helpers (no Prisma) so the shaping and the customBenefits
 * link can be unit-tested without a database.
 *
 * Link storage (no schema change, same precedent as `compTicketAllotment`):
 * EventSponsor.customBenefits.partnerDiscountCodeId = DiscountCode.id.
 *
 * Checkout accepts a code while Event.ticketSaleOpen is on, until its expiry
 * or usage cap. Ticket-type saleStartsAt does not gate discount redemption.
 */

import { formatCentsUsd } from "@/lib/ticket-price";

/** Key stored inside EventSponsor.customBenefits. */
export const PARTNER_DISCOUNT_CODE_KEY = "partnerDiscountCodeId" as const;
/** Code id the organizer explicitly approved for partner-page publication. */
export const PUBLISHED_PARTNER_DISCOUNT_CODE_KEY =
  "publishedPartnerDiscountCodeId" as const;
export const MASKED_DISCOUNT_CODE = "••••••" as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The linked DiscountCode id, or null when unset / malformed. */
export function readPartnerDiscountCodeId(
  customBenefits: unknown,
): string | null {
  const raw = asRecord(customBenefits)?.[PARTNER_DISCOUNT_CODE_KEY];
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

/** The DiscountCode id approved for partner-page publication, or null. */
export function readPublishedPartnerDiscountCodeId(
  customBenefits: unknown,
): string | null {
  const raw = asRecord(customBenefits)?.[PUBLISHED_PARTNER_DISCOUNT_CODE_KEY];
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

/**
 * True only when partner-page publication is on AND the published approval
 * still matches the currently linked DiscountCode id. Protects against
 * mixed-version or rollback writers replacing partnerDiscountCodeId without
 * clearing publishCodeOnPartnerPage.
 */
export function isPartnerDiscountCodePublished(es: {
  publishCodeOnPartnerPage: boolean;
  customBenefits: unknown;
}): boolean {
  if (!es.publishCodeOnPartnerPage) return false;
  const linkedId = readPartnerDiscountCodeId(es.customBenefits);
  if (!linkedId) return false;
  return readPublishedPartnerDiscountCodeId(es.customBenefits) === linkedId;
}

/**
 * Record (or clear, with null) which DiscountCode id was approved for
 * partner-page publication while preserving other customBenefits keys.
 */
export function mergePublishedPartnerDiscountCodeId(
  existing: unknown,
  discountCodeId: string | null,
): Record<string, unknown> | null {
  const base = { ...(asRecord(existing) ?? {}) };
  if (discountCodeId) {
    base[PUBLISHED_PARTNER_DISCOUNT_CODE_KEY] = discountCodeId;
  } else {
    delete base[PUBLISHED_PARTNER_DISCOUNT_CODE_KEY];
  }
  return Object.keys(base).length === 0 ? null : base;
}

/**
 * Set (or clear, with null) the linked code while preserving every other
 * customBenefits key. Clears any prior publication approval when the linked
 * code changes or is removed. Returns null when nothing is left, so callers
 * can write Prisma.DbNull.
 */
export function mergePartnerDiscountCodeId(
  existing: unknown,
  discountCodeId: string | null,
): Record<string, unknown> | null {
  const base = { ...(asRecord(existing) ?? {}) };
  const prev = readPartnerDiscountCodeId(base);
  if (discountCodeId) {
    base[PARTNER_DISCOUNT_CODE_KEY] = discountCodeId;
  } else {
    delete base[PARTNER_DISCOUNT_CODE_KEY];
  }
  if (!discountCodeId || prev !== discountCodeId) {
    delete base[PUBLISHED_PARTNER_DISCOUNT_CODE_KEY];
  }
  return Object.keys(base).length === 0 ? null : base;
}

export type PartnerDiscountCodeInput = {
  code: string;
  discountPercent: number | null;
  discountAmount: number | null;
  maxUses: number | null;
  uses: number;
  expiresAt: Date | null;
};

export type PartnerDiscountCodeView = {
  code: string;
  isMasked: boolean;
  /** "25% off" or "$50.00 off". */
  discountLabel: string;
  /** "Now" or "When ticket sales open". */
  validFromLabel: string;
  /** "Apr 17, 2027" or "No expiry". */
  validUntilLabel: string;
  /** Redeemable right now: sales open, not expired, not used up. */
  isActive: boolean;
  isExpired: boolean;
  /** uses >= maxUses. Still shown so the partner sees the count. */
  isExhausted: boolean;
  /** Ticket sales have not opened yet — the code is issued ahead of on-sale. */
  isBeforeSales: boolean;
  uses: number;
  maxUses: number | null;
  /** "3 redeemed" or "3 of 50 redeemed". */
  redemptionLabel: string;
};

function formatDate(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone,
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }).format(date);
  }
}

/** "25% off" / "$50.00 off". Percent wins when both are set (`applyDiscountCents`). */
export function formatPartnerDiscount(input: {
  discountPercent: number | null;
  discountAmount: number | null;
}): string {
  if (input.discountPercent != null && input.discountPercent > 0) {
    return `${input.discountPercent}% off`;
  }
  if (input.discountAmount != null && input.discountAmount > 0) {
    return `${formatCentsUsd(input.discountAmount)} off`;
  }
  return "Discount";
}

/** Percent wins over amount, matching `applyDiscountCents`; null when neither is set. */
function hasDiscount(input: {
  discountPercent: number | null;
  discountAmount: number | null;
}): boolean {
  return (
    (input.discountPercent != null && input.discountPercent > 0) ||
    (input.discountAmount != null && input.discountAmount > 0)
  );
}

/**
 * Shape the partner-facing view. Returns null for a code with no usable
 * discount (both fields empty) so the panel is omitted rather than showing
 * a code that does nothing.
 *
 * `ticketSalesOpen` is Event.ticketSaleOpen, the gate checkout enforces.
 */
export function shapePartnerDiscountCode(
  code: PartnerDiscountCodeInput,
  opts: {
    ticketSalesOpen: boolean;
    now: Date;
    timeZone: string;
  },
): PartnerDiscountCodeView | null {
  if (!hasDiscount(code)) return null;
  const { ticketSalesOpen, now, timeZone } = opts;
  const isExpired = code.expiresAt != null && code.expiresAt < now;
  const isBeforeSales = !ticketSalesOpen;
  const uses = Math.max(0, code.uses);
  const isExhausted = code.maxUses != null && uses >= code.maxUses;
  return {
    code: code.code,
    isMasked: code.code === MASKED_DISCOUNT_CODE,
    discountLabel: formatPartnerDiscount(code),
    validFromLabel: ticketSalesOpen ? "Now" : "When ticket sales open",
    validUntilLabel: code.expiresAt
      ? formatDate(code.expiresAt, timeZone)
      : "No expiry",
    isActive: !isExpired && !isBeforeSales && !isExhausted,
    isExpired,
    isExhausted,
    isBeforeSales,
    uses,
    maxUses: code.maxUses,
    redemptionLabel:
      code.maxUses != null
        ? `${uses} of ${code.maxUses} redeemed`
        : `${uses} redeemed`,
  };
}

/** Default community discount for codes created from Community Partners. */
export const DEFAULT_PARTNER_DISCOUNT_PERCENT = 25;

const CODE_BODY_MAX = 40;
const PARAM_MAX = 64;
const PARAM_SHAPE = /^[A-Z0-9_-]+$/;

/**
 * Suggested code for a partner: letters and digits from the name, a leading
 * "The" dropped, then the percent. "The Loading Dock" + 25 → LOADINGDOCK25.
 * Returns null when the name has no usable characters.
 */
export function suggestPartnerDiscountCode(
  name: string,
  percent: number = DEFAULT_PARTNER_DISCOUNT_PERCENT,
): string | null {
  const body = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/^the\s+/i, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, CODE_BODY_MAX);
  if (!body) return null;
  const pct = Math.max(0, Math.min(100, Math.floor(percent)));
  return `${body}${pct}`;
}

/**
 * Normalize a `?code=` query value for the registration page. Returns null for
 * anything that isn't a plausible code, so junk is ignored rather than echoed.
 */
export function normalizeDiscountCodeParam(
  raw: string | string[] | null | undefined,
): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  if (!code || code.length > PARAM_MAX || !PARAM_SHAPE.test(code)) return null;
  return code;
}

/**
 * The message to show when a link carries a `?code=` that isn't a code
 * shape (e.g. `CED%2025`). Null when there is no code or it looks valid.
 * Nothing is applied either way, so registration continues at full price.
 */
export function discountCodeParamError(
  raw: string | string[] | null | undefined,
): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string" || !value.trim()) return null;
  if (normalizeDiscountCodeParam(value)) return null;
  return "The discount code in your link didn't work. Type your code below and apply it.";
}

export type PartnerRegisterCta = {
  href: string;
  label: string;
  /** True when `href` carries the code, so the page must not be indexed. */
  carriesCode: boolean;
};

/**
 * The public partner page's Register button. Null when the page should not
 * offer registration here (event closed, or tickets sold elsewhere). The code
 * goes into the link only when the organizer opted this partner in and the
 * code would be accepted right now; otherwise partners share it from the
 * portal and the button is a plain Register link.
 */
export function partnerRegisterCta(input: {
  eventSlug: string;
  registrationOpen: boolean;
  publishCode: boolean;
  code: PartnerDiscountCodeView | null;
}): PartnerRegisterCta | null {
  if (!input.registrationOpen) return null;
  const registerPath = `/events/${input.eventSlug}/register`;
  const { code } = input;
  if (input.publishCode && code?.isActive && !code.isMasked) {
    return {
      href: `${registerPath}?code=${encodeURIComponent(code.code)}`,
      label: `Register with ${code.discountLabel}`,
      carriesCode: true,
    };
  }
  return { href: registerPath, label: "Register", carriesCode: false };
}

/** Percent at or above which a published code is called out as high-value. */
export const HIGH_DISCOUNT_PERCENT = 50;

/**
 * What an organizer should know before putting a code on a public page. The
 * first line always applies; capped and high-discount codes add a line each.
 */
export function partnerCodePublishWarnings(code: {
  discountPercent: number | null;
  maxUses: number | null;
}): string[] {
  const warnings = [
    "Anyone who opens the partner page can see and use this code, not just the partner's members. Search engines are asked not to index the page, but links get shared.",
  ];
  if (code.maxUses != null) {
    warnings.push(
      `This code is capped at ${code.maxUses} use${code.maxUses === 1 ? "" : "s"}. People outside the partner's community can use them up first.`,
    );
  }
  if (code.discountPercent != null && code.discountPercent >= HIGH_DISCOUNT_PERCENT) {
    warnings.push(
      `At ${code.discountPercent}% off, every registration through a leaked link costs real revenue.`,
    );
  }
  return warnings;
}
