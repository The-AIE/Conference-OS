/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  getProfilePortalSections,
  getProfileRoleSections,
  isAttendeeBaselineRole,
} from "../../src/lib/profile-role-sections";

describe("getProfileRoleSections (#280)", () => {
  const alwaysOnIds = ["identity", "about", "registrations"];

  it("returns always-on sections for attendees and unknown roles", () => {
    for (const role of [undefined, null, "attendee", "", "partner", "volunteer"]) {
      const sections = getProfileRoleSections(role);
      expect(sections.map((s) => s.id)).toEqual(alwaysOnIds);
      expect(sections.every((s) => !s.href)).toBe(true);
      expect(isAttendeeBaselineRole(role)).toBe(true);
    }
  });

  it("adds speaker portal for speaker role", () => {
    const sections = getProfileRoleSections("speaker");
    expect(sections.map((s) => s.id)).toEqual([
      ...alwaysOnIds,
      "speaker",
    ]);
    const portal = sections.find((s) => s.id === "speaker");
    expect(portal?.href).toBe("/speaker");
    expect(portal?.ctaLabel).toMatch(/speaker/i);
    expect(isAttendeeBaselineRole("speaker")).toBe(false);
  });

  it("adds sponsor portal for sponsor role", () => {
    const sections = getProfileRoleSections("sponsor");
    expect(sections.map((s) => s.id)).toEqual([
      ...alwaysOnIds,
      "sponsor",
    ]);
    expect(sections.find((s) => s.id === "sponsor")?.href).toBe("/sponsor");
  });

  it("adds reviewer queue for reviewer role", () => {
    const sections = getProfileRoleSections("reviewer");
    expect(sections.map((s) => s.id)).toEqual([
      ...alwaysOnIds,
      "reviewer",
    ]);
    expect(sections.find((s) => s.id === "reviewer")?.href).toBe("/reviewer");
  });

  it("adds organizer console for admin and organizer aliases", () => {
    for (const role of ["admin", "organizer"]) {
      const sections = getProfileRoleSections(role);
      expect(sections.map((s) => s.id)).toEqual([
        ...alwaysOnIds,
        "organizer",
      ]);
      expect(sections.find((s) => s.id === "organizer")?.href).toBe(
        "/organizer"
      );
    }
  });

  it("adds promoter portal for promoter role", () => {
    const sections = getProfileRoleSections("promoter");
    expect(sections.find((s) => s.id === "promoter")?.href).toBe("/promoter");
  });

  it("adds check-in kiosk for checkin role without organizer", () => {
    const sections = getProfileRoleSections("checkin");
    expect(sections.find((s) => s.id === "checkin")?.href).toBe("/checkin");
    expect(sections.some((s) => s.href === "/organizer")).toBe(false);
  });

  it("getProfilePortalSections returns only link-out sections", () => {
    expect(getProfilePortalSections("attendee")).toEqual([]);
    expect(getProfilePortalSections("admin").map((s) => s.id)).toEqual([
      "organizer",
    ]);
    expect(getProfilePortalSections("speaker").every((s) => s.href)).toBe(
      true
    );
  });

  it("always-on section order is stable: identity, about, registrations", () => {
    const ids = getProfileRoleSections("admin").map((s) => s.id);
    expect(ids.slice(0, 3)).toEqual(alwaysOnIds);
  });
});
