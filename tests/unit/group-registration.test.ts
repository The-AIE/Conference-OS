/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from "vitest";
import {
  groupUnitPrice,
  validateGroupOrderSize,
} from "@/lib/group-registration";

describe("group registration rules", () => {
  it("accepts bounded seat quantities and claim windows", () => {
    expect(validateGroupOrderSize(2, 1)).toBeNull();
    expect(validateGroupOrderSize(100, 365)).toBeNull();
    expect(validateGroupOrderSize(1, 30)).toMatch(/2–100/);
    expect(validateGroupOrderSize(5, 366)).toMatch(/1–365/);
  });

  it("applies percentage and fixed discounts per seat without going negative", () => {
    expect(
      groupUnitPrice(29900, { discountPercent: 20, discountAmount: null }),
    ).toBe(23920);
    expect(
      groupUnitPrice(29900, { discountPercent: null, discountAmount: 5000 }),
    ).toBe(24900);
    expect(
      groupUnitPrice(1000, { discountPercent: null, discountAmount: 5000 }),
    ).toBe(0);
  });
});
