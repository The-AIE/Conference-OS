/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import {
  applyProspectCsvAction,
  previewProspectCsvAction,
  type ProspectCsvImportDefaults,
} from '../actions';

/**
 * #1598 CSV Import Wizard — 4 explicit steps per the Phase 1 wireframe:
 *   1. Upload + a batch role hint + tags
 *   2. Column mapping (auto-suggested, always reviewable/overridable)
 *   3. Dry-run preview (new / match / conflict, never auto-merged)
 *   4. Confirm & apply
 * Every step re-runs the SAME server-side plan (planProspectCsvImport) used
 * by the backfill's collision rules — there is no separate, weaker import
 * dedupe path.
 */

const TARGET_FIELD_LABELS: Record<string, string> = {
  email: 'Email',
  firstName: 'First name',
  lastName: 'Last name',
  fullName: 'Full name',
  companyName: 'Company',
  jobTitle: 'Job title',
  phone: 'Phone',
  tags: 'Tags',
  roleHint: 'Role hint',
  ignore: '(ignore this column)',
};
const TARGET_FIELD_KEYS = Object.keys(TARGET_FIELD_LABELS);

const ROLE_HINT_OPTIONS = [
  { value: '', label: '(none)' },
  { value: 'sponsor', label: 'Sponsor prospect' },
  { value: 'partner', label: 'Partner prospect' },
  { value: 'speaker', label: 'Speaker prospect' },
  { value: 'other', label: 'Other outreach' },
];

type PlannedRow = {
  action: 'create' | 'link' | 'skip' | 'collision' | 'malformed';
  lineNumber: number;
  reason?: string;
  prospect?: { email: string };
};

type PlanState = {
  counts: {
    create: number;
    link: number;
    skip: number;
    collision: number;
    malformed: number;
    totalDataRows: number;
  };
  headers: string[];
  mapping: Record<string, string>;
  missingEmailColumn: boolean;
  rows: PlannedRow[];
};

const STATUS_LABEL: Record<PlannedRow['action'], string> = {
  create: 'New',
  link: 'Match',
  collision: 'Conflict',
  skip: 'Duplicate in file',
  malformed: 'Invalid',
};
const STATUS_CLASS: Record<PlannedRow['action'], string> = {
  create: 'bg-emerald-900/60 text-emerald-200',
  link: 'bg-blue-900/60 text-blue-200',
  collision: 'bg-amber-900/60 text-amber-200',
  skip: 'bg-gray-700 text-gray-200',
  malformed: 'bg-red-900/60 text-red-200',
};

const STEP_LABELS = [
  'Upload',
  'Map columns',
  'Dry-run preview',
  'Confirm & apply',
] as const;

