/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1352 SpeakerApplicant backfill: one person row per normalized CFP email,
 * plus sessionId repair for ACCEPTED submissions with an unambiguous
 * same-event title match.
 *
 * Pure planning and the apply loop live here so the CLI script and the
 * unit tests share one implementation. Writes are batched. Dry-run is the
 * default at the CLI.
 *
 * Consent: every newly created SpeakerApplicant gets outreachOptIn=false.
 * This module never sets that flag true and never bulk-exports applicants.
 */

export const DEFAULT_BACKFILL_BATCH_SIZE = 200;

/** Status that means the talk was accepted into the program (#1352). */
export const CFP_ACCEPTED_STATUS = "ACCEPTED" as const;

/** Stable AuditLog action — the durable, queryable completion receipt. */
export const SPEAKER_APPLICANT_RECEIPT_ACTION =
  "cfp.speaker_applicant.backfill.complete";
export const SPEAKER_APPLICANT_RECEIPT_ENTITY_TYPE = "migration";
export const SPEAKER_APPLICANT_RECEIPT_ENTITY_ID =
  "20260830060000_speaker_applicant_1352";
export const SPEAKER_APPLICANT_RECEIPT_ACTOR_ID = "backfill-speaker-applicant";

export type CfpSubmissionStatus =
  | "SUBMITTED"
  | "UNDER_REVIEW"
  | "ACCEPTED"
  | "DECLINED"
  | "WAITLISTED"
  | "WITHDRAWN"
  | "CONFIRMED"
  | "NO_SHOW";

export function parseSpeakerApplicantBackfillArgs(argv: string[]): {
  apply: boolean;
  dryRun: boolean;
  batchSize: number;
} {
  const apply = argv.includes("--apply");
  let batchSize = DEFAULT_BACKFILL_BATCH_SIZE;
  for (const arg of argv) {
    if (arg.startsWith("--batch-size=")) {
      const parsed = Number.parseInt(arg.slice("--batch-size=".length), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        batchSize = parsed;
      }
    }
  }
  return { apply, dryRun: !apply, batchSize };
}

/** `lower(trim(email))` — the SpeakerApplicant join key. */
export function normalizeApplicantEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Case- and whitespace-normalized talk/session title. Never strips punctuation. */
export function normalizeTalkTitle(title: string): string {
  return title.trim().replace(/\s+/g, " ").toLowerCase();
}

export type SpeakerApplicantCreateFields = {
  emailNorm: string;
  firstName: string;
  lastName: string;
  organization: string | null;
  jobTitle: string | null;
  linkedinUrl: string | null;
  outreachOptIn: false;
  firstSeenAt: Date;
  lastSeenAt: Date;
};

/**
 * Direct-create path for a SpeakerApplicant. `outreachOptIn` is always
 * false — callers cannot pass it in. Used by the backfill and tests.
 */
export function speakerApplicantCreateFields(input: {
  email: string;
  firstName: string;
  lastName: string;
  organization?: string | null;
  jobTitle?: string | null;
  linkedinUrl?: string | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
}): SpeakerApplicantCreateFields {
  return {
    emailNorm: normalizeApplicantEmail(input.email),
    firstName: input.firstName,
    lastName: input.lastName,
    organization: input.organization ?? null,
    jobTitle: input.jobTitle ?? null,
    linkedinUrl: input.linkedinUrl ?? null,
    outreachOptIn: false,
    firstSeenAt: input.firstSeenAt,
    lastSeenAt: input.lastSeenAt,
  };
}

export async function createSpeakerApplicant(
  db: { speakerApplicant: { create: SpeakerApplicantStore["create"] } },
  input: Parameters<typeof speakerApplicantCreateFields>[0],
): Promise<{ id: string; outreachOptIn: boolean }> {
  const data = speakerApplicantCreateFields(input);
  return db.speakerApplicant.create({ data });
}

export type SubmissionRow = {
  id: string;
  eventId: string;
  email: string;
  firstName: string;
  lastName: string;
  organization: string | null;
  jobTitle: string | null;
  linkedinUrl: string | null;
  talkTitle: string;
  status: string;
  sessionId: string | null;
  applicantId: string | null;
  createdAt: Date;
};

export type ApplicantRow = {
  id: string;
  emailNorm: string;
  firstName: string;
  lastName: string;
  organization: string | null;
  jobTitle: string | null;
  linkedinUrl: string | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  outreachOptIn: boolean;
};

