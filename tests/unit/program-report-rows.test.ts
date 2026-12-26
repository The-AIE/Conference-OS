/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from "vitest";
import { presentText } from "../../src/lib/success-checklists/types";
import {
  avgScores,
  buildCfpFunnelRows,
  buildSessionFeedbackScorecardRows,
  buildSessionPopularityRows,
  buildSpeakerReadinessRows,
  trackLabel,
  type CfpFunnelReviewerInput,
  type CfpFunnelSubmissionInput,
  type SessionFeedbackInput,
  type SessionPopularityInput,
  type SpeakerReadinessInput,
} from "@/lib/reports/program-report-rows";
import { summarizeReportRows } from "@/lib/reports/summary";

const formatDate = (date: Date | null) =>
  date ? date.toISOString().slice(0, 10) : "";

function score(
  overrides: Partial<CfpFunnelSubmissionInput["scores"][number]> & {
    reviewerClerkId: string;
    overall: number;
  }
): CfpFunnelSubmissionInput["scores"][number] {
  return {
    id: overrides.id ?? `score-${overrides.reviewerClerkId}`,
    reviewerClerkId: overrides.reviewerClerkId,
    relevance: overrides.relevance ?? 4,
    clarity: overrides.clarity ?? 4,
    speakerCred: overrides.speakerCred ?? 4,
    overall: overrides.overall,
    createdAt: overrides.createdAt ?? new Date("2026-03-01T12:00:00.000Z"),
  };
}

function submission(
  overrides: Partial<CfpFunnelSubmissionInput> & {
    id: string;
    status: string;
  }
): CfpFunnelSubmissionInput {
  return {
    firstName: "Ada",
    lastName: "Lovelace",
    email: "ada@example.com",
    talkTitle: "Analytical Engine",
    trackPreference: "Platform",
    sessionTrackName: null,
    scores: [],
    ...overrides,
  };
}

describe("program report helpers", () => {
  it("avgScores rounds to one decimal and returns empty for no values", () => {
    expect(avgScores([])).toBe("");
    expect(avgScores([5, 4, 4])).toBe(4.3);
    expect(presentText("  ")).toBe(false);
    expect(presentText("bio text")).toBe(true);
    expect(trackLabel("Pref", "Scheduled")).toBe("Scheduled");
    expect(trackLabel("Pref", null)).toBe("Pref");
    expect(trackLabel(null, null)).toBe("(no track)");
  });
});

describe("buildCfpFunnelRows", () => {
  const submissions: CfpFunnelSubmissionInput[] = [
    submission({
      id: "s1",
      status: "SUBMITTED",
      trackPreference: "AI",
    }),
    submission({
      id: "s2",
      status: "UNDER_REVIEW",
      trackPreference: "AI",
      scores: [score({ reviewerClerkId: "rev-a", overall: 4 })],
    }),
    submission({
      id: "s3",
      status: "ACCEPTED",
      trackPreference: "DevOps",
      sessionTrackName: "Platform",
      scores: [
        score({ reviewerClerkId: "rev-a", overall: 5 }),
        score({ reviewerClerkId: "rev-b", overall: 3 }),
      ],
    }),
    submission({
      id: "s4",
      status: "CONFIRMED",
      trackPreference: "DevOps",
      sessionTrackName: "Platform",
    }),
    submission({
      id: "s5",
      status: "WITHDRAWN",
      trackPreference: "AI",
    }),
    submission({
      id: "s6",
      status: "DECLINED",
      trackPreference: "AI",
    }),
  ];

  const reviewers: CfpFunnelReviewerInput[] = [
    {
      id: "r1",
      email: "alice@review.org",
      name: "Alice",
      clerkUserId: "rev-a",
      status: "ACTIVE",
    },
    {
      id: "r2",
      email: "bob@review.org",
      name: "Bob",
      clerkUserId: "rev-idle",
      status: "INVITED",
    },
  ];

  it("aggregates funnel stages by track with All tracks rollup", () => {
    const rows = buildCfpFunnelRows({
      submissions,
      reviewers,
      view: "Funnel by track",
      formatDate,
    });

    expect(rows.map((r) => r.label)).toEqual([
      "All tracks",
      "AI",
      "Platform",
    ]);

    const all = rows.find((r) => r.label === "All tracks");
    expect(all).toMatchObject({
      total: 6,
      submitted: 1,
      // UNDER_REVIEW, ACCEPTED, CONFIRMED, DECLINED count as reviewed;
      // WITHDRAWN without scores does not; SUBMITTED without scores does not.
      reviewed: 4,
      accepted: 2, // ACCEPTED + CONFIRMED
      confirmed: 1,
      declined: 1,
      withdrawn: 1,
      scores: 3,
    });

    const ai = rows.find((r) => r.label === "AI");
    expect(ai).toMatchObject({
      total: 4,
      submitted: 1,
      accepted: 0,
      withdrawn: 1,
    });

    const platform = rows.find((r) => r.label === "Platform");
    expect(platform).toMatchObject({
      total: 2,
      accepted: 2,
      confirmed: 1,
      scores: 2,
      avgOverall: 4, // (5+3)/2
    });
  });

  it("flags reviewers who have not started scoring", () => {
    const rows = buildCfpFunnelRows({
      submissions,
      reviewers,
      view: "Reviewer throughput",
      formatDate,
    });

    const alice = rows.find((r) => r.label === "Alice");
    const bob = rows.find((r) => r.label === "Bob");
    expect(alice).toMatchObject({
      started: "Yes",
      scores: 2,
      reviewed: 2,
      total: 2,
    });
    expect(bob).toMatchObject({
      started: "No",
      scores: 0,
      reviewed: 0,
    });
  });

  it("emits per-submission score distribution rows", () => {
    const rows = buildCfpFunnelRows({
      submissions: [submissions[2]],
      reviewers: [],
      view: "Score distribution",
      formatDate,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      label: "Analytical Engine",
      scores: 2,
      avgOverall: 4,
      accepted: 1,
      started: "Yes",
    });
  });
});

