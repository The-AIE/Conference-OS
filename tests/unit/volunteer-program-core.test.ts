/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  OTHER_INTEREST_ID,
  PUBLIC_APPLICATION_ACCEPTED,
  PUBLIC_VOLUNTEER_PROGRAM_KEYS,
  SUGGESTED_VOLUNTEER_ELIGIBILITY,
  SUGGESTED_VOLUNTEER_INTRO,
  VOLUNTEER_PROFILE_STATUSES,
  disabledVolunteerProgramDraft,
  evaluateVolunteerApplication,
  isVolunteerDeadlineOpen,
  normalizeVolunteerEmail,
  parsePublicVolunteerApplication,
  parseStoredVolunteerProgram,
  parseVolunteerBenefitStatus,
  parseVolunteerProfilePatch,
  parseVolunteerProfileStatus,
  parseVolunteerProgramConfig,
  parseVolunteerRosterQuery,
  parseWaiverDraftText,
  resolveOrganizerInterests,
  suggestedVolunteerBenefits,
  suggestedVolunteerInterests,
  toPublicVolunteerProgramDto,
  volunteerRosterToCsv,
  type StoredVolunteerProgram,
} from "@/lib/volunteer-program-core";

const NOW = new Date("2027-03-01T15:00:00.000Z");
const DEADLINE = new Date("2027-04-01T00:00:00.000Z");

const SUGGESTED_INTEREST_IDS = [
  "check-in",
  "marketing",
  "meetups",
  "social-media",
  "on-site-support",
  "setup-teardown",
  "speaker-session-support",
  "sponsor-support",
  "photography-video",
  "accessibility-assistance",
  "happy-to-help",
  "other",
] as const;

function program(
  overrides: Partial<StoredVolunteerProgram> = {},
): StoredVolunteerProgram {
  return {
    enabled: true,
    signupOpen: true,
    deadline: null,
    intro: "Help at this event.",
    eligibility: "Organizers review each application.",
    interests: [
      { id: "check-in", label: "Check-in and registration", enabled: true },
      { id: "other", label: "Other", enabled: true },
      { id: "photography-video", label: "Photography and video", enabled: false },
    ],
    benefits: [
      {
        id: "shirt",
        label: "Volunteer shirt",
        conditions: "While supplies last.",
        enabled: true,
      },
      {
        id: "training",
        label: "Training",
        conditions: "A short orientation.",
        enabled: false,
      },
    ],
    waiverRequired: false,
    currentWaiverVersionId: null,
    ...overrides,
  };
}

function configInput(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const base = program();
  return {
    enabled: base.enabled,
    signupOpen: base.signupOpen,
    deadline: null,
    intro: base.intro,
    eligibility: base.eligibility,
    interests: base.interests,
    benefits: base.benefits,
    waiverRequired: base.waiverRequired,
    ...overrides,
  };
}

function application(overrides: Record<string, unknown> = {}) {
  return {
    name: "Ada Lovelace",
    email: "  Ada@Example.COM ",
    interests: ["check-in"],
    ...overrides,
  };
}

describe("suggested volunteer interests and benefits", () => {
  it("offers the editable interest list, including Other, with no assignment", () => {
    const interests = suggestedVolunteerInterests();
    expect(interests.map((interest) => interest.id)).toEqual([
      ...SUGGESTED_INTEREST_IDS,
    ]);
    expect(interests.every((interest) => interest.enabled)).toBe(true);
    expect(interests.find((interest) => interest.id === OTHER_INTEREST_ID)?.label).toBe(
      "Other",
    );
    expect(JSON.stringify(interests)).not.toMatch(/needId|18\+/);
    interests[0]!.label = "changed";
    expect(suggestedVolunteerInterests()[0]!.label).toBe("Check-in and registration");
  });

  it("starts every suggested benefit disabled, with no universal promise", () => {
    const benefits = suggestedVolunteerBenefits();
    expect(benefits.map((benefit) => benefit.id)).toEqual([
      "general-conference-pass",
      "shift-meals",
      "shirt",
      "training",
      "networking",
      "recognition",
      "reference-certificate",
    ]);
    expect(benefits.every((benefit) => benefit.enabled === false)).toBe(true);
    expect(benefits.every((benefit) => benefit.conditions.length > 0)).toBe(true);
    const pass = benefits[0]!;
    expect(pass.label).toBe("Free general conference pass");
    expect(pass.conditions).toContain("Approved volunteers");
    expect(pass.conditions.toLowerCase()).not.toMatch(/all volunteers|every volunteer|guaranteed/);
    expect(JSON.stringify(benefits)).not.toMatch(/18\+/);
  });

  it("returns a disabled unsaved draft and does not invent a deadline", () => {
    const draft = disabledVolunteerProgramDraft();
    expect(draft.persisted).toBe(false);
    expect(draft.enabled).toBe(false);
    expect(draft.signupOpen).toBe(false);
    expect(draft.deadline).toBeNull();
    expect(draft.waiverRequired).toBe(false);
    expect(draft.currentWaiverVersionId).toBeNull();
    expect(draft.intro).toBe(SUGGESTED_VOLUNTEER_INTRO);
    expect(draft.eligibility).toBe(SUGGESTED_VOLUNTEER_ELIGIBILITY);
    expect(draft.benefits.every((benefit) => benefit.enabled === false)).toBe(true);
    expect(draft.intro).not.toMatch(/18\+|day before/);
  });
});

