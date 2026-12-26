/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { expect, it } from "vitest";
import { boothRestriction, expiredHold } from "@/lib/sponsor-booth-eligibility";

const tier = { eventId: "e", boothIncluded: false, boothSizeOptions: ["small"] };
const purchase = { id: "purchase", eventSponsorId: "es", addOn: { eventId: "e" } };
const sponsor = { id: "es", tierId: "tier", eventId: "e", tier, customBenefits: null, addOns: [purchase] };
const booth = { eventId: "e", status: "AVAILABLE", tierIds: [], sizeLabel: "small" };
const granted = { ...sponsor, customBenefits: { boothPurchaseIds: ["purchase"] } };

it("requires an affirmative grant even for unrestricted inventory", () => {
  expect(boothRestriction(sponsor, booth)).toBe("grant");
  expect(boothRestriction({ ...sponsor, tier: { ...tier, boothIncluded: true } }, booth)).toBeNull();
  expect(boothRestriction(sponsor, { ...booth, tierIds: ["tier"] })).toBeNull();
  expect(boothRestriction(granted, booth)).toBeNull();
  expect(boothRestriction({ ...granted, tier: { ...tier, eventId: null } }, booth)).toBeNull();
});

it("ignores malformed, missing, replaced and foreign purchases", () => {
  for (const customBenefits of [{ boothPurchaseIds: "purchase" }, { boothPurchaseIds: ["purchase", 3] }, { boothPurchaseIds: ["other"] }]) {
    expect(boothRestriction({ ...granted, customBenefits }, booth)).toBe("grant");
  }
  for (const addOns of [[], [{ ...purchase, id: "replacement" }], [{ ...purchase, eventSponsorId: "other" }],
    [{ ...purchase, addOn: { eventId: "elsewhere" } }]]) {
    expect(boothRestriction({ ...granted, addOns }, booth)).toBe("grant");
  }
});

it("keeps the event, inventory, tier list and size restrictions on granted booths", () => {
  for (const change of [{ eventId: "other" }, { status: "BLOCKED" }, { status: "RETIRED" },
    { tierIds: ["other"] }, { tierIds: ["tier"], sizeLabel: "large" }]) {
    expect(boothRestriction(granted, { ...booth, ...change })).not.toBeNull();
  }
  expect(boothRestriction({ ...granted, tier: { ...tier, eventId: "other" } }, booth)).not.toBeNull();
});

it("counts the exact deadline as expired and never frees an undated hold", () => {
  const now = new Date();
  expect(expiredHold({ status: "HELD", heldUntil: now }, now)).toBe(true);
  expect(expiredHold({ status: "HELD", heldUntil: null }, now)).toBe(false);
  expect(expiredHold({ status: "ASSIGNED", heldUntil: now }, now)).toBe(false);
});
