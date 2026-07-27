"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from "react";
import { ExternalLink, Users } from "lucide-react";
import { MEETUP_GROUP_URL } from "@/lib/meetup-shared";

export type MeetupLinkCardInitial = {
  proConfigured: boolean;
  displayConsent: boolean;
  profileUrlInput: string;
  showOnProfile: boolean;
  isGroupMember: boolean | null;
  profileUrl: string | null;
  meetupsAttended: number | null;
  lastSyncedAt: string | null;
};

type MeetupLinkCardProps = {
  initial: MeetupLinkCardInitial;
};

const inputClass =
  "mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900 placeholder-gray-400 focus:border-[#0055FF] focus:outline-none focus:ring-1 focus:ring-[#0055FF] disabled:bg-gray-50 disabled:text-gray-500";
const labelClass = "block text-sm font-medium text-gray-700";

export function MeetupLinkCard({ initial }: MeetupLinkCardProps) {
  const [displayConsent, setDisplayConsent] = useState(initial.displayConsent);
  const [profileUrl, setProfileUrl] = useState(initial.profileUrlInput);
  const [view, setView] = useState(initial);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(false);
    setIsSaving(true);
    try {
      const res = await fetch("/api/profile/meetup", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayConsent,
          profileUrl: profileUrl.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data?.error === "string"
            ? data.error
            : typeof data?.message === "string"
              ? data.message
              : "Failed to save Meetup link"
        );
      }
      if (data?.meetup) {
        setView(data.meetup as MeetupLinkCardInitial);
        setDisplayConsent(Boolean(data.meetup.displayConsent));
        setProfileUrl(
          typeof data.meetup.profileUrlInput === "string"
            ? data.meetup.profileUrlInput
            : ""
        );
      }
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save Meetup link");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <section
      aria-labelledby="profile-meetup-heading"
      className="mt-8 rounded-xl border border-gray-200 bg-white p-6"
    >
      <div className="flex items-start gap-3">
        <div className="rounded-lg border border-gray-200 bg-gray-50 p-2">
          <Users className="h-5 w-5 text-[#0055FF]" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <h2
            id="profile-meetup-heading"
            className="text-sm font-semibold uppercase tracking-wide text-gray-900"
          >
            Meetup community
          </h2>
          <p className="mt-1 text-sm text-gray-600">
            Link your{" "}
            <a
              href={MEETUP_GROUP_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-[#0055FF] hover:underline"
            >
              All Things AI Meetup
            </a>{" "}
            membership so we can show it on your profile and credit meetups
            attended toward karma. We never show your Meetup profile without
            your consent.
          </p>
        </div>
      </div>

      {view.showOnProfile ? (
        <div
          className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
          role="status"
        >
          <p className="font-medium">
            {view.isGroupMember === false
              ? "Meetup profile linked"
              : "ATA Meetup member"}
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            {typeof view.meetupsAttended === "number" ? (
              <span>
                {view.meetupsAttended} meetup
                {view.meetupsAttended === 1 ? "" : "s"} attended
              </span>
            ) : (
              <span>Attendance not synced yet</span>
            )}
            {view.profileUrl ? (
              <a
                href={view.profileUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-emerald-900 underline-offset-2 hover:underline"
              >
                Meetup profile
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            ) : null}
          </p>
        </div>
      ) : null}

      {!view.proConfigured ? (
        <p className="mt-3 text-xs text-gray-500">
          Organizer Meetup Pro sync is not configured in this environment.
          You can still save a profile URL and consent; membership
          verification will run once the organizer connects Meetup Pro.
        </p>
      ) : null}

      <form onSubmit={handleSubmit} className="mt-4 space-y-4" noValidate>
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="min-h-[1.25rem]"
        >
          {error ? (
            <div className="rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">
              {error}
            </div>
          ) : null}
          {saved && !error ? (
            <div className="rounded-md border border-green-200 bg-green-50 px-4 py-2 text-sm text-green-800">
              Meetup link saved.
            </div>
          ) : null}
        </div>

        <div>
          <label htmlFor="meetupProfileUrl" className={labelClass}>
            Meetup profile URL (optional)
          </label>
          <input
            id="meetupProfileUrl"
            name="meetupProfileUrl"
            type="url"
            value={profileUrl}
            onChange={(e) => {
              setProfileUrl(e.target.value);
              setSaved(false);
            }}
            placeholder="https://www.meetup.com/members/12345678/"
            className={inputClass}
            disabled={isSaving}
            autoComplete="url"
          />
          <p className="mt-1 text-xs text-gray-500">
            Open your Meetup profile in a browser and paste the URL, or leave
            blank to match by the email on this account (when Pro sync is
            available).
          </p>
        </div>

        <div className="flex items-start gap-3">
          <input
            id="meetupDisplayConsent"
            name="meetupDisplayConsent"
            type="checkbox"
            checked={displayConsent}
            onChange={(e) => {
              setDisplayConsent(e.target.checked);
              setSaved(false);
            }}
            disabled={isSaving}
            className="mt-1 h-4 w-4 rounded border-gray-300 text-[#0055FF] focus:ring-[#0055FF]"
          />
          <label htmlFor="meetupDisplayConsent" className="text-sm text-gray-700">
            Link my Meetup membership to ConferenceOS and show it on my
            profile. I understand attendance may be used for karma rewards.
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-4 border-t border-gray-200 pt-4">
          <button
            type="submit"
            disabled={isSaving}
            className="rounded-md bg-[#0055FF] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#0044CC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0055FF] focus-visible:ring-offset-2 disabled:opacity-50"
          >
            {isSaving ? "Saving…" : "Save Meetup link"}
          </button>
          {view.lastSyncedAt ? (
            <p className="text-xs text-gray-500">
              Last synced{" "}
              {new Date(view.lastSyncedAt).toLocaleString(undefined, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </p>
          ) : null}
        </div>
      </form>
    </section>
  );
}
