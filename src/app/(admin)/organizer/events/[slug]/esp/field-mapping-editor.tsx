"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useId, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import LoadingSpinner from "@/components/loading-spinner";
import {
  applyFieldMapping,
  type FieldMappingRule,
  type FieldMappingTransform,
  type SourceFieldDescriptor,
} from "@/lib/esp/field-mapping";
import { saveBeehiivFieldMappingsAction } from "./actions";

interface FieldMappingEditorProps {
  eventSlug: string;
  sourceFields: SourceFieldDescriptor[];
  initialMappings: FieldMappingRule[];
  /** Mappings only actually sync while Beehiiv is the event's selected ESP. */
  isActiveProvider: boolean;
  /** For copy only — e.g. "KIT", "MAILCHIMP", or "None". */
  providerDisplay: string;
}

/** Draft row shape — `valueMap` is edited as raw textarea text, parsed on save. */
interface DraftRow {
  id: string;
  source: string;
  target: string;
  transform: FieldMappingTransform;
  valueMapText: string;
}

function nextRowId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `row-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function valueMapToText(valueMap: Record<string, string> | undefined): string {
  if (!valueMap) return "";
  return Object.entries(valueMap)
    .map(([from, to]) => `${from}=${to}`)
    .join("\n");
}

/**
 * Parses "from=to" lines into a lookup table. Call
 * `findMalformedValueMapLines` first — this assumes every non-blank line
 * is already well-formed.
 *
 * Builds entries as [key, value] pairs and converts via
 * `Object.fromEntries` rather than `map[from] = value` bracket
 * assignment — a `from` typed as literally `__proto__` would otherwise
 * hit `Object.prototype`'s exotic accessor setter instead of becoming a
 * genuine own property, silently vanishing (a syntactically valid
 * "__proto__=something" line would pass `findMalformedValueMapLines`
 * but then disappear with no error, saving fewer entries than typed —
 * #80 code review round 7). `Object.fromEntries` uses
 * `CreateDataPropertyOrThrow` internally, immune to that setter.
 */
export function textToValueMap(text: string): Record<string, string> {
  const entries: [string, string][] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const from = trimmed.slice(0, eq).trim();
    const to = trimmed.slice(eq + 1).trim();
    if (from) entries.push([from, to]);
  }
  return Object.fromEntries(entries);
}

/**
 * 1-based line numbers of non-blank lines that AREN'T valid "from=to"
 * pairs. Previously `textToValueMap` silently dropped these before the
 * payload was ever built, so a typo (e.g. "No declined" instead of
 * "No=declined") saved successfully with fewer entries than typed and no
 * feedback at all (#80 code review round 6). Call this before submitting
 * and block the save with a specific error instead.
 */
export function findMalformedValueMapLines(text: string): number[] {
  const badLines: number[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) badLines.push(i + 1);
  }
  return badLines;
}

function draftFromRule(rule: FieldMappingRule): DraftRow {
  return {
    id: rule.id,
    source: rule.source,
    target: rule.target,
    transform: rule.transform,
    valueMapText: valueMapToText(rule.valueMap),
  };
}

/** Sample source data for the live preview — every field is a placeholder, never real registration data. */
function buildSamplePreviewData(
  sourceFields: readonly SourceFieldDescriptor[],
): Record<string, string> {
  const sample: Record<string, string> = {};
  for (const field of sourceFields) {
    sample[field.key] =
      field.key === "checkedIn" ? "true" : `Sample ${field.label}`;
  }
  return sample;
}

export default function FieldMappingEditor({
  eventSlug,
  sourceFields,
  initialMappings,
  isActiveProvider,
  providerDisplay,
}: FieldMappingEditorProps) {
  const router = useRouter();
  const formId = useId();
  const [rows, setRows] = useState<DraftRow[]>(
    initialMappings.map(draftFromRule),
  );
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const defaultSource = sourceFields[0]?.key ?? "";
  const samplePreviewData = useMemo(
    () => buildSamplePreviewData(sourceFields),
    [sourceFields],
  );

  const previewRules: FieldMappingRule[] = rows
    .filter((r) => r.source && r.target)
    .map((r) =>
      r.transform === "mapValues"
        ? {
            id: r.id,
            source: r.source,
            target: r.target,
            transform: "mapValues",
            valueMap: textToValueMap(r.valueMapText),
          }
        : { id: r.id, source: r.source, target: r.target, transform: "copy" },
    );
  const previewOutput = applyFieldMapping(samplePreviewData, previewRules);

  function addRow() {
    setRows((prev) => [
      ...prev,
      {
        id: nextRowId(),
        source: defaultSource,
        target: "",
        transform: "copy",
        valueMapText: "",
      },
    ]);
  }

  function removeRow(id: string) {
    setRows((prev) => prev.filter((r) => r.id !== id));
  }

  function updateRow(id: string, patch: Partial<DraftRow>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  async function handleSave() {
    setError(null);
    setSuccess(null);

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row.transform !== "mapValues") continue;
      const badLines = findMalformedValueMapLines(row.valueMapText);
      if (badLines.length > 0) {
        const lineWord = badLines.length > 1 ? "lines" : "line";
        setError(
          `Mapping row ${i + 1}'s value substitution has an invalid ${lineWord} (${badLines.join(", ")}) — each non-blank line must be "from=to". Fix it before saving.`,
        );
        return;
      }
    }

    setIsSaving(true);

    const payload: FieldMappingRule[] = rows.map((r) =>
      r.transform === "mapValues"
        ? {
            id: r.id,
            source: r.source,
            target: r.target,
            transform: "mapValues",
            valueMap: textToValueMap(r.valueMapText),
          }
        : { id: r.id, source: r.source, target: r.target, transform: "copy" },
    );

    try {
      const result = await saveBeehiivFieldMappingsAction(eventSlug, payload);
      if (result.success) {
        setSuccess("Field mappings saved");
        if (result.mappings) {
          setRows(result.mappings.map(draftFromRule));
        }
        router.refresh();
      } else {
        setError(result.error || "Failed to save field mappings");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "An unexpected error occurred",
      );
    } finally {
      setIsSaving(false);
    }
  }

  const hasQuestionFields = sourceFields.some((f) => f.kind === "question");

  return (
    <div className="rounded-lg border border-slate-700 bg-slate-800/40 p-6">
      <div className="mb-4">
        <h2 className="text-lg font-semibold text-white">Field mapping</h2>
        <p className="mt-1 text-sm text-gray-400">
          Choose which ConferenceOS fields sync outward as extra Beehiiv
          subscriber custom fields. Only ticket type and checked-in status
          are mappable{hasQuestionFields ? ", plus this event's own custom registration questions" : ""}{" "}
          — email, phone, and other contact fields are never available
          here. Only outbound (push) sync is supported today, and a
          Beehiiv field only receives data once it already exists in your
          Beehiiv publication.
        </p>
        {hasQuestionFields && (
          <p className="mt-2 rounded-md border border-amber-500/20 bg-amber-500/10 p-2 text-xs text-amber-200">
            A custom question&apos;s answer is attendee-submitted text, not
            just the question you wrote — review what attendees might type
            (dietary/accessibility needs, phone numbers, anything) before
            mapping it outward.
          </p>
        )}
        {!isActiveProvider && (
          <p
            role="status"
            className="mt-2 rounded-md border border-slate-500/30 bg-slate-700/40 p-2 text-xs text-gray-300"
          >
            This event&apos;s selected ESP provider is currently{" "}
            <strong>{providerDisplay}</strong>, not Beehiiv — mappings save
            here but won&apos;t sync anywhere until the event switches to
            Beehiiv above.
          </p>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-sm text-red-400"
        >
          {error}
        </div>
      )}
      {success && (
        <div
          role="status"
          className="mb-4 rounded-lg border border-green-500/20 bg-green-500/10 p-3 text-sm text-green-400"
        >
          {success}
        </div>
      )}

      {sourceFields.length === 0 ? (
        <p className="text-sm text-gray-400">
          No mappable fields available for this event.
        </p>
      ) : (
        <div className="space-y-4">
          {rows.length === 0 && (
            <p className="text-sm text-gray-500">
              No field mappings configured yet.
            </p>
          )}

          {rows.map((row, index) => {
            const rowId = `${formId}-row-${index}`;
            return (
              <div
                key={row.id}
                className="rounded-lg border border-slate-600 bg-slate-900/40 p-4"
              >
                <div className="grid gap-3 sm:grid-cols-[2fr_2fr_1.5fr_auto]">
                  <div>
                    <label
                      htmlFor={`${rowId}-source`}
                      className="mb-1 block text-xs font-medium text-gray-400"
                    >
                      ConferenceOS field
                    </label>
                    <select
                      id={`${rowId}-source`}
                      value={row.source}
                      onChange={(e) =>
                        updateRow(row.id, { source: e.target.value })
                      }
                      className="w-full rounded border border-slate-600 bg-slate-700 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                    >
                      {sourceFields.map((field) => (
                        <option key={field.key} value={field.key}>
                          {field.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor={`${rowId}-target`}
                      className="mb-1 block text-xs font-medium text-gray-400"
                    >
                      Beehiiv custom field key
                    </label>
                    <input
                      id={`${rowId}-target`}
                      type="text"
                      value={row.target}
                      onChange={(e) =>
                        updateRow(row.id, { target: e.target.value })
                      }
                      placeholder="e.g. dietary_pref"
                      autoComplete="off"
                      className="w-full rounded border border-slate-600 bg-slate-700 px-3 py-2 font-mono text-sm text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`${rowId}-transform`}
                      className="mb-1 block text-xs font-medium text-gray-400"
                    >
                      Transform
                    </label>
                    <select
                      id={`${rowId}-transform`}
                      value={row.transform}
                      onChange={(e) =>
                        updateRow(row.id, {
                          transform: e.target.value as FieldMappingTransform,
                        })
                      }
                      className="w-full rounded border border-slate-600 bg-slate-700 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                    >
                      <option value="copy">Copy value</option>
                      <option value="mapValues">Map values</option>
                    </select>
                  </div>

                  <div className="flex items-end justify-end">
                    <button
                      type="button"
                      onClick={() => removeRow(row.id)}
                      aria-label="Remove mapping"
                      className="rounded-md p-2 text-gray-400 transition hover:bg-red-500/10 hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                    >
                      <Trash2 aria-hidden="true" size={16} />
                    </button>
                  </div>
                </div>

                {row.transform === "mapValues" && (
                  <div className="mt-3">
                    <label
                      htmlFor={`${rowId}-valuemap`}
                      className="mb-1 block text-xs font-medium text-gray-400"
                    >
                      Value substitution (one <code>from=to</code> pair per
                      line)
                    </label>
                    <textarea
                      id={`${rowId}-valuemap`}
                      value={row.valueMapText}
                      onChange={(e) =>
                        updateRow(row.id, { valueMapText: e.target.value })
                      }
                      rows={3}
                      placeholder={"Yes=confirmed\nNo=declined"}
                      className="w-full rounded border border-slate-600 bg-slate-700 px-3 py-2 font-mono text-sm text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                    />
                  </div>
                )}
              </div>
            );
          })}

          <button
            type="button"
            onClick={addRow}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-600 px-3 py-2 text-sm font-medium text-gray-200 transition hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            <Plus aria-hidden="true" size={16} />
            Add mapping
          </button>

          {previewRules.length > 0 && (
            <div className="rounded-lg border border-slate-600 bg-slate-900/60 p-4">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">
                Preview (sample data — not a real registration)
              </p>
              <pre className="overflow-x-auto text-xs text-gray-300">
                {JSON.stringify(previewOutput, null, 2)}
              </pre>
            </div>
          )}

          <div>
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSaving ? (
                <>
                  <LoadingSpinner /> Saving…
                </>
              ) : (
                "Save field mappings"
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
