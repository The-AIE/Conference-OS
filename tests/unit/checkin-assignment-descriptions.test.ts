/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { API_SURFACE } from "@/lib/api-surface";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const normalize = (text: string) => text.replace(/\s+/g, " ").trim();
const staff = () => normalize(read("docs/user/staff.md"));
const role = () => read("docs/user/README.md").split("\n")
  .find((line) => /^\|\s*Check-in staff\s*\|/.test(line))!
  .split("|").map(normalize).filter(Boolean).join(" | ");
const post = API_SURFACE.find((entry) => entry.path === "/api/v1/events/{slug}/checkin")!
  .operations.find((operation) => operation.method === "POST")!;

// Each material clause is independent; whitespace is not part of the contract.
// Keep all published access guidance pinned, without duplicating the API paragraph.
const staffRules = [
  "The `checkin` role opens the event picker.",
  "To use an event’s check-in desk, staff also need an active assignment for that event.",
  "The role does not grant access to the general organizer workspace.",
  "Global administrators do not need a check-in assignment.",
  "Before opening the desk, ask your event organizer to assign your immutable identity-provider user ID through the event’s **Check-in staff assignments** control.",
  "An event member with `event:manage` permission (such as the event’s organizer/admin) or a global administrator can manage these assignments.",
  "Email addresses are not assignment identifiers.",
  "After upgrading, existing install-wide check-in staff also need an assignment for each event.",
  "Unassigned or revoked staff receive “Not assigned to this event”; ask the organizer to check the assignment before continuing.",
];
const roleRules = [
  "Check-in staff | [Staff guide](./staff.md) | `/checkin`",
  "Signed-in `checkin` role plus active assignment for the event, or global admin",
];
const apiRules = [
  /\bBearer path requires checkin:write\b/,
  /\bkey authorized for the event\b/,
  /\bBrowser path requires same-origin\b/,
  /\bClerk CHECKIN with an active assignment for the server-resolved event\b/,
  /\bor global admin\b/,
  /\bOnly the assignment requirement is waived for global admins\b/,
];
function assertRules(text: string, rules: readonly (string | RegExp)[]) {
  for (const rule of rules) {
    if (typeof rule === "string") expect(normalize(text)).toContain(rule);
    else expect(normalize(text)).toMatch(rule);
  }
}

it("describes the event assignment requirement in the staff guide", () => {
  assertRules(staff(), staffRules);
});
it("describes check-in access in the user guide role table", () => {
  assertRules(role(), roleRules);
});
it("pins independent check-in POST access rules and unchanged metadata", () => {
  const { notes, ...metadata } = post;
  expect(metadata).toEqual({
    method: "POST", summary: "Check in one registration or a batch of scans",
    auth: "api_key_or_checkin_session", scope: "checkin:write",
  });
  assertRules(notes!, apiRules);
});

for (const [name, source, rules] of [
  ["staff", staff, staffRules], ["role", role, roleRules],
  ["API", () => post.notes!, apiRules],
] as const) {
  it(`${name} contracts tolerate rewrapping and table padding`, () => {
    assertRules(source().replace(/ /g, " \n  "), [...rules]);
  });
  const materialRules: (string | RegExp)[] = [...rules];
  it.each(materialRules)(`${name} contract rejects removal of material rule: %s`, (rule) => {
    const original = source();
    assertRules(original, [...rules]);
    const matched = typeof rule === "string" ? rule : original.match(rule)?.[0];
    expect(matched).toBeTruthy();
    expect(original).toContain(matched!); // The mutation must actually change the artifact.
    const mutant = original.replace(matched!, "");
    expect(mutant).not.toBe(original);
    expect(() => assertRules(mutant, [...rules])).toThrow();
  });
}
