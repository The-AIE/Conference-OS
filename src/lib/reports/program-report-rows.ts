/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure CFP / program report row assembly (issue #461).
 * No Prisma / server imports — runners load data and call these builders.
 */

import type { ReportRow } from "./types";

// ─── Shared helpers ───────────────────────────────────────────

const ACCEPTED_STATUSES = new Set(["ACCEPTED", "CONFIRMED", "NO_SHOW"]);
const PAST_SUBMITTED = new Set([
  "UNDER_REVIEW",
  "ACCEPTED",
  "DECLINED",
  "WAITLISTED",
  "CONFIRMED",
  "NO_SHOW",
]);

export function avgScores(nums: number[]): number | "" {
  if (nums.length === 0) return "";
  return Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 10) / 10;
}

export function presentText(value: string | null | undefined): boolean {
  return Boolean(value && value.trim().length > 0);
}

export function trackLabel(
  trackPreference: string | null | undefined,
  sessionTrack: string | null | undefined
): string {
  return (sessionTrack || trackPreference || "(no track)").trim() || "(no track)";
}

// ─── CFP funnel ───────────────────────────────────────────────

export interface CfpFunnelScoreInput {
  id: string;
  reviewerClerkId: string;
  relevance: number;
  clarity: number;
  speakerCred: number;
  overall: number;
  createdAt: Date;
}

export interface CfpFunnelSubmissionInput {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  talkTitle: string;
  trackPreference: string | null;
  status: string;
  sessionTrackName: string | null;
  scores: CfpFunnelScoreInput[];
}

export interface CfpFunnelReviewerInput {
  id: string;
  email: string;
  name: string | null;
  clerkUserId: string | null;
  status: string;
}

export type CfpFunnelView =
  | "Funnel by track"
  | "Reviewer throughput"
  | "Score distribution";

const emptyFunnelCounts = () => ({
  total: 0,
  submitted: 0,
  reviewed: 0,
  accepted: 0,
  confirmed: 0,
  declined: 0,
  waitlisted: 0,
  withdrawn: 0,
  scores: 0,
  overalls: [] as number[],
  relevances: [] as number[],
  clarities: [] as number[],
  creds: [] as number[],
});

function isReviewed(submission: CfpFunnelSubmissionInput): boolean {
  return (
    submission.scores.length > 0 || PAST_SUBMITTED.has(submission.status)
  );
}

/**
 * Build CFP funnel report rows for one of three views.
 * `formatDate` is injected so runners can use timezone-aware formatting
 * without this module depending on server utilities.
 */
