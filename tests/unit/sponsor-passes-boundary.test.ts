/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import * as sponsorPasses from "@/lib/services/sponsor-passes";
import * as sponsorshipCompat from "@/lib/services/sponsorship";

const passModulePath = "src/lib/services/sponsor-passes.ts";
const commandModulePath = "src/lib/services/sponsorship.ts";
const passExports = [
  "allocateCompTickets",
  "allocateCompTicketsWithClient",
  "markCompTicketSent",
  "revokeCompTicket",
  "claimCompTicket",
] as const;

describe("sponsor pass command boundary", () => {
  it("keeps every pass command reachable through the compatibility service", () => {
    for (const name of passExports) {
      expect(typeof sponsorPasses[name], name).toBe("function");
      expect(sponsorshipCompat[name], name).toBe(sponsorPasses[name]);
    }
  });

  it("removes pass implementations from the compatibility command service", () => {
    const source = readFileSync(commandModulePath, "utf8");

    expect(source).toContain('from "@/lib/services/sponsor-passes"');
    for (const name of passExports) {
      expect(source, name).not.toMatch(
        new RegExp(`export\\s+(?:async\\s+)?function\\s+${name}\\b`),
      );
    }
  });

  it("keeps the pass module from importing the compatibility service", () => {
    const source = readFileSync(passModulePath, "utf8");

    expect(source).not.toMatch(/from\s+["']@\/lib\/services\/sponsorship["']/);
  });
});
