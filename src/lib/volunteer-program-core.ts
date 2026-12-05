/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Volunteer interest program — client-safe rules.
 *
 * This module has no database client and no "use server" directive. It does
 * not read VolunteerNeed or VolunteerSignup. Shift signup stays on
 * volunteers-core.ts. Nothing here assigns a role, issues a ticket, or
 * stores waiver evidence.
 *
 * Suggested interests and benefits are editable starting points for an
 * organizer. They are not written until an organizer saves. Benefits start
 * disabled: an empty saved list stays empty, and a disabled benefit is not
 * a promise. Waiver wording is never seeded here.
 *
 * Domain failures are a closed result union. src/lib/errors.ts maps every
 * Prisma failure onto one registry code, which cannot tell a duplicate
 * public application from an unrelated unique violation, a stale waiver, or
 * an email collision. Those outcomes stay in this result type.
 */

import { z } from "zod";
import {
  DEFAULT_LIST_PAGE_SIZE,
  MAX_LIST_PAGE_SIZE,
} from "@/lib/list-pagination";
import { MAX_PAGINATION_SKIP } from "@/lib/schemas";
import { toCsv } from "@/lib/reports/csv";
import type { ReportResult } from "@/lib/reports/types";

export const VOLUNTEER_PROGRAM_LIMITS = {
  maxInterests: 30,
  maxBenefits: 20,
  idMax: 64,
  labelMax: 120,
  conditionsMax: 1000,
  introMax: 5000,
  eligibilityMax: 5000,
  waiverTextMax: 30_000,
  nameMin: 2,
  nameMax: 200,
  emailMax: 320,
  phoneMax: 40,
  longTextMax: 2000,
  notesMax: 5000,
  typedNameMax: 200,
  searchMax: 200,
  rosterPageSize: DEFAULT_LIST_PAGE_SIZE,
  rosterPageSizeMax: MAX_LIST_PAGE_SIZE,
  exportMax: 10_000,
} as const;

/** Stable id for the interest that requires explanatory text. */
export const OTHER_INTEREST_ID = "other";

export const VOLUNTEER_PROFILE_STATUSES = [
  "INTERESTED",
  "CONTACTED",
  "APPROVED",
  "DECLINED",
  "WITHDRAWN",
] as const;

export type VolunteerProfileStatusValue =
  (typeof VOLUNTEER_PROFILE_STATUSES)[number];

export const VOLUNTEER_BENEFIT_GRANT_STATUSES = ["PENDING", "FULFILLED"] as const;

export type VolunteerBenefitGrantStatusValue =
  (typeof VOLUNTEER_BENEFIT_GRANT_STATUSES)[number];

export const SUGGESTED_VOLUNTEER_INTRO =
  "Tell us how you would like to help at this event. Sending this form does not assign a role, reserve a shift, or issue a ticket. An organizer will follow up.";

export const SUGGESTED_VOLUNTEER_ELIGIBILITY =
  "Organizers review each application and decide who to contact. A benefit applies only when it is explicitly offered and its conditions are met.";

export const SUGGESTED_GENERAL_PASS_CONDITIONS =
  "Approved volunteers who complete their agreed duties. The organizer issues the general conference pass.";

const ID_MESSAGE = "Ids are 1 to 64 lowercase letters, digits, or hyphens.";
const LABEL_MESSAGE = "Labels are 1 to 120 characters.";

const interestIdSchema = z
  .string()
  .regex(/^[a-z0-9-]{1,64}$/, ID_MESSAGE);

const interestOptionSchema = z
  .object({
    id: interestIdSchema,
    label: z.string().trim().min(1, LABEL_MESSAGE).max(120, LABEL_MESSAGE),
    enabled: z.boolean(),
  })
  .strict();

const benefitOptionSchema = z
  .object({
    id: interestIdSchema,
    label: z.string().trim().min(1, LABEL_MESSAGE).max(120, LABEL_MESSAGE),
    conditions: z
      .string()
      .trim()
      .max(1000, "Benefit conditions are at most 1000 characters."),
    enabled: z.boolean(),
  })
  .strict()
  .superRefine((benefit, ctx) => {
    if (benefit.enabled && benefit.conditions.length < 1) {
      ctx.addIssue({
        code: "custom",
        message: "An enabled benefit needs conditions of 1 to 1000 characters.",
        path: ["conditions"],
      });
    }
  });

