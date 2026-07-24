/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  bodiesRequiringLicenseIds,
  canMarketAsApprovedCredit,
  canPublishAsApprovedCredit,
  generateAttendeeCopy,
  isApprovalEvidenceCurrent,
  parseCeProgramInput,
  parseCeProgramRoleInput,
  parseCeProviderApprovalInput,
  preflightAllPass,
  runCePreflight,
  suggestedProgramStatus,
} from "../../src/lib/ce-readiness";

const now = new Date("2026-07-23T12:00:00.000Z");

describe("approval gates", () => {
  it("rejects marketing approved credit without current approval", () => {
    const gate = canMarketAsApprovedCredit(
      "NASBA",
      [{ body: "NASBA", status: "PLANNED" }],
      now
    );
    expect(gate.allowed).toBe(false);
    expect(gate.reason).toMatch(/approval/i);
  });

  it("allows approved unexpired evidence", () => {
    expect(
      isApprovalEvidenceCurrent(
        {
          body: "SHRM",
          status: "APPROVED",
          expiresAt: "2027-01-01T00:00:00.000Z",
        },
        now
      )
    ).toBe(true);
  });

  it("treats expired APPROVED as not current", () => {
    expect(
      isApprovalEvidenceCurrent(
        {
          body: "SHRM",
          status: "APPROVED",
          expiresAt: "2026-01-01T00:00:00.000Z",
        },
        now
      )
    ).toBe(false);
  });

  it("blocks self-report bodies from approved-credit marketing", () => {
    const gate = canMarketAsApprovedCredit("PMI", [], now);
    expect(gate.allowed).toBe(false);
    expect(gate.reason).toMatch(/self-report/i);
  });

  it("publish gate aggregates approval-gated bodies only", () => {
    const result = canPublishAsApprovedCredit(
      ["PMI", "NASBA"],
      [{ body: "NASBA", status: "APPLIED" }],
      now
    );
    expect(result.allowed).toBe(false);
    expect(result.blockers.length).toBe(1);
  });
});

describe("data minimization", () => {
  it("only NASBA and NC_CLE require license ids by default", () => {
    expect(
      bodiesRequiringLicenseIds(["SHRM", "PMI", "NASBA", "NC_CLE", "ISACA"])
    ).toEqual(["NASBA", "NC_CLE"]);
  });
});

describe("preflight", () => {
  const base = {
    name: "Leadership CE Track",
    description: "Interim learning notes until #521 meta lands.",
    attendeeCopy: "Complete all required sessions.",
    policiesAcknowledged: true,
    hasLearningDesign: true,
    approvals: [
      {
        body: "NASBA" as const,
        status: "APPROVED",
        providerLegalName: "Example CPE Sponsor LLC",
        providerExternalId: "NASBA-123",
        expiresAt: "2027-06-01T00:00:00.000Z",
        applicationDeadline: "2026-05-01T00:00:00.000Z",
        reportingDeadline: "2026-09-01T00:00:00.000Z",
        evidenceUrl: "https://example.com/approval.pdf",
      },
    ],
    roles: [
      { role: "PROGRAM_ADMIN", email: "admin@example.com" },
      { role: "CONTENT_REVIEWER", email: "reviewer@example.com" },
      { role: "EVENT_MONITOR", email: "ops@example.com" },
      { role: "PRIVACY_OWNER", email: "privacy@example.com" },
    ],
  };

  it("passes when governance is complete", () => {
    const checks = runCePreflight(base, now);
    expect(preflightAllPass(checks)).toBe(true);
    expect(suggestedProgramStatus(checks)).toBe("READY");
  });

  it("fails missing PROGRAM_ADMIN", () => {
    const checks = runCePreflight(
      {
        ...base,
        roles: base.roles.filter((r) => r.role !== "PROGRAM_ADMIN"),
      },
      now
    );
    const admin = checks.find((c) => c.check === "role_program_admin");
    expect(admin?.pass).toBe(false);
    expect(preflightAllPass(checks)).toBe(false);
  });

  it("flags empty intended bodies", () => {
    const checks = runCePreflight({ ...base, approvals: [] }, now);
    expect(checks.find((c) => c.check === "intended_bodies")?.pass).toBe(false);
  });
});

describe("attendee copy", () => {
  it("distinguishes intended vs approved bodies", () => {
    const copy = generateAttendeeCopy(
      {
        programName: "CPE Day",
        eventName: "All Things AI",
        approvals: [
          {
            body: "NASBA",
            status: "APPROVED",
            expiresAt: "2027-01-01T00:00:00.000Z",
          },
          { body: "PMI", status: "PLANNED" },
        ],
      },
      now
    );
    expect(copy).toMatch(/Attendance vs completion vs professional credit/i);
    expect(copy).toMatch(/approval is on file/i);
    expect(copy).toMatch(/Self-report/i);
    expect(copy).not.toMatch(/ConferenceOS itself accredit/i);
  });
});

describe("parsers", () => {
  it("parses program input", () => {
    const result = parseCeProgramInput({ name: "  Track A  ", status: "DRAFT" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.name).toBe("Track A");
  });

  it("requires OTHER body name", () => {
    const result = parseCeProviderApprovalInput({
      body: "OTHER",
      providerLegalName: "Acme",
    });
    expect(result.ok).toBe(false);
  });

  it("normalizes role email", () => {
    const result = parseCeProgramRoleInput({
      role: "PROGRAM_ADMIN",
      email: "  Admin@Example.COM ",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.email).toBe("admin@example.com");
  });
});
