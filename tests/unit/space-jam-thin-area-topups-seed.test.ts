/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1798 Phase E — thin-area top-ups: extra discount codes and volunteer/
 * vendor volume on AI Space Jam, plus completed-event check-in volume on
 * Orbital Summit 2026. Source-contract only (readFileSync) — seed scripts
 * are operator-run and must not execute against a database here.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const SPACE_JAM = join(ROOT, "scripts", "seed-ai-space-jam.ts");
const ORBITAL = join(ROOT, "scripts", "seed-orbital-summit-2026.ts");
const spaceJam = readFileSync(SPACE_JAM, "utf8");
const orbital = readFileSync(ORBITAL, "utf8");

function sliceConst(src: string, marker: string): string {
  const start = src.indexOf(marker);
  if (start < 0) return "";
  const end = src.indexOf("];", start);
  return end >= 0 ? src.slice(start, end + 2) : "";
}

describe("AI Space Jam discount-code top-ups (#1798)", () => {
  const codeCreates = [
    ...spaceJam.matchAll(
      /prisma\.discountCode\.create\(\{\s*data:\s*\{([\s\S]*?)\},?\s*\}\)/g,
    ),
  ].map((m) => m[1]!);

  it("seeds at least four discount codes with mixed percent and amount types", () => {
    expect(spaceJam).toMatch(/prisma\.discountCode\.deleteMany/);
    expect(codeCreates.length).toBeGreaterThanOrEqual(4);
    const percents = codeCreates.filter((block) =>
      /discountPercent:\s*\d+/.test(block),
    );
    const amounts = codeCreates.filter((block) =>
      /discountAmount:\s*[\d_]+/.test(block),
    );
    expect(percents.length).toBeGreaterThanOrEqual(2);
    expect(amounts.length).toBeGreaterThanOrEqual(2);
  });

  it("keeps the original two codes and links each new code to counting-status registrations", () => {
    expect(spaceJam).toContain('code: "AISPACEJAM25"');
    expect(spaceJam).toContain('code: "AGENTCREW50"');

    const regsBlock = sliceConst(spaceJam, "const REGISTRATIONS:");
    const arrayBody = regsBlock.slice(regsBlock.indexOf("= ["));
    const countingStatuses = new Set([
      "CONFIRMED",
      "CHECKED_IN",
      "GROUP_RESERVED",
    ]);
    const newCodes = ["COMMUNITY15", "TEAMORBIT75", "CREWLIMIT10"] as const;

    const linkedByCode: Record<(typeof newCodes)[number], number> = {
      COMMUNITY15: 0,
      TEAMORBIT75: 0,
      CREWLIMIT10: 0,
    };
    for (const entry of arrayBody.split(/firstName:\s*"/).slice(1)) {
      const code = entry.match(/discountCode:\s*"([^"]+)"/)?.[1];
      if (code !== "COMMUNITY15" && code !== "TEAMORBIT75" && code !== "CREWLIMIT10") {
        continue;
      }
      const status = entry.match(/status:\s*"([^"]+)"/)?.[1] ?? "CONFIRMED";
      expect(countingStatuses.has(status)).toBe(true);
      linkedByCode[code] += 1;
    }

    for (const code of newCodes) {
      expect(linkedByCode[code]).toBeGreaterThanOrEqual(3);
      expect(spaceJam).toMatch(
        new RegExp(
          `code:\\s*"${code}"[\\s\\S]*?uses:\\s*countingRedemptions\\("${code}"\\)`,
        ),
      );
    }

    const crewCreate = codeCreates.find((block) =>
      /code:\s*"CREWLIMIT10"/.test(block),
    );
    expect(crewCreate).toBeDefined();
    const crewMax = Number(crewCreate!.match(/maxUses:\s*(\d+)/)?.[1]);
    expect(crewMax).toBeGreaterThan(linkedByCode.CREWLIMIT10);
    expect(crewCreate!).toMatch(/expiresAt:/);

    const regCreate = spaceJam.match(
      /prisma\.registration\.create\(\{\s*data:\s*\{([\s\S]*?)\},?\s*\}\)/,
    )?.[1] ?? "";
    expect(regCreate).toMatch(/discountCodeId/);
    expect(spaceJam).toMatch(/discountCodeId:\s*discountCodeId/);
    expect(spaceJam).toMatch(
      /linkedDiscount = discountByCode\.get\(r\.discountCode\)/,
    );
  });
});

