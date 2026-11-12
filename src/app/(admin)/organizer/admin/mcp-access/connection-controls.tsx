"use client";

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * MCP access page controls (#24): the sign-in lifetime form and the per-row
 * Revoke / Sign out everywhere buttons. Destructive actions take an inline
 * confirm step. The page refreshes through revalidatePath in the actions.
 */

import { useId, useState, useTransition } from "react";
import {
  ConfirmPanel,
  DANGER_BUTTON,
  FIELD,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
} from "../users/access-controls";
import {
  MCP_SIGN_IN_LIFETIME_MAX_DAYS,
  MCP_SIGN_IN_LIFETIME_MIN_DAYS,
} from "@/lib/mcp-oauth-ttl";
import {
  revokeMcpConnectionAction,
  saveMcpSignInLifetimeAction,
  signOutMcpEverywhereAction,
  type McpAccessActionResult,
} from "./actions";

function Status({ result }: { result: McpAccessActionResult | null }) {
  if (!result) return null;
  return (
    <p
      role="status"
      className={`mt-2 text-sm ${result.success ? "text-emerald-300" : "text-rose-300"}`}
    >
      {result.success ? result.message : result.error}
    </p>
  );
}

export function SignInLifetimeForm({
  settingDays,
}: {
  /** Current site setting in whole days; null when unset. */
  settingDays: number | null;
}) {
  const inputId = useId();
  const [value, setValue] = useState(settingDays === null ? "" : String(settingDays));
  const [result, setResult] = useState<McpAccessActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  const save = (days: number | null) =>
    startTransition(async () => {
      setResult(null);
      try {
        setResult(await saveMcpSignInLifetimeAction({ days }));
      } catch {
        setResult({
          success: false,
          error: "Couldn't confirm the save. Reload the page to see the current setting.",
        });
      }
    });

  return (
    <form
      className="mt-4"
      onSubmit={(event) => {
        event.preventDefault();
        const days = Number(value);
        if (!value.trim() || !Number.isInteger(days)) {
          setResult({ success: false, error: "Enter a whole number of days." });
          return;
        }
        save(days);
      }}
    >
      <label htmlFor={inputId} className="block text-sm font-medium text-gray-200">
        Keep connector sign-ins for (days)
      </label>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <input
          id={inputId}
          type="number"
          inputMode="numeric"
          min={MCP_SIGN_IN_LIFETIME_MIN_DAYS}
          max={MCP_SIGN_IN_LIFETIME_MAX_DAYS}
          step={1}
          value={value}
          placeholder="365"
          onChange={(event) => {
            setValue(event.target.value);
            setResult(null);
          }}
          className={`${FIELD} w-28`}
        />
        <button type="submit" disabled={pending} className={PRIMARY_BUTTON}>
          Save
        </button>
        {settingDays !== null && (
          <button
            type="button"
            disabled={pending}
            className={SECONDARY_BUTTON}
            onClick={() => {
              setValue("");
              save(null);
            }}
          >
            Clear setting
          </button>
        )}
      </div>
      <p className="mt-1 text-xs text-gray-400">
        {MCP_SIGN_IN_LIFETIME_MIN_DAYS}&ndash;{MCP_SIGN_IN_LIFETIME_MAX_DAYS} days.
        Applies to new sign-ins; existing ones keep their expiry.
      </p>
      <Status result={result} />
    </form>
  );
}

function ConfirmedAction({
  label,
  title,
  body,
  confirmLabel,
  run,
}: {
  label: string;
  title: string;
  body: string;
  confirmLabel: string;
  run: () => Promise<McpAccessActionResult>;
}) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<McpAccessActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  if (open) {
    return (
      <ConfirmPanel
        title={title}
        confirmLabel={confirmLabel}
        tone="danger"
        busy={pending}
        onCancel={() => setOpen(false)}
        onConfirm={() =>
          startTransition(async () => {
            try {
              setResult(await run());
            } catch {
              setResult({
                success: false,
                error: "Couldn't confirm the result. Reload the page to check whether it went through.",
              });
            }
            setOpen(false);
          })
        }
      >
        {body}
      </ConfirmPanel>
    );
  }
  return (
    <div>
      <button type="button" className={DANGER_BUTTON} onClick={() => setOpen(true)}>
        {label}
      </button>
      <Status result={result} />
    </div>
  );
}

export function RevokeConnectionButton({ id, person }: { id: string; person: string }) {
  return (
    <ConfirmedAction
      label="Revoke"
      title={`Revoke this sign-in for ${person}?`}
      body="The client stops working on its next call and must sign in again. Other sign-ins are not affected."
      confirmLabel="Revoke sign-in"
      run={() => revokeMcpConnectionAction({ id })}
    />
  );
}

export function SignOutEverywhereButton({
  userId,
  person,
}: {
  userId: string;
  person: string;
}) {
  return (
    <ConfirmedAction
      label="Sign out everywhere"
      title={`Sign ${person} out of every MCP client?`}
      body="Every Claude or ChatGPT app they connected stops working on its next call. Their MCP access setting and normal login are unchanged."
      confirmLabel="Sign out everywhere"
      run={() => signOutMcpEverywhereAction({ userId })}
    />
  );
}