export function buildCfpFunnelRows(input: {
  submissions: CfpFunnelSubmissionInput[];
  reviewers: CfpFunnelReviewerInput[];
  view: CfpFunnelView | string;
  formatDate: (date: Date | null) => string;
}): ReportRow[] {
  const { submissions, reviewers, formatDate } = input;
  const view = input.view || "Funnel by track";

  if (view === "Reviewer throughput") {
    type Agg = {
      id: string;
      label: string;
      detail: string;
      scores: number;
      overalls: number[];
      relevances: number[];
      clarities: number[];
      creds: number[];
      lastScoredAt: Date | null;
      submissions: Set<string>;
    };

    const byReviewer = new Map<string, Agg>();

    const ensure = (
      key: string,
      label: string,
      detail: string,
      id: string
    ): Agg => {
      let row = byReviewer.get(key);
      if (!row) {
        row = {
          id,
          label,
          detail,
          scores: 0,
          overalls: [],
          relevances: [],
          clarities: [],
          creds: [],
          lastScoredAt: null,
          submissions: new Set(),
        };
        byReviewer.set(key, row);
      }
      return row;
    };

    for (const reviewer of reviewers) {
      const key = reviewer.clerkUserId
        ? `clerk:${reviewer.clerkUserId}`
        : `email:${reviewer.email.toLowerCase()}`;
      ensure(
        key,
        reviewer.name?.trim() || reviewer.email,
        `${reviewer.email} · ${reviewer.status}`,
        reviewer.id
      );
    }

    for (const submission of submissions) {
      for (const score of submission.scores) {
        const key = `clerk:${score.reviewerClerkId}`;
        const existing = byReviewer.get(key);
        const row = existing
          ? existing
          : ensure(
              key,
              score.reviewerClerkId,
              "Unassigned scorer (not in CfpReviewer list)",
              score.reviewerClerkId
            );
        row.scores += 1;
        row.overalls.push(score.overall);
        row.relevances.push(score.relevance);
        row.clarities.push(score.clarity);
        row.creds.push(score.speakerCred);
        row.submissions.add(submission.id);
        if (!row.lastScoredAt || score.createdAt > row.lastScoredAt) {
          row.lastScoredAt = score.createdAt;
        }
      }
    }

    return [...byReviewer.values()]
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((row) => ({
        __rowId: `reviewer:${row.id}`,
        view: "Reviewer throughput",
        label: row.label,
        detail: row.detail,
        total: row.submissions.size,
        submitted: "",
        reviewed: row.submissions.size,
        accepted: "",
        confirmed: "",
        declined: "",
        waitlisted: "",
        withdrawn: "",
        scores: row.scores,
        avgOverall: avgScores(row.overalls),
        avgRelevance: avgScores(row.relevances),
        avgClarity: avgScores(row.clarities),
        avgSpeakerCred: avgScores(row.creds),
        started: row.scores > 0 ? "Yes" : "No",
        lastScoredAt: formatDate(row.lastScoredAt),
      }));
  }

  if (view === "Score distribution") {
    return submissions.map((submission) => {
      const overalls = submission.scores.map((s) => s.overall);
      const relevances = submission.scores.map((s) => s.relevance);
      const clarities = submission.scores.map((s) => s.clarity);
      const creds = submission.scores.map((s) => s.speakerCred);
      const track = trackLabel(
        submission.trackPreference,
        submission.sessionTrackName
      );
      return {
        __rowId: `submission:${submission.id}`,
        view: "Score distribution",
        label: submission.talkTitle,
        detail: `${submission.firstName} ${submission.lastName} · ${submission.status} · ${track}`,
        total: 1,
        submitted: submission.status === "SUBMITTED" ? 1 : 0,
        reviewed: isReviewed(submission) ? 1 : 0,
        accepted: ACCEPTED_STATUSES.has(submission.status) ? 1 : 0,
        confirmed: submission.status === "CONFIRMED" ? 1 : 0,
        declined: submission.status === "DECLINED" ? 1 : 0,
        waitlisted: submission.status === "WAITLISTED" ? 1 : 0,
        withdrawn: submission.status === "WITHDRAWN" ? 1 : 0,
        scores: submission.scores.length,
        avgOverall: avgScores(overalls),
        avgRelevance: avgScores(relevances),
        avgClarity: avgScores(clarities),
        avgSpeakerCred: avgScores(creds),
        started: submission.scores.length > 0 ? "Yes" : "No",
        lastScoredAt: formatDate(
          submission.scores.reduce<Date | null>(
            (latest, s) =>
              !latest || s.createdAt > latest ? s.createdAt : latest,
            null
          )
        ),
      };
    });
  }

  // Default: Funnel by track
  const byTrack = new Map<string, ReturnType<typeof emptyFunnelCounts>>();

  for (const submission of submissions) {
    const track = trackLabel(
      submission.trackPreference,
      submission.sessionTrackName
    );
    let bucket = byTrack.get(track);
    if (!bucket) {
      bucket = emptyFunnelCounts();
      byTrack.set(track, bucket);
    }
    bucket.total += 1;
    if (submission.status === "SUBMITTED") bucket.submitted += 1;
    if (isReviewed(submission)) bucket.reviewed += 1;
    if (ACCEPTED_STATUSES.has(submission.status)) bucket.accepted += 1;
    if (submission.status === "CONFIRMED") bucket.confirmed += 1;
    if (submission.status === "DECLINED") bucket.declined += 1;
    if (submission.status === "WAITLISTED") bucket.waitlisted += 1;
    if (submission.status === "WITHDRAWN") bucket.withdrawn += 1;
    bucket.scores += submission.scores.length;
    for (const score of submission.scores) {
      bucket.overalls.push(score.overall);
      bucket.relevances.push(score.relevance);
      bucket.clarities.push(score.clarity);
      bucket.creds.push(score.speakerCred);
    }
  }

  if (byTrack.size > 0) {
    const all = emptyFunnelCounts();
    for (const bucket of byTrack.values()) {
      all.total += bucket.total;
      all.submitted += bucket.submitted;
      all.reviewed += bucket.reviewed;
      all.accepted += bucket.accepted;
      all.confirmed += bucket.confirmed;
      all.declined += bucket.declined;
      all.waitlisted += bucket.waitlisted;
      all.withdrawn += bucket.withdrawn;
      all.scores += bucket.scores;
      all.overalls.push(...bucket.overalls);
      all.relevances.push(...bucket.relevances);
      all.clarities.push(...bucket.clarities);
      all.creds.push(...bucket.creds);
    }
    byTrack.set("All tracks", all);
  }

  return [...byTrack.entries()]
    .sort(([a], [b]) => {
      if (a === "All tracks") return -1;
      if (b === "All tracks") return 1;
      return a.localeCompare(b);
    })
    .map(([track, bucket]) => ({
      __rowId: `track:${track}`,
      view: "Funnel by track",
      label: track,
      detail: "Submissions → reviewed → accepted → confirmed",
      total: bucket.total,
      submitted: bucket.submitted,
      reviewed: bucket.reviewed,
      accepted: bucket.accepted,
      confirmed: bucket.confirmed,
      declined: bucket.declined,
      waitlisted: bucket.waitlisted,
      withdrawn: bucket.withdrawn,
      scores: bucket.scores,
      avgOverall: avgScores(bucket.overalls),
      avgRelevance: avgScores(bucket.relevances),
      avgClarity: avgScores(bucket.clarities),
      avgSpeakerCred: avgScores(bucket.creds),
      started: "",
      lastScoredAt: "",
    }));
}

