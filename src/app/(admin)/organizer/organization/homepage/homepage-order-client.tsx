'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useId, useState, useTransition, type ChangeEvent, type FormEvent } from 'react';
import { ChevronDown, ChevronUp, Eye, EyeOff } from 'lucide-react';
import {
  saveHomepageConfig,
  saveHomepageOrder,
  type HomepageSavedConfigRow,
} from './actions';
import type {
  HomepageConfigAdminRow,
  HomepageConfigSaveInput,
} from './homepage-config-admin-core';
import {
  moveHomepageRow,
  type HomepageOrderSaveInput,
} from './homepage-order-core';

function HomepageConfigEditor({
  organizationId,
  row,
  orderPending,
  onSaved,
}: {
  organizationId: string;
  row: HomepageConfigAdminRow;
  orderPending: boolean;
  onSaved: (row: HomepageSavedConfigRow, normalizedConfigJson: string) => void;
}) {
  const editorId = useId();
  const shapeId = `${editorId}-shape`;
  const feedbackId = `${editorId}-feedback`;
  const [configJson, setConfigJson] = useState(row.configJson);
  const [normalizedConfigJson, setNormalizedConfigJson] = useState(
    row.normalizedConfigJson,
  );
  const [message, setMessage] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);
  const [syntaxError, setSyntaxError] = useState(false);
  const [isPending, startTransition] = useTransition();

  const onChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const next = event.currentTarget.value;
    setConfigJson(next);
    setMessage(null);
    setIsError(false);
    try {
      JSON.parse(next);
      setSyntaxError(false);
    } catch {
      setSyntaxError(true);
    }
  };

  const save = () => {
    setMessage(null);
    setIsError(false);
    try {
      JSON.parse(configJson);
      setSyntaxError(false);
    } catch {
      setSyntaxError(true);
      setIsError(true);
      setMessage('Enter valid JSON before saving.');
      return;
    }

    const input: HomepageConfigSaveInput = {
      organizationId,
      id: row.id,
      key: row.key,
      type: row.type,
      updatedAt: row.updatedAt,
      configJson,
    };

    startTransition(async () => {
      try {
        const result = await saveHomepageConfig(input);
        if (!result.ok) {
          setIsError(true);
          setMessage(result.message);
          return;
        }

        const nextJson = JSON.stringify(result.row.config, null, 2);
        setConfigJson(nextJson);
        setNormalizedConfigJson(nextJson);
        onSaved(result.row, nextJson);
        setMessage('Section configuration saved.');
      } catch {
        setIsError(true);
        setMessage('The section configuration could not be saved. Try again.');
      }
    });
  };

  return (
    <section className="mt-3 rounded-md border border-gray-700 bg-gray-950/40 p-3" aria-busy={isPending}>
      <label htmlFor={editorId} className="block text-sm font-semibold text-gray-200">
        Configuration JSON for {row.key}
      </label>
      <p id={shapeId} className="mt-1 text-xs text-gray-400">
        Accepted shape: {row.acceptedConfigShape}
      </p>
      <textarea
        id={editorId}
        value={configJson}
        onChange={onChange}
        rows={8}
        spellCheck={false}
        aria-invalid={syntaxError}
        aria-describedby={`${shapeId}${syntaxError || message ? ` ${feedbackId}` : ''}`}
        className="mt-3 w-full rounded-md border border-gray-600 bg-gray-950 p-3 font-mono text-sm text-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
      />
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={isPending || orderPending}
          className="inline-flex min-h-11 items-center rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isPending ? 'Saving…' : `Save configuration for ${row.key}`}
        </button>
        {message ? (
          <p
            id={feedbackId}
            role={isError ? 'alert' : 'status'}
            aria-live="polite"
            className={isError ? 'text-sm text-red-300' : 'text-sm text-green-300'}
          >
            {message}
          </p>
        ) : syntaxError ? (
          <p id={feedbackId} role="alert" className="text-sm text-red-300">
            Enter valid JSON before saving.
          </p>
        ) : null}
      </div>
      {normalizedConfigJson !== null ? (
        <div className="mt-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">
            Normalized configuration
          </p>
          <pre
            aria-label={`Normalized configuration for ${row.key}`}
            className="mt-1 overflow-x-auto whitespace-pre-wrap break-words text-xs text-gray-300"
          >
            {normalizedConfigJson}
          </pre>
        </div>
      ) : null}
    </section>
  );
}

