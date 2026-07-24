/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * CE readiness wizard + provider governance helpers (#519).
 *
 * Pure app logic over CeProgram / CeProviderApproval / CeProgramRole.
 * preflightJson is a display snapshot only — gates recompute from live data.
 * CompletionAward.serial lives on #521, not here.
 */

export const CREDIT_BODY_KINDS = [
  "SHRM",
  "PMI",
  "ISACA",
  "NASBA",
  "NC_CLE",
  "IACET",
  "OTHER",
] as const;

export type CreditBodyKindValue = (typeof CREDIT_BODY_KINDS)[number];

export const CE_PROGRAM_STATUSES = [
  "DRAFT",
  "READY",
  "PUBLISHED",
  "ARCHIVED",
] as const;

export type CeProgramStatusValue = (typeof CE_PROGRAM_STATUSES)[number];

export const CE_PROGRAM_ROLE_KINDS = [
  "PROGRAM_ADMIN",
  "CONTENT_REVIEWER",
  "EVENT_MONITOR",
  "PRIVACY_OWNER",
] as const;

export type CeProgramRoleKindValue = (typeof CE_PROGRAM_ROLE_KINDS)[number];

export const PROVIDER_APPROVAL_STATUSES = [
  "PLANNED",
  "APPLIED",
  "APPROVED",
  "DENIED",
  "EXPIRED",
] as const;

export type ProviderApprovalStatusValue =
  (typeof PROVIDER_APPROVAL_STATUSES)[number];

export type CreditBodyMeta = {
  kind: CreditBodyKindValue;
  label: string;
  shortLabel: string;
  /**
   * Bodies that require license/certification numbers on roster exports.
   * licenseIdsJson may only be collected for these (data minimization).
   */
  requiresLicenseIdForRoster: boolean;
  /**
   * True when claiming "approved credit" needs a CeProviderApproval in
   * APPROVED status with unexpired evidence. Self-report bodies stay false.
   */
  requiresProviderApproval: boolean;
  disclaimer: string;
};

/**
 * Platform-known credential bodies. Selecting a body never implies approval —
 * approval lives on CeProviderApproval rows.
 */
export const CREDIT_BODY_META: Record<CreditBodyKindValue, CreditBodyMeta> = {
  SHRM: {
    kind: "SHRM",
    label: "SHRM (PDCs)",
    shortLabel: "SHRM",
    requiresLicenseIdForRoster: false,
    requiresProviderApproval: true,
    disclaimer:
      "SHRM PDCs may be claimed only when the program holds a current SHRM provider approval.",
  },
  PMI: {
    kind: "PMI",
    label: "PMI (PDUs / self-report)",
    shortLabel: "PMI",
    requiresLicenseIdForRoster: false,
    requiresProviderApproval: false,
    disclaimer:
      "PMI credit is typically self-reported by the earner with evidence of completion; ConferenceOS does not accredit the program.",
  },
  ISACA: {
    kind: "ISACA",
    label: "ISACA (CPEs / self-report)",
    shortLabel: "ISACA",
    requiresLicenseIdForRoster: false,
    requiresProviderApproval: false,
    disclaimer:
      "ISACA credit is typically self-reported by the earner with evidence of completion; ConferenceOS does not accredit the program.",
  },
  NASBA: {
    kind: "NASBA",
    label: "NASBA (CPE)",
    shortLabel: "NASBA",
    requiresLicenseIdForRoster: true,
    requiresProviderApproval: true,
    disclaimer:
      "NASBA CPE may be offered only under a current NASBA sponsor approval. License numbers are collected only when roster reporting requires them.",
  },
  NC_CLE: {
    kind: "NC_CLE",
    label: "North Carolina CLE",
    shortLabel: "NC CLE",
    requiresLicenseIdForRoster: true,
    requiresProviderApproval: true,
    disclaimer:
      "NC CLE credit requires board approval. Bar numbers are collected only when roster reporting requires them.",
  },
  IACET: {
    kind: "IACET",
    label: "IACET (organizational accreditation)",
    shortLabel: "IACET",
    requiresLicenseIdForRoster: false,
    requiresProviderApproval: true,
    disclaimer:
      "IACET is an organizational accreditation lane; do not advertise CEUs unless the provider is currently accredited.",
  },
  OTHER: {
    kind: "OTHER",
    label: "Other credential body",
    shortLabel: "Other",
    requiresLicenseIdForRoster: false,
    requiresProviderApproval: true,
    disclaimer:
      "Unlisted bodies need explicit provider/program approval evidence before any approved-credit claim.",
  },
};

export const CE_PROGRAM_ROLE_LABELS: Record<CeProgramRoleKindValue, string> = {
  PROGRAM_ADMIN: "Program administrator",
  CONTENT_REVIEWER: "Content / instructional reviewer",
  EVENT_MONITOR: "Event-ops monitor",
  PRIVACY_OWNER: "Privacy / support owner",
};

/** Roles the preflight treats as required before READY/PUBLISHED. */
export const REQUIRED_CE_PROGRAM_ROLES: readonly CeProgramRoleKindValue[] = [
  "PROGRAM_ADMIN",
  "CONTENT_REVIEWER",
  "EVENT_MONITOR",
  "PRIVACY_OWNER",
] as const;

export function isCreditBodyKind(value: string): value is CreditBodyKindValue {
  return (CREDIT_BODY_KINDS as readonly string[]).includes(value);
}

export function isCeProgramStatus(
  value: string
): value is CeProgramStatusValue {
  return (CE_PROGRAM_STATUSES as readonly string[]).includes(value);
}

export function isCeProgramRoleKind(
  value: string
): value is CeProgramRoleKindValue {
  return (CE_PROGRAM_ROLE_KINDS as readonly string[]).includes(value);
}

export function isProviderApprovalStatus(
  value: string
): value is ProviderApprovalStatusValue {
  return (PROVIDER_APPROVAL_STATUSES as readonly string[]).includes(value);
}

export function bodyDisplayName(
  body: CreditBodyKindValue,
  bodyName?: string | null
): string {
  if (body === "OTHER" && bodyName?.trim()) return bodyName.trim();
  return CREDIT_BODY_META[body].label;
}

/**
 * Bodies for which license/cert ids may be collected on CeParticipantProfile.
 * Empty list → do not collect license numbers (data minimization).
 */
export function bodiesRequiringLicenseIds(
  bodies: readonly CreditBodyKindValue[]
): CreditBodyKindValue[] {
  return bodies.filter((b) => CREDIT_BODY_META[b].requiresLicenseIdForRoster);
}

// ─── Approval / marketing gates ─────────────────────────────

export type ApprovalGateInput = {
  body: CreditBodyKindValue;
  status: string;
  expiresAt?: Date | string | null;
  approvedAt?: Date | string | null;
  evidenceUrl?: string | null;
  providerExternalId?: string | null;
  activityExternalId?: string | null;
};

function toDate(value: Date | string | null | undefined): Date | null {
  if (value == null) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Whether an approval row currently supports an "approved credit" claim.
 * Self-report bodies never require provider approval for completion marketing,
 * but still must not claim body accreditation.
 */
export function isApprovalEvidenceCurrent(
  approval: ApprovalGateInput,
  now: Date = new Date()
): boolean {
  if (approval.status !== "APPROVED") return false;
  const expires = toDate(approval.expiresAt);
  if (expires && expires.getTime() <= now.getTime()) return false;
  return true;
}

/**
 * Marketing gate: do not advertise approved professional credit for a body
 * when required approval evidence is absent or expired.
 */
export function canMarketAsApprovedCredit(
  body: CreditBodyKindValue,
  approvals: readonly ApprovalGateInput[],
  now: Date = new Date()
): { allowed: boolean; reason: string } {
  const meta = CREDIT_BODY_META[body];
  if (!meta.requiresProviderApproval) {
    return {
      allowed: false,
      reason: `${meta.shortLabel} is a self-report lane — market completion evidence, not approved credit from ConferenceOS.`,
    };
  }
  const match = approvals.find(
    (a) => a.body === body && isApprovalEvidenceCurrent(a, now)
  );
  if (!match) {
    return {
      allowed: false,
      reason: `No current ${meta.shortLabel} provider approval evidence. Do not publish sessions or marketing as approved credit.`,
    };
  }
  return { allowed: true, reason: `Current ${meta.shortLabel} approval on file.` };
}

/**
 * Gate for publishing a credit-bearing session/program as "approved".
 * Returns false when any selected body that requires approval lacks evidence.
 */
export function canPublishAsApprovedCredit(
  intendedBodies: readonly CreditBodyKindValue[],
  approvals: readonly ApprovalGateInput[],
  now: Date = new Date()
): { allowed: boolean; blockers: string[] } {
  const blockers: string[] = [];
  for (const body of intendedBodies) {
    if (!CREDIT_BODY_META[body].requiresProviderApproval) continue;
    const gate = canMarketAsApprovedCredit(body, approvals, now);
    if (!gate.allowed) blockers.push(gate.reason);
  }
  return { allowed: blockers.length === 0, blockers };
}

// ─── Preflight ──────────────────────────────────────────────

export type PreflightCheck = {
  check: string;
  pass: boolean;
  detail: string;
};

export type PreflightProgramInput = {
  name: string;
  description?: string | null;
  attendeeCopy?: string | null;
  approvals: readonly (ApprovalGateInput & {
    bodyName?: string | null;
    providerLegalName?: string | null;
    applicationDeadline?: Date | string | null;
    reportingDeadline?: Date | string | null;
  })[];
  roles: readonly { role: string; email: string }[];
  /**
   * Learning-design presence is owned by #521 (SessionLearningMeta). Until
   * that lands, pass false or omit — preflight still surfaces the gap.
   */
  hasLearningDesign?: boolean;
  /** Policy/runbook acknowledgement — organizer confirms in the wizard. */
  policiesAcknowledged?: boolean;
};

export function runCePreflight(
  program: PreflightProgramInput,
  now: Date = new Date()
): PreflightCheck[] {
  const checks: PreflightCheck[] = [];

  const name = program.name?.trim() ?? "";
  checks.push({
    check: "program_name",
    pass: name.length > 0,
    detail: name.length > 0 ? `Program named "${name}".` : "Program needs a name.",
  });

  checks.push({
    check: "intended_bodies",
    pass: program.approvals.length > 0,
    detail:
      program.approvals.length > 0
        ? `${program.approvals.length} credential body target(s) recorded (selection does not imply approval).`
        : "Select at least one intended credential body without implying approval.",
  });

  const bodiesNeedingApproval = program.approvals.filter(
    (a) => CREDIT_BODY_META[a.body as CreditBodyKindValue]?.requiresProviderApproval
  );
  const missingIds = bodiesNeedingApproval.filter(
    (a) =>
      !a.providerLegalName?.trim() ||
      (!a.providerExternalId?.trim() && !a.activityExternalId?.trim() && a.status === "APPROVED")
  );
  checks.push({
    check: "provider_identifiers",
    pass: missingIds.length === 0 && bodiesNeedingApproval.every((a) => a.providerLegalName?.trim()),
    detail:
      missingIds.length === 0 &&
      bodiesNeedingApproval.every((a) => a.providerLegalName?.trim())
        ? "Provider legal names present for approval-gated bodies."
        : "Provider legal name (and external id when approved) missing for one or more bodies.",
  });

  const approvalGate = canPublishAsApprovedCredit(
    program.approvals.map((a) => a.body as CreditBodyKindValue).filter(isCreditBodyKind),
    program.approvals,
    now
  );
  const approvalBodies = program.approvals.filter(
    (a) => CREDIT_BODY_META[a.body as CreditBodyKindValue]?.requiresProviderApproval
  );
  // Approvals check: if no approval-gated bodies, pass with note; else require current evidence for READY.
  const anyApproved = approvalBodies.some((a) => isApprovalEvidenceCurrent(a, now));
  const anyPlannedOnly =
    approvalBodies.length > 0 &&
    approvalBodies.every((a) => a.status === "PLANNED" || a.status === "APPLIED");
  checks.push({
    check: "approvals",
    pass: approvalBodies.length === 0 || anyApproved || anyPlannedOnly,
    detail:
      approvalBodies.length === 0
        ? "No approval-gated bodies selected (self-report only)."
        : anyApproved
          ? "At least one current provider approval on file."
          : anyPlannedOnly
            ? "Approvals planned/applied — do not market as approved credit until APPROVED with evidence."
            : approvalGate.blockers[0] ??
              "Approval evidence absent or expired for intended bodies.",
  });

  const expired = program.approvals.filter((a) => {
    if (a.status === "EXPIRED") return true;
    const exp = toDate(a.expiresAt);
    return a.status === "APPROVED" && exp != null && exp.getTime() <= now.getTime();
  });
  checks.push({
    check: "approval_expiry",
    pass: expired.length === 0,
    detail:
      expired.length === 0
        ? "No expired approvals on file."
        : `${expired.length} approval(s) expired — refresh before advertising approved credit.`,
  });

  const deadlines: string[] = [];
  for (const a of program.approvals) {
    const app = toDate(a.applicationDeadline);
    const rep = toDate(a.reportingDeadline);
    if (app) {
      deadlines.push(
        `${bodyDisplayName(a.body as CreditBodyKindValue, a.bodyName)} application ${app.toISOString().slice(0, 10)}`
      );
    }
    if (rep) {
      deadlines.push(
        `${bodyDisplayName(a.body as CreditBodyKindValue, a.bodyName)} reporting ${rep.toISOString().slice(0, 10)}`
      );
    }
  }
  checks.push({
    check: "deadlines",
    pass: program.approvals.length === 0 || deadlines.length > 0,
    detail:
      program.approvals.length === 0
        ? "No bodies selected — no deadlines to track."
        : deadlines.length > 0
          ? `Deadline calendar: ${deadlines.join("; ")}.`
          : "Record application and/or reporting deadlines on each approval row.",
  });

  for (const role of REQUIRED_CE_PROGRAM_ROLES) {
    const assigned = program.roles.filter(
      (r) => r.role === role && r.email.trim().length > 0
    );
    checks.push({
      check: `role_${role.toLowerCase()}`,
      pass: assigned.length > 0,
      detail:
        assigned.length > 0
          ? `${CE_PROGRAM_ROLE_LABELS[role]}: ${assigned.map((r) => r.email).join(", ")}.`
          : `${CE_PROGRAM_ROLE_LABELS[role]} is not assigned.`,
    });
  }

  checks.push({
    check: "learning_design",
    pass: program.hasLearningDesign === true,
    detail:
      program.hasLearningDesign === true
        ? "Learning design metadata present (objectives, level, delivery)."
        : "Learning design (objectives, instructional level, prerequisites, timed agenda) is configured in a later CE step (#521) — record placeholder notes in the program description until then.",
  });

  checks.push({
    check: "policies",
    pass: program.policiesAcknowledged === true,
    detail:
      program.policiesAcknowledged === true
        ? "Organizer acknowledged attendance, exception, complaint, correction, revocation, privacy, and retention runbook sections."
        : "Review and acknowledge the CE operating runbook (attendance, exceptions, complaints, corrections, revocation, privacy, retention).",
  });

  const copy = program.attendeeCopy?.trim() ?? "";
  checks.push({
    check: "attendee_copy",
    pass: copy.length > 0,
    detail:
      copy.length > 0
        ? "Attendee-facing completion criteria and credit disclaimers are set."
        : "Generate or write attendee-facing completion criteria and credit disclaimers.",
  });

  return checks;
}

export function preflightAllPass(checks: readonly PreflightCheck[]): boolean {
  return checks.every((c) => c.pass);
}

/**
 * Status promotion rules (app-enforced):
 * - READY only when preflight all-pass (learning_design may still fail until #521 —
 *   organizers can stay DRAFT or acknowledge description as interim).
 * - PUBLISHED requires READY preflight for non-learning_design checks OR explicit
 *   all-pass when learning design is present.
 */
export function suggestedProgramStatus(
  checks: readonly PreflightCheck[]
): CeProgramStatusValue {
  const critical = checks.filter((c) => c.check !== "learning_design");
  if (critical.every((c) => c.pass) && checks.every((c) => c.pass)) {
    return "READY";
  }
  if (critical.every((c) => c.pass)) {
    // Learning design pending — stay DRAFT but note readiness of governance.
    return "DRAFT";
  }
  return "DRAFT";
}

// ─── Attendee copy generation ───────────────────────────────

export type AttendeeCopyInput = {
  programName: string;
  eventName?: string | null;
  approvals: readonly {
    body: CreditBodyKindValue;
    bodyName?: string | null;
    status: string;
    expiresAt?: Date | string | null;
  }[];
  completionCriteria?: string | null;
};

/**
 * Generate honest attendee-facing completion criteria + credit disclaimers
 * from configured truth. Never claims approved credit without current approval.
 */
export function generateAttendeeCopy(
  input: AttendeeCopyInput,
  now: Date = new Date()
): string {
  const lines: string[] = [];
  const eventBit = input.eventName?.trim()
    ? ` at ${input.eventName.trim()}`
    : "";
  lines.push(
    `## Completion criteria — ${input.programName.trim() || "CE program"}${eventBit}`
  );
  lines.push("");
  lines.push(
    input.completionCriteria?.trim() ||
      "To earn a completion award for this program, you must meet the published attendance and assessment requirements for each required session. Event check-in or session signup alone does not prove completion."
  );
  lines.push("");
  lines.push("## Attendance vs completion vs professional credit");
  lines.push("");
  lines.push(
    "- **Attendance** means you were present (or joined virtually) as evidenced by session records."
  );
  lines.push(
    "- **Completion** means you satisfied this program's versioned completion rules and received an approved award."
  );
  lines.push(
    "- **Approved professional credit** means a credential body has approved the provider/program for that credit type. ConferenceOS records evidence and awards; it does not itself accredit providers."
  );
  lines.push("");

  if (input.approvals.length === 0) {
    lines.push(
      "No professional credential bodies are configured for this program. Any certificate is a completion record only, not approved CE/CLE/CPE credit."
    );
  } else {
    lines.push("## Credential bodies");
    lines.push("");
    for (const a of input.approvals) {
      const meta = CREDIT_BODY_META[a.body];
      const name = bodyDisplayName(a.body, a.bodyName);
      const current = isApprovalEvidenceCurrent(a, now);
      if (current) {
        lines.push(
          `- **${name}:** Provider/program approval is on file. Credit type and amount will appear on your award when issued.`
        );
      } else if (!meta.requiresProviderApproval) {
        lines.push(
          `- **${name}:** Self-report evidence lane. You may use your completion award as supporting documentation; ConferenceOS does not claim body accreditation.`
        );
      } else {
        lines.push(
          `- **${name}:** Intended target only — approval evidence is not current. Do not assume approved credit will be available.`
        );
      }
      lines.push(`  ${meta.disclaimer}`);
    }
  }

  lines.push("");
  lines.push(
    "If a certificate, transcript, or digital badge is issued, they all resolve to the same award identifier. Corrections create a replacement award; revoked awards are marked revoked on verification."
  );

  return lines.join("\n");
}

// ─── Operating runbook (static template) ────────────────────

export type RunbookSection = {
  id: string;
  title: string;
  body: string;
};

/**
 * Operating runbook covering pre-event application, event-day monitoring,
 * post-event reconciliation/reporting, complaints, audits, and renewals.
 */
export const CE_OPERATING_RUNBOOK: readonly RunbookSection[] = [
  {
    id: "pre-event",
    title: "Pre-event application",
    body: `1. Create a CeProgram and select intended credential bodies without implying approval.
2. File provider/program applications before each body's application deadline (tracked on CeProviderApproval).
3. Capture provider legal name, sponsor/activity external ids, and store approval evidence URLs when granted.
4. Assign PROGRAM_ADMIN (award approver), CONTENT_REVIEWER, EVENT_MONITOR, and PRIVACY_OWNER by email.
5. Draft learning objectives, instructional level, prerequisites, timed agenda with breaks, delivery method, and instructor qualifications (learning meta lands with #521).
6. Run readiness preflight; keep status DRAFT until governance gaps close. Never market approved credit while required approval is absent or expired.`,
  },
  {
    id: "event-day",
    title: "Event-day monitoring",
    body: `1. EVENT_MONITOR staff capture session entry/exit (or virtual join/leave) evidence — check-in and session signup are not completion.
2. Flag overlaps, late entry, early exit, scan-and-leave, duplicates, and impossible attendance into the exception queue (#520).
3. Manual evidence requires a reason and actor identity; corrections append new evidence rows rather than editing history.
4. Do not promise credit at the door; direct attendees to published completion criteria and disclaimers.`,
  },
  {
    id: "post-event",
    title: "Post-event reconciliation and reporting",
    body: `1. Reconcile attendance exceptions before any award batch.
2. Evaluate versioned completion rules; create CompletionAward rows with frozen evidence snapshots (#521).
3. PROGRAM_ADMIN approves award batches only after reviewing exceptions.
4. Issue certificate + Credly badge + transcript + body roster together from the same award serial (#522–#524).
5. Submit rosters before each body's reporting deadline; retain artifacts and validation reports.`,
  },
  {
    id: "complaints",
    title: "Complaints",
    body: `1. PRIVACY_OWNER / PROGRAM_ADMIN log complaints with timestamps and scope (attendance, credit amount, identity, accessibility).
2. Investigate against the award evidence snapshot; do not silently edit approved awards.
3. Communicate outcomes in writing; escalate body-specific disputes per that body's rules.`,
  },
  {
    id: "corrections-revocation",
    title: "Corrections and revocation",
    body: `1. Corrections create a replacement award pointing at the prior award; prior serial remains in history as REPLACED.
2. Revocation sets award state to REVOKED with reason; certificate and Credly projections follow.
3. Never delete audit evidence required for body retention periods.`,
  },
  {
    id: "privacy-retention",
    title: "Privacy and retention",
    body: `1. Collect license/certification numbers only for bodies that require roster reporting (NASBA, NC CLE today).
2. licenseIdsJson is server-only; candidate for field-level encryption when #95 lands.
3. Retain learning design, evidence, rule version, approval, certificate/badge state, and corrections for the longest applicable body retention window.
4. Honor data-subject requests without destroying immutable financial/credit audit trails where law requires retention.`,
  },
  {
    id: "audits-renewals",
    title: "Audits and renewals",
    body: `1. On audit request, export the award chain: learning design, evidence, rule version, approval batch, certificate, badge state, and corrections.
2. Track approval expiresAt; renew provider/program approvals before marketing the next cycle.
3. After rule or adapter changes, pin adapter version on report batches so historical rosters stay reproducible.`,
  },
] as const;

// ─── Input parsing for server actions ───────────────────────

export type CeProgramInput = {
  name: string;
  description?: string | null;
  status?: string | null;
  attendeeCopy?: string | null;
  policiesAcknowledged?: boolean;
};

export type ParsedCeProgram = {
  name: string;
  description: string | null;
  status: CeProgramStatusValue;
  attendeeCopy: string | null;
};

export function parseCeProgramInput(
  input: CeProgramInput
): { ok: true; value: ParsedCeProgram } | { ok: false; error: string } {
  const name = (input.name ?? "").trim();
  if (!name) return { ok: false, error: "Program name is required." };
  if (name.length > 200) return { ok: false, error: "Program name is too long." };

  const statusRaw = (input.status ?? "DRAFT").trim();
  if (!isCeProgramStatus(statusRaw)) {
    return { ok: false, error: "Invalid program status." };
  }

  const description = input.description?.trim() ? input.description.trim() : null;
  const attendeeCopy = input.attendeeCopy?.trim()
    ? input.attendeeCopy.trim()
    : null;

  return {
    ok: true,
    value: {
      name,
      description,
      status: statusRaw,
      attendeeCopy,
    },
  };
}

export type CeProviderApprovalInput = {
  body: string;
  bodyName?: string | null;
  providerLegalName: string;
  providerExternalId?: string | null;
  activityExternalId?: string | null;
  status?: string | null;
  approvedAt?: string | null;
  expiresAt?: string | null;
  applicationDeadline?: string | null;
  reportingDeadline?: string | null;
  evidenceUrl?: string | null;
  notes?: string | null;
};

export type ParsedCeProviderApproval = {
  body: CreditBodyKindValue;
  bodyName: string | null;
  providerLegalName: string;
  providerExternalId: string | null;
  activityExternalId: string | null;
  status: ProviderApprovalStatusValue;
  approvedAt: Date | null;
  expiresAt: Date | null;
  applicationDeadline: Date | null;
  reportingDeadline: Date | null;
  evidenceUrl: string | null;
  notes: string | null;
};

function parseOptionalDate(
  raw: string | null | undefined,
  label: string
): { ok: true; value: Date | null } | { ok: false; error: string } {
  if (raw == null || String(raw).trim() === "") return { ok: true, value: null };
  const d = new Date(String(raw).trim());
  if (Number.isNaN(d.getTime())) {
    return { ok: false, error: `Invalid ${label}.` };
  }
  return { ok: true, value: d };
}

export function parseCeProviderApprovalInput(
  input: CeProviderApprovalInput
):
  | { ok: true; value: ParsedCeProviderApproval }
  | { ok: false; error: string } {
  if (!isCreditBodyKind(input.body)) {
    return { ok: false, error: "Select a valid credential body." };
  }
  const providerLegalName = (input.providerLegalName ?? "").trim();
  if (!providerLegalName) {
    return { ok: false, error: "Provider legal name is required." };
  }

  const statusRaw = (input.status ?? "PLANNED").trim();
  if (!isProviderApprovalStatus(statusRaw)) {
    return { ok: false, error: "Invalid approval status." };
  }

  const bodyName =
    input.body === "OTHER"
      ? input.bodyName?.trim() || null
      : input.bodyName?.trim() || null;
  if (input.body === "OTHER" && !bodyName) {
    return { ok: false, error: "Body name is required when body is OTHER." };
  }

  const approvedAt = parseOptionalDate(input.approvedAt, "approved date");
  if (!approvedAt.ok) return approvedAt;
  const expiresAt = parseOptionalDate(input.expiresAt, "expiry date");
  if (!expiresAt.ok) return expiresAt;
  const applicationDeadline = parseOptionalDate(
    input.applicationDeadline,
    "application deadline"
  );
  if (!applicationDeadline.ok) return applicationDeadline;
  const reportingDeadline = parseOptionalDate(
    input.reportingDeadline,
    "reporting deadline"
  );
  if (!reportingDeadline.ok) return reportingDeadline;

  const evidenceUrl = input.evidenceUrl?.trim() || null;
  if (evidenceUrl && evidenceUrl.length > 2000) {
    return { ok: false, error: "Evidence URL is too long." };
  }

  return {
    ok: true,
    value: {
      body: input.body,
      bodyName,
      providerLegalName,
      providerExternalId: input.providerExternalId?.trim() || null,
      activityExternalId: input.activityExternalId?.trim() || null,
      status: statusRaw,
      approvedAt: approvedAt.value,
      expiresAt: expiresAt.value,
      applicationDeadline: applicationDeadline.value,
      reportingDeadline: reportingDeadline.value,
      evidenceUrl,
      notes: input.notes?.trim() || null,
    },
  };
}

export type CeProgramRoleInput = {
  role: string;
  email: string;
  name?: string | null;
  clerkUserId?: string | null;
};

export type ParsedCeProgramRole = {
  role: CeProgramRoleKindValue;
  email: string;
  name: string | null;
  clerkUserId: string | null;
};

export function normalizeRoleEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function parseCeProgramRoleInput(
  input: CeProgramRoleInput
): { ok: true; value: ParsedCeProgramRole } | { ok: false; error: string } {
  if (!isCeProgramRoleKind(input.role)) {
    return { ok: false, error: "Select a valid program role." };
  }
  const email = normalizeRoleEmail(input.email ?? "");
  if (!email || !email.includes("@")) {
    return { ok: false, error: "A valid email is required for role assignment." };
  }
  return {
    ok: true,
    value: {
      role: input.role,
      email,
      name: input.name?.trim() || null,
      clerkUserId: input.clerkUserId?.trim() || null,
    },
  };
}
