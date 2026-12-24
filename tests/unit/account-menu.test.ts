/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from "vitest";
import { getAccountMenuItems } from "../../src/lib/account-menu";

describe("getAccountMenuItems (#307)", () => {
  const baseHrefs = ["/profile", "/dashboard", "/help"];

  it("returns Profile, My events, and Help for attendees and unknown roles", () => {
    for (const role of [undefined, null, "attendee", "speaker", "promoter", ""]) {
      const items = getAccountMenuItems(role);
      expect(items.map((i) => i.href)).toEqual(baseHrefs);
      expect(items.map((i) => i.label)).toEqual([
        "Profile",
        "My events",
        "Help",
      ]);
    }
  });

  it("adds Organizer for admins", () => {
    const items = getAccountMenuItems("admin");
    expect(items.map((i) => i.href)).toEqual([
      ...baseHrefs,
      "/organizer",
    ]);
    expect(items.find((i) => i.id === "organizer")?.label).toBe("Organizer");
  });

  it("adds Sponsor portal for sponsor role", () => {
    expect(getAccountMenuItems("sponsor").map(i => i.href)).toEqual(baseHrefs);
    const items = getAccountMenuItems("sponsor", [
      { kind: "sponsor", label: "Sponsor · Example · Summit", href: "/sponsor/one" },
    ]);
    expect(items.map((i) => i.href)).toEqual([...baseHrefs, "/sponsor/one"]);
    expect(items.find((i) => i.id === "sponsor")?.label).toBe(
      "Sponsor · Example · Summit"
    );
  });

  it("adds Reviewer queue for reviewers", () => {
    expect(getAccountMenuItems("reviewer").map(i => i.href)).toEqual(baseHrefs);
    const items = getAccountMenuItems("reviewer", [
      { kind: "reviewer", label: "Reviewer queue", href: "/reviewer" },
    ]);
    expect(items.map((i) => i.href)).toEqual([...baseHrefs, "/reviewer"]);
    expect(items.find((i) => i.id === "reviewer")?.label).toBe(
      "Reviewer queue"
    );
  });

  it("adds Check-in for checkin role without organizer link", () => {
    const items = getAccountMenuItems("checkin");
    expect(items.map((i) => i.href)).toEqual([...baseHrefs, "/checkin"]);
    expect(items.find((i) => i.id === "checkin")?.label).toBe("Check-in");
    expect(items.some((i) => i.href === "/organizer")).toBe(false);
  });

  it("never includes a partner portal link", () => {
    for (const role of [
      "admin",
      "sponsor",
      "reviewer",
      "attendee",
      "partner",
    ]) {
      const items = getAccountMenuItems(role);
      expect(items.some((i) => /partner/i.test(i.label) || i.href.includes("partner"))).toBe(
        false
      );
    }
  });
});
