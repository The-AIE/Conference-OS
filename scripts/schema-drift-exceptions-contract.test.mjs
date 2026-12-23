/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const exceptions = JSON.parse(
  readFileSync(new URL("../prisma/schema-drift-exceptions.json", import.meta.url), "utf8"),
);

test("active drift-exception approval and reason text excludes operator identifiers", () => {
  const forbiddenText = [
    "Mark Hinkle",
    "conference-os-vercel",
    "rehearsal-v1.0.0",
  ];

  for (const [index, entry] of exceptions.entries()) {
    assert.equal(
      entry.approvedBy,
      "ConferenceOS migration maintainers",
      `entry ${index} uses the role-based approval identity`,
    );
    const activeHumanText = `${entry.approvedBy}\n${entry.reason}`;
    for (const identifier of forbiddenText) {
      assert.equal(
        activeHumanText.includes(identifier),
        false,
        `entry ${index} active human text excludes ${identifier}`,
      );
    }
  }
});