export type VolunteerInterestOption = z.infer<typeof interestOptionSchema>;
export type VolunteerBenefitOption = z.infer<typeof benefitOptionSchema>;

const SUGGESTED_INTERESTS: readonly VolunteerInterestOption[] = [
  { id: "check-in", label: "Check-in and registration", enabled: true },
  { id: "marketing", label: "Marketing and outreach", enabled: true },
  { id: "meetups", label: "Meetups and community events", enabled: true },
  { id: "social-media", label: "Social media", enabled: true },
  { id: "on-site-support", label: "On-site support", enabled: true },
  { id: "setup-teardown", label: "Setup and teardown", enabled: true },
  {
    id: "speaker-session-support",
    label: "Speaker and session support",
    enabled: true,
  },
  {
    id: "sponsor-support",
    label: "Sponsor and exhibitor support",
    enabled: true,
  },
  { id: "photography-video", label: "Photography and video", enabled: true },
  {
    id: "accessibility-assistance",
    label: "Accessibility and attendee assistance",
    enabled: true,
  },
  {
    id: "happy-to-help",
    label: "Happy to help wherever needed",
    enabled: true,
  },
  { id: OTHER_INTEREST_ID, label: "Other", enabled: true },
];

const SUGGESTED_BENEFITS: readonly VolunteerBenefitOption[] = [
  {
    id: "general-conference-pass",
    label: "Free general conference pass",
    conditions: SUGGESTED_GENERAL_PASS_CONDITIONS,
    enabled: false,
  },
  {
    id: "shift-meals",
    label: "Meals during shifts",
    conditions:
      "Offered for shifts the organizer confirms. Not a promise for every volunteer.",
    enabled: false,
  },
  {
    id: "shirt",
    label: "Volunteer shirt",
    conditions:
      "Available to volunteers the organizer confirms, while supplies last.",
    enabled: false,
  },
  {
    id: "training",
    label: "Training",
    conditions: "A short orientation when the organizer schedules one.",
    enabled: false,
  },
  {
    id: "networking",
    label: "Networking",
    conditions: "Time with staff and attendees when the organizer arranges it.",
    enabled: false,
  },
  {
    id: "recognition",
    label: "Recognition",
    conditions: "A thank-you when the organizer includes one.",
    enabled: false,
  },
  {
    id: "reference-certificate",
    label: "Reference or certificate",
    conditions:
      "A written reference or certificate after the agreed work, when the organizer provides one.",
    enabled: false,
  },
];

export function suggestedVolunteerInterests(): VolunteerInterestOption[] {
  return SUGGESTED_INTERESTS.map((interest) => ({ ...interest }));
}

export function suggestedVolunteerBenefits(): VolunteerBenefitOption[] {
  return SUGGESTED_BENEFITS.map((benefit) => ({ ...benefit }));
}

export type StoredVolunteerProgram = {
  enabled: boolean;
  signupOpen: boolean;
  deadline: Date | null;
  intro: string;
  eligibility: string;
  interests: VolunteerInterestOption[];
  benefits: VolunteerBenefitOption[];
  waiverRequired: boolean;
  currentWaiverVersionId: string | null;
};

/**
 * Unsaved organizer draft. Disabled, no deadline, no waiver requirement,
 * and no default-enabled benefit. Getters return this without inserting.
 */
export function disabledVolunteerProgramDraft(): StoredVolunteerProgram & {
  persisted: false;
} {
  return {
    persisted: false,
    enabled: false,
    signupOpen: false,
    deadline: null,
    intro: SUGGESTED_VOLUNTEER_INTRO,
    eligibility: SUGGESTED_VOLUNTEER_ELIGIBILITY,
    interests: suggestedVolunteerInterests(),
    benefits: suggestedVolunteerBenefits(),
    waiverRequired: false,
    currentWaiverVersionId: null,
  };
}

export const VOLUNTEER_PROGRAM_ERROR_CODES = [
  "invalid_request",
  "program_disabled",
  "signup_closed",
  "deadline_passed",
  "config_invalid",
  "interest_invalid",
  "interest_retired",
  "interest_duplicate",
  "other_required",
  "waiver_unchecked",
  "waiver_name_required",
  "waiver_version_required",
  "waiver_stale",
  "waiver_unapproved",
  "not_found",
  "email_in_use",
  "identity_locked",
  "benefit_unavailable",
  "export_limit",
  "conflict",
] as const;

