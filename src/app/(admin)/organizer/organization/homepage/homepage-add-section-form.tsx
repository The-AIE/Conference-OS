'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * #21: add one hidden section to the end of the homepage, the same way the
 * add_homepage_section MCP tool does. The new row lands hidden, so adding
 * never changes the public page; the organizer places it, shows it, and
 * saves the order in the list above. The action revalidates this page, so
 * the list re-renders with the new row without a client-side refresh.
 */

import { useId, useState, useTransition, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { addHomepageSection } from './actions';

export default function HomepageAddSectionForm({ types }: { types: readonly string[] }) {
  const headingId = useId();
  const keyId = useId();
  const keyHintId = useId();
  const typeId = useId();
  const [key, setKey] = useState('');
  const [type, setType] = useState(types[0] ?? '');
  const [message, setMessage] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);
  const [isPending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsError(false);
    setMessage(null);
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof addHomepageSection>>;
      try {
        result = await addHomepageSection({ key: key.trim(), type });
      } catch {
        setIsError(true);
        setMessage(
          "Couldn't confirm whether the section was added. Check the list below, or retry with the same key: a duplicate key changes nothing.",
        );
        return;
      }
      if (!result.ok) {
        setIsError(true);
        setMessage(result.message);
        return;
      }
      setIsError(false);
      if (result.created) {
        setKey('');
        setMessage(
          `Added ${result.key}. It is hidden at the end of the list: move it into place, make it visible, and save the order.`,
        );
      } else {
        setMessage(`${result.key} already exists as a ${result.type} section, so nothing changed.`);
      }
    });
  }

  return (
    <section
      aria-labelledby={headingId}
      className="mt-8 rounded-lg border border-gray-700 bg-gray-900/40 p-5"
    >
      <h2 id={headingId} className="text-lg font-semibold text-white">
        Add a section
      </h2>
      <p className="mt-1 text-sm text-gray-400">
        New sections start hidden at the end of the list, so the public page does not change until
        you show one. Save any order changes first: adding a section reloads the list.
      </p>
      <form onSubmit={onSubmit} className="mt-4 flex flex-wrap items-end gap-4">
        <div className="flex min-w-48 flex-1 flex-col gap-1">
          <label htmlFor={keyId} className="text-sm font-medium text-gray-200">
            Key
          </label>
          <input
            id={keyId}
            name="key"
            type="text"
            required
            value={key}
            onChange={(event) => {
              setKey(event.target.value);
              if (isError) setMessage(null);
            }}
            disabled={isPending}
            aria-describedby={keyHintId}
            autoComplete="off"
            spellCheck={false}
            className="min-h-11 rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white placeholder:text-gray-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
            placeholder="home-next-up"
          />
          <p id={keyHintId} className="text-xs text-gray-400">
            Lowercase letters and digits in hyphen-separated words, starting with a letter.
          </p>
        </div>
        <div className="flex min-w-48 flex-col gap-1">
          <label htmlFor={typeId} className="text-sm font-medium text-gray-200">
            Type
          </label>
          <select
            id={typeId}
            name="type"
            value={type}
            onChange={(event) => {
              setType(event.target.value);
              if (isError) setMessage(null);
            }}
            disabled={isPending}
            className="min-h-11 rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
          >
            {types.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </div>
        <button
          type="submit"
          disabled={isPending || key.trim() === ''}
          className="inline-flex min-h-11 items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          {isPending ? 'Adding…' : 'Add section'}
        </button>
      </form>
      {message ? (
        <p
          role={isError ? 'alert' : 'status'}
          aria-live="polite"
          className={`mt-3 text-sm ${isError ? 'text-red-300' : 'text-green-300'}`}
        >
          {message}
        </p>
      ) : null}
    </section>
  );
}
