/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure step/slug/date logic for the first-run setup wizard (#28).
 * Dependency-free — see src/lib/setup/first-run.ts's own header comment.
 */

import { describe, expect, it } from "vitest";
import {
  buildSlugCandidates,
  computeFirstRunStep,
  defaultEventEndDate,
  shouldRedirectAwayFromWizard,
  STARTER_FEATURE_FLAGS,
} from "@/lib/setup/first-run";
import { FEATURE_FLAGS } from "@/lib/event-features";

describe("computeFirstRunStep", () => {
  it("starts at org identity on a completely fresh install", () => {
    expect(
      computeFirstRunStep({ adminExists: false, hasOrgIdentity: false, eventCount: 0 })
    ).toBe("org");
  });

  it("moves to admin once org identity is set but no admin exists", () => {
    expect(
      computeFirstRunStep({ adminExists: false, hasOrgIdentity: true, eventCount: 0 })
    ).toBe("admin");
  });

  it("moves to event once admin exists but there is no event yet", () => {
    expect(
      computeFirstRunStep({ adminExists: true, hasOrgIdentity: true, eventCount: 0 })
    ).toBe("event");
  });

  it("is complete once org identity, admin, and at least one event all exist", () => {
    expect(
      computeFirstRunStep({ adminExists: true, hasOrgIdentity: true, eventCount: 1 })
    ).toBe("complete");
  });

  it("org identity takes priority even if an admin/event already exist (defensive: should not happen via the wizard, but a hand-edited DB should still resolve to something sane)", () => {
    expect(
      computeFirstRunStep({ adminExists: true, hasOrgIdentity: false, eventCount: 3 })
    ).toBe("org");
  });

  it("admin takes priority over event count when org identity is set", () => {
    expect(
      computeFirstRunStep({ adminExists: false, hasOrgIdentity: true, eventCount: 5 })
    ).toBe("admin");
  });
});

describe("defaultEventEndDate", () => {
  it("returns exactly one day after the start date", () => {
    const start = new Date("2027-03-01T00:00:00.000Z");
    const end = defaultEventEndDate(start);
    expect(end.getTime() - start.getTime()).toBe(24 * 60 * 60 * 1000);
  });

  it("does not mutate the input date", () => {
    const start = new Date("2027-03-01T00:00:00.000Z");
    const startCopy = start.getTime();
    defaultEventEndDate(start);
    expect(start.getTime()).toBe(startCopy);
  });
});

describe("buildSlugCandidates", () => {
  it("returns the base slug first", () => {
    expect(buildSlugCandidates("space-jam-2027")[0]).toBe("space-jam-2027");
  });

  it("returns deterministic, strictly increasing numeric suffixes after the base", () => {
    const candidates = buildSlugCandidates("space-jam-2027", 4);
    expect(candidates).toEqual([
      "space-jam-2027",
      "space-jam-2027-2",
      "space-jam-2027-3",
      "space-jam-2027-4",
    ]);
  });

  it("respects the max count", () => {
    expect(buildSlugCandidates("x", 3)).toHaveLength(3);
  });

  it("falls back to a non-empty base slug rather than producing an empty/invalid candidate", () => {
    expect(buildSlugCandidates("", 1)).toEqual(["event"]);
  });
});

describe("STARTER_FEATURE_FLAGS", () => {
  it("only offers flags that are real, known FEATURE_FLAGS keys", () => {
    for (const entry of STARTER_FEATURE_FLAGS) {
      expect(FEATURE_FLAGS).toContain(entry.flag);
    }
  });

  it("has no duplicate flags", () => {
    const flags = STARTER_FEATURE_FLAGS.map((f) => f.flag);
    expect(new Set(flags).size).toBe(flags.length);
  });

  it("is a strict subset, not the full flag list — several flags are venue/format-specific and deliberately excluded from first-run", () => {
    expect(STARTER_FEATURE_FLAGS.length).toBeLessThan(FEATURE_FLAGS.length);
  });
});

describe("shouldRedirectAwayFromWizard", () => {
  // The setup-client.tsx's advanceFromServer() re-fetches a fresh step
  // after the org and admin steps succeed, and uses this exact boundary to
  // decide "redirect away, nothing left to do" vs "show this step" — this
  // is what makes an admin-already-exists-only-org-was-missing session
  // skip straight past the (redundant) admin-claim screen, and an
  // event-already-exists-only-admin-was-missing session skip straight
  // past the (would-be-duplicate) event-creation screen, instead of
  // blindly advancing to "the next step in the issue's listed order."
  it("redirects only once the server reports nothing left to do", () => {
    expect(shouldRedirectAwayFromWizard("complete")).toBe(true);
  });

  it("does not redirect for any step still requiring wizard input", () => {
    expect(shouldRedirectAwayFromWizard("org")).toBe(false);
    expect(shouldRedirectAwayFromWizard("admin")).toBe(false);
    expect(shouldRedirectAwayFromWizard("event")).toBe(false);
  });
});
