/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from "next/link";
import { Link2Off, ShieldAlert } from "lucide-react";

export type TokenFlowTone = "invalid" | "expired" | "missing" | "used";

const TONE_STYLES: Record<
  TokenFlowTone,
  { icon: typeof ShieldAlert; border: string; iconClass: string }
> = {
  invalid: {
    icon: Link2Off,
    border: "border-red-200",
    iconClass: "text-red-600",
  },
  expired: {
    icon: ShieldAlert,
    border: "border-amber-200",
    iconClass: "text-amber-600",
  },
  missing: {
    icon: Link2Off,
    border: "border-gray-200",
    iconClass: "text-gray-500",
  },
  used: {
    icon: ShieldAlert,
    border: "border-green-200",
    iconClass: "text-green-600",
  },
};

/**
 * Shared empty state for tokenized email flows (claim, transfer, verify,
 * sponsor-claim) when the token is missing, invalid, expired, or already used.
 * Always HTTP 200 — never a hard site 404 (#384).
 */
export function TokenFlowState({
  title,
  message,
  eventSlug,
  eventName,
  tone = "invalid",
  signInHref,
}: {
  title: string;
  message: string;
  eventSlug?: string;
  eventName?: string | null;
  tone?: TokenFlowTone;
  /** Optional sign-in link that preserves the original tokenized URL. */
  signInHref?: string;
}) {
  const style = TONE_STYLES[tone];
  const Icon = style.icon;

  return (
    <main className="mx-auto min-h-screen max-w-2xl px-4 py-16">
      <div
        className={`rounded-2xl border bg-white p-8 text-center shadow-sm ${style.border}`}
      >
        <Icon
          className={`mx-auto h-14 w-14 ${style.iconClass}`}
          aria-hidden
        />
        <h1 className="mt-4 text-3xl font-bold text-gray-950">{title}</h1>
        <p className="mt-3 text-gray-600">{message}</p>
        {eventName && (
          <p className="mt-2 text-sm text-gray-500">{eventName}</p>
        )}
        <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
          {eventSlug && (
            <Link
              href={`/events/${eventSlug}`}
              className="inline-flex rounded-lg bg-nebula-600 px-5 py-3 font-semibold text-white hover:bg-nebula-700"
            >
              Back to event
            </Link>
          )}
          {signInHref && (
            <Link
              href={signInHref}
              className="inline-flex rounded-lg border border-gray-300 px-5 py-3 font-semibold text-gray-800 hover:bg-gray-50"
            >
              Sign in and continue
            </Link>
          )}
          {!eventSlug && (
            <Link
              href="/"
              className="inline-flex rounded-lg bg-nebula-600 px-5 py-3 font-semibold text-white hover:bg-nebula-700"
            >
              Home
            </Link>
          )}
        </div>
      </div>
    </main>
  );
}
