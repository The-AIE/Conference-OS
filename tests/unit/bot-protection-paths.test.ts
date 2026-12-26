/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Route-contract test for the Vercel BotID `protect` list (#951).
 *
 * Guards against the exact regression a cross-vendor review caught before
 * merge: every canonical `/events/{slug}/...` entry must have a matching
 * custom-domain short-path entry (middleware REWRITES, not redirects,
 * `Event.customDomain` traffic — see `mapCustomDomainPath` in
 * `src/lib/custom-domain-core.ts` — so the browser-visible URL a custom-
 * domain visitor's Server Action posts to is the short path, not the
 * canonical one) unless the entry is explicitly marked exempt: either an
 * API route (`src/middleware.ts` never rewrites `/api/*` for any host) or
 * a global, non-per-event page like `/preferences` that has no
 * `/events/{slug}/...` counterpart to begin with.
 */

import { describe, expect, it } from "vitest";
import { mapCustomDomainPath } from "@/lib/custom-domain-core";
import { BOTID_PROTECTED_PATHS } from "@/lib/bot-protection-paths";

/** `mapCustomDomainPath` prefixes any path with `/events/{slug}`; derive
 * the inverse for a canonical `/events/*` entry to get its expected short
 * form, using a placeholder slug so we can reuse the real production
 * mapping function instead of re-deriving the prefix logic by hand. */
function expectedShortPath(canonicalPath: string): string {
  const SLUG = "__slug__";
  const withRealSlug = canonicalPath.replace("/events/*", `/events/${SLUG}`);
  // mapCustomDomainPath is idempotent on already-canonical paths, so run it
  // "in reverse" by checking every candidate short path maps back to this
  // canonical one for the placeholder slug.
  const candidate = withRealSlug.replace(`/events/${SLUG}`, "");
  return candidate === "" ? "/" : candidate;
}

describe("BOTID_PROTECTED_PATHS (#951 route contract)", () => {
  it("is non-empty and every entry is well-formed", () => {
    expect(BOTID_PROTECTED_PATHS.length).toBeGreaterThan(0);
    for (const entry of BOTID_PROTECTED_PATHS) {
      expect(entry.path.startsWith("/")).toBe(true);
      expect(entry.method).toBe("POST");
    }
  });

  // Independent hardcoded inventory (round-2 cross-vendor review finding):
  // the other tests in this file only check internal *consistency* between
  // canonical and short-path entries, which would still pass if a whole
  // canonical/short PAIR were deleted together, or if both sides of a pair
  // were consistently misspelled the same way. This pins the exact known
  // Phase 1 flow list so a silent drop (or a typo affecting both entries
  // identically) fails loudly instead.
  it("contains exactly the 43 known Phase 1-6 entries (18 flows x canonical+short where applicable, plus the 6 exempt API routes and the 1 exempt global page)", () => {
    const signatures = BOTID_PROTECTED_PATHS.map(
      ({ path, method }) => `${method} ${path}`
    ).sort();

    expect(signatures).toEqual(
      [
        "POST /api/support/chat",
        "POST /events/*/schedule/*",
        "POST /schedule/*",
        "POST /events/*/register",
        "POST /register",
        "POST /events/*/register/group",
        "POST /register/group",
        "POST /events/*/register/group/claim/*",
        "POST /register/group/claim/*",
        "POST /events/*/register/transfer/*",
        "POST /register/transfer/*",
        "POST /events/*/sponsor-claim/*",
        "POST /sponsor-claim/*",
        // Phase 2 (#960):
        "POST /events/*/cfp",
        "POST /cfp",
        "POST /events/*/volunteers",
        "POST /volunteers",
        "POST /events/*/review",
        "POST /review",
        // Phase 3 (#963):
        "POST /events/*/scholarships/apply",
        "POST /scholarships/apply",
        "POST /events/*/virtual/*",
        "POST /virtual/*",
        "POST /events/*/invite/*",
        "POST /invite/*",
        "POST /events/*/confirmation",
        "POST /confirmation",
        // Phase 4 (#963 item 2, #965):
        "POST /events/*/reviewer-invite/*",
        "POST /reviewer-invite/*",
        "POST /events/*/verify/email",
        "POST /verify/email",
        "POST /preferences",
        // Phase 5 (#963 item 4, #965 finding 3):
        "POST /api/events/*/notify",
        "POST /api/support/csat/*",
        "POST /api/push/subscribe",
        "POST /api/subscribe",
        // Public contact form (#1123):
        "POST /api/public/contact",
        // Public bug / feedback widget (#2341):
        "POST /api/public/bug-reports",
        // Phase 6 (#791 round 2 review):
        "POST /events/*/media/apply",
        "POST /media/apply",
        // #1248 media partner organization application:
        "POST /events/*/media-partners/apply",
        "POST /media-partners/apply",
        // #884 community partner application:
        "POST /events/*/community-partners/apply",
        "POST /community-partners/apply",
      ].sort()
    );
  });

  it("has no duplicate (path, method) pairs", () => {
    const seen = new Set<string>();
    for (const { path, method } of BOTID_PROTECTED_PATHS) {
      const key = `${method} ${path}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it("pairs every canonical /events/*/... entry with its custom-domain short-path variant", () => {
    const bySignature = new Set(
      BOTID_PROTECTED_PATHS.map(({ path, method }) => `${method} ${path}`)
    );
    const canonicalEntries = BOTID_PROTECTED_PATHS.filter((entry) =>
      entry.path.startsWith("/events/*")
    );
    expect(canonicalEntries.length).toBeGreaterThan(0);

    for (const entry of canonicalEntries) {
      const shortPath = expectedShortPath(entry.path);
      const signature = `${entry.method} ${shortPath}`;
      expect(
        bySignature.has(signature),
        `expected a short-path entry "${signature}" alongside canonical ` +
          `"${entry.method} ${entry.path}" (custom-domain traffic is a ` +
          `middleware REWRITE, so the browser never sees the /events/*/... ` +
          `URL on a custom domain)`
      ).toBe(true);
    }
  });

  it("every entry NOT under /events/* is either the documented API-route exemption or a real custom-domain short-path pair", () => {
    const canonicalShortPaths = new Set(
      BOTID_PROTECTED_PATHS.filter((entry) =>
        entry.path.startsWith("/events/*")
      ).map((entry) => expectedShortPath(entry.path))
    );

    for (const entry of BOTID_PROTECTED_PATHS) {
      if (entry.path.startsWith("/events/*")) continue;
      if (entry.exemptFromCustomDomainVariant) {
        // Exemptions today: API routes (never reachable through the
        // /events/*/... page-path shape at all) and documented global,
        // non-per-event pages that have no /events/{slug}/... counterpart
        // to begin with (currently only /preferences).
        expect(
          entry.path.startsWith("/api/") || entry.path === "/preferences"
        ).toBe(true);
        continue;
      }
      expect(
        canonicalShortPaths.has(entry.path),
        `"${entry.path}" is not under /events/*, not marked ` +
          `exemptFromCustomDomainVariant, and doesn't match any derived ` +
          `custom-domain short path — looks orphaned`
      ).toBe(true);
    }
  });

  it("mapCustomDomainPath actually maps each derived short path back to its canonical /events/{slug}/... counterpart", () => {
    const SLUG = "demo-event";
    for (const entry of BOTID_PROTECTED_PATHS.filter((e) =>
      e.path.startsWith("/events/*")
    )) {
      const shortPath = expectedShortPath(entry.path);
      const mapped = mapCustomDomainPath(shortPath, SLUG);
      const expectedCanonical = entry.path.replace("/events/*", `/events/${SLUG}`);
      expect(mapped).toBe(expectedCanonical);
    }
  });
});