export type VolunteerProgramErrorCode =
  (typeof VOLUNTEER_PROGRAM_ERROR_CODES)[number];

/** Current public waiver wording. No actor ids, hashes, or applicant data. */
export type PublicWaiverText = {
  version: number;
  text: string;
};

export type VolunteerProgramFailure = {
  ok: false;
  code: VolunteerProgramErrorCode;
  message: string;
  waiver?: PublicWaiverText;
};

export type VolunteerProgramSuccess<T> = {
  ok: true;
  value: T;
};

export type VolunteerProgramResult<T> =
  | VolunteerProgramSuccess<T>
  | VolunteerProgramFailure;

export function volunteerProgramFailure(
  code: VolunteerProgramErrorCode,
  message: string,
  waiver?: PublicWaiverText,
): VolunteerProgramFailure {
  if (waiver) return { ok: false, code, message, waiver };
  return { ok: false, code, message };
}

/** Identical public success for a new application and a duplicate email. */
export const PUBLIC_APPLICATION_ACCEPTED = {
  status: "accepted",
} as const;

export type PublicApplicationAccepted = typeof PUBLIC_APPLICATION_ACCEPTED;

const EMAIL_SCHEMA = z.string().email();

/** Trim and lowercase only. Returns null when the address is not valid. */
export function normalizeVolunteerEmail(value: string): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized.length > VOLUNTEER_PROGRAM_LIMITS.emailMax) {
    return null;
  }
  if (!EMAIL_SCHEMA.safeParse(normalized).success) return null;
  return normalized;
}

/**
 * Inclusive UTC instant. `now` equal to the deadline is still open.
 * A missing deadline does not invent an age rule or an event-relative cutoff.
 */
export function isVolunteerDeadlineOpen(
  deadline: Date | null,
  now: Date,
): boolean {
  if (deadline === null) return true;
  return now.getTime() <= deadline.getTime();
}

function firstZodMessage(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Invalid volunteer program request.";
}

