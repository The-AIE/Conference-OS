"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Organizer override for the Beehiiv tags applied to a new CFP submitter
 * (#2309). Blank keeps the year default (`{year} Speaker Submissions`).
 */

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import LoadingSpinner from "@/components/loading-spinner";
import { saveBeehiivCfpSubmissionTagsAction } from "./actions";

interface CfpSubmissionTagsEditorProps {
  eventSlug: string;
  initialTags: string[];
  /** Effective tag when the field is left blank. */
  defaultTag: string;
}

export default function CfpSubmissionTagsEditor({
  eventSlug,
  initialTags,
  defaultTag,
}: CfpSubmissionTagsEditorProps) {
  const router = useRouter();
  const inputId = useId();
  const helpId = useId();
  const [value, setValue] = useState(initialTags.join(", "));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const result = await saveBeehiivCfpSubmissionTagsAction(eventSlug, value);
      if (result.success) {
        const saved = result.tags ?? [];
        setValue(saved.join(", "));
        setSuccess(
          saved.length > 0
            ? `Saved — new submissions are tagged ${saved.join(", ")}.`
            : `Saved — new submissions use the default tag ${defaultTag}.`,
        );
        router.refresh();
      } else {
        setError(result.error || "Failed to save CFP submission tags");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "An unexpected error occurred");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-lg border border-slate-700 bg-slate-800/40 p-6">
      <h2 className="text-lg font-semibold text-white">CFP submission tags</h2>
      <p id={helpId} className="mt-1 text-sm text-gray-400">
        When someone submits a talk, ConferenceOS adds them to Beehiiv with
        these tags. Separate tags with commas. Leave this blank to use{" "}
        <span className="text-gray-200">{defaultTag}</span>.
      </p>

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-sm text-red-400"
        >
          {error}
        </div>
      )}
      {success && (
        <div
          role="status"
          className="mt-4 rounded-lg border border-green-500/20 bg-green-500/10 p-3 text-sm text-green-400"
        >
          {success}
        </div>
      )}

      <div className="mt-4">
        <label htmlFor={inputId} className="block text-sm font-medium text-gray-200">
          Tags
        </label>
        <input
          id={inputId}
          name="cfpSubmissionTags"
          type="text"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={defaultTag}
          aria-describedby={helpId}
          autoComplete="off"
          className="mt-1 w-full rounded border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-white placeholder:text-gray-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        />
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="mt-3 inline-flex items-center gap-2 rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saving && <LoadingSpinner />}
          Save CFP tags
        </button>
      </div>
    </div>
  );
}
