/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import { projectExportRow } from "@/lib/data-subject-rights/export-projection";
import { ACCOUNT_REFERENCE_REGISTRY } from "@/lib/identity/account-reference-registry";

describe("community partner application privacy (#881)", () => {
  it("classifies reviewer attribution separately from credentials", () => {
    expect(ACCOUNT_REFERENCE_REGISTRY).toContainEqual(expect.objectContaining({
      model: "CommunityPartnerApplication", field: "reviewedBy", policy: "move",
    }));
  });

  it("exports only the matching organizer's contact and delivery status", () => {
    const now = new Date("2026-12-24T10:00:00Z");
    const row = {
      id: "sensitive", name: "Organizer", email: "organizer@example.test", deliveryState: "SENDING",
      createdAt: now, updatedAt: now, applicationId: "group", inviteId: "private", deliveryClaimedAt: now,
    };
    const project = (email: string) => projectExportRow("CommunityPartnerOrganizer", row,
      { emails: [email], phones: [], clerkUserIds: [] }, 1, { by: "email", rowCreatedAt: now });
    expect(project(row.email)).toEqual({
      id: "row-1", name: row.name, email: row.email, deliveryState: "SENDING",
      createdAt: now.toISOString(), updatedAt: now.toISOString(),
    });
    expect(() => project("peer@example.test")).toThrow("EXPORT_PROJECTION_INVALID");
  });
});
