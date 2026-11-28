/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Read one SpeakerApplicant’s history: yearly applications and outcomes, years since the last
 * application, and current disposition. This is not a bulk export; return organizer-facing
 * identity fields already shown in CFP admin, without abstracts or bios.
 */

import type { CfpSubmissionStatus } from "@/lib/speaker-applicant-backfill";

export type SpeakerApplicantYearOutcome = {
  year: number;
  applications: number;
  outcomes: Partial<Record<CfpSubmissionStatus, number>>;
};

export type SpeakerApplicantHistory = {
  applicantId: string;
  emailNorm: string;
  firstName: string;
  lastName: string;
  organization: string | null;
  disposition: string | null;
  outreachOptIn: boolean;
  firstSeenAt: Date;
  lastSeenAt: Date;
  yearsSinceLastApplication: number;
  applicationsByYear: SpeakerApplicantYearOutcome[];
  mergedIntoId: string | null;
};

export type SpeakerApplicantReadDb = {
  speakerApplicant: {
    findUnique: (args: {
      where: { id: string };
      select: {
        id: true;
        emailNorm: true;
        firstName: true;
        lastName: true;
        organization: true;
        disposition: true;
        outreachOptIn: true;
        firstSeenAt: true;
        lastSeenAt: true;
        mergedIntoId: true;
        submissions: {
          select: {
            id: true;
            status: true;
            createdAt: true;
            event: { select: { startDate: true } };
          };
        };
      };
    }) => Promise<{
      id: string;
      emailNorm: string;
      firstName: string;
      lastName: string;
      organization: string | null;
      disposition: string | null;
      outreachOptIn: boolean;
      firstSeenAt: Date;
      lastSeenAt: Date;
      mergedIntoId: string | null;
      submissions: Array<{
        id: string;
        status: CfpSubmissionStatus | string;
        createdAt: Date;
        event: { startDate: Date };
      }>;
    } | null>;
  };
};

export function applicationYear(eventStart: Date, fallback: Date): number {
  return eventStart.getUTCFullYear() || fallback.getUTCFullYear();
}

export function yearsSinceLastApplication(
  lastApplicationYear: number | null,
  asOf: Date,
): number {
  if (lastApplicationYear === null) return 0;
  return Math.max(0, asOf.getUTCFullYear() - lastApplicationYear);
}

export function buildSpeakerApplicantHistory(
  row: {
    id: string;
    emailNorm: string;
    firstName: string;
    lastName: string;
    organization: string | null;
    disposition: string | null;
    outreachOptIn: boolean;
    firstSeenAt: Date;
    lastSeenAt: Date;
    mergedIntoId: string | null;
    submissions: Array<{
      status: CfpSubmissionStatus | string;
      createdAt: Date;
      event: { startDate: Date };
    }>;
  },
  asOf: Date = new Date(),
): SpeakerApplicantHistory {
  const byYear = new Map<number, SpeakerApplicantYearOutcome>();
  for (const submission of row.submissions) {
    const year = applicationYear(submission.event.startDate, submission.createdAt);
    const current = byYear.get(year) ?? {
      year,
      applications: 0,
      outcomes: {},
    };
    current.applications += 1;
    const status = submission.status as CfpSubmissionStatus;
    current.outcomes[status] = (current.outcomes[status] ?? 0) + 1;
    byYear.set(year, current);
  }
  const applicationsByYear = [...byYear.values()].sort((a, b) => a.year - b.year);
  const lastYear =
    applicationsByYear.length > 0
      ? applicationsByYear[applicationsByYear.length - 1].year
      : row.lastSeenAt.getUTCFullYear();

  return {
    applicantId: row.id,
    emailNorm: row.emailNorm,
    firstName: row.firstName,
    lastName: row.lastName,
    organization: row.organization,
    disposition: row.disposition,
    outreachOptIn: row.outreachOptIn,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    yearsSinceLastApplication: yearsSinceLastApplication(lastYear, asOf),
    applicationsByYear,
    mergedIntoId: row.mergedIntoId,
  };
}

export async function querySpeakerApplicantHistory(
  db: SpeakerApplicantReadDb,
  applicantId: string,
  options?: { asOf?: Date },
): Promise<SpeakerApplicantHistory | null> {
  const row = await db.speakerApplicant.findUnique({
    where: { id: applicantId },
    select: {
      id: true,
      emailNorm: true,
      firstName: true,
      lastName: true,
      organization: true,
      disposition: true,
      outreachOptIn: true,
      firstSeenAt: true,
      lastSeenAt: true,
      mergedIntoId: true,
      submissions: {
        select: {
          id: true,
          status: true,
          createdAt: true,
          event: { select: { startDate: true } },
        },
      },
    },
  });
  if (!row) return null;
  return buildSpeakerApplicantHistory(row, options?.asOf ?? new Date());
}
