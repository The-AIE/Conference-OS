'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useRef, useState, useTransition, type FormEvent } from 'react';
import { ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react';
import { saveCampaignPhases } from './actions';
import {
  moveCampaignPhaseRow,
  validateCampaignPhaseSaveInput,
  type CampaignPhaseAdminRow,
  type CampaignPhaseSnapshotRow,
} from './campaign-phase-core';

type ClientRow = CampaignPhaseAdminRow & { clientKey: string };

function withClientKey(row: CampaignPhaseAdminRow, fallback: string): ClientRow {
  return {
    ...row,
    showKeys: [...row.showKeys],
    hideKeys: [...row.hideKeys],
    clientKey: row.id ?? fallback,
  };
}

function withoutClientKey({ clientKey: _clientKey, ...row }: ClientRow): CampaignPhaseAdminRow {
  return row;
}

function dateTimeInputValue(iso: string): string {
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 16) : '';
}

function isoFromDateTimeInput(value: string): string {
  if (!value) return '';
  const date = new Date(`${value}:00.000Z`);
  return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}

export default function CampaignPhaseClient({
  organizationId,
  organizationName,
  eventId,
  eventName,
  eventSlug,
  homepageKeys,
  initialRows,
}: {
  organizationId: string;
  organizationName: string;
  eventId: string;
  eventName: string;
  eventSlug: string;
  homepageKeys: string[];
  initialRows: CampaignPhaseAdminRow[];
}) {
  const nextClientKey = useRef(0);
  const [rows, setRows] = useState<ClientRow[]>(() =>
    initialRows.map((row, index) => withClientKey(row, `initial-${index}`)),
  );
  const [snapshot, setSnapshot] = useState<CampaignPhaseSnapshotRow[]>(() =>
    initialRows.flatMap((row) =>
      row.id !== null && row.updatedAt !== null
        ? [{ id: row.id, updatedAt: row.updatedAt }]
        : [],
    ),
  );
  const [message, setMessage] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);
  const [isPending, startTransition] = useTransition();

  const updateRow = <K extends keyof CampaignPhaseAdminRow>(
    clientKey: string,
    field: K,
    value: CampaignPhaseAdminRow[K],
  ) => {
    setMessage(null);
    setRows((current) =>
      current.map((row) => (row.clientKey === clientKey ? { ...row, [field]: value } : row)),
    );
  };

  const toggleHomepageKey = (
    clientKey: string,
    field: 'showKeys' | 'hideKeys',
    homepageKey: string,
    checked: boolean,
  ) => {
    const row = rows.find((candidate) => candidate.clientKey === clientKey);
    if (!row) return;
    const next = checked
      ? [...row[field], homepageKey]
      : row[field].filter((key) => key !== homepageKey);
    updateRow(clientKey, field, next);
  };

  const addPhase = () => {
    setMessage(null);
    nextClientKey.current += 1;
    setRows((current) => [
      ...current,
      {
        id: null,
        key: '',
        label: '',
        startsAt: '',
        ctaText: null,
        ctaHref: null,
        altText: null,
        altHref: null,
        showKeys: [],
        hideKeys: [],
        updatedAt: null,
        clientKey: `new-${nextClientKey.current}`,
      },
    ]);
  };

  const move = (index: number, direction: -1 | 1) => {
    setMessage(null);
    setRows((current) =>
      moveCampaignPhaseRow(current, index, direction).map((row, movedIndex) => ({
        ...row,
        // The pure helper preserves additional properties at runtime. Keep a
        // defensive fallback so two not-yet-named new rows never share a key.
        clientKey:
          (row as ClientRow).clientKey ?? `moved-${index}-${direction}-${movedIndex}`,
      })),
    );
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage(null);
    setIsError(false);

    const parsed = validateCampaignPhaseSaveInput(
      {
        organizationId,
        eventId,
        snapshot,
        rows: rows.map(withoutClientKey),
      },
      { eventSlug, homepageKeys },
    );
    if (!parsed.ok) {
      setIsError(true);
      setMessage(parsed.message);
      return;
    }

    startTransition(async () => {
      try {
        const result = await saveCampaignPhases(parsed.value);
        if (!result.ok) {
          setIsError(true);
          setMessage(result.message);
          return;
        }
        setRows(result.rows.map((row, index) => withClientKey(row, `saved-${index}`)));
        setSnapshot(
          result.rows.flatMap((row) =>
            row.id !== null && row.updatedAt !== null
              ? [{ id: row.id, updatedAt: row.updatedAt }]
              : [],
          ),
        );
        setMessage('Campaign phases saved.');
      } catch {
        setIsError(true);
        setMessage('Campaign phases could not be saved. Try again.');
      }
    });
  };

  return (
    <form onSubmit={onSubmit} aria-busy={isPending} noValidate>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-white">Campaign phases</h2>
          <p className="mt-1 text-sm text-gray-400">
            Editing {eventName} for {organizationName}. Earlier and later controls swap the
            adjacent activation times stored by the campaign model.
          </p>
        </div>
        <button
          type="button"
          onClick={addPhase}
          disabled={isPending}
          className="inline-flex min-h-11 items-center gap-2 rounded-md border border-blue-500 px-4 py-2 text-sm font-semibold text-blue-200 hover:bg-blue-950/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 disabled:opacity-50"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Add campaign phase
        </button>
      </div>

      {rows.length === 0 ? (
        <div className="mb-5 rounded-lg border border-gray-700 bg-gray-900/50 p-5">
          <h3 className="font-semibold text-white">No campaign phases yet</h3>
          <p className="mt-2 text-sm text-gray-400">
            Add a phase when its public copy, activation time, and destinations are approved.
          </p>
        </div>
      ) : (
        <ol aria-label="Campaign phases in activation order" className="space-y-5">
          {rows.map((row, index) => {
            const displayName = row.label.trim() || row.key.trim() || `New phase ${index + 1}`;
            return (
              <li key={row.clientKey} className="rounded-lg border border-gray-700 bg-gray-900/50 p-5">
                <fieldset disabled={isPending}>
                  <legend className="font-semibold text-white">Phase {index + 1}: {displayName}</legend>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => move(index, -1)}
                      disabled={isPending || index === 0}
                      aria-label={`Move ${displayName} earlier`}
                      className="inline-flex min-h-11 items-center gap-2 rounded-md border border-gray-600 px-3 py-2 text-sm text-gray-200 disabled:opacity-40"
                    >
                      <ChevronUp className="h-4 w-4" aria-hidden="true" /> Earlier
                    </button>
                    <button
                      type="button"
                      onClick={() => move(index, 1)}
                      disabled={isPending || index === rows.length - 1}
                      aria-label={`Move ${displayName} later`}
                      className="inline-flex min-h-11 items-center gap-2 rounded-md border border-gray-600 px-3 py-2 text-sm text-gray-200 disabled:opacity-40"
                    >
                      <ChevronDown className="h-4 w-4" aria-hidden="true" /> Later
                    </button>
                    <button
                      type="button"
                      onClick={() => setRows((current) => current.filter((candidate) => candidate.clientKey !== row.clientKey))}
                      aria-label={`Delete ${displayName}`}
                      className="inline-flex min-h-11 items-center gap-2 rounded-md border border-red-800 px-3 py-2 text-sm text-red-200"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" /> Delete
                    </button>
                  </div>

                  <div className="mt-5 grid gap-4 md:grid-cols-2">
                    <label className="text-sm font-medium text-gray-200">
                      Phase key
                      <input
                        aria-label="Phase key"
                        value={row.key}
                        readOnly={row.id !== null}
                        required
                        onChange={(event) => updateRow(row.clientKey, 'key', event.target.value)}
                        className="mt-1 block min-h-11 w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-white read-only:text-gray-400"
                      />
                    </label>
                    <label className="text-sm font-medium text-gray-200">
                      Phase label
                      <input
                        aria-label="Phase label"
                        value={row.label}
                        required
                        onChange={(event) => updateRow(row.clientKey, 'label', event.target.value)}
                        className="mt-1 block min-h-11 w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-white"
                      />
                    </label>
                    <label className="text-sm font-medium text-gray-200 md:col-span-2">
                      Activation date and time (UTC)
                      <input
                        aria-label="Activation date and time (UTC)"
                        type="datetime-local"
                        value={dateTimeInputValue(row.startsAt)}
                        required
                        onChange={(event) => updateRow(row.clientKey, 'startsAt', isoFromDateTimeInput(event.target.value))}
                        className="mt-1 block min-h-11 w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-white"
                      />
                    </label>
                    {([
                      ['Primary CTA text', 'ctaText'],
                      ['Primary CTA destination', 'ctaHref'],
                      ['Secondary CTA text', 'altText'],
                      ['Secondary CTA destination', 'altHref'],
                    ] as const).map(([label, field]) => (
                      <label key={field} className="text-sm font-medium text-gray-200">
                        {label}
                        <input
                          aria-label={label}
                          value={row[field] ?? ''}
                          onChange={(event) => updateRow(row.clientKey, field, event.target.value)}
                          className="mt-1 block min-h-11 w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-white"
                        />
                      </label>
                    ))}
                  </div>

                  <div className="mt-5 grid gap-4 md:grid-cols-2">
                    {([
                      ['Force sections visible', 'showKeys'],
                      ['Force sections hidden', 'hideKeys'],
                    ] as const).map(([legend, field]) => (
                      <fieldset key={field} className="rounded-md border border-gray-700 p-3">
                        <legend className="px-1 text-sm font-semibold text-gray-200">{legend}</legend>
                        {homepageKeys.length === 0 && row[field].length === 0 ? (
                          <p className="text-sm text-gray-500">No homepage section rows are configured.</p>
                        ) : (
                          <div className="space-y-2">
                            {Array.from(new Set([...homepageKeys, ...row[field]])).map(
                              (homepageKey) => {
                                const isConfigured = homepageKeys.includes(homepageKey);
                                return (
                                  <label key={homepageKey} className="flex min-h-11 items-center gap-3 text-sm text-gray-300">
                                    <input
                                      type="checkbox"
                                      checked={row[field].includes(homepageKey)}
                                      onChange={(event) => toggleHomepageKey(row.clientKey, field, homepageKey, event.target.checked)}
                                      className="h-4 w-4"
                                    />
                                    {homepageKey}{isConfigured ? '' : ' (no longer configured; uncheck before saving)'}
                                  </label>
                                );
                              },
                            )}
                          </div>
                        )}
                      </fieldset>
                    ))}
                  </div>
                </fieldset>
              </li>
            );
          })}
        </ol>
      )}

      <div className="mt-6 flex flex-wrap items-center gap-4">
        <button
          type="submit"
          disabled={isPending}
          className="inline-flex min-h-11 items-center rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
        >
          {isPending ? 'Saving…' : 'Save campaign phases'}
        </button>
        {message ? (
          <p role={isError ? 'alert' : 'status'} aria-live="polite" className={isError ? 'text-sm text-red-300' : 'text-sm text-green-300'}>
            {message}
          </p>
        ) : null}
      </div>
    </form>
  );
}
