/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Per-partner community discount codes (#27). Pure helpers, no Prisma.
 *
 * A partner's code is linked without a schema change, the same way the
 * comp-pass override is (#139): a key inside `EventSponsor.customBenefits`
 * pointing at a `DiscountCode` id on the same event.
 */

import { formatCentsUsd } from '@/lib/ticket-price';

/** Key stored inside EventSponsor.customBenefits. */
export const PARTNER_DISCOUNT_CODE_KEY = 'partnerDiscountCodeId' as const;

/** Default community discount for partner codes. */
export const DEFAULT_PARTNER_DISCOUNT_PERCENT = 25;

const CODE_BODY_MAX = 40;
const PARAM_MAX = 64;
const PARAM_SHAPE = /^[A-Z0-9_-]+$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The linked DiscountCode id, or null when the partner has none. */
export function readPartnerDiscountCodeId(customBenefits: unknown): string | null {
  const raw = asRecord(customBenefits)?.[PARTNER_DISCOUNT_CODE_KEY];
  return typeof raw === 'string' && raw.trim() !== '' ? raw : null;
}

/**
 * Merge (or clear, with null) the partner code link while keeping every other
 * customBenefits key, such as the comp-pass override.
 */
export function mergePartnerDiscountCodeId(
  existing: unknown,
  discountCodeId: string | null
): Record<string, unknown> | null {
  const base = { ...(asRecord(existing) ?? {}) };
  if (discountCodeId) {
    base[PARTNER_DISCOUNT_CODE_KEY] = discountCodeId;
  } else {
    delete base[PARTNER_DISCOUNT_CODE_KEY];
  }
  return Object.keys(base).length === 0 ? null : base;
}

/**
 * Suggested code for a partner: letters and digits from the name, a leading
 * "The" dropped, then the percent. "The Loading Dock" + 25 → LOADINGDOCK25.
 * Returns null when the name has no usable characters.
 */
export function suggestPartnerDiscountCode(
  name: string,
  percent: number = DEFAULT_PARTNER_DISCOUNT_PERCENT
): string | null {
  const body = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .replace(/^the\s+/i, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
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
  raw: string | string[] | null | undefined
): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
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
  raw: string | string[] | null | undefined
): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string' || !value.trim()) return null;
  if (normalizeDiscountCodeParam(value)) return null;
  return "The discount code in your link didn't work. Type your code below and apply it.";
}

/** Discount label for a code, e.g. "25% off". Null when it gives nothing off. */
export function partnerDiscountLabel(code: {
  discountPercent: number | null;
  discountAmount: number | null;
}): string | null {
  if (code.discountPercent && code.discountPercent > 0) {
    return `${code.discountPercent}% off`;
  }
  if (code.discountAmount && code.discountAmount > 0) {
    return `${formatCentsUsd(code.discountAmount)} off`;
  }
  return null;
}

/**
 * True when a code can still be used: not expired and under its use limit.
 * `maxUses` is truthy-checked on purpose so 0 means "no limit", exactly as
 * validateDiscountCode and checkout treat it.
 */
export function isPartnerDiscountCodeLive(
  code: { expiresAt: Date | null; maxUses: number | null },
  usedCount: number,
  now: Date = new Date()
): boolean {
  if (code.expiresAt && code.expiresAt < now) return false;
  if (code.maxUses && usedCount >= code.maxUses) return false;
  return true;
}