export type SessionRow = {
  id: string;
  eventId: string;
  title: string;
};

export type UnmatchedSessionReason =
  | "zero_matches"
  | "multiple_matches"
  | "session_matches_multiple_submissions"
  | "session_already_linked";

export type UnmatchedSession = {
  submissionId: string;
  eventId: string;
  talkTitle: string;
  reason: UnmatchedSessionReason;
  matchCount: number;
};

export type ApplicantCreatePlan = SpeakerApplicantCreateFields;

export type ApplicantUpdatePlan = {
  id: string;
  firstName: string;
  lastName: string;
  organization: string | null;
  jobTitle: string | null;
  linkedinUrl: string | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
};

export type SubmissionLinkPlan = {
  submissionId: string;
  emailNorm: string;
};

export type SessionLinkPlan = {
  submissionId: string;
  sessionId: string;
};

export type SpeakerApplicantBackfillPlan = {
  distinctEmails: number;
  applicantCreates: ApplicantCreatePlan[];
  applicantUpdates: ApplicantUpdatePlan[];
  submissionLinks: SubmissionLinkPlan[];
  alreadyLinked: number;
  skippedEmptyEmail: string[];
  skippedMismatchedApplicant: string[];
  sessionLinks: SessionLinkPlan[];
  unmatchedSessions: UnmatchedSession[];
  acceptedUnlinked: number;
};

