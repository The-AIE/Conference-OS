/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The-AIE/Conference-OS#363 — getWebinarCsvTargetFieldOptions is intentionally
 * public. It returns the same static column labels the organizer CSV panel
 * inlines. It must not read or write, and it must not grow a per-person field.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];

function recordingModel(model: string) {
  return new Proxy(
    {},
    {
      get(_target, method) {
        if (typeof method !== "string") return undefined;
        return vi.fn(async () => {
          calls.push(`${model}.${method}`);
          return [];
        });
      },
    },
  );
}

vi.mock("@/lib/db", () => ({
  prisma: new Proxy(
    {},
    {
      get(_target, model) {
        if (typeof model !== "string" || model === "then") return undefined;
        return recordingModel(model);
      },
    },
  ),
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import { getWebinarCsvTargetFieldOptions } from "../../src/app/(admin)/organizer/events/[slug]/virtual/csv-import-actions";

const ALLOWED_FIELDS = ["label", "value"] as const;
const EXPECTED = [
  { value: "email", label: "Email" },
  { value: "firstName", label: "First name" },
  { value: "lastName", label: "Last name" },
  { value: "organization", label: "Organization" },
  { value: "fullName", label: "Full name (split)" },
  { value: "ignore", label: "Ignore" },
] as const;

const PER_PERSON_MODELS = new Set([
  "user",
  "registration",
  "attendee",
  "speaker",
  "volunteerProfile",
  "volunteerApplication",
  "volunteerSignup",
  "eulaAcceptance",
  "dataSubjectRequest",
  "sponsorBenefitStatus",
]);

const WRITE_METHODS = [
  "create",
  "createMany",
  "update",
  "updateMany",
  "upsert",
  "delete",
  "deleteMany",
];

describe("getWebinarCsvTargetFieldOptions public catalog (#363)", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("returns only the static column labels and touches no database model", async () => {
    const result = await getWebinarCsvTargetFieldOptions();

    expect(result).toEqual(EXPECTED);
    for (const row of result) {
      expect(Object.keys(row).sort()).toEqual([...ALLOWED_FIELDS]);
    }
    expect(calls).toEqual([]);
    const perPersonOrWrite = calls.filter((call) => {
      const [model, method] = call.split(".");
      return PER_PERSON_MODELS.has(model!) || WRITE_METHODS.includes(method!);
    });
    expect(perPersonOrWrite).toEqual([]);
  });

  it("is marked public for the organizer virtual CSV import panel", () => {
    const source = readFileSync(
      join(
        process.cwd(),
        "src/app/(admin)/organizer/events/[slug]/virtual/csv-import-actions.ts",
      ),
      "utf8",
    );
    const marker = source
      .slice(0, source.indexOf("export async function getWebinarCsvTargetFieldOptions"))
      .split("\n")
      .at(-2);
    expect(marker).toMatch(
      /^\/\/ server-action-guard: public — \S/,
    );
    expect(marker).toContain("webinar-csv-import-panel.tsx");
    expect(marker).toContain("reads no row");
    expect(marker).toContain("writes nothing");
  });
});
