"use client";

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState, type FormEvent } from "react";
import type { OrganizerEmailSettings } from "@/lib/organizer-notifications/settings";
import { saveOrganizerEmailSettings } from "../actions/email-notifications";

export default function EmailNotificationsSection({
  eventSlug,
  initialSettings,
  configured,
  readOnly = false,
}: {
  eventSlug: string;
  initialSettings: OrganizerEmailSettings;
  configured: boolean;
  readOnly?: boolean;
}) {
  const [recipients, setRecipients] = useState(
    initialSettings.recipients.join("\n"),
  );
  const [registrations, setRegistrations] = useState(
    initialSettings.registrations,
  );
  const [cfp, setCfp] = useState(initialSettings.cfp);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const result = await saveOrganizerEmailSettings(eventSlug, {
        recipients: recipients
          .split(/[,\n]/)
          .map((value) => value.trim())
          .filter(Boolean),
        registrations,
        cfp,
      });
      if (!result.success) {
        setError(result.error);
        return;
      }
      setRecipients(result.settings.recipients.join("\n"));
      setRegistrations(result.settings.registrations);
      setCfp(result.settings.cfp);
      setSaved(true);
    } catch {
      setError("Failed to save email notification settings. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      className="max-w-2xl space-y-6"
      aria-labelledby="email-notifications-title"
    >
      <div>
        <h2
          id="email-notifications-title"
          className="text-xl font-bold text-white"
        >
          Email notifications
        </h2>
        <p className="mt-2 text-sm text-gray-300">
          Email your team when someone registers or submits a CFP for this
          event. Each recipient receives a separate email.
        </p>
      </div>
      {readOnly ? (
        <p className="rounded-lg border border-gray-700 p-4 text-sm text-gray-300">
          Notification settings are hidden in demo mode. An administrator can
          configure recipients.
        </p>
      ) : !configured ? (
        <p
          role="status"
          className="rounded-lg border border-amber-700 bg-amber-950/30 p-4 text-sm text-amber-200"
        >
          Email delivery is not configured for this site. You can save these
          settings, but a site administrator must configure email delivery
          before notifications can be sent.
        </p>
      ) : null}
      <form
        onSubmit={handleSave}
        className="space-y-6 rounded-lg border border-gray-700 bg-gray-800 p-6"
      >
        <fieldset
          disabled={saving || readOnly}
          className="space-y-6 disabled:opacity-60"
        >
          <div>
            <label
              htmlFor="organizer-email-recipients"
              className="block text-sm font-medium text-gray-200"
            >
              Recipients
            </label>
            <textarea
              id="organizer-email-recipients"
              value={recipients}
              onChange={(event) => {
                setRecipients(event.target.value);
                setSaved(false);
              }}
              rows={4}
              maxLength={3000}
              spellCheck={false}
              aria-describedby="organizer-email-recipients-help"
              className="mt-2 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            />
            <p
              id="organizer-email-recipients-help"
              className="mt-2 text-sm text-gray-300"
            >
              Up to 10 email addresses, separated by commas or new lines. Use
              addresses authorized to receive attendee and speaker details.
            </p>
          </div>
          <label className="flex items-start gap-3 text-sm text-gray-200">
            <input
              type="checkbox"
              checked={registrations}
              onChange={(event) => {
                setRegistrations(event.target.checked);
                setSaved(false);
              }}
              className="mt-1 h-4 w-4 accent-blue-500"
            />
            <span>
              <span className="block font-medium">New registrations</span>
              <span className="mt-1 block text-gray-300">
                Confirmed ticket seats, including group seats, invitations and
                imports, plus webinar signups. Pending and canceled
                registrations are excluded.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-3 text-sm text-gray-200">
            <input
              type="checkbox"
              checked={cfp}
              onChange={(event) => {
                setCfp(event.target.checked);
                setSaved(false);
              }}
              className="mt-1 h-4 w-4 accent-blue-500"
            />
            <span>
              <span className="block font-medium">New CFP submissions</span>
              <span className="mt-1 block text-gray-300">
                A notification for each new speaker proposal.
              </span>
            </span>
          </label>
          <p className="text-sm text-gray-300">
            Notifications start with new records created after you enable each
            option. Earlier records are not backfilled. Delivery usually starts
            within a minute; temporary delivery failures are retried in the
            background.
          </p>
          <button
            type="submit"
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed"
          >
            {saving ? "Saving…" : "Save email notifications"}
          </button>
        </fieldset>
        {error && (
          <p role="alert" className="text-sm text-red-300">
            {error}
          </p>
        )}
        {saved && (
          <p role="status" className="text-sm text-green-300">
            Email notification settings saved.
          </p>
        )}
      </form>
    </section>
  );
}
