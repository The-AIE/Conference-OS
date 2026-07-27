/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #738 — AI Space Jam demo vendors: structured Vendor rows with contact +
 * quote data, linked to expense free-text names via vendorId. Assert against
 * the seed source (readFileSync — the seed calls main() on import) so we never
 * need a live DB.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const SEED = join(ROOT, "scripts", "seed-ai-space-jam.ts");
const src = readFileSync(SEED, "utf8");

const vendorsStart = src.indexOf("const VENDORS:");
const vendorsEnd = src.indexOf("];", vendorsStart);
const vendorsBlock =
  vendorsStart >= 0 && vendorsEnd >= 0
    ? src.slice(vendorsStart, vendorsEnd + 2)
    : "";

const expensesStart = src.indexOf("const EXPENSES:");
const expensesEnd = src.indexOf("];", expensesStart);
const expensesBlock =
  expensesStart >= 0 && expensesEnd >= 0
    ? src.slice(expensesStart, expensesEnd + 2)
    : "";

const vendorNames = [
  ...vendorsBlock.matchAll(/name:\s*"([^"]+)"/g),
].map((m) => m[1]!);

/** Expense free-text vendor strings (item-level `vendor: "..."`). */
const expenseVendorNames = [
  ...expensesBlock.matchAll(/vendor:\s*"([^"]+)"/g),
].map((m) => m[1]!);

const contactEmails = [
  ...vendorsBlock.matchAll(/contactEmail:\s*"([^"]+)"/g),
].map((m) => m[1]!);

const quoteAmounts = [
  ...vendorsBlock.matchAll(/quoteAmountCents:\s*([\d_]+)/g),
].map((m) => Number(m[1]!.replace(/_/g, "")));

/** Types / roles called out in #738 AC (match on company name). */
const REQUIRED_VENDOR_MATCHERS: Array<{ kind: string; re: RegExp }> = [
  { kind: "AV/production", re: /launchpad av|signal relay/i },
  { kind: "catering", re: /orbit catering/i },
  { kind: "security", re: /security/i },
  { kind: "printing/signage", re: /print|signage|perigee design/i },
  { kind: "freight", re: /freight/i },
  { kind: "staffing", re: /staffing|floor/i },
];

describe("AI Space Jam vendor seed (#738)", () => {
  it("defines a non-empty VENDORS catalog with contact + quote fields", () => {
    expect(vendorsBlock.length).toBeGreaterThan(200);
    expect(vendorNames.length).toBeGreaterThanOrEqual(10);
    expect(contactEmails).toHaveLength(vendorNames.length);
    expect(quoteAmounts).toHaveLength(vendorNames.length);
    for (const cents of quoteAmounts) {
      expect(cents).toBeGreaterThan(0);
      expect(Number.isInteger(cents)).toBe(true);
    }
  });

  it("uses fictional .demo contact emails only", () => {
    expect(contactEmails.length).toBeGreaterThan(0);
    for (const email of contactEmails) {
      expect(email).toMatch(/\.demo$/i);
      expect(email).not.toMatch(
        /@gmail\.|@yahoo\.|@outlook\.|@microsoft\.|@google\./i
      );
    }
  });

  it("covers the vendor types called out in #738", () => {
    const haystack = vendorNames.join(" | ");
    for (const { kind, re } of REQUIRED_VENDOR_MATCHERS) {
      expect(re.test(haystack), `missing vendor kind: ${kind}`).toBe(true);
    }
  });

  it("can link every expense free-text vendor name to a structured Vendor", () => {
    const vendorSet = new Set(vendorNames);
    const uniqueExpenseVendors = [...new Set(expenseVendorNames)];
    expect(uniqueExpenseVendors.length).toBeGreaterThan(5);
    for (const name of uniqueExpenseVendors) {
      expect(
        vendorSet.has(name),
        `expense vendor "${name}" has no matching VENDORS entry`
      ).toBe(true);
    }
  });

  it("seeds vendors before expenses and writes vendorId on create", () => {
    const vendorInsert = src.indexOf("INSERT — vendors");
    const expenseInsert = src.indexOf("INSERT — expenses");
    expect(vendorInsert).toBeGreaterThan(0);
    expect(expenseInsert).toBeGreaterThan(vendorInsert);
    expect(src).toMatch(/vendorId:\s*linkedVendorId/);
    expect(src).toMatch(/prisma\.vendor\.create/);
    expect(src).toMatch(/prisma\.vendor\.deleteMany/);
  });
});
