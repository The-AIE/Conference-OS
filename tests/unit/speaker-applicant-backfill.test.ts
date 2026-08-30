/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CFP_ACCEPTED_STATUS,
  SPEAKER_APPLICANT_RECEIPT_ACTION,
  createSpeakerApplicant,
  normalizeApplicantEmail,
  normalizeTalkTitle,
  parseSpeakerApplicantBackfillArgs,
  planSpeakerApplicantBackfill,
  runSpeakerApplicantBackfill,
  speakerApplicantCreateFields,
  type ApplicantRow,
  type SessionRow,
  type SpeakerApplicantBackfillDb,
  type SubmissionRow,
} from "../../src/lib/speaker-applicant-backfill";
import {
  querySpeakerApplicantHistory,
  type SpeakerApplicantReadDb,
} from "../../src/lib/speaker-applicant-read";

const ROOT = path.resolve(__dirname, "../..");

function d(iso: string): Date {
  return new Date(iso);
}

function submission(partial: Partial<SubmissionRow> & Pick<
  SubmissionRow,
  "id" | "eventId" | "email" | "talkTitle" | "status" | "createdAt"
>): SubmissionRow {
  return {
    firstName: "Ada",
    lastName: "Lovelace",
    organization: "Analytical Engines",
    jobTitle: "Mathematician",
    linkedinUrl: "https://linkedin.com/in/ada",
    sessionId: null,
    applicantId: null,
    ...partial,
  };
}

type FakeDb = SpeakerApplicantBackfillDb & {
  _submissions: SubmissionRow[];
  _applicants: ApplicantRow[];
  _sessions: SessionRow[];
  _receipts: Array<{ id: string; action: string; diff: unknown }>;
};

function makeFakeDb(seed: {
  submissions?: SubmissionRow[];
  applicants?: ApplicantRow[];
  sessions?: SessionRow[];
}): FakeDb {
  const submissions = (seed.submissions ?? []).map((row) => ({ ...row }));
  const applicants = (seed.applicants ?? []).map((row) => ({ ...row }));
  const sessions = (seed.sessions ?? []).map((row) => ({ ...row }));
  const receipts: Array<{ id: string; action: string; diff: unknown }> = [];
  let applicantSeq = 0;

  return {
    _submissions: submissions,
    _applicants: applicants,
    _sessions: sessions,
    _receipts: receipts,
    cfpSubmission: {
      async findMany() {
        return submissions.map((row) => ({ ...row }));
      },
      async update({ where, data }) {
        const row = submissions.find((item) => item.id === where.id);
        if (!row) throw new Error(`missing submission ${where.id}`);
        if (data.applicantId !== undefined) row.applicantId = data.applicantId;
        if (data.sessionId !== undefined) row.sessionId = data.sessionId;
        return { id: row.id };
      },
    },
    speakerApplicant: {
      async findMany() {
        return applicants.map((row) => ({ ...row }));
      },
      async create({ data }) {
        applicantSeq += 1;
        const row: ApplicantRow = {
          id: `sa-${applicantSeq}`,
          emailNorm: data.emailNorm,
          firstName: data.firstName,
          lastName: data.lastName,
          organization: data.organization,
          jobTitle: data.jobTitle,
          linkedinUrl: data.linkedinUrl,
          firstSeenAt: data.firstSeenAt,
          lastSeenAt: data.lastSeenAt,
          outreachOptIn: data.outreachOptIn,
        };
        applicants.push(row);
        return { id: row.id, outreachOptIn: row.outreachOptIn };
      },
      async update({ where, data }) {
        const row = applicants.find((item) => item.id === where.id);
        if (!row) throw new Error(`missing applicant ${where.id}`);
        Object.assign(row, data);
        return { id: row.id };
      },
    },
    session: {
      async findMany({ where }) {
        const ids = new Set(where.eventId.in);
        return sessions.filter((row) => ids.has(row.eventId));
      },
    },
    auditLog: {
      async create({ data }) {
        const row = { id: `receipt-${receipts.length + 1}`, ...data };
        receipts.push(row);
        return { id: row.id };
      },
    },
  };
}