// ─── Speaker readiness ────────────────────────────────────────

export interface SpeakerReadinessInput {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  talkTitle: string;
  trackPreference: string | null;
  status: string;
  bio: string | null;
  photoUrl: string | null;
  slidesUrl: string | null;
  avNeeds: string | null;
  sessionTrackName: string | null;
  sessionSlidesUrl: string | null;
}

/**
 * Two-weeks-out checklist rows. Missing fields render as "Missing", not blank.
 */
export function buildSpeakerReadinessRows(
  submissions: SpeakerReadinessInput[],
  filters: { ready?: string } = {}
): ReportRow[] {
  const rows: ReportRow[] = submissions.map((submission) => {
    const confirmedOk = submission.status === "CONFIRMED";
    const bioOk = presentText(submission.bio);
    const photoOk = presentText(submission.photoUrl);
    const slidesOk =
      presentText(submission.slidesUrl) ||
      presentText(submission.sessionSlidesUrl);
    const avOk = presentText(submission.avNeeds);

    const gaps: string[] = [];
    if (!confirmedOk) gaps.push("confirmed");
    if (!bioOk) gaps.push("bio");
    if (!photoOk) gaps.push("photo");
    if (!slidesOk) gaps.push("slides");
    if (!avOk) gaps.push("AV needs");

    const ready = gaps.length === 0 ? "Yes" : "No";

    return {
      __rowId: submission.id,
      speaker: `${submission.firstName} ${submission.lastName}`.trim(),
      email: submission.email,
      talkTitle: submission.talkTitle,
      track:
        submission.sessionTrackName?.trim() ||
        submission.trackPreference?.trim() ||
        "",
      status: submission.status,
      confirmed: confirmedOk ? "Yes" : "Missing",
      bio: bioOk ? "Yes" : "Missing",
      photo: photoOk ? "Yes" : "Missing",
      slides: slidesOk ? "Yes" : "Missing",
      avNeeds: avOk ? "Yes" : "Missing",
      gaps: gaps.length > 0 ? gaps.join(", ") : "—",
      ready,
      gapCount: gaps.length,
    };
  });

  return filters.ready
    ? rows.filter((row) => row.ready === filters.ready)
    : rows;
}

// ─── Session popularity ───────────────────────────────────────

export interface SessionPopularitySignupInput {
  status: string;
}

export interface SessionPopularityInput {
  id: string;
  title: string;
  startTimeLabel: string;
  sessionType: string;
  isPublished: boolean;
  capacityOverride: number | null;
  trackName: string | null;
  roomName: string | null;
  roomCapacity: number | null;
  signups: SessionPopularitySignupInput[];
}

