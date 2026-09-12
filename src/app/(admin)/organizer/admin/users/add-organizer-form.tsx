"use client";

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from "react";
import type { FormEvent } from "react";
import {
  ACCESS_EVENT_ROLES,
  ACCESS_EVENT_ROLE_LABELS,
  SITE_ADMIN_ACCESS_VALUE,
  encodeEventAccessChoice,
} from "@/lib/access-directory";
import { ConfirmPanel, FIELD, PRIMARY_BUTTON } from "./access-controls";

export type AddOrganizerEvent = { id: string; name: string };

/**
 * Add organizer: an email plus Access — each event's Owner, Admin, or
 * Reviewer, or "Site admin (all events)". Site admin always goes through a
 * confirm step that names the scope before anything is sent.
 */
export function AddOrganizerForm({
  events,
  busy,
  saving,
  onSubmit,
}: {
  events: readonly AddOrganizerEvent[];
  busy: boolean;
  saving: boolean;
  onSubmit: (input: {
    email: string;
    access: string;
    confirmSiteAdmin: boolean;
  }) => Promise<boolean>;
}) {
  const [email, setEmail] = useState("");
  const [access, setAccess] = useState<string>(
    events[0] ? encodeEventAccessChoice(events[0].id, "ADMIN") : SITE_ADMIN_ACCESS_VALUE
  );
  const [confirming, setConfirming] = useState(false);
  const siteAdmin = access === SITE_ADMIN_ACCESS_VALUE;

  async function submit(confirmSiteAdmin: boolean): Promise<void> {
    const ok = await onSubmit({ email, access, confirmSiteAdmin });
    if (ok) {
      setEmail("");
      setConfirming(false);
    }
  }

  const onFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (siteAdmin) {
      setConfirming(true);
      return;
    }
    void submit(false);
  };

  return (
    <section aria-labelledby="users-add-heading" className="space-y-3">
      <h2 id="users-add-heading" className="text-lg font-semibold text-white">
        Add organizer
      </h2>
      <form
        onSubmit={onFormSubmit}
        className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-700 bg-gray-800/60 p-4"
      >
        <div className="min-w-[14rem] flex-1">
          <label htmlFor="add-organizer-email" className="text-xs font-medium text-gray-400">
            Email
          </label>
          <input
            id="add-organizer-email"
            type="email"
            required
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              setConfirming(false);
            }}
            placeholder="name@example.com"
            autoComplete="off"
            className={`mt-1 w-full ${FIELD}`}
          />
        </div>
        <div className="min-w-[14rem]">
          <label htmlFor="add-organizer-access" className="text-xs font-medium text-gray-400">
            Access
          </label>
          <select
            id="add-organizer-access"
            value={access}
            onChange={(event) => {
              setAccess(event.target.value);
              setConfirming(false);
            }}
            className={`mt-1 w-full ${FIELD}`}
          >
            {events.map((item) => (
              <optgroup key={item.id} label={item.name}>
                {ACCESS_EVENT_ROLES.map((role) => (
                  <option key={role} value={encodeEventAccessChoice(item.id, role)}>
                    {item.name} · {ACCESS_EVENT_ROLE_LABELS[role]}
                  </option>
                ))}
              </optgroup>
            ))}
            <optgroup label="Whole site">
              <option value={SITE_ADMIN_ACCESS_VALUE}>Site admin (all events)</option>
            </optgroup>
          </select>
        </div>
        <button type="submit" disabled={busy || confirming} className={PRIMARY_BUTTON}>
          {saving ? "Adding…" : "Add"}
        </button>
      </form>
      <p className="text-xs text-gray-400">
        {siteAdmin
          ? "Site admin needs an account that has already signed in with this email, and a confirm step."
          : "Event access works before they sign up: it applies when they sign in with this email."}
      </p>
      {confirming ? (
        <ConfirmPanel
          title={`Make ${email.trim() || "this person"} a site admin?`}
          confirmLabel="Make site admin"
          tone="primary"
          busy={saving}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void submit(true)}
        >
          This gives full access to every event and site settings. Prefer an event
          role when they only work on one event.
        </ConfirmPanel>
      ) : null}
    </section>
  );
}
