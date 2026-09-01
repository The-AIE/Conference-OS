/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1798 Phase D — attendee directory + partner contacts on ai-space-jam.
 * Source-contract only: the seed is operator-run and is never executed here.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ATTENDEE_DIRECTORY_FLAG,
  isFeatureEnabled,
  mergeEventFeatures,
} from "../../src/lib/event-features";

const ROOT = join(__dirname, "..", "..");

function source(rel: string): string {
  return readFileSync(join(ROOT, rel), "utf8");
}

const seed = source("scripts/seed-ai-space-jam.ts");

function sliceConst(name: string): string {
  const start = seed.indexOf(`const ${name}`);
  if (start < 0) return "";
  const arrayStart = seed.indexOf("= [", start);
  if (arrayStart < 0) return "";
  let depth = 0;
  for (let i = arrayStart + 2; i < seed.length; i++) {
    const ch = seed[i];
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return seed.slice(start, i + 1);
    }
  }
  return "";
}

function parseObjects(block: string): string[] {
  const objects: string[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < block.length; i++) {
    const ch = block[i];
    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        objects.push(block.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return objects;
}

describe("AI Space Jam attendee directory seed (#1798)", () => {
  const profilesBlock = sliceConst("DIRECTORY_PROFILES");
  const profiles = parseObjects(profilesBlock).filter((obj) =>
    /email:\s*"/.test(obj)
  );
  const policies = profiles.map(
    (obj) => obj.match(/contactPolicy:\s*"(EVERYONE|MUTUAL_ONLY|NOBODY)"/)?.[1]
  );
  const emails = profiles.map((obj) => obj.match(/email:\s*"([^"]+)"/)?.[1]);
  const bios = profiles.map((obj) => obj.match(/bio:\s*"([^"]+)"/)?.[1]);

  it("enables attendee_directory on both event create and update without clobbering other flags", () => {
    expect(seed).toContain('mergeEventFeatures(null, { attendee_directory: true })');
    expect(seed).toContain("mergeEventFeatures(event.features, {");
    expect(seed).toContain("attendee_directory: true");
    expect(seed).toContain("directoryProfile.deleteMany");
  });

  it("seeds 8–12 visible DirectoryProfile rows covering every contact policy", () => {
    expect(profiles.length).toBeGreaterThanOrEqual(8);
    expect(profiles.length).toBeLessThanOrEqual(12);
    expect(new Set(policies)).toEqual(
      new Set(["EVERYONE", "MUTUAL_ONLY", "NOBODY"])
    );
    expect(seed).toContain("visible: true");
    expect(seed).toContain("prisma.directoryProfile.create");
  });

  it("attaches profiles to existing registrations by email, not new attendees", () => {
    const registrationsBlock = sliceConst("REGISTRATIONS");
    const registrationEmails = new Set(
      [...registrationsBlock.matchAll(/email:\s*"([^"]+)"/g)].map((m) => m[1])
    );
    expect(emails.length).toBe(profiles.length);
    for (const email of emails) {
      expect(email).toBeTruthy();
      expect(registrationEmails.has(email!)).toBe(true);
    }
    expect(new Set(emails).size).toBe(emails.length);
  });

  it("uses unique bios rather than copy-pasted copy", () => {
    const defined = bios.filter((b): b is string => Boolean(b));
    expect(defined).toHaveLength(profiles.length);
    expect(new Set(defined).size).toBe(defined.length);
    for (const bio of defined) {
      expect(bio.length).toBeGreaterThan(40);
    }
  });

  it("would un-404 the public directory page once the flag is true", () => {
    const directoryPage = source(
      "src/app/(public)/events/[eventSlug]/directory/page.tsx"
    );
    expect(directoryPage).toContain("ATTENDEE_DIRECTORY_FLAG");
    expect(directoryPage).toContain("Off = 404, not a teaser");
    expect(directoryPage).toContain(
      "if (!isFeatureEnabled(event, ATTENDEE_DIRECTORY_FLAG))"
    );
    expect(directoryPage).toContain("notFound()");

    const enabled = mergeEventFeatures(null, { attendee_directory: true });
    expect(
      isFeatureEnabled({ features: enabled }, ATTENDEE_DIRECTORY_FLAG)
    ).toBe(true);
    expect(
      isFeatureEnabled({ features: {} }, ATTENDEE_DIRECTORY_FLAG)
    ).toBe(false);
  });
});

describe("AI Space Jam partner contacts seed (#1798)", () => {
  const contactsBlock = sliceConst("PARTNER_CONTACTS");
  const packs = parseObjects(contactsBlock).filter((obj) =>
    /companyName:\s*"/.test(obj)
  );

  it("seeds 3–4 sponsors with two contacts and exactly one primary each", () => {
    expect(packs.length).toBeGreaterThanOrEqual(3);
    expect(packs.length).toBeLessThanOrEqual(4);
    expect(seed).toContain("prisma.orgPartnerContact.create");
    expect(seed).toContain("orgPartnerContact.deleteMany");
    expect(seed).toContain("sponsorPrimaryFor");

    for (const pack of packs) {
      const primaryTrue = [...pack.matchAll(/isPrimary:\s*true/g)].length;
      const primaryFalse = [...pack.matchAll(/isPrimary:\s*false/g)].length;
      expect(primaryTrue, pack.slice(0, 80)).toBe(1);
      expect(primaryFalse, pack.slice(0, 80)).toBe(1);
    }
  });

  it("reuses each sponsor's existing fictional domain for contact emails", () => {
    const sponsorsBlock = sliceConst("SPONSORS");
    const websiteByCompany = new Map<string, string>();
    for (const obj of parseObjects(sponsorsBlock)) {
      const company = obj.match(/companyName:\s*"([^"]+)"/)?.[1];
      const website = obj.match(/website:\s*"([^"]+)"/)?.[1];
      if (company && website) websiteByCompany.set(company, website);
    }

    for (const pack of packs) {
      const company = pack.match(/companyName:\s*"([^"]+)"/)?.[1];
      expect(company).toBeTruthy();
      const website = websiteByCompany.get(company!);
      expect(website).toBeTruthy();
      const host = new URL(website!).hostname;
      const emails = [...pack.matchAll(/email:\s*"([^"]+)"/g)].map((m) => m[1]!);
      expect(emails.length).toBe(2);
      for (const email of emails) {
        expect(email.endsWith(`@${host}`)).toBe(true);
      }
    }
  });

  it("does not seed PartnerOnboardingInvite rows", () => {
    expect(seed).not.toMatch(/prisma\.partnerOnboardingInvite/i);
    expect(seed).not.toMatch(/partnerOnboardingInvite\.(create|createMany|upsert)/);
  });
});
