/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn() }));

vi.mock("@/lib/db", () => ({
  prisma: { $queryRaw: mocks.queryRaw },
}));

import {
  findIdsMatchingVerifiedEmails,
  verifiedEmailMatchIdsSql,
} from "@/lib/identity/verified-email-match";
import { EMAIL_TRIM_CHARACTERS } from "@/lib/people/normalize";

describe("verifiedEmailMatchIdsSql (#2001)", () => {
  it("builds a literal, case- and whitespace-insensitive equality with the emails as ONE bound parameter", () => {
    const emails = ["ada_smith@example.com", "a%@example.com"];
    const query = verifiedEmailMatchIdsSql("registration", emails);

    expect(query.sql).toBe(
      'SELECT "id" FROM "Registration" WHERE lower(btrim("email", ?::text)) = ANY(?::text[])',
    );
    // The trim set (exactly JavaScript's trim) is bound, never interpolated.
    expect(query.values).toEqual([EMAIL_TRIM_CHARACTERS, emails]);
    for (const email of emails) expect(query.sql).not.toContain(email);
    for (const character of "\t\r\n\u00A0\uFEFF") {
      expect(query.sql).not.toContain(character);
    }
    expect(query.sql).not.toMatch(/\bI?LIKE\b|SIMILAR TO|~/i);
  });

  it("targets the CFP submission table from the fixed whitelist", () => {
    const query = verifiedEmailMatchIdsSql("cfpSubmission", ["ada@example.com"]);
    expect(query.sql).toBe(
      'SELECT "id" FROM "CfpSubmission" WHERE lower(btrim("email", ?::text)) = ANY(?::text[])',
    );
    expect(query.values).toEqual([EMAIL_TRIM_CHARACTERS, ["ada@example.com"]]);
  });

  it("targets the event team table from the fixed whitelist (Users & roles delete)", () => {
    const query = verifiedEmailMatchIdsSql("eventMember", ["ada@example.com"]);
    expect(query.sql).toContain('FROM "EventMember"');
    expect(query.sql).not.toMatch(/ILIKE/i);
    expect(query.values).toContainEqual(["ada@example.com"]);
  });

  it("targets the speaker applicant emailNorm column from the fixed whitelist (#2001 PR 2)", () => {
    const query = verifiedEmailMatchIdsSql("speakerApplicant", ["ada_smith@example.com"]);
    expect(query.sql).toBe(
      'SELECT "id" FROM "SpeakerApplicant" WHERE lower(btrim("emailNorm", ?::text)) = ANY(?::text[])',
    );
    expect(query.values).toEqual([EMAIL_TRIM_CHARACTERS, ["ada_smith@example.com"]]);
  });
});

describe("findIdsMatchingVerifiedEmails (#2001)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.queryRaw.mockResolvedValue([{ id: "reg_1" }, { id: "reg_2" }]);
  });

  it("normalizes and de-duplicates before binding, and returns the matched ids", async () => {
    await expect(
      findIdsMatchingVerifiedEmails("registration", [
        " Ada@Example.COM ",
        "ada@example.com",
        "not-an-email",
        "",
      ]),
    ).resolves.toEqual(["reg_1", "reg_2"]);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(1);
    const query = mocks.queryRaw.mock.calls[0]?.[0] as { values: unknown[] };
    expect(query.values).toEqual([EMAIL_TRIM_CHARACTERS, ["ada@example.com"]]);
  });

  it("never queries without a usable email", async () => {
    await expect(
      findIdsMatchingVerifiedEmails("registration", []),
    ).resolves.toEqual([]);
    await expect(
      findIdsMatchingVerifiedEmails("cfpSubmission", ["  ", "nope"]),
    ).resolves.toEqual([]);
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  });
});

describe("no ILIKE email matching in the #2001 claim and profile code", () => {
  it.each([
    "src/lib/identity/verified-emails.ts",
    "src/lib/identity/verified-email-match.ts",
    "src/lib/registration-claim.ts",
    "src/lib/cfp-submission-claim.ts",
    "src/lib/profile-found-records.ts",
    "src/app/(public)/profile/[[...user-profile]]/page.tsx",
    "src/lib/speaker-account-link.ts",
    "src/app/(admin)/organizer/events/[slug]/schedule/actions.ts",
  ])("%s has no case-insensitive Prisma email filter", (file) => {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    expect(source).not.toMatch(/mode:\s*["']insensitive["']/);
    expect(source).not.toMatch(/\bemailEqualsAnyFilters\b/);
  });
});
