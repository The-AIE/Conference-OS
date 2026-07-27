/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure add-on form parsing for the organizer sponsorship page (#734).
 * Dollars (form) → integer cents (storage). No Prisma / server-only imports
 * so client components and unit tests can share the same money math.
 */

export type ParsedAddOnInput = {
  name: string;
  description: string | null;
  /** Integer cents */
  price: number;
  inventory: number;
};

/**
 * Parse organizer add-on form dollars → cents for create/update.
 * Rejects empty name, non-finite money, non-positive inventory.
 */
export function parseAddOnFormInput(raw: {
  name: string;
  description?: string | null;
  /** Dollars as typed in the form (not cents). */
  priceDollars: string;
  inventory?: string;
}): { ok: true; value: ParsedAddOnInput } | { ok: false; error: string } {
  const name = raw.name?.trim() ?? '';
  if (!name) return { ok: false, error: 'Add-on name is required.' };

  const priceRaw = (raw.priceDollars ?? '').trim();
  const dollars = priceRaw === '' ? 0 : Number.parseFloat(priceRaw);
  if (!Number.isFinite(dollars) || dollars < 0) {
    return { ok: false, error: 'Enter a valid price in USD (0 or greater).' };
  }
  // Guard float dust: Math.round(dollars * 100) for normal conference prices.
  const priceCents = Math.round(dollars * 100);
  if (!Number.isFinite(priceCents) || priceCents < 0 || !Number.isInteger(priceCents)) {
    return { ok: false, error: 'Enter a valid price in USD (0 or greater).' };
  }

  const invRaw = (raw.inventory ?? '1').trim();
  const inventory = invRaw === '' ? 1 : Number.parseInt(invRaw, 10);
  if (!Number.isFinite(inventory) || !Number.isInteger(inventory) || inventory < 1) {
    return { ok: false, error: 'Inventory must be a whole number of at least 1.' };
  }

  const description =
    raw.description == null || String(raw.description).trim() === ''
      ? null
      : String(raw.description).trim();

  return {
    ok: true,
    value: {
      name,
      description,
      price: priceCents,
      inventory,
    },
  };
}
