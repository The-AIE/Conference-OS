/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { claimGroupSeat } from "../../actions";
import { BadgeScanChoice } from "../../../badge-scan-choice";
import {
  isQuestionVisible,
  questionAppliesToTicket,
  type PublicRegistrationQuestion,
  type RegistrationAnswerInput,
} from "@/lib/registration-questions";

type SeatData = {
  claimToken: string;
  claimedAt: string | null;
  revokedAt: string | null;
  groupOrder: {
    status: string;
    paymentStatus: string;
    claimExpiresAt: string;
    ticketTypeId: string;
    ticketType: { name: string };
    event: {
      slug: string;
      name: string;
      registrationQuestions: PublicRegistrationQuestion[];
    };
  };
};

export default function ClaimSeatClient({ seat }: { seat: SeatData }) {
  const router = useRouter();
  const [answers, setAnswers] = useState<RegistrationAnswerInput>({});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [sponsorDataSharingConsent, setSponsorDataSharingConsent] =
    useState(false);
  /** Badge scans share by default; checked means "don't share on scans". */
  const [badgeScanOptOut, setBadgeScanOptOut] = useState(false);
  /** Community / Beehiiv invite opt-in (#579) — unchecked by default. */
  const [communityInviteConsent, setCommunityInviteConsent] = useState(false);
  const unavailable = seat.claimedAt
    ? "This seat has already been claimed."
    : seat.revokedAt
      ? "This claim link was revoked."
      : seat.groupOrder.status !== "ACTIVE" ||
          seat.groupOrder.paymentStatus !== "PAID"
        ? "The group order is awaiting payment."
        : new Date(seat.groupOrder.claimExpiresAt) <= new Date()
          ? "This claim link has expired."
          : null;
  if (unavailable)
    return (
      <main className="mx-auto max-w-xl px-4 py-16 text-gray-900">
        <h1 className="text-3xl font-bold">Seat unavailable</h1>
        <p className="mt-3">{unavailable}</p>
      </main>
    );
  const questions = seat.groupOrder.event.registrationQuestions;
  return (
    <main className="mx-auto max-w-xl px-4 py-12 text-gray-900">
      <h1 className="text-3xl font-bold">
        Claim your {seat.groupOrder.ticketType.name} seat
      </h1>
      <p className="mt-2">{seat.groupOrder.event.name}</p>
      <form
        className="mt-8 space-y-5 rounded border bg-white p-6"
        onSubmit={async (e) => {
          e.preventDefault();
          setLoading(true);
          const form = new FormData(e.currentTarget);
          const result = await claimGroupSeat(seat.claimToken, {
            firstName: String(form.get("firstName")),
            lastName: String(form.get("lastName")),
            email: String(form.get("email")),
            answers,
            sponsorDataSharingConsent,
            badgeScanOptOut,
            communityInviteConsent,
          });
          setLoading(false);
          if (result.error) return setError(result.error);
          router.push(
            result.data!.confirmationToken
              ? `/events/${seat.groupOrder.event.slug}/confirmation?token=${encodeURIComponent(result.data!.confirmationToken)}`
              : `/events/${seat.groupOrder.event.slug}/confirmation`,
          );
        }}
      >
        <input
          name="firstName"
          required
          maxLength={100}
          className="w-full rounded border px-3 py-2"
          placeholder="First name"
        />
        <input
          name="lastName"
          required
          maxLength={100}
          className="w-full rounded border px-3 py-2"
          placeholder="Last name"
        />
        <input
          name="email"
          type="email"
          required
          className="w-full rounded border px-3 py-2"
          placeholder="Email"
        />
        {questions
          .filter(
            (q) =>
              questionAppliesToTicket(q, seat.groupOrder.ticketTypeId) &&
              isQuestionVisible(q, answers, questions),
          )
          .map((q) => {
            const value = answers[q.id];
            const setValue = (next: string | string[]) =>
              setAnswers((current) => ({ ...current, [q.id]: next }));
            return (
              <div key={q.id}>
                <label htmlFor={`group-${q.id}`} className="block font-medium">
                  {q.label}
                  {q.required ? " *" : ""}
                </label>
                {q.helpText && (
                  <p className="text-sm text-gray-600">{q.helpText}</p>
                )}
                {q.type === "TEXTAREA" ? (
                  <textarea
                    id={`group-${q.id}`}
                    required={q.required}
                    maxLength={4000}
                    value={typeof value === "string" ? value : ""}
                    onChange={(e) => setValue(e.target.value)}
                    className="mt-1 w-full rounded border px-3 py-2"
                  />
                ) : q.type === "SELECT" ? (
                  <select
                    id={`group-${q.id}`}
                    required={q.required}
                    value={typeof value === "string" ? value : ""}
                    onChange={(e) => setValue(e.target.value)}
                    className="mt-1 w-full rounded border px-3 py-2"
                  >
                    <option value="">Select</option>
                    {q.options.map((option) => (
                      <option key={option}>{option}</option>
                    ))}
                  </select>
                ) : q.type === "MULTISELECT" ? (
                  <select
                    id={`group-${q.id}`}
                    multiple
                    required={q.required}
                    value={Array.isArray(value) ? value : []}
                    onChange={(e) =>
                      setValue(
                        Array.from(
                          e.target.selectedOptions,
                          (option) => option.value,
                        ),
                      )
                    }
                    className="mt-1 min-h-28 w-full rounded border px-3 py-2"
                  >
                    {q.options.map((option) => (
                      <option key={option}>{option}</option>
                    ))}
                  </select>
                ) : q.type === "CHECKBOX" ? (
                  <input
                    id={`group-${q.id}`}
                    type="checkbox"
                    required={q.required}
                    checked={value === "true"}
                    onChange={(e) => setValue(String(e.target.checked))}
                    className="ml-3"
                  />
                ) : (
                  <input
                    id={`group-${q.id}`}
                    type={
                      q.type === "DATE"
                        ? "date"
                        : q.type === "NUMBER"
                          ? "number"
                          : q.type === "URL"
                            ? "url"
                            : "text"
                    }
                    required={q.required}
                    maxLength={4000}
                    value={typeof value === "string" ? value : ""}
                    onChange={(e) => setValue(e.target.value)}
                    className="mt-1 w-full rounded border px-3 py-2"
                  />
                )}
              </div>
            );
          })}
        <label className="flex items-start gap-2 text-sm text-gray-600">
          <input
            type="checkbox"
            checked={sponsorDataSharingConsent}
            onChange={(e) => setSponsorDataSharingConsent(e.target.checked)}
            className="mt-0.5 rounded"
          />
          <span>
            <span className="font-medium text-gray-700">
              Share my details with sponsors (optional)
            </span>
            {" — "}I agree that {seat.groupOrder.event.name} may share my
            registration details (name, email, organization, and job title) with
            the event&apos;s sponsors for networking and legitimate
            event-related outreach. Optional — does not affect my ticket.
          </span>
        </label>
        <BadgeScanChoice
          eventName={seat.groupOrder.event.name}
          eventSlug={seat.groupOrder.event.slug}
          optOut={badgeScanOptOut}
          onOptOutChange={setBadgeScanOptOut}
        />
        <label className="flex items-start gap-2 text-sm text-gray-600">
          <input
            type="checkbox"
            checked={communityInviteConsent}
            onChange={(e) => setCommunityInviteConsent(e.target.checked)}
            className="mt-0.5 rounded"
          />
          <span>
            <span className="font-medium text-gray-700">
              Join the community (optional)
            </span>
            {" — "}I want to receive community messages and invites by email
            (including Beehiiv community invites when enabled). Optional — not
            required to claim your seat. Change anytime via messaging
            preferences.
          </span>
        </label>
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
        <button
          disabled={loading}
          className="w-full rounded bg-blue-600 px-4 py-3 font-semibold text-white disabled:bg-gray-400"
        >
          {loading ? "Claiming…" : "Claim seat"}
        </button>
      </form>
    </main>
  );
}
