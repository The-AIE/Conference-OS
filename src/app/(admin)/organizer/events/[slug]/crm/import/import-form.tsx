/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

import { useState, useTransition } from 'react';
import {
  applyProspectCsvAction,
  previewProspectCsvAction,
} from '../actions';

type PlanSummary = {
  counts: {
    create: number;
    link: number;
    skip: number;
    collision: number;
    malformed: number;
    totalDataRows: number;
  };
  missingEmailColumn: boolean;
  collisionRows: Array<{ lineNumber: number; reason?: string }>;
};

export default function ProspectImportForm({ slug }: { slug: string }) {
  const [csvText, setCsvText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<PlanSummary | null>(null);
  const [applyResult, setApplyResult] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function onPreview() {
    setError(null);
    setApplyResult(null);
    startTransition(async () => {
      const res = await previewProspectCsvAction(slug, csvText);
      if (!res.success) {
        setPlan(null);
        setError(res.error);
        return;
      }
      const collisionRows = res.plan.rows
        .filter((r) => r.action === 'collision')
        .map((r) => ({
          lineNumber: r.lineNumber,
          reason: 'reason' in r ? r.reason : undefined,
        }));
      setPlan({
        counts: res.plan.counts,
        missingEmailColumn: res.plan.missingEmailColumn,
        collisionRows,
      });
    });
  }

  function onApply() {
    setError(null);
    setApplyResult(null);
    startTransition(async () => {
      const res = await applyProspectCsvAction(slug, csvText);
      if (!res.success) {
        setError(res.error);
        return;
      }
      setApplyResult(
        `Imported: ${res.created} created, ${res.linked} linked/updated, ${res.skipped} skipped, ${res.collisions} collisions left for review, ${res.malformed} malformed, ${res.failed} failed.`,
      );
    });
  }

  return (
    <div className="space-y-4 rounded-lg border border-gray-700 bg-gray-950/50 p-4">
      <label className="block text-sm text-gray-300">
        CSV (header row required). Columns auto-map for email, first/last name,
        company, tags, role hint.
        <textarea
          value={csvText}
          onChange={(e) => setCsvText(e.target.value)}
          rows={12}
          className="mt-2 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 font-mono text-sm text-white"
          placeholder={`email,first name,last name,company,tags,role\npat@acme.com,Pat,Lee,Acme,vip,sponsor`}
        />
      </label>

      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          disabled={pending || !csvText.trim()}
          onClick={onPreview}
          className="rounded-md bg-gray-700 px-4 py-2 text-sm font-medium text-white hover:bg-gray-600 disabled:opacity-50"
        >
          Dry-run preview
        </button>
        <button
          type="button"
          disabled={pending || !csvText.trim() || !plan}
          onClick={onApply}
          className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
        >
          Apply import
        </button>
      </div>

      {error ? (
        <p className="text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}
      {applyResult ? (
        <p className="text-sm text-green-400" role="status">
          {applyResult}
        </p>
      ) : null}

      {plan ? (
        <div className="rounded-md border border-gray-700 bg-gray-900 p-3 text-sm text-gray-200">
          <p className="font-medium text-white">Dry-run summary</p>
          <ul className="mt-2 list-inside list-disc text-gray-300">
            <li>Total data rows: {plan.counts.totalDataRows}</li>
            <li>Would create: {plan.counts.create}</li>
            <li>Would link/update existing: {plan.counts.link}</li>
            <li>Skip (dup in file): {plan.counts.skip}</li>
            <li>Collisions (manual review): {plan.counts.collision}</li>
            <li>Malformed: {plan.counts.malformed}</li>
          </ul>
          {plan.missingEmailColumn ? (
            <p className="mt-2 text-amber-300">
              No email column detected in mapping — map a column to email before
              applying.
            </p>
          ) : null}
          {plan.collisionRows.length > 0 ? (
            <div className="mt-3">
              <p className="font-medium text-amber-200">Collision samples</p>
              <ul className="mt-1 max-h-40 overflow-y-auto text-xs text-amber-100/90">
                {plan.collisionRows.slice(0, 20).map((r) => (
                  <li key={r.lineNumber}>
                    Line {r.lineNumber}: {r.reason ?? 'name collision'}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