describe("buildSpeakerReadinessRows", () => {
  const base: SpeakerReadinessInput = {
    id: "sp1",
    firstName: "Grace",
    lastName: "Hopper",
    email: "grace@example.com",
    talkTitle: "COBOL",
    trackPreference: "History",
    status: "CONFIRMED",
    bio: "Admiral",
    photoUrl: "https://cdn.example/grace.jpg",
    slidesUrl: "https://cdn.example/cobol.pdf",
    avNeeds: "HDMI",
    sessionTrackName: null,
    sessionSlidesUrl: "https://cdn.example/current.pdf",
  };

  it("marks ready only when every checklist field is present", () => {
    const ready = buildSpeakerReadinessRows([base]);
    expect(ready[0]).toMatchObject({
      ready: "Yes",
      gapCount: 0,
      gaps: "—",
      confirmed: "Yes",
      bio: "Yes",
      photo: "Yes",
      slides: "Yes",
      avNeeds: "Yes",
    });
  });

  it("lists missing fields as gaps, not silent empties", () => {
    const rows = buildSpeakerReadinessRows([
      {
        ...base,
        id: "sp2",
        status: "ACCEPTED",
        bio: "   ",
        photoUrl: null,
        slidesUrl: null,
        sessionSlidesUrl: null,
        avNeeds: null,
      },
    ]);
    expect(rows[0]).toMatchObject({
      ready: "No",
      confirmed: "Missing",
      bio: "Missing",
      photo: "Missing",
      slides: "Missing",
      avNeeds: "Missing",
      gaps: "confirmed, bio, photo, slides, AV needs",
      gapCount: 5,
    });
  });

  it("does not count a past CFP sample as the session deck", () => {
    const [row] = buildSpeakerReadinessRows([{ ...base, sessionSlidesUrl: null }]);
    expect(row).toMatchObject({ slides: "Missing", ready: "No", gaps: "slides" });
  });

  it("accepts session slides when CFP slides are empty", () => {
    const rows = buildSpeakerReadinessRows([
      {
        ...base,
        slidesUrl: null,
        sessionSlidesUrl: "https://cdn.example/session.pdf",
      },
    ]);
    expect(rows[0].slides).toBe("Yes");
    expect(rows[0].ready).toBe("Yes");
  });

  it("filters by ready flag", () => {
    const rows = buildSpeakerReadinessRows(
      [
        base,
        {
          ...base,
          id: "sp3",
          status: "ACCEPTED",
          photoUrl: null,
        },
      ],
      { ready: "No" }
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].__rowId).toBe("sp3");
  });
});