export default function ProspectImportForm({ slug }: { slug: string }) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [csvText, setCsvText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [roleHint, setRoleHint] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [plan, setPlan] = useState<PlanState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applyResult, setApplyResult] = useState<{
    created: number;
    linked: number;
    skipped: number;
    collisions: number;
    malformed: number;
    failed: number;
  } | null>(null);
  const [pending, startTransition] = useTransition();

  function defaults(): ProspectCsvImportDefaults {
    return {
      roleHint: roleHint || null,
      tags: tagsInput
        .split(/[,;]/)
        .map((t) => t.trim())
        .filter(Boolean),
    };
  }

  async function loadFile(file: File) {
    const text = await file.text();
    setCsvText(text);
    setFileName(file.name);
  }

  function goToMapping() {
    setError(null);
    if (!csvText.trim()) {
      setError('Choose a CSV file or paste CSV text first.');
      return;
    }
    startTransition(async () => {
      const res = await previewProspectCsvAction(slug, csvText, null, defaults());
      if (!res.success) {
        setError(res.error);
        return;
      }
      setMapping(res.plan.mapping);
      setPlan({ ...res.plan });
      setStep(2);
    });
  }

  function runDryRun() {
    setError(null);
    startTransition(async () => {
      const res = await previewProspectCsvAction(
        slug,
        csvText,
        JSON.stringify(mapping),
        defaults(),
      );
      if (!res.success) {
        setError(res.error);
        return;
      }
      setPlan({ ...res.plan });
      setStep(3);
    });
  }

  function onApply() {
    setError(null);
    setApplyResult(null);
    startTransition(async () => {
      const res = await applyProspectCsvAction(
        slug,
        csvText,
        JSON.stringify(mapping),
        defaults(),
      );
      if (!res.success) {
        setError(res.error);
        return;
      }
      setApplyResult(res);
    });
  }

  const collisionRows = plan?.rows.filter((r) => r.action === 'collision') ?? [];

  return (
    <div className="space-y-5 rounded-lg border border-gray-700 bg-gray-950/50 p-4">
      <ol className="flex flex-wrap items-center gap-2 text-xs text-gray-400" aria-label="Import steps">
        {STEP_LABELS.map((label, i) => {
          const n = (i + 1) as 1 | 2 | 3 | 4;
          const isActive = n === step;
          const isDone = n < step;
          return (
            <li key={label} className="flex items-center gap-2">
              <span
                className={
                  isActive
                    ? 'rounded-full bg-blue-600 px-2.5 py-1 font-semibold text-white'
                    : isDone
                      ? 'rounded-full bg-emerald-800 px-2.5 py-1 text-emerald-100'
                      : 'rounded-full bg-gray-800 px-2.5 py-1 text-gray-400'
                }
              >
                {n}. {label}
              </span>
              {i < STEP_LABELS.length - 1 ? <span aria-hidden="true">→</span> : null}
            </li>
          );
        })}
      </ol>

      {error ? (
        <p className="text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}

      {step === 1 ? (
        <div className="space-y-4">
          <label
            htmlFor="prospect-csv-file"
            className="flex cursor-pointer flex-col items-center justify-center rounded-md border-2 border-dashed border-gray-600 bg-gray-900 p-8 text-center text-sm text-gray-300 hover:border-blue-500"
          >
            {fileName ? `Selected: ${fileName}` : 'Click to choose a CSV file, or drag one here'}
            <input
              id="prospect-csv-file"
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void loadFile(file);
              }}
            />
          </label>

          <details className="text-sm text-gray-400">
            <summary className="cursor-pointer text-gray-300">
              Or paste CSV text instead
            </summary>
            <textarea
              value={csvText}
              onChange={(e) => {
                setCsvText(e.target.value);
                setFileName(null);
              }}
              rows={8}
              className="mt-2 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 font-mono text-xs text-white"
              placeholder={`email,first name,last name,company,tags,role\npat@acme.com,Pat,Lee,Acme,vip,sponsor`}
            />
          </details>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col text-sm text-gray-300">
              Default role hint (applied when a row has none of its own)
              <select
                value={roleHint}
                onChange={(e) => setRoleHint(e.target.value)}
                className="mt-1 rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
              >
                {ROLE_HINT_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col text-sm text-gray-300">
              Default tags (comma-separated, applied only to rows with no tags of their own)
              <input
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder="prospect-2027, outbound"
                className="mt-1 rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
              />
            </label>
          </div>

          <p className="text-xs text-gray-500">
            Imported prospects are outreach contacts only — not attendees.
            They stay out of attendee-consent-gated communications until they
            register.
          </p>

          <button
            type="button"
            disabled={pending || !csvText.trim()}
            onClick={goToMapping}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
          >
            {pending ? 'Reading…' : 'Next: map columns →'}
          </button>
        </div>
      ) : null}

      {step === 2 && plan ? (
        <div className="space-y-4">
          <p className="text-sm text-gray-400">
            Columns auto-mapped by header name. Review and correct before
            previewing.
          </p>
          {plan.missingEmailColumn ? (
            <p className="text-sm text-amber-300" role="alert">
              No column is mapped to Email — map one before continuing.
            </p>
          ) : null}
          <div className="overflow-x-auto rounded-md border border-gray-700">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-gray-800 text-gray-300">
                <tr>
                  <th className="px-3 py-2 font-medium">CSV column</th>
                  <th className="px-3 py-2 font-medium">Maps to</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800">
                {plan.headers.map((header) => (
                  <tr key={header}>
                    <td className="px-3 py-2 text-gray-200">{header}</td>
                    <td className="px-3 py-2">
                      <select
                        value={mapping[header] ?? 'ignore'}
                        onChange={(e) =>
                          setMapping((prev) => ({ ...prev, [header]: e.target.value }))
                        }
                        className="rounded-md border border-gray-600 bg-gray-900 px-2 py-1 text-sm text-white"
                      >
                        {TARGET_FIELD_KEYS.map((key) => (
                          <option key={key} value={key}>
                            {TARGET_FIELD_LABELS[key]}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="rounded-md bg-gray-700 px-4 py-2 text-sm font-medium text-white hover:bg-gray-600"
            >
              ← Back
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={runDryRun}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {pending ? 'Checking…' : 'Next: dry-run preview →'}
            </button>
          </div>
        </div>
      ) : null}

      {step === 3 && plan ? (
        <div className="space-y-4">
          <div className="rounded-md border border-gray-700 bg-gray-900 p-3 text-sm text-gray-200">
            <p className="font-medium text-white">Dry-run summary</p>
            <ul className="mt-2 list-inside list-disc text-gray-300">
              <li>Total data rows: {plan.counts.totalDataRows}</li>
              <li>New contacts: {plan.counts.create}</li>
              <li>Matches existing (tags/role only): {plan.counts.link}</li>
              <li>Conflicts — manual review required: {plan.counts.collision}</li>
              <li>Duplicate in file (skipped): {plan.counts.skip}</li>
              <li>Invalid rows: {plan.counts.malformed}</li>
            </ul>
          </div>

          {collisionRows.length > 0 ? (
            <div className="rounded-md border border-amber-800 bg-amber-950/40 p-3 text-sm text-amber-100">
              <p className="font-medium text-amber-200">
                {collisionRows.length} row(s) look like a different person
                using the same email as an existing contact. These are never
                auto-merged — apply first, then resolve each one on the{' '}
                <Link
                  href={`/organizer/events/${slug}/crm/collisions`}
                  className="underline"
                >
                  collision review screen
                </Link>
                .
              </p>
            </div>
          ) : null}

          <div className="max-h-64 overflow-y-auto rounded-md border border-gray-700">
            <table className="min-w-full text-left text-xs">
              <thead className="bg-gray-800 text-gray-300">
                <tr>
                  <th className="px-3 py-2 font-medium">Line</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800">
                {plan.rows.slice(0, 200).map((row) => (
                  <tr key={row.lineNumber}>
                    <td className="px-3 py-2 text-gray-400">{row.lineNumber}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded px-2 py-0.5 ${STATUS_CLASS[row.action]}`}
                      >
                        {STATUS_LABEL[row.action]}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-gray-400">
                      {row.reason ?? row.prospect?.email ?? ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="rounded-md bg-gray-700 px-4 py-2 text-sm font-medium text-white hover:bg-gray-600"
            >
              ← Back to mapping
            </button>
            <button
              type="button"
              disabled={plan.missingEmailColumn}
              onClick={() => setStep(4)}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              Next: confirm →
            </button>
          </div>
        </div>
      ) : null}

      {step === 4 && plan ? (
        <div className="space-y-4">
          <div className="rounded-md border border-gray-700 bg-gray-900 p-4 text-sm text-gray-200">
            <p className="font-medium text-white">Ready to import</p>
            <p className="mt-2 text-gray-300">
              {plan.counts.create} new prospect{plan.counts.create === 1 ? '' : 's'}
              {' '}will be created, {plan.counts.link} existing contact
              {plan.counts.link === 1 ? '' : 's'} will get tags/role hints
              attached, and {plan.counts.collision} conflict
              {plan.counts.collision === 1 ? '' : 's'} will be flagged for
              manual review — nothing is auto-merged.
            </p>
          </div>

          {applyResult ? (
            <p className="text-sm text-green-400" role="status">
              Imported: {applyResult.created} created, {applyResult.linked}{' '}
              linked/updated, {applyResult.skipped} skipped,{' '}
              {applyResult.collisions} conflict(s) left for review,{' '}
              {applyResult.malformed} malformed, {applyResult.failed} failed.
              {applyResult.collisions > 0 ? (
                <>
                  {' '}
                  <Link
                    href={`/organizer/events/${slug}/crm/collisions`}
                    className="underline"
                  >
                    Review conflicts →
                  </Link>
                </>
              ) : null}
            </p>
          ) : null}

          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => setStep(3)}
              className="rounded-md bg-gray-700 px-4 py-2 text-sm font-medium text-white hover:bg-gray-600"
            >
              ← Back to preview
            </button>
            <button
              type="button"
              disabled={pending || Boolean(applyResult)}
              onClick={onApply}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {pending ? 'Importing…' : 'Apply import'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
