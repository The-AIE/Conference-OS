'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { SessionType } from '@prisma/client';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { seededBadgeLabel } from '@/lib/seed-provenance';
import {
  coSpeakerRows,
  findPrimarySpeakerRow,
  MAX_CO_SPEAKERS,
  MAX_SPEAKER_BIO_LENGTH,
  MAX_SPEAKER_NAME_LENGTH,
  type CoSpeakerInput,
} from '@/lib/session-speakers';
import type { ScheduleSession } from '../schedule-types';

/** One co-speaker as the form holds it. `key` is client-only, for React. */
export type CoSpeakerDraft = {
  key: string;
  id: string | null;
  name: string;
  title: string;
  company: string;
  imageUrl: string;
  linkedinUrl: string;
  bio: string;
  seedBatch: string | null;
};

type SpeakerRow = NonNullable<ScheduleSession['speakers']>[number];

let draftCounter = 0;
function newDraftKey(): string {
  draftCounter += 1;
  return `new-${draftCounter}`;
}

function emptyDraft(): CoSpeakerDraft {
  return {
    key: newDraftKey(),
    id: null,
    name: '',
    title: '',
    company: '',
    imageUrl: '',
    linkedinUrl: '',
    bio: '',
    seedBatch: null,
  };
}

/** Every saved row except the primary speaker's, in lineup order. */
export function draftsFromSessionSpeakers(
  rows: readonly SpeakerRow[] | undefined,
  primaryName: string | null | undefined
): CoSpeakerDraft[] {
  const ordered = (rows ?? []).map((row, index) => ({
    ...row,
    displayOrder: row.displayOrder ?? index,
  }));
  return coSpeakerRows(ordered, primaryName).map((row) => ({
    key: row.id,
    id: row.id,
    name: row.name,
    title: row.title ?? '',
    company: row.company ?? '',
    imageUrl: row.imageUrl ?? '',
    linkedinUrl: row.linkedinUrl ?? '',
    bio: row.bio ?? '',
    seedBatch: row.seedBatch ?? null,
  }));
}

/** The payload the session actions take. */
export function coSpeakersFromDrafts(drafts: readonly CoSpeakerDraft[]): CoSpeakerInput[] {
  return drafts.map((draft) => ({
    id: draft.id,
    name: draft.name,
    title: draft.title || null,
    company: draft.company || null,
    imageUrl: draft.imageUrl || null,
    linkedinUrl: draft.linkedinUrl || null,
    bio: draft.bio || null,
  }));
}

/**
 * True when the session's rows already define its lineup without the primary:
 * an import stored a combined label ("Ada & Grace") on the session. Saving
 * keeps that label off the public lineup, so the organizer is told why.
 */
export function primaryIsLineupLabel(
  rows: readonly SpeakerRow[] | undefined,
  primaryName: string | null | undefined
): boolean {
  if (!rows || rows.length === 0 || !primaryName?.trim()) return false;
  const ordered = rows.map((row, index) => ({
    ...row,
    displayOrder: row.displayOrder ?? index,
  }));
  return findPrimarySpeakerRow(ordered, primaryName) === null;
}

const inputClass =
  'w-full rounded-lg bg-gray-700 border border-gray-600 px-3 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none';
const iconButtonClass =
  'rounded p-1.5 text-gray-300 hover:bg-gray-600 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent';

interface CoSpeakersEditorProps {
  value: CoSpeakerDraft[];
  onChange: (next: CoSpeakerDraft[]) => void;
  sessionType: SessionType;
  /** The session's saved rows include no row for its primary speaker name. */
  primaryIsLabel?: boolean;
}

