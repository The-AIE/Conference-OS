/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure vendor helpers (issue #362). Shared by the organizer vendor UI,
 * expense row display, server actions, and unit tests. Money is integer cents.
 */

import { z } from "zod";
import { shortTextTrimmed } from "@/lib/schemas";

// ─── Money (dollars form string ↔ cents) ──────────────────

/**
 * Parse a dollars string ("1,234.56", "$50") into integer cents.
 * Empty/invalid → null. Non-negative only.
 */
export function dollarsToCents(value: string): number | null {
  const cleaned = value.replace(/[$,\s]/g, "");
  if (cleaned === "") return null;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.round(parsed * 100);
}

/** Format cents for a money input (strip trailing .00). Empty when null. */
export function centsToInput(cents: number | null | undefined): string {
  if (cents == null) return "";
  return (cents / 100).toFixed(2).replace(/\.00$/, "");
}

// ─── Expense display fallback ─────────────────────────────

/**
 * Display name for an expense row's vendor column.
 * Prefer the linked Vendor record name; fall back to legacy free-text `vendor`.
 */
export function resolveExpenseVendorName(item: {
  vendor?: string | null;
  vendorId?: string | null;
  vendorRecord?: { name: string } | null;
}): string | null {
  if (item.vendorId && item.vendorRecord?.name) {
    return item.vendorRecord.name;
  }
  if (item.vendorId && !item.vendorRecord) {
    // Linked but record not loaded / soft-missing — still prefer not inventing.
    // Fall through to legacy string if present.
  }
  const legacy = item.vendor?.trim();
  return legacy ? legacy : null;
}

// ─── Vendor form schema ───────────────────────────────────

const optionalTrimmed = z
  .string()
  .max(500)
  .optional()
  .nullable()
  .transform((v) => {
    if (v == null) return null;
    const t = v.trim();
    return t === "" ? null : t;
  });

export const vendorInputSchema = z.object({
  name: shortTextTrimmed,
  contactName: optionalTrimmed,
  contactEmail: z
    .string()
    .max(320)
    .optional()
    .nullable()
    .transform((v) => {
      if (v == null) return null;
      const t = v.trim();
      return t === "" ? null : t;
    })
    .refine((v) => v == null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), {
      message: "Invalid email",
    }),
  contactPhone: optionalTrimmed,
  website: optionalTrimmed,
  quoteAmountCents: z
    .number()
    .int()
    .min(0)
    .max(1_000_000_000)
    .nullable()
    .optional(),
  quoteReference: optionalTrimmed,
  quoteUrl: optionalTrimmed,
  notes: z
    .string()
    .max(5000)
    .optional()
    .nullable()
    .transform((v) => {
      if (v == null) return null;
      const t = v.trim();
      return t === "" ? null : t;
    }),
});

/** Parsed, normalized vendor payload written to the database. */
export type VendorInput = z.infer<typeof vendorInputSchema>;

/**
 * Form / action input before zod normalization. Optional contact and quote
 * fields may be omitted; parseVendorInput fills nulls.
 */
export type VendorFormInput = {
  name: string;
  contactName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  website?: string | null;
  quoteAmountCents?: number | null;
  quoteReference?: string | null;
  quoteUrl?: string | null;
  notes?: string | null;
};

export function parseVendorInput(
  input: unknown
): { ok: true; value: VendorInput } | { ok: false; error: string } {
  const result = vendorInputSchema.safeParse(input);
  if (!result.success) {
    const first = result.error.issues[0];
    return {
      ok: false,
      error: first?.message ?? "Invalid vendor input",
    };
  }
  return { ok: true, value: result.data };
}
