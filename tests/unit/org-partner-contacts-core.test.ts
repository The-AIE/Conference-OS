/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  ONLY_CONTACT_DELETE_ERROR,
  decideIsPrimaryOnCreate,
  evaluatePrimaryDeletion,
  findDuplicateEmailWarning,
  normalizeContactEmail,
  parseOrgPartnerContactInput,
  planEmbeddedPrimaryContact,
  planOrgPartnerContactBackfill,
  primarySlotFields,
  resolvePrimaryContact,
} from "../../src/lib/org-partner-contacts-core";

describe("org-partner-contacts-core (#1221)", () => {
  describe("normalizeContactEmail", () => {
    it("lowercases and trims a valid address", () => {
      expect(normalizeContactEmail("  Ada@Example.COM ")).toBe(
        "ada@example.com"
      );
    });

    it("rejects missing or malformed addresses", () => {
      expect(normalizeContactEmail("")).toBeNull();
      expect(normalizeContactEmail("not-an-email")).toBeNull();
      expect(normalizeContactEmail(null)).toBeNull();
    });
  });

  describe("primary slots", () => {
    it("stores the parent id only when the row is primary", () => {
      expect(
        primarySlotFields({ kind: "sponsor", id: "s1" }, true)
      ).toEqual({ sponsorPrimaryFor: "s1", affiliatePrimaryFor: null });
      expect(
        primarySlotFields({ kind: "partner", id: "p1" }, true)
      ).toEqual({ sponsorPrimaryFor: null, affiliatePrimaryFor: "p1" });
      expect(
        primarySlotFields({ kind: "sponsor", id: "s1" }, false)
      ).toEqual({ sponsorPrimaryFor: null, affiliatePrimaryFor: null });
    });
  });

  describe("exactly-one-primary enforcement", () => {
    it("forces the first contact to be primary even if the caller did not ask", () => {
      expect(decideIsPrimaryOnCreate(0, false)).toBe(true);
      expect(decideIsPrimaryOnCreate(0, true)).toBe(true);
    });

    it("honors the requested flag once a parent already has contacts", () => {
      expect(decideIsPrimaryOnCreate(2, false)).toBe(false);
      expect(decideIsPrimaryOnCreate(2, true)).toBe(true);
    });

    it("blocks deleting the last remaining (primary) contact", () => {
      expect(evaluatePrimaryDeletion([])).toEqual({
        ok: false,
        error: ONLY_CONTACT_DELETE_ERROR,
      });
    });

    it("promotes the oldest remaining sibling when the primary is deleted", () => {
      const decision = evaluatePrimaryDeletion([
        { id: "newer", createdAt: "2026-08-15T12:00:00.000Z" },
        { id: "older", createdAt: "2026-08-01T12:00:00.000Z" },
      ]);
      expect(decision).toEqual({ ok: true, promoteId: "older" });
    });

    it("breaks createdAt ties with id so promotion is deterministic", () => {
      const stamp = "2026-08-15T00:00:00.000Z";
      expect(
        evaluatePrimaryDeletion([
          { id: "b", createdAt: stamp },
          { id: "a", createdAt: stamp },
        ])
      ).toEqual({ ok: true, promoteId: "a" });
    });
  });

  describe("duplicate-email warning (not a hard block)", () => {
    it("warns when another contact on the parent already uses the email", () => {
      const warning = findDuplicateEmailWarning(
        ["ada@example.com", "other@example.com"],
        "Ada@Example.com"
      );
      expect(warning).toMatch(/already uses ada@example.com/i);
    });

    it("does not warn on a unique email or when editing the same address", () => {
      expect(
        findDuplicateEmailWarning(["ada@example.com"], "new@example.com")
      ).toBeNull();
      expect(
        findDuplicateEmailWarning(["ada@example.com"], "Ada@Example.com", {
          ignoreNormalized: "ada@example.com",
        })
      ).toBeNull();
    });
  });

  describe("resolvePrimaryContact dual-read", () => {
    it("prefers the primary row over embedded columns", () => {
      expect(
        resolvePrimaryContact(
          [
            { name: "Old", email: "old@example.com", isPrimary: false },
            { name: "New", email: "new@example.com", isPrimary: true },
          ],
          { name: "Embedded", email: "embedded@example.com" }
        )
      ).toEqual({ name: "New", email: "new@example.com" });
    });

    it("falls back to embedded columns when the parent has zero contacts", () => {
      expect(
        resolvePrimaryContact([], {
          name: "Embedded",
          email: "embedded@example.com",
        })
      ).toEqual({ name: "Embedded", email: "embedded@example.com" });
      expect(
        resolvePrimaryContact(undefined, {
          name: "Embedded",
          email: "embedded@example.com",
        })
      ).toEqual({ name: "Embedded", email: "embedded@example.com" });
    });
  });

  describe("backfill planner", () => {
    it("plans one primary per parent from embedded fields", () => {
      const plans = planOrgPartnerContactBackfill({
        sponsors: [
          {
            id: "s1",
            companyName: "Acme",
            contactName: "Ada Lovelace",
            contactEmail: "Ada@Acme.com",
            existingContactCount: 0,
          },
        ],
        partners: [
          {
            id: "p1",
            name: "Meetup",
            contactName: "Grace",
            contactEmail: "grace@meetup.org",
            existingContactCount: 0,
          },
        ],
      });
      expect(plans).toHaveLength(2);
      expect(plans[0]).toMatchObject({
        parent: { kind: "sponsor", id: "s1" },
        name: "Ada Lovelace",
        email: "ada@acme.com",
        isPrimary: true,
        sponsorPrimaryFor: "s1",
      });
      expect(plans[1]).toMatchObject({
        parent: { kind: "partner", id: "p1" },
        email: "grace@meetup.org",
        affiliatePrimaryFor: "p1",
      });
    });

    it("is idempotent — skips parents that already have a contact row", () => {
      expect(
        planEmbeddedPrimaryContact({
          parent: { kind: "sponsor", id: "s1" },
          name: "Ada",
          email: "ada@acme.com",
          fallbackName: "Acme",
          existingContactCount: 1,
        })
      ).toBeNull();
    });

    it("skips parents with no usable email (zero-contact remains valid)", () => {
      expect(
        planEmbeddedPrimaryContact({
          parent: { kind: "partner", id: "p1" },
          name: "Meetup",
          email: "",
          fallbackName: "Meetup",
          existingContactCount: 0,
        })
      ).toBeNull();
    });

    it("uses the company/org name when the embedded contact name is blank", () => {
      const plan = planEmbeddedPrimaryContact({
        parent: { kind: "sponsor", id: "s1" },
        name: "  ",
        email: "ops@acme.com",
        fallbackName: "Acme Corp",
        existingContactCount: 0,
      });
      expect(plan?.name).toBe("Acme Corp");
    });
  });

  describe("parseOrgPartnerContactInput", () => {
    it("requires name and a valid email", () => {
      expect(parseOrgPartnerContactInput({ name: "", email: "a@b.com" }).ok).toBe(
        false
      );
      expect(parseOrgPartnerContactInput({ name: "Ada", email: "nope" }).ok).toBe(
        false
      );
    });

    it("normalizes role and email on success", () => {
      const parsed = parseOrgPartnerContactInput({
        name: " Ada ",
        email: "Ada@Acme.com",
        role: "billing",
        isPrimary: true,
      });
      expect(parsed).toEqual({
        ok: true,
        value: {
          name: "Ada",
          email: "ada@acme.com",
          role: "BILLING",
          isPrimary: true,
        },
      });
    });
  });
});