describe("volunteer program configuration bounds", () => {
  it("accepts an open program and keeps an empty benefit list empty", () => {
    const parsed = parseVolunteerProgramConfig(configInput({ benefits: [] }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.benefits).toEqual([]);
    expect(parsed.value.currentWaiverVersionId).toBeNull();
    expect(parsed.value.deadline).toBeNull();
  });

  it("parses an inclusive UTC deadline and rejects a date-only cutoff", () => {
    const parsed = parseVolunteerProgramConfig(
      configInput({ deadline: "2027-04-01T00:00:00.000Z" }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.deadline?.toISOString()).toBe("2027-04-01T00:00:00.000Z");
    expect(
      parseVolunteerProgramConfig(configInput({ deadline: "2027-04-01" })).ok,
    ).toBe(false);
    expect(
      parseVolunteerProgramConfig(
        configInput({ deadline: "2027-04-01T00:00:00" }),
      ).ok,
    ).toBe(false);
  });

  it("rejects an impossible calendar day and keeps a real leap day with an offset", () => {
    for (const deadline of [
      "2027-02-29T00:00:00.000Z",
      "1900-02-29T00:00:00.000Z",
      "2100-02-29T12:00:00.000Z",
      "2027-02-29T23:30:00-05:00",
      "2024-04-31T00:00:00.000Z",
      "2024-02-00T00:00:00.000Z",
      "2024-13-01T00:00:00.000Z",
      "   ",
    ]) {
      expect(parseVolunteerProgramConfig(configInput({ deadline }))).toMatchObject({
        ok: false,
        code: "invalid_request",
      });
    }

    const crossedBackward = parseVolunteerProgramConfig(
      configInput({ deadline: "2024-02-29T00:30:00.5+05:00" }),
    );
    expect(crossedBackward.ok).toBe(true);
    if (!crossedBackward.ok) return;
    expect(crossedBackward.value.deadline?.toISOString()).toBe("2024-02-28T19:30:00.500Z");

    const crossedForward = parseVolunteerProgramConfig(
      configInput({ deadline: "2000-02-29T23:30:00-05:00" }),
    );
    expect(crossedForward.ok).toBe(true);
    if (!crossedForward.ok) return;
    expect(crossedForward.value.deadline?.toISOString()).toBe("2000-03-01T04:30:00.000Z");

    const wholeSeconds = parseVolunteerProgramConfig(
      configInput({ deadline: "2024-02-29T00:00:00Z" }),
    );
    expect(wholeSeconds.ok).toBe(true);
    if (!wholeSeconds.ok) return;
    expect(wholeSeconds.value.deadline?.toISOString()).toBe("2024-02-29T00:00:00.000Z");

    const padded = parseVolunteerProgramConfig(
      configInput({ deadline: "  2024-02-29T00:00:00.000+00:00  " }),
    );
    expect(padded.ok).toBe(true);
    if (!padded.ok) return;
    expect(padded.value.deadline?.toISOString()).toBe("2024-02-29T00:00:00.000Z");

    const open = parseVolunteerProgramConfig(configInput({ deadline: null }));
    expect(open.ok).toBe(true);
    if (!open.ok) return;
    expect(open.value.deadline).toBeNull();
  });

  it("requires one enabled interest only when the interest form is opening", () => {
    const closed = parseVolunteerProgramConfig(
      configInput({
        enabled: false,
        signupOpen: false,
        interests: [{ id: "check-in", label: "Check-in", enabled: false }],
      }),
    );
    expect(closed.ok).toBe(true);
    const opening = parseVolunteerProgramConfig(
      configInput({
        interests: [{ id: "check-in", label: "Check-in", enabled: false }],
      }),
    );
    expect(opening).toMatchObject({
      ok: false,
      code: "invalid_request",
    });
  });

  it("rejects out-of-range ids, labels, conditions, counts, and private fields", () => {
    expect(
      parseVolunteerProgramConfig(
        configInput({
          interests: Array.from({ length: 31 }, (_, index) => ({
            id: `interest-${index}`,
            label: "Interest",
            enabled: true,
          })),
        }),
      ),
    ).toMatchObject({ ok: false, code: "invalid_request" });
    expect(
      parseVolunteerProgramConfig(
        configInput({
          benefits: Array.from({ length: 21 }, (_, index) => ({
            id: `benefit-${index}`,
            label: "Benefit",
            conditions: "Offered when confirmed.",
            enabled: false,
          })),
        }),
      ),
    ).toMatchObject({ ok: false, code: "invalid_request" });
    expect(
      parseVolunteerProgramConfig(
        configInput({
          interests: [{ id: "A", label: "Bad", enabled: true }],
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseVolunteerProgramConfig(
        configInput({
          interests: [{ id: "a".repeat(65), label: "Bad", enabled: true }],
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseVolunteerProgramConfig(
        configInput({
          interests: [{ id: "ok-id", label: "x".repeat(121), enabled: true }],
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseVolunteerProgramConfig(
        configInput({
          benefits: [
            {
              id: "shirt",
              label: "Shirt",
              conditions: "x".repeat(1001),
              enabled: true,
            },
          ],
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseVolunteerProgramConfig(
        configInput({
          benefits: [{ id: "shirt", label: "Shirt", conditions: "   ", enabled: true }],
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseVolunteerProgramConfig(
        configInput({
          benefits: [{ id: "shirt", label: "Shirt", conditions: "", enabled: false }],
        }),
      ).ok,
    ).toBe(true);
    expect(parseVolunteerProgramConfig(configInput({ intro: "x".repeat(5001) })).ok).toBe(
      false,
    );
    expect(
      parseVolunteerProgramConfig(configInput({ eligibility: "x".repeat(5001) })).ok,
    ).toBe(false);
    expect(
      parseVolunteerProgramConfig(
        configInput({
          interests: [
            { id: "check-in", label: "Check-in", enabled: true },
            { id: "check-in", label: "Again", enabled: true },
          ],
        }),
      ),
    ).toMatchObject({ ok: false, code: "invalid_request" });
    expect(
      parseVolunteerProgramConfig(
        configInput({ currentWaiverVersionId: "version_1", approvedAt: NOW.toISOString() }),
      ),
    ).toMatchObject({ ok: false, code: "invalid_request" });
  });

  it("treats a corrupt stored program as config_invalid and keeps a valid pointer", () => {
    const stored = parseStoredVolunteerProgram({
      ...program(),
      deadline: DEADLINE,
      currentWaiverVersionId: "waiver_1",
    });
    expect(stored.ok).toBe(true);
    if (!stored.ok) return;
    expect(stored.value.currentWaiverVersionId).toBe("waiver_1");
    expect(stored.value.deadline?.toISOString()).toBe(DEADLINE.toISOString());
    expect(
      parseStoredVolunteerProgram({
        ...program(),
        deadline: new Date("not-a-date"),
        interests: program().interests,
        benefits: program().benefits,
      }),
    ).toMatchObject({ ok: false, code: "config_invalid" });
    expect(
      parseStoredVolunteerProgram({
        ...program(),
        interests: [{ id: "BAD", label: "No", enabled: true }],
        benefits: [],
      }),
    ).toMatchObject({ ok: false, code: "config_invalid" });
  });

  it("bounds waiver text and ignores approval metadata on a draft", () => {
    expect(parseWaiverDraftText({ text: "  Wear a badge.  " })).toEqual({
      ok: true,
      value: { text: "Wear a badge." },
    });
    expect(parseWaiverDraftText({ text: "" })).toMatchObject({
      ok: false,
      code: "invalid_request",
    });
    expect(parseWaiverDraftText({ text: "x".repeat(30_001) })).toMatchObject({
      ok: false,
      code: "invalid_request",
    });
    expect(
      parseWaiverDraftText({
        text: "Wear a badge.",
        approvedAt: NOW.toISOString(),
        approvedById: "user_1",
      }),
    ).toMatchObject({ ok: false, code: "invalid_request" });
  });
});

describe("public volunteer application validation", () => {
  it("normalizes email by trim and lowercase only", () => {
    expect(normalizeVolunteerEmail("  Ada@Example.COM ")).toBe("ada@example.com");
    expect(normalizeVolunteerEmail("ada.lovelace+crew@example.com")).toBe(
      "ada.lovelace+crew@example.com",
    );
    expect(normalizeVolunteerEmail("not-an-email")).toBeNull();
    expect(normalizeVolunteerEmail(`${"a".repeat(320)}@example.com`)).toBeNull();
  });

  it("accepts a general application and rejects private or extra fields", () => {
    const parsed = parsePublicVolunteerApplication(
      application({
        phone: "  555-0100  ",
        availability: " Mornings ",
        skills: "Desks",
        otherHelp: "",
      }),
    );
    expect(parsed).toEqual({
      ok: true,
      value: {
        name: "Ada Lovelace",
        email: "ada@example.com",
        phone: "555-0100",
        interests: ["check-in"],
        availability: "Mornings",
        skills: "Desks",
        otherHelp: "",
        waiver: null,
      },
    });
    for (const extra of [
      { internalNotes: "secret" },
      { status: "APPROVED" },
      { fulfilledAt: NOW.toISOString() },
      { approvedById: "user_1" },
      { needId: "need_1" },
      { emailNormalized: "other@example.com" },
    ]) {
      expect(parsePublicVolunteerApplication(application(extra))).toMatchObject({
        ok: false,
        code: "invalid_request",
      });
    }
  });

  it("rejects duplicate, short, and oversized public fields", () => {
    expect(
      parsePublicVolunteerApplication(application({ interests: ["check-in", "check-in"] })),
    ).toMatchObject({ ok: false, code: "interest_duplicate" });
    expect(parsePublicVolunteerApplication(application({ interests: [] }))).toMatchObject({
      ok: false,
      code: "invalid_request",
      message: "Choose at least one interest.",
    });
    expect(parsePublicVolunteerApplication(application({ name: " A " }))).toMatchObject({
      ok: false,
      code: "invalid_request",
    });
    expect(
      parsePublicVolunteerApplication(application({ name: "A".repeat(201) })),
    ).toMatchObject({ ok: false, code: "invalid_request" });
    expect(
      parsePublicVolunteerApplication(application({ phone: "1".repeat(41) })),
    ).toMatchObject({ ok: false, code: "invalid_request" });
    expect(parsePublicVolunteerApplication(application({ phone: "   " }))).toMatchObject({
      ok: true,
      value: { phone: null },
    });
    expect(
      parsePublicVolunteerApplication(application({ availability: "x".repeat(2001) })),
    ).toMatchObject({ ok: false, code: "invalid_request" });
    expect(
      parsePublicVolunteerApplication(
        application({
          waiver: { accepted: true, version: 1, typedName: "Ada", text: "client text" },
        }),
      ),
    ).toMatchObject({ ok: false, code: "invalid_request" });
  });
});

describe("application eligibility before any duplicate branch", () => {
  it("treats the deadline as an inclusive UTC instant", () => {
    expect(isVolunteerDeadlineOpen(null, NOW)).toBe(true);
    expect(isVolunteerDeadlineOpen(DEADLINE, DEADLINE)).toBe(true);
    expect(
      isVolunteerDeadlineOpen(DEADLINE, new Date(DEADLINE.getTime() + 1)),
    ).toBe(false);
  });

  it("plans a general application with only enabled benefit snapshots", () => {
    const parsed = parsePublicVolunteerApplication(
      application({ interests: ["check-in", "other"], otherHelp: "Anywhere" }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const decision = evaluateVolunteerApplication({
      program: program(),
      waiver: null,
      application: parsed.value,
      now: NOW,
    });
    expect(decision).toEqual({
      ok: true,
      value: {
        grants: [
          {
            benefitKey: "shirt",
            labelSnapshot: "Volunteer shirt",
            conditionsSnapshot: "While supplies last.",
          },
        ],
        acceptance: null,
      },
    });
  });

  it("rejects invalid, retired, and empty Other choices", () => {
    const parsed = (interests: string[], otherHelp = "") => {
      const applicationResult = parsePublicVolunteerApplication(
        application({ interests, otherHelp }),
      );
      expect(applicationResult.ok).toBe(true);
      if (!applicationResult.ok) throw new Error("expected a parsed application");
      return evaluateVolunteerApplication({
        program: program(),
        waiver: null,
        application: applicationResult.value,
        now: NOW,
      });
    };
    expect(parsed(["missing"])).toMatchObject({ ok: false, code: "interest_invalid" });
    expect(parsed(["photography-video"])).toMatchObject({
      ok: false,
      code: "interest_retired",
    });
    expect(parsed(["other"])).toMatchObject({ ok: false, code: "other_required" });
  });

  it("stops on disabled, closed, expired, or unconfigured programs", () => {
    const parsed = parsePublicVolunteerApplication(application());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const decide = (stored: StoredVolunteerProgram | null, now = NOW) =>
      evaluateVolunteerApplication({
        program: stored,
        waiver: null,
        application: parsed.value,
        now,
      });
    expect(decide(null)).toMatchObject({ ok: false, code: "program_disabled" });
    expect(decide(program({ enabled: false }))).toMatchObject({
      ok: false,
      code: "program_disabled",
    });
    expect(decide(program({ signupOpen: false }))).toMatchObject({
      ok: false,
      code: "signup_closed",
    });
    expect(
      decide(program({ deadline: DEADLINE }), new Date(DEADLINE.getTime() + 1)),
    ).toMatchObject({ ok: false, code: "deadline_passed" });
    expect(
      decide(program({ deadline: DEADLINE }), DEADLINE),
    ).toMatchObject({ ok: true });
    expect(
      decide(
        program({
          interests: [{ id: "check-in", label: "Check-in", enabled: false }],
        }),
      ),
    ).toMatchObject({ ok: false, code: "config_invalid" });
  });

  it("requires the current approved waiver and returns only public wording when stale", () => {
    const stored = program({ waiverRequired: true, currentWaiverVersionId: "waiver_1" });
    const current = {
      id: "waiver_1",
      version: 2,
      text: "Current server wording.",
      approved: true,
    };
    const decide = (waiver: Record<string, unknown> | null, snapshot = current) => {
      const parsed = parsePublicVolunteerApplication(
        waiver ? application({ waiver }) : application(),
      );
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) throw new Error("expected a parsed application");
      return evaluateVolunteerApplication({
        program: stored,
        waiver: snapshot,
        application: parsed.value,
        now: NOW,
      });
    };
    expect(decide(null, { ...current, approved: false })).toEqual({
      ok: false,
      code: "waiver_unapproved",
      message:
        "Volunteer interest cannot collect a waiver until the current wording is approved.",
    });
    const stale = decide({ accepted: true, version: 1, typedName: "Ada Lovelace" });
    expect(stale).toEqual({
      ok: false,
      code: "waiver_stale",
      message: "The waiver changed. Read the current wording and accept it again.",
      waiver: { version: 2, text: "Current server wording." },
    });
    if (!stale.ok) {
      expect(Object.keys(stale).sort()).toEqual(["code", "message", "ok", "waiver"]);
      expect(Object.keys(stale.waiver ?? {}).sort()).toEqual(["text", "version"]);
    }
    expect(decide({ accepted: false, version: 2, typedName: "Ada Lovelace" })).toMatchObject({
      ok: false,
      code: "waiver_unchecked",
    });
    expect(decide({ accepted: true, typedName: "Ada Lovelace" })).toMatchObject({
      ok: false,
      code: "waiver_version_required",
    });
    expect(decide({ accepted: true, version: 2, typedName: "   " })).toMatchObject({
      ok: false,
      code: "waiver_name_required",
    });
    expect(decide({ accepted: true, version: 2, typedName: " Ada Lovelace " })).toEqual({
      ok: true,
      value: {
        grants: [
          {
            benefitKey: "shirt",
            labelSnapshot: "Volunteer shirt",
            conditionsSnapshot: "While supplies last.",
          },
        ],
        acceptance: {
          waiverVersionId: "waiver_1",
          version: 2,
          text: "Current server wording.",
          typedName: "Ada Lovelace",
        },
      },
    });
  });

  it("ignores client waiver fields when the program does not require one", () => {
    const parsed = parsePublicVolunteerApplication(
      application({ waiver: { accepted: false, version: 1, typedName: "" } }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const decision = evaluateVolunteerApplication({
      program: program(),
      waiver: {
        id: "waiver_1",
        version: 1,
        text: "Unused wording.",
        approved: true,
      },
      application: parsed.value,
      now: NOW,
    });
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    expect(decision.value.acceptance).toBeNull();
  });

  it("returns the approved public waiver when the submitted waiver is missing", () => {
    const stored = program({ waiverRequired: true, currentWaiverVersionId: "waiver_1" });
    const current = {
      id: "waiver_1",
      version: 2,
      text: "Current server wording.",
      approved: true,
    };
    const parsed = parsePublicVolunteerApplication(application());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const missing = evaluateVolunteerApplication({
      program: stored,
      waiver: current,
      application: parsed.value,
      now: NOW,
    });
    expect(missing).toEqual({
      ok: false,
      code: "waiver_unchecked",
      message: "Accept the current waiver and type your name.",
      waiver: { version: 2, text: "Current server wording." },
    });
    if (!missing.ok) {
      expect(Object.keys(missing).sort()).toEqual(["code", "message", "ok", "waiver"]);
      expect(Object.keys(missing.waiver ?? {}).sort()).toEqual(["text", "version"]);
      expect(JSON.stringify(missing)).not.toMatch(/waiver_1|approved/);
    }
  });

  it("returns the approved public waiver when an accepted submission has no version", () => {
    const stored = program({ waiverRequired: true, currentWaiverVersionId: "waiver_1" });
    const current = {
      id: "waiver_1",
      version: 2,
      text: "Current server wording.",
      approved: true,
    };
    const parsed = parsePublicVolunteerApplication(
      application({ waiver: { accepted: true, typedName: "Ada Lovelace" } }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const versionless = evaluateVolunteerApplication({
      program: stored,
      waiver: current,
      application: parsed.value,
      now: NOW,
    });
    expect(versionless).toEqual({
      ok: false,
      code: "waiver_version_required",
      message: "Accept the current waiver version.",
      waiver: { version: 2, text: "Current server wording." },
    });
    if (!versionless.ok) {
      expect(Object.keys(versionless).sort()).toEqual(["code", "message", "ok", "waiver"]);
      expect(Object.keys(versionless.waiver ?? {}).sort()).toEqual(["text", "version"]);
      expect(JSON.stringify(versionless)).not.toMatch(/waiver_1|approved/);
    }
  });

  it("returns the approved public waiver when an unchecked submission has no version", () => {
    const stored = program({ waiverRequired: true, currentWaiverVersionId: "waiver_1" });
    const current = {
      id: "waiver_1",
      version: 2,
      text: "Current server wording.",
      approved: true,
    };
    const parsed = parsePublicVolunteerApplication(
      application({ waiver: { accepted: false, typedName: "" } }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const unchecked = evaluateVolunteerApplication({
      program: stored,
      waiver: current,
      application: parsed.value,
      now: NOW,
    });
    expect(unchecked).toEqual({
      ok: false,
      code: "waiver_unchecked",
      message: "Accept the current waiver and type your name.",
      waiver: { version: 2, text: "Current server wording." },
    });
    if (!unchecked.ok) {
      expect(Object.keys(unchecked).sort()).toEqual(["code", "message", "ok", "waiver"]);
      expect(Object.keys(unchecked.waiver ?? {}).sort()).toEqual(["text", "version"]);
      expect(JSON.stringify(unchecked)).not.toMatch(/waiver_1|approved/);
    }
  });

  it("does not attach public wording on an explicit unchecked version, an unapproved snapshot, or a waiver-off success", () => {
    const stored = program({ waiverRequired: true, currentWaiverVersionId: "waiver_1" });
    const current = {
      id: "waiver_1",
      version: 2,
      text: "Current server wording.",
      approved: true,
    };
    const explicitParsed = parsePublicVolunteerApplication(
      application({ waiver: { accepted: false, version: 2, typedName: "Ada Lovelace" } }),
    );
    expect(explicitParsed.ok).toBe(true);
    if (!explicitParsed.ok) return;
    const explicitUnchecked = evaluateVolunteerApplication({
      program: stored,
      waiver: current,
      application: explicitParsed.value,
      now: NOW,
    });
    expect(explicitUnchecked).toEqual({
      ok: false,
      code: "waiver_unchecked",
      message: "Accept the current waiver and type your name.",
    });

    const bare = parsePublicVolunteerApplication(application());
    expect(bare.ok).toBe(true);
    if (!bare.ok) return;
    const missingSnapshot = evaluateVolunteerApplication({
      program: stored,
      waiver: null,
      application: bare.value,
      now: NOW,
    });
    expect(missingSnapshot).toEqual({
      ok: false,
      code: "waiver_unapproved",
      message:
        "Volunteer interest cannot collect a waiver until the current wording is approved.",
    });
    const unapproved = evaluateVolunteerApplication({
      program: stored,
      waiver: { ...current, approved: false },
      application: bare.value,
      now: NOW,
    });
    expect(unapproved).toEqual({
      ok: false,
      code: "waiver_unapproved",
      message:
        "Volunteer interest cannot collect a waiver until the current wording is approved.",
    });

    const offParsed = parsePublicVolunteerApplication(
      application({ waiver: { accepted: false, version: 1, typedName: "" } }),
    );
    expect(offParsed.ok).toBe(true);
    if (!offParsed.ok) return;
    const waiverOff = evaluateVolunteerApplication({
      program: program(),
      waiver: current,
      application: offParsed.value,
      now: NOW,
    });
    expect(waiverOff).toEqual({
      ok: true,
      value: {
        grants: [
          {
            benefitKey: "shirt",
            labelSnapshot: "Volunteer shirt",
            conditionsSnapshot: "While supplies last.",
          },
        ],
        acceptance: null,
      },
    });
    expect(waiverOff).not.toHaveProperty("waiver");
  });
});

describe("public DTO and organizer parsers", () => {
  const event = {
    id: "evt_1",
    name: "Service Proof Conference",
    slug: "service-proof",
    startDate: new Date("2027-09-01T13:00:00.000Z"),
    endDate: new Date("2027-09-02T21:00:00.000Z"),
  };

  it("publishes an allowlisted DTO and hides a missing program", () => {
    const dto = toPublicVolunteerProgramDto({
      event,
      program: null,
      waiver: {
        id: "waiver_1",
        version: 1,
        text: "Hidden wording.",
        approved: true,
      },
      now: NOW,
    });
    expect(Object.keys(dto).sort()).toEqual([...PUBLIC_VOLUNTEER_PROGRAM_KEYS].sort());
    expect(dto).toMatchObject({
      enabled: false,
      signupOpen: false,
      acceptingApplications: false,
      deadline: null,
      intro: "",
      eligibility: "",
      interests: [],
      benefits: [],
      waiver: null,
    });
    expect(JSON.stringify(dto)).not.toMatch(/Hidden wording|Free general conference pass|ada@/);
  });

  it("includes only enabled options and the approved waiver when it is required", () => {
    const hidden = toPublicVolunteerProgramDto({
      event,
      program: program({ waiverRequired: true }),
      waiver: { id: "waiver_1", version: 1, text: "Secret draft.", approved: false },
      now: NOW,
    });
    expect(hidden.acceptingApplications).toBe(false);
    expect(hidden.waiver).toBeNull();
    expect(hidden.interests.map((interest) => interest.id)).toEqual(["check-in", "other"]);
    expect(hidden.benefits).toEqual([
      { id: "shirt", label: "Volunteer shirt", conditions: "While supplies last." },
    ]);
    expect(JSON.stringify(hidden)).not.toContain("Secret draft.");

    const open = toPublicVolunteerProgramDto({
      event,
      program: program({ waiverRequired: true, deadline: DEADLINE }),
      waiver: { id: "waiver_1", version: 4, text: "Approved wording.", approved: true },
      now: DEADLINE,
    });
    expect(open.acceptingApplications).toBe(true);
    expect(open.waiver).toEqual({ version: 4, text: "Approved wording." });
    expect(open.deadline).toBe(DEADLINE.toISOString());
    expect(JSON.stringify(open)).not.toMatch(/approvedBy|waiver_1|internalNotes/);
  });

  it("lets organizers keep a disabled interest and still requires Other text", () => {
    const patch = parseVolunteerProfilePatch({
      name: " Grace Hopper ",
      email: " Grace@Example.com ",
      phone: "",
      interests: ["photography-video", "other"],
      otherHelp: "Photos",
      internalNotes: "Call Friday",
      status: "APPROVED",
    });
    expect(patch).toMatchObject({ ok: false, code: "invalid_request" });
    const clean = parseVolunteerProfilePatch({
      name: " Grace Hopper ",
      email: " Grace@Example.com ",
      interests: ["photography-video"],
      internalNotes: "Call Friday",
    });
    expect(clean).toEqual({
      ok: true,
      value: {
        name: "Grace Hopper",
        email: "grace@example.com",
        interests: ["photography-video"],
        internalNotes: "Call Friday",
      },
    });
    expect(
      resolveOrganizerInterests(program(), ["photography-video"], ""),
    ).toEqual({ ok: true, value: ["photography-video"] });
    expect(resolveOrganizerInterests(program(), ["missing"], "")).toMatchObject({
      ok: false,
      code: "interest_invalid",
    });
    expect(resolveOrganizerInterests(program(), ["other"], "  ")).toMatchObject({
      ok: false,
      code: "other_required",
    });
  });

  it("validates roster filters, status, and benefit status", () => {
    expect(parseVolunteerRosterQuery(undefined)).toEqual({
      ok: true,
      value: { search: "", page: 1, pageSize: 50, skip: 0 },
    });
    expect(parseVolunteerRosterQuery({ page: 2, pageSize: 100, search: " ada " })).toMatchObject({
      ok: true,
      value: { page: 2, pageSize: 100, skip: 100, search: "ada" },
    });
    expect(parseVolunteerRosterQuery({ pageSize: 101 })).toMatchObject({
      ok: false,
      code: "invalid_request",
    });
    expect(parseVolunteerRosterQuery({ search: "x".repeat(201) })).toMatchObject({
      ok: false,
      code: "invalid_request",
    });
    expect(parseVolunteerRosterQuery({ status: "SIGNED_UP" })).toMatchObject({
      ok: false,
      code: "invalid_request",
    });
    expect(parseVolunteerProfileStatus("APPROVED")).toEqual({
      ok: true,
      value: "APPROVED",
    });
    expect(parseVolunteerProfileStatus("SIGNED_UP")).toMatchObject({
      ok: false,
      code: "invalid_request",
    });
    expect(VOLUNTEER_PROFILE_STATUSES).toEqual([
      "INTERESTED",
      "CONTACTED",
      "APPROVED",
      "DECLINED",
      "WITHDRAWN",
    ]);
    expect(parseVolunteerBenefitStatus("FULFILLED").ok).toBe(true);
    expect(parseVolunteerBenefitStatus("ISSUED")).toMatchObject({
      ok: false,
      code: "invalid_request",
    });
  });
});

describe("roster CSV", () => {
  it("delegates formula neutralization and quoting and omits notes and waiver text", () => {
    const csv = volunteerRosterToCsv(
      [
        {
          id: "profile_secret",
          name: " =1+1",
          email: "ada@example.com",
          phone: "+15550100",
          status: "INTERESTED",
          interests: "Check-in, desks",
          availability: "line1\nline2",
          skills: 'say "hi"',
          otherHelp: "\t@cmd",
          createdAt: "2027-03-01T15:00:00.000Z",
        },
        {
          id: "profile_2",
          name: "\r=2",
          email: "grace@example.com",
          phone: "",
          status: "CONTACTED",
          interests: "Other",
          availability: "",
          skills: "",
          otherHelp: " leading space",
          createdAt: "2027-03-01T16:00:00.000Z",
        },
      ],
      NOW,
    );
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain("\r\n");
    expect(csv).toContain("' =1+1");
    expect(csv).toContain("'+15550100");
    expect(csv).toContain('"Check-in, desks"');
    expect(csv).toContain('"line1\nline2"');
    expect(csv).toContain('"say ""hi"""');
    expect(csv).toContain("'\t@cmd");
    expect(csv).toContain("'\r=2");
    expect(csv).not.toContain("profile_secret");
    expect(csv).not.toContain("internalNotes");
    expect(csv).not.toContain("waiver");
    expect(csv.split("\r\n")[0]).toBe(
      "\uFEFFName,Email,Phone,Status,Interests,Availability,Skills,Other help,Created at",
    );
  });
});

describe("kernel boundaries", () => {
  it("keeps the core client-safe and leaves shift signup alone", () => {
    const source = readFileSync("src/lib/volunteer-program-core.ts", "utf8");
    const lines = source.split("\n").map((line) => line.trim());
    expect(lines.some((line) => line.startsWith("import ") && /server-only|@\/lib\/db|volunteers-core/.test(line))).toBe(
      false,
    );
    expect(lines.some((line) => line === '"use server";' || line === "'use server';")).toBe(false);
    expect(source).not.toMatch(/requireEventMemberAction\(|process\.env/);
    expect(PUBLIC_APPLICATION_ACCEPTED).toEqual({ status: "accepted" });
  });
});