/**
 * Interest = SIGNED_UP + WAITLISTED. Capacity prefers capacityOverride, else room.
 */
export function buildSessionPopularityRows(
  sessions: SessionPopularityInput[],
  filters: { overCapacity?: string } = {}
): ReportRow[] {
  const rows: ReportRow[] = sessions.map((session) => {
    let signedUp = 0;
    let waitlisted = 0;
    let cancelled = 0;
    for (const signup of session.signups) {
      if (signup.status === "SIGNED_UP") signedUp += 1;
      else if (signup.status === "WAITLISTED") waitlisted += 1;
      else if (signup.status === "CANCELLED") cancelled += 1;
    }
    const interest = signedUp + waitlisted;
    const capacity = session.capacityOverride ?? session.roomCapacity ?? null;
    const fillRate =
      capacity && capacity > 0
        ? `${Math.round((interest / capacity) * 100)}%`
        : "";
    const overCapacity =
      capacity != null && capacity > 0 && interest > capacity ? "Yes" : "No";

    return {
      __rowId: session.id,
      session: session.title,
      track: session.trackName ?? "",
      room: session.roomName ?? "",
      startTime: session.startTimeLabel,
      sessionType: session.sessionType,
      capacity: capacity ?? "",
      signedUp,
      waitlisted,
      cancelled,
      interest,
      fillRate,
      overCapacity,
      published: session.isPublished ? "Yes" : "No",
    };
  });

  rows.sort((a, b) => {
    const ai = typeof a.interest === "number" ? a.interest : 0;
    const bi = typeof b.interest === "number" ? b.interest : 0;
    if (bi !== ai) return bi - ai;
    return String(a.session).localeCompare(String(b.session));
  });

  return filters.overCapacity
    ? rows.filter((row) => row.overCapacity === filters.overCapacity)
    : rows;
}

// ─── Session feedback scorecards ──────────────────────────────

export interface SessionFeedbackReviewInput {
  rating: number;
  status: string;
  isHighlighted: boolean;
}

export interface SessionFeedbackInput {
  id: string;
  title: string;
  speakerName: string | null;
  speakerNames: string[];
  startTimeLabel: string;
  trackName: string | null;
  roomName: string | null;
  reviews: SessionFeedbackReviewInput[];
}

/**
 * Per-session SessionReview aggregates. Zero-review sessions stay visible.
 */
export function buildSessionFeedbackScorecardRows(
  sessions: SessionFeedbackInput[],
  filters: { hasReviews?: string } = {}
): ReportRow[] {
  const rows: ReportRow[] = sessions.map((session) => {
    const ratings = session.reviews.map((r) => r.rating);
    let approved = 0;
    let pending = 0;
    let rejected = 0;
    let highlighted = 0;
    for (const review of session.reviews) {
      if (review.status === "APPROVED") approved += 1;
      else if (review.status === "PENDING") pending += 1;
      else if (review.status === "REJECTED") rejected += 1;
      if (review.isHighlighted) highlighted += 1;
    }

    const speaker =
      session.speakerNames.length > 0
        ? session.speakerNames.join(", ")
        : session.speakerName ?? "";

    return {
      __rowId: session.id,
      session: session.title,
      speaker,
      track: session.trackName ?? "",
      room: session.roomName ?? "",
      startTime: session.startTimeLabel,
      reviews: session.reviews.length,
      avgRating: avgScores(ratings),
      approved,
      pending,
      rejected,
      highlighted,
      minRating: ratings.length ? Math.min(...ratings) : "",
      maxRating: ratings.length ? Math.max(...ratings) : "",
    };
  });

  rows.sort((a, b) => {
    const ar = typeof a.avgRating === "number" ? a.avgRating : -1;
    const br = typeof b.avgRating === "number" ? b.avgRating : -1;
    if (br !== ar) return br - ar;
    const ac = typeof a.reviews === "number" ? a.reviews : 0;
    const bc = typeof b.reviews === "number" ? b.reviews : 0;
    if (bc !== ac) return bc - ac;
    return String(a.session).localeCompare(String(b.session));
  });

  if (filters.hasReviews === "Yes") {
    return rows.filter((row) => (row.reviews as number) > 0);
  }
  if (filters.hasReviews === "No") {
    return rows.filter((row) => (row.reviews as number) === 0);
  }
  return rows;
}
