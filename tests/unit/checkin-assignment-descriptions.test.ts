/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { API_SURFACE } from "@/lib/api-surface";

it("describes the event assignment requirement in the staff guide", () => {
  const guide = readFileSync("docs/user/staff.md", "utf8");
  expect(guide).toContain("The `checkin` role opens the event picker. To use an event’s check-in desk,\nstaff also need an active assignment for that event. The role does not grant\naccess to the general organizer workspace. Global administrators do not need\na check-in assignment.");
  expect(guide).toContain("Before opening the desk, ask a global administrator to assign your immutable\nidentity-provider user ID through the event’s **Check-in staff assignments**\ncontrol. Email addresses are not assignment identifiers. After upgrading,\nexisting install-wide check-in staff also need an assignment for each event.\nUnassigned or revoked staff receive “Not assigned to this event”; ask the\norganizer to check the assignment before continuing.");
});

it("describes check-in access in the user guide role table", () => {
  expect(readFileSync("docs/user/README.md", "utf8")).toContain("| Check-in staff                | [Staff guide](./staff.md)                                     | `/checkin`                             | Signed-in `checkin` role plus active assignment for the event, or global admin |");
});

it("pins the complete check-in POST description without changing its surface", () => {
  const route = API_SURFACE.find((entry) => entry.path === "/api/v1/events/{slug}/checkin");
  expect(route?.operations.find((operation) => operation.method === "POST")).toEqual({
    method: "POST", summary: "Check in one registration or a batch of scans",
    auth: "api_key_or_checkin_session", scope: "checkin:write",
    notes: "Bearer path requires checkin:write and a key authorized for the event. Browser path requires same-origin and either Clerk CHECKIN with an active assignment for the server-resolved event or global admin. Only the assignment requirement is waived for global admins.",
  });
});