const FIXTURE_SUBMISSIONS: SubmissionRow[] = [
  submission({
    id: "sub-alice-2025",
    eventId: "event-2025",
    email: "  Alice@Example.com ",
    firstName: "Alice",
    lastName: "Old",
    organization: "Prior Co",
    talkTitle: "Building with agents",
    status: "DECLINED",
    createdAt: d("2025-03-01T00:00:00.000Z"),
  }),
  submission({
    id: "sub-alice-2026",
    eventId: "event-2026",
    email: "alice@example.com",
    firstName: "Alice",
    lastName: "New",
    organization: "Current Co",
    talkTitle: "Agents in production",
    status: CFP_ACCEPTED_STATUS,
    createdAt: d("2026-03-01T00:00:00.000Z"),
  }),
  submission({
    id: "sub-bob",
    eventId: "event-2025",
    email: "bob@example.com",
    firstName: "Bob",
    lastName: "Builder",
    talkTitle: "Exact Session Title",
    status: CFP_ACCEPTED_STATUS,
    createdAt: d("2025-04-01T00:00:00.000Z"),
  }),
  submission({
    id: "sub-carol",
    eventId: "event-2025",
    email: "carol@example.com",
    firstName: "Carol",
    lastName: "Zero",
    talkTitle: "No such session",
    status: CFP_ACCEPTED_STATUS,
    createdAt: d("2025-04-02T00:00:00.000Z"),
  }),
  submission({
    id: "sub-dave",
    eventId: "event-2025",
    email: "dave@example.com",
    firstName: "Dave",
    lastName: "Dup",
    talkTitle: "Ambiguous Talk",
    status: CFP_ACCEPTED_STATUS,
    createdAt: d("2025-04-03T00:00:00.000Z"),
  }),
  submission({
    id: "sub-erin",
    eventId: "event-2026",
    email: "erin@example.com",
    firstName: "Erin",
    lastName: "Wait",
    talkTitle: "Exact Session Title",
    status: "WAITLISTED",
    createdAt: d("2026-04-01T00:00:00.000Z"),
  }),
];

const FIXTURE_SESSIONS: SessionRow[] = [
  {
    id: "sess-bob",
    eventId: "event-2025",
    title: "  exact   session title  ",
  },
  {
    id: "sess-amb-1",
    eventId: "event-2025",
    title: "Ambiguous Talk",
  },
  {
    id: "sess-amb-2",
    eventId: "event-2025",
    title: "ambiguous talk",
  },
  {
    id: "sess-alice-2026",
    eventId: "event-2026",
    title: "Agents in production",
  },
];