describe("buildSessionPopularityRows", () => {
  const sessions: SessionPopularityInput[] = [
    {
      id: "sess-hot",
      title: "Hot Talk",
      startTimeLabel: "Mon 9:00",
      sessionType: "SESSION",
      isPublished: true,
      capacityOverride: 10,
      trackName: "AI",
      roomName: "Ballroom",
      roomCapacity: 100,
      signups: [
        { status: "SIGNED_UP" },
        { status: "SIGNED_UP" },
        { status: "WAITLISTED" },
        { status: "CANCELLED" },
      ],
    },
    {
      id: "sess-empty",
      title: "Quiet Talk",
      startTimeLabel: "Mon 10:00",
      sessionType: "LIGHTNING",
      isPublished: false,
      capacityOverride: null,
      trackName: "AI",
      roomName: "Room B",
      roomCapacity: 50,
      signups: [],
    },
  ];

  it("counts interest from active signups and prefers capacityOverride", () => {
    const rows = buildSessionPopularityRows(sessions);
    expect(rows[0]).toMatchObject({
      __rowId: "sess-hot",
      signedUp: 2,
      waitlisted: 1,
      cancelled: 1,
      interest: 3,
      capacity: 10,
      fillRate: "30%",
      overCapacity: "No",
    });
    // Sorted by interest desc
    expect(rows.map((r) => r.__rowId)).toEqual(["sess-hot", "sess-empty"]);
  });

  it("flags over-capacity sessions and falls back to room capacity", () => {
    const rows = buildSessionPopularityRows([
      {
        ...sessions[0],
        capacityOverride: null,
        roomCapacity: 2,
        signups: [
          { status: "SIGNED_UP" },
          { status: "SIGNED_UP" },
          { status: "WAITLISTED" },
        ],
      },
    ]);
    expect(rows[0]).toMatchObject({
      capacity: 2,
      interest: 3,
      fillRate: "150%",
      overCapacity: "Yes",
    });

    const filtered = buildSessionPopularityRows(sessions, {
      overCapacity: "Yes",
    });
    expect(filtered).toHaveLength(0);
  });

  it("treats null room capacity as unlimited (excludes from fill/over-capacity) (#1251)", () => {
    const rows = buildSessionPopularityRows([
      {
        ...sessions[0],
        capacityOverride: null,
        roomCapacity: null,
        signups: [
          { status: "SIGNED_UP" },
          { status: "SIGNED_UP" },
          { status: "WAITLISTED" },
        ],
      },
    ]);
    expect(rows[0]).toMatchObject({
      capacity: "",
      interest: 3,
      fillRate: "",
      overCapacity: "No",
    });
  });
});

describe("buildSessionFeedbackScorecardRows", () => {
  const sessions: SessionFeedbackInput[] = [
    {
      id: "fb1",
      title: "Great Talk",
      speakerName: null,
      speakerNames: ["Ada", "Grace"],
      startTimeLabel: "Tue 11:00",
      trackName: "AI",
      roomName: "A",
      reviews: [
        { rating: 5, status: "APPROVED", isHighlighted: true },
        { rating: 4, status: "PENDING", isHighlighted: false },
        { rating: 2, status: "REJECTED", isHighlighted: false },
      ],
    },
    {
      id: "fb2",
      title: "No Feedback Yet",
      speakerName: "Solo",
      speakerNames: [],
      startTimeLabel: "Tue 12:00",
      trackName: null,
      roomName: null,
      reviews: [],
    },
  ];

  it("aggregates ratings and moderation counts", () => {
    const rows = buildSessionFeedbackScorecardRows(sessions);
    expect(rows[0]).toMatchObject({
      __rowId: "fb1",
      speaker: "Ada, Grace",
      reviews: 3,
      avgRating: 3.7,
      approved: 1,
      pending: 1,
      rejected: 1,
      highlighted: 1,
      minRating: 2,
      maxRating: 5,
    });
    expect(rows[1]).toMatchObject({
      __rowId: "fb2",
      speaker: "Solo",
      reviews: 0,
      avgRating: "",
      minRating: "",
      maxRating: "",
    });
  });

  it("filters by hasReviews", () => {
    expect(
      buildSessionFeedbackScorecardRows(sessions, { hasReviews: "Yes" })
    ).toHaveLength(1);
    expect(
      buildSessionFeedbackScorecardRows(sessions, { hasReviews: "No" })
    ).toHaveLength(1);
  });
});

describe("program report summaries", () => {
  it("summarizes speaker readiness gaps", () => {
    expect(
      summarizeReportRows("speaker-readiness", [
        { __rowId: "1", ready: "Yes" },
        { __rowId: "2", ready: "No" },
        { __rowId: "3", ready: "No" },
      ])
    ).toEqual([
      { label: "Speakers", value: 3 },
      { label: "Ready", value: 1 },
      { label: "With gaps", value: 2 },
    ]);
  });

  it("summarizes session popularity interest", () => {
    expect(
      summarizeReportRows("session-popularity", [
        { __rowId: "1", interest: 10, overCapacity: "Yes" },
        { __rowId: "2", interest: 3, overCapacity: "No" },
      ])
    ).toEqual([
      { label: "Sessions", value: 2 },
      { label: "Total interest", value: 13 },
      { label: "Over capacity", value: 1 },
    ]);
  });

  it("summarizes feedback coverage", () => {
    expect(
      summarizeReportRows("session-feedback-scorecards", [
        { __rowId: "1", reviews: 4 },
        { __rowId: "2", reviews: 0 },
      ])
    ).toEqual([
      { label: "Sessions", value: 2 },
      { label: "Total reviews", value: 4 },
      { label: "Sessions with reviews", value: 1 },
    ]);
  });

  it("summarizes cfp funnel reviewer idle count", () => {
    expect(
      summarizeReportRows("cfp-funnel", [
        { __rowId: "1", total: 5, started: "Yes" },
        { __rowId: "2", total: 0, started: "No" },
        { __rowId: "3", total: 2, started: "No" },
      ])
    ).toEqual([
      { label: "Matching rows", value: 3 },
      { label: "Total submissions (sum)", value: 7 },
      { label: "Reviewers not started", value: 2 },
    ]);
  });
});
