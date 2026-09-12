"use client";

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared controls for Users & roles rows: the inline confirm step and the
 * event-role editor. Buttons are at least 44px tall and every control shows
 * a visible keyboard focus ring.
 */

import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import {
  ACCESS_EVENT_ROLES,
  ACCESS_EVENT_ROLE_LABELS,
  type AccessEventRole,
  type AccessMembership,
  type AccessPersonRow,
} from "@/lib/access-directory";

export const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900";
export const BUTTON_BASE = `inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-3 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_RING}`;
export const PRIMARY_BUTTON = `${BUTTON_BASE} bg-blue-600 text-white hover:bg-blue-500`;
export const SECONDARY_BUTTON = `${BUTTON_BASE} border border-gray-600 text-gray-200 hover:bg-gray-800`;
export const DANGER_BUTTON = `${BUTTON_BASE} border border-rose-500/50 bg-rose-500/10 text-rose-100 hover:bg-rose-500/20`;
export const FIELD = `min-h-11 rounded-md border border-gray-600 bg-gray-900 px-3 text-sm text-gray-100 placeholder:text-gray-500 ${FOCUS_RING}`;

export function personLabel(row: AccessPersonRow): string {
  return row.name ?? row.email ?? row.userId ?? "this person";
}

/** Inline confirm step: focuses the confirm button, Escape cancels. */
export function ConfirmPanel({
  title,
  children,
  confirmLabel,
  tone,
  busy,
  onConfirm,
  onCancel,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  tone: "primary" | "danger";
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    confirmRef.current?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && !busy) {
      event.stopPropagation();
      onCancel();
    }
  };

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
      className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4"
    >
      <p id={titleId} className="text-sm font-semibold text-amber-100">
        {title}
      </p>
      <div className="mt-1 text-sm text-amber-100/90">{children}</div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          ref={confirmRef}
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className={tone === "danger" ? DANGER_BUTTON : PRIMARY_BUTTON}
        >
          {busy ? "Saving…" : confirmLabel}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className={SECONDARY_BUTTON}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Change one event role, or start removing the membership. */
export function MembershipEditor({
  membership,
  who,
  busy,
  onSave,
  onRemove,
  onCancel,
}: {
  membership: AccessMembership;
  who: string;
  busy: boolean;
  onSave: (role: AccessEventRole) => void;
  onRemove: () => void;
  onCancel: () => void;
}) {
  const [role, setRole] = useState<AccessEventRole>(membership.role);
  const selectId = useId();
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-gray-700 bg-gray-900/60 p-2">
      <label htmlFor={selectId} className="sr-only">
        Role on {membership.eventName} for {who}
      </label>
      <select
        id={selectId}
        value={role}
        onChange={(event) => setRole(event.target.value as AccessEventRole)}
        className={FIELD}
      >
        {ACCESS_EVENT_ROLES.map((value) => (
          <option key={value} value={value}>
            {ACCESS_EVENT_ROLE_LABELS[value]}
          </option>
        ))}
      </select>
      <button
        type="button"
        disabled={busy || role === membership.role}
        onClick={() => onSave(role)}
        className={PRIMARY_BUTTON}
      >
        Save role
      </button>
      <button type="button" disabled={busy} onClick={onRemove} className={DANGER_BUTTON}>
        Remove from event
      </button>
      <button type="button" disabled={busy} onClick={onCancel} className={SECONDARY_BUTTON}>
        Cancel
      </button>
    </div>
  );
}
