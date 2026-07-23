/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
    const items = getAccountMenuItems("sponsor");
    expect(items.map((i) => i.href)).toEqual([...baseHrefs, "/sponsor"]);
    expect(items.find((i) => i.id === "sponsor")?.label).toBe(
      "Sponsor portal"
    );
  });

  it("adds Reviewer queue for reviewers", () => {
    const items = getAccountMenuItems("reviewer");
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