describe("SpeakerApplicant backfill (#1352)", () => {
  it("defaults to dry-run unless --apply is passed", () => {
    expect(parseSpeakerApplicantBackfillArgs([])).toMatchObject({
      apply: false,
      dryRun: true,
      batchSize: 200,
    });
    expect(parseSpeakerApplicantBackfillArgs(["--apply"])).toMatchObject({
      apply: true,
      dryRun: false,
    });
    expect(
      parseSpeakerApplicantBackfillArgs(["--apply", "--batch-size=25"]),
    ).toMatchObject({ batchSize: 25 });
  });

  it("normalizes email with lower(trim) and titles with case/whitespace only", () => {
    expect(normalizeApplicantEmail("  Alice@Example.com ")).toBe(
      "alice@example.com",
    );
    expect(normalizeTalkTitle("  Exact   Session Title  ")).toBe(
      "exact session title",
    );
    expect(normalizeTalkTitle("My Talk!")).not.toBe(
      normalizeTalkTitle("My Talk"),
    );
  });

  it("dry-run reports planned work and writes nothing", async () => {
    const db = makeFakeDb({
      submissions: FIXTURE_SUBMISSIONS,
      sessions: FIXTURE_SESSIONS,
    });
    const receipt = await runSpeakerApplicantBackfill(db, { apply: false });
    expect(receipt.mode).toBe("dry-run");
    expect(receipt.complete).toBe(false);
    expect(receipt.kind).toBe("cfp-speaker-applicant-backfill");
    expect(receipt.applicants.distinctEmails).toBe(5);
    expect(receipt.applicants.plannedCreates).toBe(5);
    expect(receipt.written).toEqual({
      applicantsCreated: 0,
      applicantsUpdated: 0,
      submissionsLinked: 0,
      sessionsLinked: 0,
      receiptRowId: null,
    });
    expect(db._applicants).toHaveLength(0);
    expect(db._receipts).toHaveLength(0);
    expect(db._submissions.every((row) => row.applicantId === null)).toBe(true);
  });

  it("is idempotent: second apply keeps the same applicant count and creates no duplicates", async () => {
    const db = makeFakeDb({
      submissions: FIXTURE_SUBMISSIONS,
      sessions: FIXTURE_SESSIONS,
    });

    const first = await runSpeakerApplicantBackfill(db, {
      apply: true,
      batchSize: 2,
    });
    expect(first.mode).toBe("apply");
    expect(first.complete).toBe(true);
    expect(first.applicants.distinctEmails).toBe(5);
    expect(first.written.applicantsCreated).toBe(5);
    expect(first.written.receiptRowId).toBeTruthy();
    expect(first.written.submissionsLinked).toBe(6);
    expect(db._applicants).toHaveLength(5);
    expect(new Set(db._applicants.map((row) => row.emailNorm)).size).toBe(5);

    const emailsAfterFirst = db._applicants.map((row) => row.emailNorm).sort();
    const second = await runSpeakerApplicantBackfill(db, { apply: true });
    expect(second.applicants.distinctEmails).toBe(5);
    expect(second.applicants.resultingCount).toBe(first.applicants.resultingCount);
    expect(second.written.applicantsCreated).toBe(0);
    expect(second.written.submissionsLinked).toBe(0);
    expect(db._applicants).toHaveLength(5);
    expect(db._applicants.map((row) => row.emailNorm).sort()).toEqual(
      emailsAfterFirst,
    );
    expect(db._receipts).toHaveLength(2);
    expect(db._receipts[0].action).toBe(SPEAKER_APPLICANT_RECEIPT_ACTION);
  });

  it("merge-safety: a later submission for a seen email updates lastSeenAt and name, not a duplicate", async () => {
    const db = makeFakeDb({
      submissions: [
        submission({
          id: "sub-1",
          eventId: "event-2025",
          email: "alice@example.com",
          firstName: "Alice",
          lastName: "Old",
          organization: "Prior Co",
          talkTitle: "Talk A",
          status: "DECLINED",
          createdAt: d("2025-03-01T00:00:00.000Z"),
        }),
      ],
    });

    await runSpeakerApplicantBackfill(db, { apply: true });
    expect(db._applicants).toHaveLength(1);
    const id = db._applicants[0].id;

    db._submissions.push(
      submission({
        id: "sub-2",
        eventId: "event-2026",
        email: "Alice@example.com",
        firstName: "Alice",
        lastName: "New",
        organization: "Current Co",
        jobTitle: "Staff Engineer",
        linkedinUrl: "https://linkedin.com/in/alice-new",
        talkTitle: "Talk B",
        status: "SUBMITTED",
        createdAt: d("2026-05-01T00:00:00.000Z"),
      }),
    );

    const second = await runSpeakerApplicantBackfill(db, { apply: true });
    expect(db._applicants).toHaveLength(1);
    expect(db._applicants[0].id).toBe(id);
    expect(second.written.applicantsCreated).toBe(0);
    expect(second.written.applicantsUpdated).toBe(1);
    expect(db._applicants[0].lastName).toBe("New");
    expect(db._applicants[0].organization).toBe("Current Co");
    expect(db._applicants[0].jobTitle).toBe("Staff Engineer");
    expect(db._applicants[0].lastSeenAt).toEqual(d("2026-05-01T00:00:00.000Z"));
    expect(db._applicants[0].firstSeenAt).toEqual(d("2025-03-01T00:00:00.000Z"));
    expect(db._submissions.every((row) => row.applicantId === id)).toBe(true);
  });

  it("sessionId: exact single match sets it; zero and multiple matches stay null and are reported separately", async () => {
    const db = makeFakeDb({
      submissions: FIXTURE_SUBMISSIONS,
      sessions: FIXTURE_SESSIONS,
    });
    const receipt = await runSpeakerApplicantBackfill(db, { apply: true });

    const bob = db._submissions.find((row) => row.id === "sub-bob");
    const alice = db._submissions.find((row) => row.id === "sub-alice-2026");
    const carol = db._submissions.find((row) => row.id === "sub-carol");
    const dave = db._submissions.find((row) => row.id === "sub-dave");
    const erin = db._submissions.find((row) => row.id === "sub-erin");

    expect(bob?.sessionId).toBe("sess-bob");
    expect(alice?.sessionId).toBe("sess-alice-2026");
    expect(carol?.sessionId).toBeNull();
    expect(dave?.sessionId).toBeNull();
    expect(erin?.sessionId).toBeNull();

    const zero = receipt.sessions.unmatched.find(
      (row) => row.submissionId === "sub-carol",
    );
    const multiple = receipt.sessions.unmatched.find(
      (row) => row.submissionId === "sub-dave",
    );
    expect(zero).toEqual({
      submissionId: "sub-carol",
      eventId: "event-2025",
      talkTitle: "No such session",
      reason: "zero_matches",
      matchCount: 0,
    });
    expect(multiple).toEqual({
      submissionId: "sub-dave",
      eventId: "event-2025",
      talkTitle: "Ambiguous Talk",
      reason: "multiple_matches",
      matchCount: 2,
    });
    expect(zero?.reason).not.toBe(multiple?.reason);
  });

  it("sessionId: two accepted submissions sharing one session title stay unlinked (order-independent)", () => {
    const sharedSession: SessionRow = {
      id: "sess-shared",
      eventId: "event-2025",
      title: "Shared Talk Title",
    };
    const first = submission({
      id: "sub-first",
      eventId: "event-2025",
      email: "first@example.com",
      firstName: "First",
      lastName: "Speaker",
      talkTitle: "  shared   talk title ",
      status: CFP_ACCEPTED_STATUS,
      createdAt: d("2025-04-01T00:00:00.000Z"),
    });
    const second = submission({
      id: "sub-second",
      eventId: "event-2025",
      email: "second@example.com",
      firstName: "Second",
      lastName: "Speaker",
      talkTitle: "Shared Talk Title",
      status: CFP_ACCEPTED_STATUS,
      createdAt: d("2025-04-02T00:00:00.000Z"),
    });

    const expectedUnmatched = [
      {
        submissionId: "sub-first",
        eventId: "event-2025",
        talkTitle: first.talkTitle,
        reason: "session_matches_multiple_submissions",
        matchCount: 2,
      },
      {
        submissionId: "sub-second",
        eventId: "event-2025",
        talkTitle: second.talkTitle,
        reason: "session_matches_multiple_submissions",
        matchCount: 2,
      },
    ];

    const forward = planSpeakerApplicantBackfill({
      submissions: [first, second],
      applicants: [],
      sessions: [sharedSession],
    });
    expect(forward.sessionLinks).toEqual([]);
    expect(forward.unmatchedSessions).toEqual(expectedUnmatched);

    const reversed = planSpeakerApplicantBackfill({
      submissions: [second, first],
      applicants: [],
      sessions: [sharedSession],
    });
    expect(reversed.sessionLinks).toEqual([]);
    expect(reversed.unmatchedSessions).toEqual([
      expectedUnmatched[1],
      expectedUnmatched[0],
    ]);
  });

  it("outreachOptIn defaults false on backfill and the direct-create path", async () => {
    const db = makeFakeDb({
      submissions: FIXTURE_SUBMISSIONS,
      sessions: FIXTURE_SESSIONS,
    });
    await runSpeakerApplicantBackfill(db, { apply: true });
    expect(db._applicants.length).toBeGreaterThan(0);
    expect(db._applicants.every((row) => row.outreachOptIn === false)).toBe(
      true,
    );

    const created = await createSpeakerApplicant(db, {
      email: "direct@example.com",
      firstName: "Direct",
      lastName: "Create",
      firstSeenAt: d("2026-01-01T00:00:00.000Z"),
      lastSeenAt: d("2026-01-01T00:00:00.000Z"),
    });
    expect(created.outreachOptIn).toBe(false);
    expect(speakerApplicantCreateFields({
      email: "x@y.com",
      firstName: "X",
      lastName: "Y",
      firstSeenAt: d("2026-01-01T00:00:00.000Z"),
      lastSeenAt: d("2026-01-01T00:00:00.000Z"),
    }).outreachOptIn).toBe(false);
  });

  it("does not add a bulk-export path and never sets outreachOptIn true", () => {
    const files = [
      "src/lib/speaker-applicant-backfill.ts",
      "src/lib/speaker-applicant-read.ts",
      "scripts/backfill-speaker-applicant.ts",
    ];
    for (const rel of files) {
      const src = readFileSync(path.join(ROOT, rel), "utf8");
      expect(src, rel).not.toMatch(
        /\b(exportSpeakerApplicants|bulkExport|toCsv|asCsv|downloadCsv|mailingList)\b/,
      );
      expect(src, rel).not.toMatch(
        /speakerApplicant\.(create|update)\([\s\S]{0,800}outreachOptIn:\s*true/,
      );
    }
    expect(
      speakerApplicantCreateFields({
        email: "opt@example.com",
        firstName: "Opt",
        lastName: "In",
        firstSeenAt: d("2026-01-01T00:00:00.000Z"),
        lastSeenAt: d("2026-01-01T00:00:00.000Z"),
      }).outreachOptIn,
    ).toBe(false);
  });

  it("skips empty emails and does not guess a person", () => {
    const plan = planSpeakerApplicantBackfill({
      submissions: [
        submission({
          id: "blank",
          eventId: "event-2025",
          email: "   ",
          talkTitle: "Nope",
          status: "SUBMITTED",
          createdAt: d("2025-01-01T00:00:00.000Z"),
        }),
      ],
      applicants: [],
      sessions: [],
    });
    expect(plan.distinctEmails).toBe(0);
    expect(plan.applicantCreates).toHaveLength(0);
    expect(plan.skippedEmptyEmail).toEqual(["blank"]);
  });
});

describe("SpeakerApplicant history query (#1352)", () => {
  it("exposes applications per year, outcome per year, years since last, and disposition", async () => {
    const db: SpeakerApplicantReadDb = {
      speakerApplicant: {
        async findUnique({ where }) {
          if (where.id !== "sa-alice") return null;
          return {
            id: "sa-alice",
            emailNorm: "alice@example.com",
            firstName: "Alice",
            lastName: "New",
            organization: "Current Co",
            disposition: "nurture",
            outreachOptIn: false,
            firstSeenAt: d("2025-03-01T00:00:00.000Z"),
            lastSeenAt: d("2026-03-01T00:00:00.000Z"),
            mergedIntoId: null,
            submissions: [
              {
                id: "sub-alice-2025",
                status: "DECLINED",
                createdAt: d("2025-03-01T00:00:00.000Z"),
                event: { startDate: d("2025-10-15T00:00:00.000Z") },
              },
              {
                id: "sub-alice-2026",
                status: "ACCEPTED",
                createdAt: d("2026-03-01T00:00:00.000Z"),
                event: { startDate: d("2026-10-15T00:00:00.000Z") },
              },
            ],
          };
        },
      },
    };

    const history = await querySpeakerApplicantHistory(db, "sa-alice", {
      asOf: d("2026-08-29T00:00:00.000Z"),
    });
    expect(history).not.toBeNull();
    expect(history?.disposition).toBe("nurture");
    expect(history?.yearsSinceLastApplication).toBe(0);
    expect(history?.applicationsByYear).toEqual([
      { year: 2025, applications: 1, outcomes: { DECLINED: 1 } },
      { year: 2026, applications: 1, outcomes: { ACCEPTED: 1 } },
    ]);
    expect(history?.outreachOptIn).toBe(false);

    const aged = await querySpeakerApplicantHistory(db, "sa-alice", {
      asOf: d("2028-01-01T00:00:00.000Z"),
    });
    expect(aged?.yearsSinceLastApplication).toBe(2);
  });
});