export default function HomepageOrderClient({
  organizationId,
  organizationName,
  initialRows,
}: {
  organizationId: string;
  organizationName: string;
  initialRows: HomepageConfigAdminRow[];
}) {
  const [rows, setRows] = useState(initialRows);
  const [message, setMessage] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);
  const [isPending, startTransition] = useTransition();

  const move = (index: number, direction: -1 | 1) => {
    setMessage(null);
    setRows(
      (current) =>
        moveHomepageRow(current, index, direction) as HomepageConfigAdminRow[],
    );
  };

  const toggle = (id: string) => {
    setMessage(null);
    setRows((current) =>
      current.map((row) =>
        row.id === id ? { ...row, isVisible: !row.isVisible } : row,
      ),
    );
  };

  const applySavedConfig = (
    saved: HomepageSavedConfigRow,
    normalizedConfigJson: string,
  ) => {
    setRows((current) =>
      current.map((row) =>
        row.id === saved.id
          ? {
              ...row,
              ...saved,
              configJson: normalizedConfigJson,
              normalizedConfigJson,
            }
          : row,
      ),
    );
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage(null);
    setIsError(false);

    const input: HomepageOrderSaveInput = {
      organizationId,
      rows: rows.map(({ id, key, type, isVisible, updatedAt }) => ({
        id,
        key,
        type,
        isVisible,
        updatedAt,
      })),
    };

    startTransition(async () => {
      try {
        const result = await saveHomepageOrder(input);
        if (!result.ok) {
          setIsError(true);
          setMessage(result.message);
          return;
        }
        const priorById = new Map(rows.map((row) => [row.id, row]));
        setRows(
          result.rows.map((row) => ({ ...priorById.get(row.id)!, ...row })),
        );
        setMessage('Homepage order and visibility saved.');
      } catch {
        setIsError(true);
        setMessage('The homepage could not be saved. Try again.');
      }
    });
  };

  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-gray-700 bg-gray-900/50 p-5">
        <h2 className="font-semibold text-white">No configured sections</h2>
        <p className="mt-2 text-sm text-gray-400">
          {organizationName} has no homepage section rows. The public homepage continues to use
          its default section order until sections are configured elsewhere.
        </p>
      </div>
    );
  }

  return (
    <div aria-busy={isPending}>
      <div className="mb-4">
        <h2 className="text-lg font-semibold text-white">Homepage sections</h2>
        <p className="mt-1 text-sm text-gray-400">
          Use the buttons to reorder sections and choose which ones appear. Registered section
          types have a separate validated JSON editor.
        </p>
      </div>

      <ol
        aria-label="Homepage sections in display order"
        className="divide-y divide-gray-700 overflow-hidden rounded-lg border border-gray-700 bg-gray-900/50"
      >
        {rows.map((row, index) => (
          <li key={row.id} className="p-4">
            <div className="flex items-start gap-3">
              <div className="flex shrink-0 flex-col gap-1">
                <button
                  type="button"
                  onClick={() => move(index, -1)}
                  disabled={isPending || index === 0}
                  aria-label={`Move ${row.key} up`}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-gray-600 text-gray-300 hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronUp className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => move(index, 1)}
                  disabled={isPending || index === rows.length - 1}
                  aria-label={`Move ${row.key} down`}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-gray-600 text-gray-300 hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronDown className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-white">{row.key}</span>
                  <span className="rounded bg-gray-800 px-2 py-1 text-xs text-gray-300">
                    {row.type}
                  </span>
                  <span className="text-xs text-gray-500">Position {index + 1}</span>
                </div>

                {row.configEditable ? (
                  <HomepageConfigEditor
                    organizationId={organizationId}
                    row={row}
                    orderPending={isPending}
                    onSaved={applySavedConfig}
                  />
                ) : (
                  <details className="mt-3 rounded-md border border-gray-700 bg-gray-950/40 p-3">
                    <summary className="cursor-pointer text-sm font-medium text-gray-300">
                      View read-only configuration
                    </summary>
                    <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words text-xs text-gray-400">
                      {JSON.stringify(row.config, null, 2)}
                    </pre>
                  </details>
                )}
              </div>

              <button
                type="button"
                onClick={() => toggle(row.id)}
                disabled={isPending}
                aria-pressed={row.isVisible}
                aria-label={`Visibility for ${row.key}`}
                className={`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-md px-3 py-2 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 disabled:opacity-50 ${
                  row.isVisible
                    ? 'bg-blue-600/20 text-blue-200 hover:bg-blue-600/30'
                    : 'bg-gray-800 text-gray-400 hover:bg-gray-700'
                }`}
              >
                {row.isVisible ? (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                )}
                {row.isVisible ? 'Visible' : 'Hidden'}
              </button>
            </div>
          </li>
        ))}
      </ol>

      <form onSubmit={onSubmit} className="mt-5">
        <div className="flex flex-wrap items-center gap-4">
          <button
            type="submit"
            disabled={isPending}
            className="inline-flex min-h-11 items-center rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isPending ? 'Saving…' : 'Save homepage order'}
          </button>
          {message ? (
            <p role={isError ? 'alert' : 'status'} aria-live="polite" className={isError ? 'text-sm text-red-300' : 'text-sm text-green-300'}>
              {message}
            </p>
          ) : null}
        </div>
      </form>
    </div>
  );
}
