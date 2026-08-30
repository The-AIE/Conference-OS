/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Unit tests for scripts/seed-demo.ts (issue #282).
 *
 * Pure fixture + guard assertions — no database required.
 * (a) prod-guard refuses the production Neon host
 * (b) fixture set covers all non-admin roles + all ticket tiers
 * (c) no administrator is created / seeded
 */

import { describe, expect, it, vi } from "vitest";
import {
  DEMO_CFP_SUBMISSIONS,
  DEMO_EMAIL_DOMAIN,
  DEMO_EVENT_MEMBERS,
  DEMO_EVENT_REVIEWS,
  DEMO_EVENT_SLUG,
  DEMO_PERSONAS,
  DEMO_SCHOLARSHIPS,
  DEMO_TICKET_TYPES,
  NON_ADMIN_ROLES,
  PRODUCTION_HOST_MARKER,
  SEEDS_ADMINISTRATOR,
  TICKET_TIERS,
  assertNotProductionDatabase,
  isForbiddenProductionHost,
  type DemoRole,
  type TicketTier,
} from "../../scripts/seed-demo";

// Same host fragment prisma/seed.ts refuses (B-5).
const PROD_URL = `postgresql://user:pass@${PRODUCTION_HOST_MARKER}-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`;
const DEV_URL =
  "postgresql://user:pass@ep-little-sound-avxpucoh-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require";
const DEMO_PROD_URL =
  "postgresql://u:p@ep-divine-mud-aub01pjx-pooler.us-east-2.aws.neon.tech/db";
const HOST_REDIRECT_URL =
  "postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech/conferenceos?sslmode=require&host=ep-noisy-wildflower-amb4t05z-pooler.us-east-2.aws.neon.tech";

describe("seed-demo prod-host guard (B-5)", () => {
  it("uses the same production host marker as prisma/seed.ts", () => {
    expect(PRODUCTION_HOST_MARKER).toBe("ep-noisy-wildflower-amb4t05z");
  });

  it("isForbiddenProductionHost refuses the prod host without SEED_FORCE", () => {
    expect(isForbiddenProductionHost(PROD_URL, undefined)).toBe(true);
    expect(isForbiddenProductionHost(PROD_URL, "")).toBe(true);
    expect(isForbiddenProductionHost(PROD_URL, "0")).toBe(true);
  });

  it("isForbiddenProductionHost allows prod only when SEED_FORCE=1", () => {
    expect(isForbiddenProductionHost(PROD_URL, "1")).toBe(false);
  });

  it("isForbiddenProductionHost allows non-prod hosts", () => {
    expect(isForbiddenProductionHost(DEV_URL, undefined)).toBe(false);
    expect(isForbiddenProductionHost(DEV_URL, "1")).toBe(false);
  });

  it("isForbiddenProductionHost tolerates missing/malformed URLs", () => {
    // Absent DATABASE_URL stays unblocked so Prisma can surface the
    // connection error. Present-but-unparseable cannot be proven safe.
    expect(isForbiddenProductionHost(undefined, undefined)).toBe(false);
    expect(isForbiddenProductionHost("not-a-url", undefined)).toBe(true);
  });

  it("isForbiddenProductionHost refuses demo production without SEED_FORCE (#1481)", () => {
    expect(isForbiddenProductionHost(DEMO_PROD_URL, undefined)).toBe(true);
    expect(isForbiddenProductionHost(DEMO_PROD_URL, "1")).toBe(false);
  });

  it("isForbiddenProductionHost refuses the ?host= production redirect (#1481)", () => {
    expect(isForbiddenProductionHost(HOST_REDIRECT_URL, undefined)).toBe(true);
    expect(isForbiddenProductionHost(HOST_REDIRECT_URL, "1")).toBe(false);
  });

  it("assertNotProductionDatabase exits(1) on prod host", () => {
    const exitFn = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    assertNotProductionDatabase(PROD_URL, undefined, exitFn);
    expect(exitFn).toHaveBeenCalledWith(1);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("assertNotProductionDatabase does not exit on non-prod host", () => {
    const exitFn = vi.fn();
    assertNotProductionDatabase(DEV_URL, undefined, exitFn);
    expect(exitFn).not.toHaveBeenCalled();
  });

  it("assertNotProductionDatabase does not exit when SEED_FORCE=1 on prod", () => {
    const exitFn = vi.fn();
    assertNotProductionDatabase(PROD_URL, "1", exitFn);
    expect(exitFn).not.toHaveBeenCalled();
  });
});

describe("seed-demo ticket tier fixtures", () => {
  it("defines all required tiers: free, paid, comped, vendor", () => {
    expect([...TICKET_TIERS].sort()).toEqual(
      ["comped", "free", "paid", "vendor"].sort()
    );
    const tiers = new Set(DEMO_TICKET_TYPES.map((t) => t.tier));
    for (const tier of TICKET_TIERS) {
      expect(tiers.has(tier), `missing ticket tier fixture: ${tier}`).toBe(
        true
      );
    }
  });

  it("marks free tier as price 0 without comped/vendor flags", () => {
    const free = DEMO_TICKET_TYPES.find((t) => t.tier === "free");
    expect(free).toBeDefined();
    expect(free!.price).toBe(0);
    expect(free!.isComped).toBeFalsy();
    expect(free!.isVendor).toBeFalsy();
  });

  it("marks paid tier with price > 0", () => {
    const paid = DEMO_TICKET_TYPES.find((t) => t.tier === "paid");
    expect(paid).toBeDefined();
    expect(paid!.price).toBeGreaterThan(0);
  });

  it("marks comped tier with isComped and price 0", () => {
    const comped = DEMO_TICKET_TYPES.filter((t) => t.tier === "comped");
    expect(comped.length).toBeGreaterThan(0);
    for (const t of comped) {
      expect(t.isComped).toBe(true);
      expect(t.price).toBe(0);
    }
  });

  it("marks vendor tier with isVendor", () => {
    const vendor = DEMO_TICKET_TYPES.find((t) => t.tier === "vendor");
    expect(vendor).toBeDefined();
    expect(vendor!.isVendor).toBe(true);
  });
});

describe("seed-demo non-admin role fixtures", () => {
  it("covers every non-admin role: attendee, speaker, sponsor, reviewer, promoter, volunteer", () => {
    expect([...NON_ADMIN_ROLES].sort()).toEqual(
      [
        "attendee",
        "promoter",
        "reviewer",
        "speaker",
        "sponsor",
        "volunteer",
      ].sort()
    );
    const roles = new Set(DEMO_PERSONAS.map((p) => p.role));
    for (const role of NON_ADMIN_ROLES) {
      expect(roles.has(role), `missing persona for role: ${role}`).toBe(true);
    }
  });

  it("does not include administrator in NON_ADMIN_ROLES or personas", () => {
    expect((NON_ADMIN_ROLES as readonly string[]).includes("administrator")).toBe(
      false
    );
    expect((NON_ADMIN_ROLES as readonly string[]).includes("admin")).toBe(false);
    for (const p of DEMO_PERSONAS) {
      expect(p.role as string).not.toBe("administrator");
      expect(p.role as string).not.toBe("admin");
    }
  });

  it("SEEDS_ADMINISTRATOR is false (admin via first-run setup #28 only)", () => {
    expect(SEEDS_ADMINISTRATOR).toBe(false);
  });

  it("labels every persona email with @example.com", () => {
    for (const p of DEMO_PERSONAS) {
      expect(p.email.endsWith(`@${DEMO_EMAIL_DOMAIN}`)).toBe(true);
    }
    for (const c of DEMO_CFP_SUBMISSIONS) {
      expect(c.email.endsWith(`@${DEMO_EMAIL_DOMAIN}`)).toBe(true);
    }
    for (const s of DEMO_SCHOLARSHIPS) {
      expect(s.email.endsWith(`@${DEMO_EMAIL_DOMAIN}`)).toBe(true);
    }
    for (const m of DEMO_EVENT_MEMBERS) {
      expect(m.email.endsWith(`@${DEMO_EMAIL_DOMAIN}`)).toBe(true);
    }
  });

  it("uses a stable demo event slug", () => {
    expect(DEMO_EVENT_SLUG).toBe("conferenceos-demo");
  });

  it("includes representative registration states for attendees", () => {
    const statuses = new Set(
      DEMO_PERSONAS.filter((p) => p.registrationStatus).map(
        (p) => p.registrationStatus
      )
    );
    expect(statuses.has("CONFIRMED")).toBe(true);
    expect(statuses.has("PENDING")).toBe(true);
    expect(statuses.has("CHECKED_IN")).toBe(true);
    expect(statuses.has("CANCELLED")).toBe(true);
  });

  it("maps each non-admin role to the expected DB-side representation", () => {
    // Documented contract of the seeder — used by the implementation.
    const roleToDb: Record<DemoRole, string> = {
      attendee: "Registration",
      speaker: "Session + CfpSubmission + SessionSpeaker",
      sponsor: "Sponsor + EventSponsor",
      reviewer: "CfpReviewer",
      promoter: "PromoterReport",
      volunteer: "VolunteerNeed + VolunteerSignup",
    };
    for (const role of NON_ADMIN_ROLES) {
      expect(roleToDb[role]).toBeTruthy();
    }
  });

  it("covers ticket keys used by registrations against defined ticket fixtures", () => {
    const keys = new Set(DEMO_TICKET_TYPES.map((t) => t.key));
    for (const p of DEMO_PERSONAS) {
      if (p.ticketKey) {
        expect(keys.has(p.ticketKey), `unknown ticketKey ${p.ticketKey}`).toBe(
          true
        );
      }
    }
  });

  it("includes CFP and scholarship fixtures for representative states", () => {
    const cfpStatuses = new Set(DEMO_CFP_SUBMISSIONS.map((c) => c.status));
    expect(cfpStatuses.has("ACCEPTED")).toBe(true);
    expect(cfpStatuses.has("UNDER_REVIEW")).toBe(true);
    expect(cfpStatuses.has("DECLINED")).toBe(true);

    const schStatuses = new Set(DEMO_SCHOLARSHIPS.map((s) => s.status));
    expect(schStatuses.has("APPROVED")).toBe(true);
    expect(schStatuses.has("PENDING")).toBe(true);
    expect(schStatuses.has("DENIED")).toBe(true);
  });

  it("type-level: TicketTier union matches TICKET_TIERS constant", () => {
    // Compile-time contract; runtime mirrors the constant.
    const sample: TicketTier = "free";
    expect(TICKET_TIERS.includes(sample)).toBe(true);
  });
});

describe("seed-demo EventReview fixtures (#1730)", () => {
  it("seeds a non-uniform rating mix including scores below 5", () => {
    const ratings = new Set(DEMO_EVENT_REVIEWS.map((r) => r.rating));
    expect(ratings.has(5)).toBe(true);
    expect(ratings.has(4)).toBe(true);
    expect(ratings.has(3)).toBe(true);
    expect(ratings.has(2)).toBe(true);
  });

  it("highlights at least one review and leaves one PENDING for the queue", () => {
    expect(DEMO_EVENT_REVIEWS.some((r) => r.isHighlighted === true)).toBe(true);
    const pending = DEMO_EVENT_REVIEWS.filter((r) => r.status === "PENDING");
    expect(pending).toHaveLength(1);
    expect(pending[0]!.isHighlighted).toBeFalsy();
  });
});

describe("seed-demo EventMember fixtures (#1730)", () => {
  it("seeds OWNER, ADMIN, and REVIEWER grants with unique demo emails", () => {
    const roles = new Set(DEMO_EVENT_MEMBERS.map((m) => m.role));
    expect(roles.has("OWNER")).toBe(true);
    expect(roles.has("ADMIN")).toBe(true);
    expect(roles.has("REVIEWER")).toBe(true);
    expect(DEMO_EVENT_MEMBERS.length).toBeGreaterThanOrEqual(2);
    expect(DEMO_EVENT_MEMBERS.length).toBeLessThanOrEqual(4);

    const emails = DEMO_EVENT_MEMBERS.map((m) => m.email);
    expect(new Set(emails).size).toBe(emails.length);

    const occupied = new Set([
      ...DEMO_PERSONAS.map((p) => p.email),
      ...DEMO_CFP_SUBMISSIONS.map((c) => c.email),
      ...DEMO_SCHOLARSHIPS.map((s) => s.email),
    ]);
    for (const email of emails) {
      expect(occupied.has(email), `EventMember email collides: ${email}`).toBe(
        false,
      );
    }
  });
});
