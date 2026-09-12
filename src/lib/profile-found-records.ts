/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * "What we found for you" on /profile (#2001): a plain summary of the records
 * linked to the signed-in account. Pure so the page and tests share it.
 */

/** Contextual-help feature id for the past-event records article. */
export const PROFILE_FOUND_RECORDS_HELP_FEATURE = "profile-past-event-records";

export const PROFILE_FOUND_RECORDS_DIFFERENT_EMAIL_LINE =
  "Used a different email with us before? Add it to your account and verify it, then come back here and we'll link those records too.";

export type FoundRegistrationInput = {
  event: { id: string; name: string };
};

export type FoundCfpSubmissionInput = {
  id: string;
  talkTitle: string;
  event: { name: string };
  session?: { title: string } | null;
};

export type ProfileFoundRecords = {
  registrationsByEvent: Array<{
    eventId: string;
    eventName: string;
    count: number;
  }>;
  talks: Array<{
    id: string;
    title: string;
    eventName: string;
    kind: "cfp-submission" | "speaker-session";
  }>;
};

export function summarizeProfileFoundRecords(input: {
  registrations: readonly FoundRegistrationInput[];
  cfpSubmissions: readonly FoundCfpSubmissionInput[];
}): ProfileFoundRecords {
  const byEvent = new Map<
    string,
    { eventId: string; eventName: string; count: number }
  >();
  for (const registration of input.registrations) {
    const existing = byEvent.get(registration.event.id);
    if (existing) {
      existing.count += 1;
    } else {
      byEvent.set(registration.event.id, {
        eventId: registration.event.id,
        eventName: registration.event.name,
        count: 1,
      });
    }
  }

  return {
    registrationsByEvent: [...byEvent.values()],
    talks: input.cfpSubmissions.map((submission) =>
      submission.session?.title
        ? {
            id: submission.id,
            title: submission.session.title,
            eventName: submission.event.name,
            kind: "speaker-session" as const,
          }
        : {
            id: submission.id,
            title: submission.talkTitle,
            eventName: submission.event.name,
            kind: "cfp-submission" as const,
          },
    ),
  };
}

export function formatRegistrationCount(count: number): string {
  return `${count} registration${count === 1 ? "" : "s"}`;
}