function byCreatedAtThenId(a: SubmissionRow, b: SubmissionRow): number {
  const dt = a.createdAt.getTime() - b.createdAt.getTime();
  if (dt !== 0) return dt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function currentProfile(latest: SubmissionRow) {
  return {
    firstName: latest.firstName,
    lastName: latest.lastName,
    organization: latest.organization,
    jobTitle: latest.jobTitle,
    linkedinUrl: latest.linkedinUrl,
  };
}

function applicantNeedsUpdate(
  existing: ApplicantRow,
  latest: SubmissionRow,
  earliest: SubmissionRow,
): boolean {
  const profile = currentProfile(latest);
  return (
    existing.firstSeenAt.getTime() !== earliest.createdAt.getTime() ||
    existing.lastSeenAt.getTime() !== latest.createdAt.getTime() ||
    existing.firstName !== profile.firstName ||
    existing.lastName !== profile.lastName ||
    existing.organization !== profile.organization ||
    existing.jobTitle !== profile.jobTitle ||
    existing.linkedinUrl !== profile.linkedinUrl
  );
}

/**
 * Group submissions, plan applicant upserts, and plan sessionId links.
 * Session matching is exact normalized-title within the same event only,
 * and only when the match is unique in both directions: the submission has
 * exactly one candidate session, and that session has exactly one qualifying
 * (accepted, unlinked) candidate submission. Anything else is reported,
 * never guessed.
 */
export function planSpeakerApplicantBackfill(input: {
  submissions: SubmissionRow[];
  applicants: ApplicantRow[];
  sessions: SessionRow[];
}): SpeakerApplicantBackfillPlan {
  const applicantsByEmail = new Map<string, ApplicantRow>();
  const applicantsById = new Map<string, ApplicantRow>();
  for (const applicant of input.applicants) {
    applicantsByEmail.set(applicant.emailNorm, applicant);
    applicantsById.set(applicant.id, applicant);
  }

  const skippedEmptyEmail: string[] = [];
  const skippedMismatchedApplicant: string[] = [];
  const groups = new Map<string, SubmissionRow[]>();

  for (const submission of input.submissions) {
    const emailNorm = normalizeApplicantEmail(submission.email);
    if (!emailNorm) {
      skippedEmptyEmail.push(submission.id);
      continue;
    }
    const group = groups.get(emailNorm);
    if (group) group.push(submission);
    else groups.set(emailNorm, [submission]);
  }

  const applicantCreates: ApplicantCreatePlan[] = [];
  const applicantUpdates: ApplicantUpdatePlan[] = [];
  const submissionLinks: SubmissionLinkPlan[] = [];
  let alreadyLinked = 0;

  for (const [emailNorm, group] of groups) {
    group.sort(byCreatedAtThenId);
    const earliest = group[0];
    const latest = group[group.length - 1];
    const existing = applicantsByEmail.get(emailNorm);

    for (const submission of group) {
      if (!submission.applicantId) {
        submissionLinks.push({ submissionId: submission.id, emailNorm });
        continue;
      }
      const linked = applicantsById.get(submission.applicantId);
      if (linked && linked.emailNorm === emailNorm) {
        alreadyLinked += 1;
        continue;
      }
      skippedMismatchedApplicant.push(submission.id);
    }

    if (existing) {
      if (applicantNeedsUpdate(existing, latest, earliest)) {
        applicantUpdates.push({
          id: existing.id,
          ...currentProfile(latest),
          firstSeenAt: new Date(
            Math.min(existing.firstSeenAt.getTime(), earliest.createdAt.getTime()),
          ),
          lastSeenAt: new Date(
            Math.max(existing.lastSeenAt.getTime(), latest.createdAt.getTime()),
          ),
        });
      }
    } else {
      applicantCreates.push(
        speakerApplicantCreateFields({
          email: emailNorm,
          firstName: latest.firstName,
          lastName: latest.lastName,
          organization: latest.organization,
          jobTitle: latest.jobTitle,
          linkedinUrl: latest.linkedinUrl,
          firstSeenAt: earliest.createdAt,
          lastSeenAt: latest.createdAt,
        }),
      );
    }
  }

  // Pre-existing sessionId values only. In-batch ambiguity is resolved by
  // the bidirectional uniqueness check below, not by first-wins claiming.
  const takenSessionIds = new Set<string>();
  for (const submission of input.submissions) {
    if (submission.sessionId) takenSessionIds.add(submission.sessionId);
  }

  const sessionsByEvent = new Map<string, SessionRow[]>();
  for (const session of input.sessions) {
    const list = sessionsByEvent.get(session.eventId);
    if (list) list.push(session);
    else sessionsByEvent.set(session.eventId, [session]);
  }

  type SessionCandidate = {
    submission: SubmissionRow;
    matches: SessionRow[];
  };

  const sessionCandidates: SessionCandidate[] = [];
  const submissionsBySessionId = new Map<string, string[]>();

  for (const submission of input.submissions) {
    if (submission.status !== CFP_ACCEPTED_STATUS) continue;
    if (submission.sessionId) continue;

    const eventSessions = sessionsByEvent.get(submission.eventId) ?? [];
    const want = normalizeTalkTitle(submission.talkTitle);
    const matches = eventSessions.filter(
      (session) => normalizeTalkTitle(session.title) === want,
    );
    sessionCandidates.push({ submission, matches });
    for (const match of matches) {
      const list = submissionsBySessionId.get(match.id);
      if (list) list.push(submission.id);
      else submissionsBySessionId.set(match.id, [submission.id]);
    }
  }

  const sessionLinks: SessionLinkPlan[] = [];
  const unmatchedSessions: UnmatchedSession[] = [];
  const acceptedUnlinked = sessionCandidates.length;

  for (const { submission, matches } of sessionCandidates) {
    if (matches.length === 0) {
      unmatchedSessions.push({
        submissionId: submission.id,
        eventId: submission.eventId,
        talkTitle: submission.talkTitle,
        reason: "zero_matches",
        matchCount: 0,
      });
      continue;
    }
    if (matches.length > 1) {
      unmatchedSessions.push({
        submissionId: submission.id,
        eventId: submission.eventId,
        talkTitle: submission.talkTitle,
        reason: "multiple_matches",
        matchCount: matches.length,
      });
      continue;
    }

    const match = matches[0];
    const competingSubmissions = submissionsBySessionId.get(match.id) ?? [];
    if (competingSubmissions.length !== 1) {
      unmatchedSessions.push({
        submissionId: submission.id,
        eventId: submission.eventId,
        talkTitle: submission.talkTitle,
        reason: "session_matches_multiple_submissions",
        matchCount: competingSubmissions.length,
      });
      continue;
    }

    if (takenSessionIds.has(match.id)) {
      unmatchedSessions.push({
        submissionId: submission.id,
        eventId: submission.eventId,
        talkTitle: submission.talkTitle,
        reason: "session_already_linked",
        matchCount: 1,
      });
      continue;
    }

    sessionLinks.push({ submissionId: submission.id, sessionId: match.id });
  }

  return {
    distinctEmails: groups.size,
    applicantCreates,
    applicantUpdates,
    submissionLinks,
    alreadyLinked,
    skippedEmptyEmail,
    skippedMismatchedApplicant,
    sessionLinks,
    unmatchedSessions,
    acceptedUnlinked,
  };
}

export type SpeakerApplicantReceipt = {
  kind: "cfp-speaker-applicant-backfill";
  migration: typeof SPEAKER_APPLICANT_RECEIPT_ENTITY_ID;
  completedAt: string;
  mode: "apply" | "dry-run";
  applicants: {
    distinctEmails: number;
    plannedCreates: number;
    plannedUpdates: number;
    resultingCount: number;
  };
  submissions: {
    total: number;
    alreadyLinked: number;
    plannedLinks: number;
    skippedEmptyEmail: string[];
    skippedMismatchedApplicant: string[];
  };
  sessions: {
    acceptedUnlinked: number;
    plannedLinks: number;
    unmatched: UnmatchedSession[];
  };
  written: {
    applicantsCreated: number;
    applicantsUpdated: number;
    submissionsLinked: number;
    sessionsLinked: number;
    receiptRowId: string | null;
  };
  complete: boolean;
};

export function buildSpeakerApplicantReceipt(input: {
  mode: "apply" | "dry-run";
  plan: SpeakerApplicantBackfillPlan;
  existingApplicantCount: number;
  submissionTotal: number;
  written: SpeakerApplicantReceipt["written"];
  completedAt?: string;
}): SpeakerApplicantReceipt {
  const resultingCount =
    input.existingApplicantCount +
    (input.mode === "apply"
      ? input.written.applicantsCreated
      : input.plan.applicantCreates.length);
  const remainingUnlinked =
    input.plan.submissionLinks.length -
    (input.mode === "apply" ? input.written.submissionsLinked : 0);
  const complete =
    input.mode === "apply" &&
    remainingUnlinked === 0 &&
    input.plan.skippedMismatchedApplicant.length === 0;
  return {
    kind: "cfp-speaker-applicant-backfill",
    migration: SPEAKER_APPLICANT_RECEIPT_ENTITY_ID,
    completedAt: input.completedAt ?? new Date().toISOString(),
    mode: input.mode,
    applicants: {
      distinctEmails: input.plan.distinctEmails,
      plannedCreates: input.plan.applicantCreates.length,
      plannedUpdates: input.plan.applicantUpdates.length,
      resultingCount,
    },
    submissions: {
      total: input.submissionTotal,
      alreadyLinked: input.plan.alreadyLinked,
      plannedLinks: input.plan.submissionLinks.length,
      skippedEmptyEmail: input.plan.skippedEmptyEmail,
      skippedMismatchedApplicant: input.plan.skippedMismatchedApplicant,
    },
    sessions: {
      acceptedUnlinked: input.plan.acceptedUnlinked,
      plannedLinks: input.plan.sessionLinks.length,
      unmatched: input.plan.unmatchedSessions,
    },
    written: input.written,
    complete,
  };
}

const SUBMISSION_SELECT = {
  id: true,
  eventId: true,
  email: true,
  firstName: true,
  lastName: true,
  organization: true,
  jobTitle: true,
  linkedinUrl: true,
  talkTitle: true,
  status: true,
  sessionId: true,
  applicantId: true,
  createdAt: true,
} as const;

const APPLICANT_SELECT = {
  id: true,
  emailNorm: true,
  firstName: true,
  lastName: true,
  organization: true,
  jobTitle: true,
  linkedinUrl: true,
  firstSeenAt: true,
  lastSeenAt: true,
  outreachOptIn: true,
} as const;

export type SpeakerApplicantStore = {
  findMany: (args: {
    select: typeof APPLICANT_SELECT;
  }) => Promise<ApplicantRow[]>;
  create: (args: {
    data: SpeakerApplicantCreateFields;
  }) => Promise<{ id: string; outreachOptIn: boolean }>;
  update: (args: {
    where: { id: string };
    data: Omit<ApplicantUpdatePlan, "id">;
  }) => Promise<{ id: string }>;
};

export type CfpSubmissionStore = {
  findMany: (args: {
    select: typeof SUBMISSION_SELECT;
  }) => Promise<SubmissionRow[]>;
  update: (args: {
    where: { id: string };
    data: { applicantId?: string; sessionId?: string };
  }) => Promise<{ id: string }>;
};

export type SessionStore = {
  findMany: (args: {
    where: { eventId: { in: string[] } };
    select: { id: true; eventId: true; title: true };
  }) => Promise<SessionRow[]>;
};

export type ReceiptDb = {
  auditLog: {
    create: (args: {
      data: {
        actorType: "SYSTEM";
        actorId: string;
        action: string;
        entityType: string;
        entityId: string;
        diff: SpeakerApplicantReceipt;
      };
    }) => Promise<{ id: string }>;
  };
};

export type SpeakerApplicantBackfillDb = {
  cfpSubmission: CfpSubmissionStore;
  speakerApplicant: SpeakerApplicantStore;
  session: SessionStore;
} & ReceiptDb;

function chunk<T>(items: T[], size: number): T[][] {
  if (size <= 0) return [items];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export async function writeSpeakerApplicantReceipt(
  db: ReceiptDb,
  receipt: SpeakerApplicantReceipt,
): Promise<string> {
  const row = await db.auditLog.create({
    data: {
      actorType: "SYSTEM",
      actorId: SPEAKER_APPLICANT_RECEIPT_ACTOR_ID,
      action: SPEAKER_APPLICANT_RECEIPT_ACTION,
      entityType: SPEAKER_APPLICANT_RECEIPT_ENTITY_TYPE,
      entityId: SPEAKER_APPLICANT_RECEIPT_ENTITY_ID,
      diff: receipt,
    },
  });
  return row.id;
}

export async function runSpeakerApplicantBackfill(
  db: SpeakerApplicantBackfillDb,
  options: { apply: boolean; batchSize?: number },
): Promise<SpeakerApplicantReceipt> {
  const batchSize = options.batchSize ?? DEFAULT_BACKFILL_BATCH_SIZE;
  const submissions = await db.cfpSubmission.findMany({
    select: SUBMISSION_SELECT,
  });
  const applicants = await db.speakerApplicant.findMany({
    select: APPLICANT_SELECT,
  });
  const eventIds = [...new Set(submissions.map((row) => row.eventId))];
  const sessions =
    eventIds.length === 0
      ? []
      : await db.session.findMany({
          where: { eventId: { in: eventIds } },
          select: { id: true, eventId: true, title: true },
        });

  const plan = planSpeakerApplicantBackfill({
    submissions,
    applicants,
    sessions,
  });

  if (!options.apply) {
    return buildSpeakerApplicantReceipt({
      mode: "dry-run",
      plan,
      existingApplicantCount: applicants.length,
      submissionTotal: submissions.length,
      written: {
        applicantsCreated: 0,
        applicantsUpdated: 0,
        submissionsLinked: 0,
        sessionsLinked: 0,
        receiptRowId: null,
      },
    });
  }

  const emailToId = new Map<string, string>();
  for (const applicant of applicants) {
    emailToId.set(applicant.emailNorm, applicant.id);
  }

  let applicantsCreated = 0;
  for (const batch of chunk(plan.applicantCreates, batchSize)) {
    for (const data of batch) {
      const created = await db.speakerApplicant.create({ data });
      if (created.outreachOptIn !== false) {
        throw new Error(
          `SpeakerApplicant ${created.id} was created with outreachOptIn=${String(created.outreachOptIn)}; consent default must be false`,
        );
      }
      emailToId.set(data.emailNorm, created.id);
      applicantsCreated += 1;
    }
  }

  let applicantsUpdated = 0;
  for (const batch of chunk(plan.applicantUpdates, batchSize)) {
    for (const update of batch) {
      const { id, ...data } = update;
      await db.speakerApplicant.update({ where: { id }, data });
      applicantsUpdated += 1;
    }
  }

  let submissionsLinked = 0;
  for (const batch of chunk(plan.submissionLinks, batchSize)) {
    for (const link of batch) {
      const applicantId = emailToId.get(link.emailNorm);
      if (!applicantId) {
        throw new Error(
          `Backfill planned a link for ${link.emailNorm} but no SpeakerApplicant id was resolved`,
        );
      }
      await db.cfpSubmission.update({
        where: { id: link.submissionId },
        data: { applicantId },
      });
      submissionsLinked += 1;
    }
  }

  let sessionsLinked = 0;
  for (const batch of chunk(plan.sessionLinks, batchSize)) {
    for (const link of batch) {
      await db.cfpSubmission.update({
        where: { id: link.submissionId },
        data: { sessionId: link.sessionId },
      });
      sessionsLinked += 1;
    }
  }

  const draft = buildSpeakerApplicantReceipt({
    mode: "apply",
    plan,
    existingApplicantCount: applicants.length,
    submissionTotal: submissions.length,
    written: {
      applicantsCreated,
      applicantsUpdated,
      submissionsLinked,
      sessionsLinked,
      receiptRowId: null,
    },
  });
  const receiptRowId = await writeSpeakerApplicantReceipt(db, draft);
  return { ...draft, written: { ...draft.written, receiptRowId } };
}