describe("AI Space Jam volunteer and vendor volume (#1798)", () => {
  const needsBlock = sliceConst(spaceJam, "const VOLUNTEER_NEEDS:");
  const needsArray = needsBlock.slice(needsBlock.indexOf("= ["));
  const vendorsBlock = sliceConst(spaceJam, "const VENDORS:");
  const vendorNames = [
    ...vendorsBlock.matchAll(/name:\s*"([^"]+)"/g),
  ].map((m) => m[1]!);
  const signupStatuses = [
    ...needsArray.matchAll(/status:\s*"(SIGNED_UP|CONFIRMED|CANCELLED)"/g),
  ].map((m) => m[1]!);

  it("seeds volunteer signups across every existing need with mixed status", () => {
    expect(spaceJam).toMatch(/prisma\.volunteerSignup\.deleteMany/);
    expect(signupStatuses.length).toBeGreaterThanOrEqual(4);
    expect(signupStatuses).toContain("CONFIRMED");
    expect(signupStatuses).toContain("SIGNED_UP");
    expect(needsBlock).toContain("Agent Check-in Crew");
    expect(needsBlock).toContain("Workshop Lab Runners");
    expect(needsBlock).toContain("Expo Floor Rovers");
    expect(needsBlock).toContain("Pip Nova");
    expect(spaceJam).toMatch(/for \(const s of v\.signups\)/);
  });

  it("adds structured vendors beyond the original expense-linked catalog", () => {
    expect(spaceJam).toMatch(/prisma\.vendor\.deleteMany/);
    expect(vendorNames.length).toBeGreaterThanOrEqual(15);
    expect(vendorNames).toContain("Helios Captioning Co.");
    expect(vendorNames).toContain("Aperture Drift Studio");
    expect(vendorsBlock).toMatch(/contactEmail:\s*"[^"]+\.demo"/);
  });
});

describe("Orbital Summit completed-event check-in volume (#1798)", () => {
  const regsBlock = sliceConst(orbital, "const ORBITAL_REGISTRATIONS:");
  const arrayBody = regsBlock.slice(regsBlock.indexOf("= ["));
  const statuses = [
    ...arrayBody.matchAll(/status:\s*"(CHECKED_IN|CONFIRMED)"/g),
  ].map((m) => m[1]!);
  const checkedIn = statuses.filter((s) => s === "CHECKED_IN");

  it("puts check-in volume on the COMPLETED event, not the upcoming one", () => {
    expect(orbital).toContain("const ORBITAL_REGISTRATIONS:");
    expect(orbital).toMatch(/prisma\.registration\.create/);
    expect(orbital).toMatch(/prisma\.registration\.deleteMany/);
    expect(orbital).toMatch(/checkInAt:\s*r\.checkInAt/);
    expect(checkedIn.length).toBeGreaterThanOrEqual(8);
    expect(checkedIn.length).toBeLessThanOrEqual(12);
    expect(statuses.length).toBeGreaterThan(checkedIn.length);
  });

  it("sets checkInAt on checked-in rows and leaves no-shows unscanned", () => {
    const entries = arrayBody.split(/status:\s*"/);
    const checkedInBlocks = entries.filter((block) =>
      block.startsWith("CHECKED_IN"),
    );
    const confirmedBlocks = entries.filter((block) =>
      block.startsWith("CONFIRMED"),
    );
    expect(checkedInBlocks.length).toBe(checkedIn.length);
    for (const block of checkedInBlocks) {
      expect(block).toMatch(/checkInAt:\s*utc\(DAY1,/);
    }
    expect(confirmedBlocks.length).toBeGreaterThanOrEqual(1);
    for (const block of confirmedBlocks) {
      expect(block).toMatch(/checkInAt:\s*null/);
    }
  });
});
