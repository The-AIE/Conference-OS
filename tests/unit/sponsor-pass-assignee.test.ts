/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import { projectExportRow } from "@/lib/data-subject-rights/export-projection";

const now = new Date("2026-12-01T13:00:00Z");
const recipient = "recipient@example.test";
const claimant = "claimant@example.test";
const pass = {
  id: "private-seat", createdAt: now, updatedAt: now, status: "CLAIMED",
  assigneeName: "Assigned Guest", assigneeEmail: recipient.toUpperCase(), lastSentAt: now,
  claimedByEmail: claimant, claimedByRegistrationId: "private-registration", claimTokenHash: "private-hash",
};

function project(email: string, row: Record<string, unknown> = pass) {
  return projectExportRow("SponsorCompTicket", row,
    { emails: [email], phones: [], clerkUserIds: [] }, 1, { by: "email", rowCreatedAt: now });
}

describe("sponsor pass export (#878)", () => {
  it("keeps assignment and redemption separate without exposing claim credentials", () => {
    expect(project(recipient)).toEqual({
      id: "row-1", status: "CLAIMED", createdAt: now.toISOString(), updatedAt: now.toISOString(),
      assigneeName: "Assigned Guest", assigneeEmail: recipient, lastSentAt: now.toISOString(),
      claimedByEmail: "[redacted]",
    });
    expect(project(claimant)).toMatchObject({
      assigneeName: "[redacted]", assigneeEmail: "[redacted]", lastSentAt: null, claimedByEmail: claimant,
    });
    expect(project(claimant, { ...pass, assigneeName: claimant }).assigneeName).toBe("[redacted]");
    expect(() => project("other@example.test")).toThrow("EXPORT_PROJECTION_INVALID");
  });

  it("gives the claimant the same projection with or without a recipient or delivery (#882)", () => {
    const sent = project(claimant);
    for (const fields of [
      { assigneeEmail: null, assigneeName: null, lastSentAt: null },
      { assigneeEmail: null, assigneeName: null, lastSentAt: now },
      { assigneeName: null, lastSentAt: null },
      { assigneeName: null },
      { lastSentAt: null },
    ]) {
      expect(project(claimant, { ...pass, ...fields })).toEqual(sent);
    }
    expect(() => project(claimant, { ...pass, assigneeEmail: 42 })).toThrow("EXPORT_PROJECTION_INVALID");
    expect(project(recipient, { ...pass, lastSentAt: null })).toMatchObject({
      assigneeName: "Assigned Guest", assigneeEmail: recipient, lastSentAt: null, claimedByEmail: "[redacted]",
    });
  });

  it("recognizes one mailbox in both roles", () => {
    expect(project(recipient, { ...pass, claimedByEmail: recipient })).toMatchObject({
      assigneeName: "Assigned Guest", assigneeEmail: recipient, lastSentAt: now.toISOString(), claimedByEmail: recipient,
    });
  });
});
