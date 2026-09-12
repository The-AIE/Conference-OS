/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { FileText, Mic, Ticket } from "lucide-react";
import {
  formatRegistrationCount,
  PROFILE_FOUND_RECORDS_DIFFERENT_EMAIL_LINE,
  type ProfileFoundRecords,
} from "@/lib/profile-found-records";
import { FoundRecordsHelpLink } from "./found-records-help-link";

const FOUND_INTRO =
  "These records use a verified email on your account, so we linked them here.";
const NOTHING_FOUND =
  "We haven't found registrations or CFP submissions for the emails on your account yet.";

/** "What we found for you" (#2001). Weights stay at or below 500. */
export function ProfileFoundRecordsSection({
  records,
}: {
  records: ProfileFoundRecords;
}) {
  const hasRecords =
    records.registrationsByEvent.length > 0 || records.talks.length > 0;

  return (
    <section
      aria-labelledby="profile-found-records-heading"
      data-profile-found-records=""
      className="mt-8 rounded-lg border border-gray-200 bg-gray-50 p-4"
    >
      <h2
        id="profile-found-records-heading"
        className="text-sm font-medium uppercase tracking-wide text-gray-900"
      >
        What we found for you
      </h2>
      <p className="mt-1 text-sm text-gray-600">
        {hasRecords ? FOUND_INTRO : NOTHING_FOUND}
      </p>
      {hasRecords ? (
        <ul className="mt-3 space-y-2">
          {records.registrationsByEvent.map((entry) => (
            <li
              key={`registrations-${entry.eventId}`}
              className="flex items-start gap-2 text-sm text-gray-800"
            >
              <Ticket
                className="mt-0.5 h-4 w-4 shrink-0 text-gray-500"
                aria-hidden="true"
              />
              <span>
                {formatRegistrationCount(entry.count)} for {entry.eventName}
              </span>
            </li>
          ))}
          {records.talks.map((talk) => (
            <li
              key={`talk-${talk.id}`}
              className="flex items-start gap-2 text-sm text-gray-800"
            >
              {talk.kind === "speaker-session" ? (
                <Mic
                  className="mt-0.5 h-4 w-4 shrink-0 text-gray-500"
                  aria-hidden="true"
                />
              ) : (
                <FileText
                  className="mt-0.5 h-4 w-4 shrink-0 text-gray-500"
                  aria-hidden="true"
                />
              )}
              <span>
                {talk.kind === "speaker-session"
                  ? "Your speaker session: "
                  : "Your CFP submission: "}
                {talk.title}
                <span className="text-gray-500"> · {talk.eventName}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-3 text-sm text-gray-600">
        {PROFILE_FOUND_RECORDS_DIFFERENT_EMAIL_LINE}
      </p>
      <FoundRecordsHelpLink />
    </section>
  );
}
