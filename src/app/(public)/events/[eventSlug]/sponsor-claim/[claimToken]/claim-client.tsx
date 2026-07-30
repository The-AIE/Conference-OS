/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { claimSponsorCompTicketAction } from "../actions";
import {
  isQuestionVisible,
  questionAppliesToTicket,
  type PublicRegistrationQuestion,
  type RegistrationAnswerInput,
} from "@/lib/registration-questions";

type SeatData = {
  claimToken: string;
  status: string;
  claimTokenExpiresAt: string | null;
  ticketTypeId: string | null;
  ticketTypeName: string;
  unavailable: string | null;
  sponsorCompanyName: string;
  event: {
    slug: string;
    name: string;
    registrationQuestions: PublicRegistrationQuestion[];
  };
};

export default function SponsorClaimClient({ seat }: { seat: SeatData }) {
  const router = useRouter();
  const [answers, setAnswers] = useState<RegistrationAnswerInput>({});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  if (seat.unavailable) {
    return (
      <main className="mx-auto max-w-xl px-4 py-16 text-gray-900">
        <h1 className="text-3xl font-bold">Pass unavailable</h1>
        <p className="mt-3 text-gray-700">{seat.unavailable}</p>
        <p className="mt-2 text-sm text-gray-500">{seat.event.name}</p>
      </main>
    );
  }

  const questions = seat.event.registrationQuestions;
  const ticketTypeId = seat.ticketTypeId ?? "";

  return (
    <main className="mx-auto max-w-xl px-4 py-12 text-gray-900">
      <h1 className="text-3xl font-bold">Claim your {seat.ticketTypeName}</h1>
      <p className="mt-2 text-gray-700">{seat.event.name}</p>
      <p className="mt-1 text-sm text-gray-600">
        Complimentary pass from {seat.sponsorCompanyName}
      </p>
      <form
        className="mt-8 space-y-5 rounded border bg-white p-6"
        onSubmit={async (e) => {
          e.preventDefault();
          setLoading(true);
          setError("");
          const form = new FormData(e.currentTarget);
          const result = await claimSponsorCompTicketAction({
            claimToken: seat.claimToken,
            eventSlug: seat.event.slug,
            firstName: String(form.get("firstName") ?? ""),
            lastName: String(form.get("lastName") ?? ""),
            email: String(form.get("email") ?? ""),
            answers,
          });
          setLoading(false);
          if (result.error) {
            setError(result.error);
            return;
          }
          router.push(
            result.data!.confirmationToken
              ? `/events/${seat.event.slug}/confirmation?token=${encodeURIComponent(result.data!.confirmationToken)}`
              : `/events/${seat.event.slug}/confirmation`
          );
        }}
      >
        <input
          name="firstName"
          required
          maxLength={100}
          className="w-full rounded border px-3 py-2"
          placeholder="First name"
          autoComplete="given-name"
        />
        <input
          name="lastName"
          required
          maxLength={100}
          className="w-full rounded border px-3 py-2"
          placeholder="Last name"
          autoComplete="family-name"
        />
        <input
          name="email"
          type="email"
          required
          className="w-full rounded border px-3 py-2"
          placeholder="Email"
          autoComplete="email"
        />
        {questions
          .filter(
            (q) =>
              questionAppliesToTicket(q, ticketTypeId) &&
              isQuestionVisible(q, answers, questions)
          )
          .map((q) => {
            const value = answers[q.id];
            const setValue = (next: string | string[]) =>
              setAnswers((current) => ({ ...current, [q.id]: next }));
            return (
              <div key={q.id}>
                <label htmlFor={`comp-${q.id}`} className="block font-medium">
                  {q.label}
                  {q.required ? " *" : ""}
                </label>
                {q.helpText && (
                  <p className="text-sm text-gray-600">{q.helpText}</p>
                )}
                {q.type === "TEXTAREA" ? (
                  <textarea
                    id={`comp-${q.id}`}
                    required={q.required}
                    maxLength={4000}
                    value={typeof value === "string" ? value : ""}
                    onChange={(e) => setValue(e.target.value)}
                    className="mt-1 w-full rounded border px-3 py-2"
                  />
                ) : q.type === "SELECT" ? (
                  <select
                    id={`comp-${q.id}`}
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
                    id={`comp-${q.id}`}
                    multiple
                    required={q.required}
                    value={Array.isArray(value) ? value : []}
                    onChange={(e) =>
                      setValue(
                        Array.from(
                          e.target.selectedOptions,
                          (option) => option.value
                        )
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
                    id={`comp-${q.id}`}
                    type="checkbox"
                    required={q.required}
                    checked={value === "true"}
                    onChange={(e) => setValue(String(e.target.checked))}
                    className="ml-3"
                  />
                ) : (
                  <input
                    id={`comp-${q.id}`}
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
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
        <button
          disabled={loading}
          className="w-full rounded bg-blue-600 px-4 py-3 font-semibold text-white disabled:bg-gray-400"
        >
          {loading ? "Claiming…" : "Claim complimentary pass"}
        </button>
      </form>
    </main>
  );
}