function rejectDuplicateIds(
  ids: readonly string[],
  label: string,
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} ids must be unique.`,
      });
      return;
    }
    seen.add(id);
  }
}

const UTC_INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

const MONTH_LENGTHS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Gregorian leap day. Century years are leap years only when divisible by 400. */
function isGregorianLeapYear(year: number): boolean {
  if (year % 400 === 0) return true;
  if (year % 100 === 0) return false;
  return year % 4 === 0;
}

/**
 * The typed year-month-day, before any offset is applied. `Date` overflows
 * an impossible day (2027-02-29 becomes March 1), so the calendar check
 * cannot use the parsed instant.
 */
function isRealCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12) return false;
  const length = month === 2 && isGregorianLeapYear(year) ? 29 : MONTH_LENGTHS[month];
  return day >= 1 && day <= length;
}

function parseUtcInstant(value: string): Date | null {
  const trimmed = value.trim();
  const match = UTC_INSTANT.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isRealCalendarDate(year, month, day)) return null;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

const programConfigSchema = z
  .object({
    enabled: z.boolean(),
    signupOpen: z.boolean(),
    deadline: z.union([
      z.string(),
      z.null(),
    ]),
    intro: z
      .string()
      .trim()
      .max(
        VOLUNTEER_PROGRAM_LIMITS.introMax,
        "Introduction is at most 5000 characters.",
      ),
    eligibility: z
      .string()
      .trim()
      .max(
        VOLUNTEER_PROGRAM_LIMITS.eligibilityMax,
        "Eligibility is at most 5000 characters.",
      ),
    interests: z
      .array(interestOptionSchema)
      .max(30, "Configure at most 30 interests."),
    benefits: z
      .array(benefitOptionSchema)
      .max(20, "Configure at most 20 benefits."),
    waiverRequired: z.boolean(),
  })
  .strict()
  .superRefine((config, ctx) => {
    rejectDuplicateIds(
      config.interests.map((interest) => interest.id),
      "Interest",
      ctx,
    );
    rejectDuplicateIds(
      config.benefits.map((benefit) => benefit.id),
      "Benefit",
      ctx,
    );
    if (config.deadline !== null && parseUtcInstant(config.deadline) === null) {
      ctx.addIssue({
        code: "custom",
        path: ["deadline"],
        message: "Deadline must be an inclusive UTC instant, or empty.",
      });
    }
    const enabledInterests = config.interests.filter((interest) => interest.enabled);
    if (config.enabled && config.signupOpen && enabledInterests.length < 1) {
      ctx.addIssue({
        code: "custom",
        path: ["interests"],
        message: "Opening volunteer interest requires at least one enabled interest.",
      });
    }
  });

export function parseVolunteerProgramConfig(
  input: unknown,
): VolunteerProgramResult<StoredVolunteerProgram> {
  const parsed = programConfigSchema.safeParse(input);
  if (!parsed.success) {
    return volunteerProgramFailure("invalid_request", firstZodMessage(parsed.error));
  }
  return {
    ok: true,
    value: {
      enabled: parsed.data.enabled,
      signupOpen: parsed.data.signupOpen,
      deadline:
        parsed.data.deadline === null ? null : parseUtcInstant(parsed.data.deadline),
      intro: parsed.data.intro,
      eligibility: parsed.data.eligibility,
      interests: parsed.data.interests,
      benefits: parsed.data.benefits,
      waiverRequired: parsed.data.waiverRequired,
      currentWaiverVersionId: null,
    },
  };
}

export function parseStoredVolunteerProgram(row: {
  enabled: boolean;
  signupOpen: boolean;
  deadline: Date | null;
  intro: string;
  eligibility: string;
  interests: unknown;
  benefits: unknown;
  waiverRequired: boolean;
  currentWaiverVersionId: string | null;
}): VolunteerProgramResult<StoredVolunteerProgram> {
  if (row.deadline !== null && Number.isNaN(row.deadline.getTime())) {
    return volunteerProgramFailure(
      "config_invalid",
      "Stored volunteer program deadline is invalid.",
    );
  }
  const parsed = parseVolunteerProgramConfig({
    enabled: row.enabled,
    signupOpen: row.signupOpen,
    deadline: row.deadline ? row.deadline.toISOString() : null,
    intro: row.intro,
    eligibility: row.eligibility,
    interests: row.interests,
    benefits: row.benefits,
    waiverRequired: row.waiverRequired,
  });
  if (!parsed.ok) {
    return volunteerProgramFailure(
      "config_invalid",
      "Stored volunteer program configuration is invalid.",
    );
  }
  return {
    ok: true,
    value: {
      ...parsed.value,
      currentWaiverVersionId: row.currentWaiverVersionId,
    },
  };
}

const waiverTextSchema = z
  .string()
  .trim()
  .min(1, "Waiver text is 1 to 30000 characters.")
  .max(VOLUNTEER_PROGRAM_LIMITS.waiverTextMax, "Waiver text is 1 to 30000 characters.");

export function parseWaiverDraftText(
  input: unknown,
): VolunteerProgramResult<{ text: string }> {
  const parsed = z.object({ text: waiverTextSchema }).strict().safeParse(input);
  if (!parsed.success) {
    return volunteerProgramFailure("invalid_request", firstZodMessage(parsed.error));
  }
  return { ok: true, value: { text: parsed.data.text } };
}

const optionalLongText = z
  .string()
  .trim()
  .max(VOLUNTEER_PROGRAM_LIMITS.longTextMax, "Availability, skills, and other help are at most 2000 characters.");

const applicationWaiverSchema = z
  .object({
    accepted: z.boolean(),
    typedName: z.string().optional(),
    version: z.number().int().positive().optional(),
  })
  .strict();

const publicApplicationSchema = z
  .object({
    name: z.string(),
    email: z.string(),
    phone: z.string().nullable().optional(),
    interests: z
      .array(interestIdSchema)
      .min(1, "Choose at least one interest.")
      .max(30, "Choose at most 30 interests."),
    availability: optionalLongText.optional(),
    skills: optionalLongText.optional(),
    otherHelp: optionalLongText.optional(),
    waiver: applicationWaiverSchema.optional(),
  })
  .strict();

export type ParsedVolunteerApplication = {
  name: string;
  email: string;
  phone: string | null;
  interests: string[];
  availability: string;
  skills: string;
  otherHelp: string;
  waiver: {
    accepted: boolean;
    typedName: string;
    version?: number;
  } | null;
};

export function parsePublicVolunteerApplication(
  input: unknown,
): VolunteerProgramResult<ParsedVolunteerApplication> {
  const parsed = publicApplicationSchema.safeParse(input);
  if (!parsed.success) {
    return volunteerProgramFailure("invalid_request", firstZodMessage(parsed.error));
  }
  const name = parsed.data.name.trim();
  if (name.length < VOLUNTEER_PROGRAM_LIMITS.nameMin || name.length > VOLUNTEER_PROGRAM_LIMITS.nameMax) {
    return volunteerProgramFailure("invalid_request", "Name must be 2 to 200 characters.");
  }
  const email = normalizeVolunteerEmail(parsed.data.email);
  if (!email) {
    return volunteerProgramFailure("invalid_request", "Enter a valid email address.");
  }
  let phone: string | null = null;
  if (parsed.data.phone != null) {
    const trimmed = parsed.data.phone.trim();
    if (trimmed.length > VOLUNTEER_PROGRAM_LIMITS.phoneMax) {
      return volunteerProgramFailure("invalid_request", "Phone must be 40 characters or fewer.");
    }
    phone = trimmed.length > 0 ? trimmed : null;
  }
  const seen = new Set<string>();
  for (const id of parsed.data.interests) {
    if (seen.has(id)) {
      return volunteerProgramFailure("interest_duplicate", "Choose each interest once.");
    }
    seen.add(id);
  }
  const waiver = parsed.data.waiver
    ? {
        accepted: parsed.data.waiver.accepted,
        typedName: (parsed.data.waiver.typedName ?? "").trim(),
        ...(parsed.data.waiver.version !== undefined
          ? { version: parsed.data.waiver.version }
          : {}),
      }
    : null;
  if (waiver && waiver.typedName.length > VOLUNTEER_PROGRAM_LIMITS.typedNameMax) {
    return volunteerProgramFailure("invalid_request", "Typed name must be 200 characters or fewer.");
  }
  return {
    ok: true,
    value: {
      name,
      email,
      phone,
      interests: parsed.data.interests,
      availability: parsed.data.availability ?? "",
      skills: parsed.data.skills ?? "",
      otherHelp: parsed.data.otherHelp ?? "",
      waiver,
    },
  };
}

export type CurrentWaiverSnapshot = {
  id: string;
  version: number;
  text: string;
  approved: boolean;
};

export type ApplicationWritePlan = {
  grants: Array<{
    benefitKey: string;
    labelSnapshot: string;
    conditionsSnapshot: string;
  }>;
  acceptance: { waiverVersionId: string; version: number; text: string; typedName: string } | null;
};

/**
 * Enabled, open, deadline, interest, and waiver checks. Callers run this
 * before any duplicate-email branch so a bad request looks the same for a
 * new address and an address already on file.
 */
export function evaluateVolunteerApplication(input: {
  program: StoredVolunteerProgram | null;
  waiver: CurrentWaiverSnapshot | null;
  application: ParsedVolunteerApplication;
  now: Date;
}): VolunteerProgramResult<ApplicationWritePlan> {
  const program = input.program;
  if (!program || !program.enabled) {
    return volunteerProgramFailure(
      "program_disabled",
      "Volunteer interest is not open for this event.",
    );
  }
  if (!program.signupOpen) {
    return volunteerProgramFailure("signup_closed", "Volunteer interest signup is closed.");
  }
  if (!isVolunteerDeadlineOpen(program.deadline, input.now)) {
    return volunteerProgramFailure("deadline_passed", "The volunteer interest deadline has passed.");
  }
  const enabledInterests = program.interests.filter((interest) => interest.enabled);
  if (enabledInterests.length === 0) {
    return volunteerProgramFailure(
      "config_invalid",
      "Volunteer interest signup is not configured with an enabled interest.",
    );
  }
  for (const id of input.application.interests) {
    const option = program.interests.find((interest) => interest.id === id);
    if (!option) {
      return volunteerProgramFailure("interest_invalid", "Choose a current interest.");
    }
    if (!option.enabled) {
      return volunteerProgramFailure("interest_retired", "That interest is no longer offered.");
    }
  }
  if (
    input.application.interests.includes(OTHER_INTEREST_ID) &&
    input.application.otherHelp.trim().length < 1
  ) {
    return volunteerProgramFailure(
      "other_required",
      "Tell us how you would like to help when you choose Other.",
    );
  }

  const waiverDecision = decideWaiver(program, input.waiver, input.application.waiver);
  if (!waiverDecision.ok) return waiverDecision;

  const grants = program.benefits
    .filter((benefit) => benefit.enabled)
    .map((benefit) => ({
      benefitKey: benefit.id,
      labelSnapshot: benefit.label,
      conditionsSnapshot: benefit.conditions,
    }));
  return { ok: true, value: { grants, acceptance: waiverDecision.value } };
}

function decideWaiver(
  program: StoredVolunteerProgram,
  waiver: CurrentWaiverSnapshot | null,
  submitted: ParsedVolunteerApplication["waiver"],
): VolunteerProgramResult<ApplicationWritePlan["acceptance"]> {
  if (!program.waiverRequired) {
    return { ok: true, value: null };
  }
  if (!waiver || !waiver.approved) {
    return volunteerProgramFailure(
      "waiver_unapproved",
      "Volunteer interest cannot collect a waiver until the current wording is approved.",
    );
  }
  const current: PublicWaiverText = { version: waiver.version, text: waiver.text };
  if (submitted?.version !== undefined && submitted.version !== waiver.version) {
    return volunteerProgramFailure(
      "waiver_stale",
      "The waiver changed. Read the current wording and accept it again.",
      current,
    );
  }
  // A page loaded while the waiver was off submits no waiver. Return the
  // approved public wording so that form can reveal the current controls.
  // Unapproved snapshots already returned above and do not reach this.
  if (!submitted) {
    return volunteerProgramFailure(
      "waiver_unchecked",
      "Accept the current waiver and type your name.",
      current,
    );
  }
  if (submitted.accepted !== true) {
    return volunteerProgramFailure(
      "waiver_unchecked",
      "Accept the current waiver and type your name.",
      submitted.version === undefined ? current : undefined,
    );
  }
  if (submitted.version === undefined) {
    return volunteerProgramFailure(
      "waiver_version_required",
      "Accept the current waiver version.",
      current,
    );
  }
  if (submitted.typedName.trim().length < 1) {
    return volunteerProgramFailure(
      "waiver_name_required",
      "Type your name to accept the waiver.",
    );
  }
  return {
    ok: true,
    value: {
      waiverVersionId: waiver.id,
      version: waiver.version,
      text: waiver.text,
      typedName: submitted.typedName.trim(),
    },
  };
}

export type PublicVolunteerInterest = { id: string; label: string };
export type PublicVolunteerBenefit = {
  id: string;
  label: string;
  conditions: string;
};

export type PublicVolunteerProgramDto = {
  event: {
    id: string;
    name: string;
    slug: string;
    startDate: string;
    endDate: string;
  };
  enabled: boolean;
  signupOpen: boolean;
  acceptingApplications: boolean;
  deadline: string | null;
  intro: string;
  eligibility: string;
  interests: PublicVolunteerInterest[];
  benefits: PublicVolunteerBenefit[];
  waiver: PublicWaiverText | null;
};

export const PUBLIC_VOLUNTEER_PROGRAM_KEYS = [
  "event",
  "enabled",
  "signupOpen",
  "acceptingApplications",
  "deadline",
  "intro",
  "eligibility",
  "interests",
  "benefits",
  "waiver",
] as const;

/**
 * Allowlisted public view. Waiver text is included only when this program
 * requires the approved current version. Disabled benefits are omitted.
 * A missing program is closed and carries no suggested promises.
 */
export function toPublicVolunteerProgramDto(input: {
  event: {
    id: string;
    name: string;
    slug: string;
    startDate: Date;
    endDate: Date;
  };
  program: StoredVolunteerProgram | null;
  waiver: CurrentWaiverSnapshot | null;
  now: Date;
}): PublicVolunteerProgramDto {
  const program = input.program;
  const enabledInterests = (program?.interests ?? []).filter((interest) => interest.enabled);
  const enabledBenefits = (program?.benefits ?? []).filter((benefit) => benefit.enabled);
  const waiverReady =
    !program?.waiverRequired ||
    (input.waiver !== null && input.waiver.approved);
  const acceptingApplications =
    program !== null &&
    program.enabled &&
    program.signupOpen &&
    isVolunteerDeadlineOpen(program.deadline, input.now) &&
    enabledInterests.length > 0 &&
    waiverReady;
  const waiver =
    program?.waiverRequired && input.waiver?.approved
      ? { version: input.waiver.version, text: input.waiver.text }
      : null;
  return {
    event: {
      id: input.event.id,
      name: input.event.name,
      slug: input.event.slug,
      startDate: input.event.startDate.toISOString(),
      endDate: input.event.endDate.toISOString(),
    },
    enabled: program?.enabled ?? false,
    signupOpen: program?.signupOpen ?? false,
    acceptingApplications,
    deadline: program?.deadline ? program.deadline.toISOString() : null,
    intro: program?.intro ?? "",
    eligibility: program?.eligibility ?? "",
    interests: program
      ? enabledInterests.map((interest) => ({ id: interest.id, label: interest.label }))
      : [],
    benefits: program
      ? enabledBenefits.map((benefit) => ({
          id: benefit.id,
          label: benefit.label,
          conditions: benefit.conditions,
        }))
      : [],
    waiver,
  };
}

const profilePatchSchema = z
  .object({
    name: z.string().optional(),
    email: z.string().optional(),
    phone: z.string().nullable().optional(),
    interests: z.array(interestIdSchema).max(30).optional(),
    availability: optionalLongText.optional(),
    skills: optionalLongText.optional(),
    otherHelp: optionalLongText.optional(),
    internalNotes: z
      .string()
      .trim()
      .max(VOLUNTEER_PROGRAM_LIMITS.notesMax, "Internal notes are at most 5000 characters.")
      .optional(),
  })
  .strict();

export type ParsedProfilePatch = {
  name?: string;
  email?: string;
  phone?: string | null;
  interests?: string[];
  availability?: string;
  skills?: string;
  otherHelp?: string;
  internalNotes?: string;
};

export function parseVolunteerProfilePatch(
  input: unknown,
): VolunteerProgramResult<ParsedProfilePatch> {
  const parsed = profilePatchSchema.safeParse(input);
  if (!parsed.success) {
    return volunteerProgramFailure("invalid_request", firstZodMessage(parsed.error));
  }
  const patch: ParsedProfilePatch = {};
  if (parsed.data.name !== undefined) {
    const name = parsed.data.name.trim();
    if (name.length < 2 || name.length > 200) {
      return volunteerProgramFailure("invalid_request", "Name must be 2 to 200 characters.");
    }
    patch.name = name;
  }
  if (parsed.data.email !== undefined) {
    const email = normalizeVolunteerEmail(parsed.data.email);
    if (!email) {
      return volunteerProgramFailure("invalid_request", "Enter a valid email address.");
    }
    patch.email = email;
  }
  if (parsed.data.phone !== undefined) {
    if (parsed.data.phone === null) {
      patch.phone = null;
    } else {
      const phone = parsed.data.phone.trim();
      if (phone.length > VOLUNTEER_PROGRAM_LIMITS.phoneMax) {
        return volunteerProgramFailure("invalid_request", "Phone must be 40 characters or fewer.");
      }
      patch.phone = phone.length > 0 ? phone : null;
    }
  }
  if (parsed.data.interests !== undefined) {
    if (parsed.data.interests.length < 1) {
      return volunteerProgramFailure("invalid_request", "Choose at least one interest.");
    }
    const seen = new Set<string>();
    for (const id of parsed.data.interests) {
      if (seen.has(id)) {
        return volunteerProgramFailure("interest_duplicate", "Choose each interest once.");
      }
      seen.add(id);
    }
    patch.interests = parsed.data.interests;
  }
  if (parsed.data.availability !== undefined) patch.availability = parsed.data.availability;
  if (parsed.data.skills !== undefined) patch.skills = parsed.data.skills;
  if (parsed.data.otherHelp !== undefined) patch.otherHelp = parsed.data.otherHelp;
  if (parsed.data.internalNotes !== undefined) patch.internalNotes = parsed.data.internalNotes;
  return { ok: true, value: patch };
}

/**
 * Organizer interest edits may keep a disabled id already used on the
 * profile. Unknown ids are rejected. Other still needs explanatory text.
 */
export function resolveOrganizerInterests(
  program: StoredVolunteerProgram,
  interests: readonly string[],
  otherHelp: string,
): VolunteerProgramResult<string[]> {
  for (const id of interests) {
    if (!program.interests.some((interest) => interest.id === id)) {
      return volunteerProgramFailure("interest_invalid", "Choose a configured interest.");
    }
  }
  if (interests.includes(OTHER_INTEREST_ID) && otherHelp.trim().length < 1) {
    return volunteerProgramFailure(
      "other_required",
      "Tell us how you would like to help when you choose Other.",
    );
  }
  return { ok: true, value: [...interests] };
}

const rosterQuerySchema = z
  .object({
    search: z.string().trim().max(VOLUNTEER_PROGRAM_LIMITS.searchMax).optional(),
    status: z.enum(VOLUNTEER_PROFILE_STATUSES).optional(),
    interestId: interestIdSchema.optional(),
    page: z.number().int().min(1).optional(),
    pageSize: z
      .number()
      .int()
      .min(1)
      .max(VOLUNTEER_PROGRAM_LIMITS.rosterPageSizeMax)
      .optional(),
  })
  .strict();

export type ParsedRosterQuery = {
  search: string;
  status?: VolunteerProfileStatusValue;
  interestId?: string;
  page: number;
  pageSize: number;
  skip: number;
};

export function parseVolunteerRosterQuery(
  input: unknown,
): VolunteerProgramResult<ParsedRosterQuery> {
  const parsed = rosterQuerySchema.safeParse(input ?? {});
  if (!parsed.success) {
    return volunteerProgramFailure("invalid_request", firstZodMessage(parsed.error));
  }
  const page = parsed.data.page ?? 1;
  const pageSize = parsed.data.pageSize ?? VOLUNTEER_PROGRAM_LIMITS.rosterPageSize;
  const skip = (page - 1) * pageSize;
  if (!Number.isSafeInteger(skip) || skip > MAX_PAGINATION_SKIP) {
    return volunteerProgramFailure("invalid_request", "Page is out of range.");
  }
  return {
    ok: true,
    value: {
      search: parsed.data.search ?? "",
      ...(parsed.data.status ? { status: parsed.data.status } : {}),
      ...(parsed.data.interestId ? { interestId: parsed.data.interestId } : {}),
      page,
      pageSize,
      skip,
    },
  };
}

export function parseVolunteerProfileStatus(
  input: unknown,
): VolunteerProgramResult<VolunteerProfileStatusValue> {
  const parsed = z.enum(VOLUNTEER_PROFILE_STATUSES).safeParse(input);
  if (!parsed.success) {
    return volunteerProgramFailure("invalid_request", "Status must be one of the five volunteer profile statuses.");
  }
  return { ok: true, value: parsed.data };
}

export function parseVolunteerBenefitStatus(
  input: unknown,
): VolunteerProgramResult<VolunteerBenefitGrantStatusValue> {
  const parsed = z.enum(VOLUNTEER_BENEFIT_GRANT_STATUSES).safeParse(input);
  if (!parsed.success) {
    return volunteerProgramFailure("invalid_request", "Benefit status must be PENDING or FULFILLED.");
  }
  return { ok: true, value: parsed.data };
}

export type VolunteerRosterCsvRow = {
  id: string;
  name: string;
  email: string;
  phone: string;
  status: string;
  interests: string;
  availability: string;
  skills: string;
  otherHelp: string;
  createdAt: string;
};

const ROSTER_CSV_COLUMNS = [
  { key: "name", label: "Name" },
  { key: "email", label: "Email" },
  { key: "phone", label: "Phone" },
  { key: "status", label: "Status" },
  { key: "interests", label: "Interests" },
  { key: "availability", label: "Availability" },
  { key: "skills", label: "Skills" },
  { key: "otherHelp", label: "Other help" },
  { key: "createdAt", label: "Created at" },
] as const;

/**
 * Organizer CSV. Formula neutralization and RFC-4180 quoting come from the
 * report helper (`escapeCsvField` / `toCsv`), including leading tab, CR, and
 * spaces before = + - @. Internal notes and waiver text are not columns.
 * Callers must refuse a result larger than the export max instead of trimming.
 */
export function volunteerRosterToCsv(
  rows: readonly VolunteerRosterCsvRow[],
  generatedAt: Date,
): string {
  const result: ReportResult = {
    key: "volunteer-interest-roster",
    title: "Volunteer interest roster",
    columns: ROSTER_CSV_COLUMNS.map((column) => ({
      key: column.key,
      label: column.label,
    })),
    rows: rows.map((row) => ({
      __rowId: row.id,
      name: row.name,
      email: row.email,
      phone: row.phone,
      status: row.status,
      interests: row.interests,
      availability: row.availability,
      skills: row.skills,
      otherHelp: row.otherHelp,
      createdAt: row.createdAt,
    })),
    rowCount: rows.length,
    truncated: false,
    limit: VOLUNTEER_PROGRAM_LIMITS.exportMax,
    summary: [],
    generatedAt: generatedAt.toISOString(),
  };
  return toCsv(result);
}