export default function CoSpeakersEditor({
  value,
  onChange,
  sessionType,
  primaryIsLabel = false,
}: CoSpeakersEditorProps) {
  const isPanel = sessionType === 'PANEL';
  const noun = isPanel ? 'panelist' : 'co-speaker';
  const heading = isPanel ? 'Panelists' : 'Co-speakers';

  const update = (key: string, field: keyof CoSpeakerDraft, fieldValue: string) => {
    onChange(
      value.map((draft) => (draft.key === key ? { ...draft, [field]: fieldValue } : draft))
    );
  };
  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= value.length) return;
    const next = [...value];
    [next[index], next[target]] = [next[target]!, next[index]!];
    onChange(next);
  };
  const remove = (key: string) => onChange(value.filter((draft) => draft.key !== key));
  const add = () => onChange([...value, emptyDraft()]);

  return (
    <section className="mt-6" aria-labelledby="co-speakers-heading">
      <div className="flex items-center justify-between mb-2">
        <h4 id="co-speakers-heading" className="text-base font-semibold text-white">
          {heading}
        </h4>
        <span className="text-xs text-gray-400">
          {value.length} of {MAX_CO_SPEAKERS}
        </span>
      </div>
      <p className="text-xs text-gray-400 mb-3">
        {isPanel
          ? 'The primary speaker above is listed first (usually the moderator). Add each panelist in the order they should appear.'
          : 'Add anyone presenting with the primary speaker, in the order they should appear.'}
      </p>
      {primaryIsLabel ? (
        <p
          role="note"
          className="mb-3 rounded border border-amber-700 bg-amber-900/30 px-3 py-2 text-xs text-amber-200"
        >
          The primary speaker name doesn&apos;t match anyone listed below, so it&apos;s treated
          as a label and the public pages show only these {heading.toLowerCase()}. To make
          one of them the primary speaker, enter their name above exactly as listed and
          remove them from this list. Any other name you enter is added as a new primary
          speaker.
        </p>
      ) : null}

      {value.length > 0 ? (
        <ol className="space-y-4" data-testid="co-speakers-list">
          {value.map((draft, index) => {
            const label = draft.name.trim() || `${noun} ${index + 1}`;
            const idPrefix = `co-speaker-${draft.key}`;
            return (
              <li
                key={draft.key}
                className="rounded-lg border border-gray-600 bg-gray-900/40 p-4"
                data-testid="co-speaker-row"
              >
                <div className="flex items-center justify-between mb-3">
                  <span className="text-sm font-medium text-gray-200">
                    {index + 2}. {label}
                    {seededBadgeLabel(draft.seedBatch) ? (
                      <span className="ml-2 rounded bg-amber-900/60 px-2 py-0.5 text-xs text-amber-300">
                        Seeded
                      </span>
                    ) : null}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      className={iconButtonClass}
                      onClick={() => move(index, -1)}
                      disabled={index === 0}
                      aria-label={`Move ${label} up`}
                    >
                      <ArrowUp size={16} />
                    </button>
                    <button
                      type="button"
                      className={iconButtonClass}
                      onClick={() => move(index, 1)}
                      disabled={index === value.length - 1}
                      aria-label={`Move ${label} down`}
                    >
                      <ArrowDown size={16} />
                    </button>
                    <button
                      type="button"
                      className={`${iconButtonClass} hover:text-red-300`}
                      onClick={() => remove(draft.key)}
                      aria-label={`Remove ${label}`}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor={`${idPrefix}-name`} className="block text-xs font-medium text-gray-300 mb-1">
                      Name *
                    </label>
                    <input
                      id={`${idPrefix}-name`}
                      type="text"
                      value={draft.name}
                      onChange={(e) => update(draft.key, 'name', e.target.value)}
                      required
                      maxLength={MAX_SPEAKER_NAME_LENGTH}
                      className={inputClass}
                      placeholder="Full name"
                    />
                  </div>
                  <div>
                    <label htmlFor={`${idPrefix}-photo`} className="block text-xs font-medium text-gray-300 mb-1">
                      Photo URL
                    </label>
                    <input
                      id={`${idPrefix}-photo`}
                      type="url"
                      value={draft.imageUrl}
                      onChange={(e) => update(draft.key, 'imageUrl', e.target.value)}
                      className={inputClass}
                      placeholder="https://example.com/photo.jpg"
                    />
                  </div>
                  <div>
                    <label htmlFor={`${idPrefix}-title`} className="block text-xs font-medium text-gray-300 mb-1">
                      Title
                    </label>
                    <input
                      id={`${idPrefix}-title`}
                      type="text"
                      value={draft.title}
                      onChange={(e) => update(draft.key, 'title', e.target.value)}
                      maxLength={200}
                      className={inputClass}
                      placeholder="e.g. CTO"
                    />
                  </div>
                  <div>
                    <label htmlFor={`${idPrefix}-company`} className="block text-xs font-medium text-gray-300 mb-1">
                      Company
                    </label>
                    <input
                      id={`${idPrefix}-company`}
                      type="text"
                      value={draft.company}
                      onChange={(e) => update(draft.key, 'company', e.target.value)}
                      maxLength={200}
                      className={inputClass}
                      placeholder="e.g. Acme"
                    />
                  </div>
                  <div className="col-span-2">
                    <label htmlFor={`${idPrefix}-linkedin`} className="block text-xs font-medium text-gray-300 mb-1">
                      LinkedIn URL
                    </label>
                    <input
                      id={`${idPrefix}-linkedin`}
                      type="url"
                      value={draft.linkedinUrl}
                      onChange={(e) => update(draft.key, 'linkedinUrl', e.target.value)}
                      className={inputClass}
                      placeholder="https://www.linkedin.com/in/..."
                    />
                  </div>
                  <div className="col-span-2">
                    <label htmlFor={`${idPrefix}-bio`} className="block text-xs font-medium text-gray-300 mb-1">
                      Bio
                    </label>
                    <textarea
                      id={`${idPrefix}-bio`}
                      value={draft.bio}
                      onChange={(e) => update(draft.key, 'bio', e.target.value)}
                      rows={2}
                      maxLength={MAX_SPEAKER_BIO_LENGTH}
                      className={inputClass}
                      placeholder="Short biography"
                    />
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      ) : null}

      <button
        type="button"
        onClick={add}
        disabled={value.length >= MAX_CO_SPEAKERS}
        className="mt-3 inline-flex items-center gap-2 rounded-lg border border-dashed border-gray-500 px-3 py-2 text-sm text-gray-200 hover:border-blue-400 hover:text-white disabled:opacity-40"
      >
        <Plus size={16} />
        Add {noun}
      </button>
    </section>
  );
}
