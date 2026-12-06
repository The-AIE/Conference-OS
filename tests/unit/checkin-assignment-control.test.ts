/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
vi.mock("@/app/(admin)/organizer/events/[slug]/checkin/assignment-actions", () => ({ setCheckinAssignment: vi.fn() }));
vi.mock("@/lib/auth", async (original) => ({
  ...await original<typeof import("@/lib/auth")>(), requireCheckinAdminOrDemoSession: async () => ({ mode: "staff" }),
}));
import AssignmentControl from "@/app/(admin)/organizer/events/[slug]/checkin/assignment-control";
import CheckinIndexPage from "@/app/(public)/checkin/page";
it("renders the labeled assignment controls and complete instructions", () => {
  const html = renderToStaticMarkup(createElement(AssignmentControl, { slug: "event-a" }));
  for (const text of ["Check-in staff assignments", "Use the staff member’s immutable user ID. They must already have the check-in role.", "User ID", "Assign", "Revoke"]) expect(html).toContain(text);
  expect(html).toContain('name="userId"'); expect(html).toContain('required=""');
  expect(html).toContain('value="assign"'); expect(html).toContain('value="revoke"');
  expect(html).toContain('role="status"');
});
it("shows the complete refusal after an assignment denial", async () => {
  const html = renderToStaticMarkup(await CheckinIndexPage({ searchParams: Promise.resolve({ notAssigned: "1" }) }));
  expect(html).toContain("Not assigned to this event");
  expect(html).toContain("Ask an organizer to assign your user ID to this event.");
  expect(html).toContain("All events");
});
