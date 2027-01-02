'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useForm, type FieldPath } from 'react-hook-form';
import type { SpeakerSessionEditResult } from '@/lib/speaker-session-edit';
import { speakerSessionEditSchema, type SpeakerSessionEditFields } from '@/lib/speaker-session-edit-schema';
import { SpeakerSlidesUploader } from '../../../slides-uploader';
import { editSpeakerSession } from '../../../session-actions';

export type SessionEditorModel = {
  submissionId: string;
  expectedUpdatedAt: string;
  expectedSession: {
    title: string;
    description: string | null;
    slidesUrl: string | null;
    sessionType: 'TALK' | 'KEYNOTE' | 'WORKSHOP' | 'PANEL' | 'BREAK' | 'LUNCH' | 'NETWORKING' | 'LIGHTNING';
  } | null;
  hasSession: boolean;
  fields: {
    talkTitle: string;
    talkAbstract: string;
    description: string;
    talkFormat: SpeakerSessionEditFields['talkFormat'];
    talkLevel: SpeakerSessionEditFields['talkLevel'];
    speakerNotes: string;
    avNeeds: string;
    videoUrl: string;
    slidesUrl: string;
  };
};

const inputClass = 'mt-1 block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-base text-gray-900 focus:outline-2 focus:outline-[#0055FF]';
const sectionClass = 'min-w-0 space-y-4 rounded-xl border border-gray-200 bg-white p-4 sm:p-6';
const gridClass = 'grid gap-4 sm:grid-cols-2';

type FieldName = keyof SessionEditorModel['fields'];
type FieldOptions = {
  required?: boolean;
  rows?: number;
  options?: Array<{ id: string; name: string }>;
};

export function SessionEditor({ editor }: { editor: SessionEditorModel }) {
  const [initial] = useState(editor);
  const [result, setResult] = useState<SpeakerSessionEditResult | null>(null);
  const [pending, setPending] = useState(false);
  const [slidesUrl, setSlidesUrl] = useState(initial.fields.slidesUrl);
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState(initial.expectedUpdatedAt);
  const [expectedSession, setExpectedSession] = useState(initial.expectedSession);
  const notice = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (result) notice.current?.focus();
  }, [result]);

  const { register, handleSubmit, setError, clearErrors, setValue, formState: { errors } } =
    useForm<SessionEditorModel['fields']>({ defaultValues: initial.fields });

  function field(name: FieldName, label: string, { required, rows, options }: FieldOptions = {}) {
    const message = errors[name]?.message;
    const props = {
      ...register(name), id: name, required, className: inputClass,
      'aria-invalid': message ? true : undefined, 'aria-describedby': message ? name + '-error' : undefined,
    };
    return (
      <div className="text-sm font-medium text-gray-700">
        <label htmlFor={name}>{label}{required && ' *'}</label>
        {rows ? <textarea {...props} rows={rows} /> : options ? (
          <select {...props}>
            {options.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
          </select>
        ) : <input {...props} type={name.endsWith('Url') ? 'url' : 'text'} />}
        {message && <p role="alert" id={name + '-error'} className="mt-1 text-red-700">{message}</p>}
      </div>
    );
  }

  const save = handleSubmit(async values => {
    clearErrors();
    setResult(null);
    const parsed = speakerSessionEditSchema.shape.fields.safeParse(values);
    if (!parsed.success) {
      parsed.error.issues.forEach((issue, index) => {
        const name = issue.path.join('.') as FieldPath<SessionEditorModel['fields']>;
        setError(name, { message: issue.message }, { shouldFocus: index === 0 });
      });
      return;
    }
    setPending(true);
    try {
      const saved = await editSpeakerSession({
        submissionId: initial.submissionId,
        expectedUpdatedAt,
        expectedSession,
        fields: values,
      });
      setResult(saved);
      if (saved.ok) setExpectedUpdatedAt(saved.updatedAt);
    } catch {
      setResult({ ok: false, error: 'Could not save this session. Try again.' });
    } finally {
      setPending(false);
    }
  });

  if (result?.ok) return (
    <div className="mt-6 space-y-3" role="status" tabIndex={-1} ref={notice}>
      <p className="font-semibold text-green-800">Changes saved.</p>
      <Link className="text-[#0055FF] underline" href="/speaker">Back to the speaker portal</Link>
    </div>
  );

  const conflict = result?.code === 'CONFLICT';
  return (
    <form className="mt-4 space-y-6" onSubmit={save} noValidate method="post">
      <p className="text-sm text-gray-600">Fields marked * are required.</p>
      <fieldset className={sectionClass} disabled={pending}>
        <legend className="px-1 text-lg font-semibold">Session details</legend>
        {field('talkTitle', 'Title', { required: true })}
        {field('talkAbstract', 'Abstract (at least 100 characters)', { required: true, rows: 6 })}
        {initial.hasSession ? field('description', 'Description', { rows: 6 }) : null}
        <div className={gridClass}>
          {field('talkFormat', 'Talk format', { required: true, options: [
            { id: 'SESSION', name: 'Session' }, { id: 'KEYNOTE', name: 'Keynote' },
            { id: 'WORKSHOP', name: 'Workshop' }, { id: 'LIGHTNING', name: 'Lightning talk' },
            { id: 'PANEL', name: 'Panel discussion' },
          ] })}
          {field('talkLevel', 'Experience level', { required: true, options: [
            { id: 'BEGINNER', name: 'Beginner' }, { id: 'INTERMEDIATE', name: 'Intermediate' },
            { id: 'ADVANCED', name: 'Advanced' }, { id: 'ALL_LEVELS', name: 'All levels' },
          ] })}
        </div>
        {field('speakerNotes', 'Notes for organizers', { rows: 3 })}
        {field('avNeeds', 'AV needs', { rows: 3 })}
      </fieldset>
      <fieldset className={sectionClass} disabled={pending}>
        <legend className="px-1 text-lg font-semibold">Session materials</legend>
        {initial.hasSession ? (
          <SpeakerSlidesUploader
            submissionId={initial.submissionId}
            expectedUpdatedAt={expectedUpdatedAt}
            expectedSessionSlidesUrl={expectedSession?.slidesUrl ?? null}
            slidesUrl={slidesUrl}
            onUploaded={(url, updatedAt) => {
              setSlidesUrl(url);
              setExpectedUpdatedAt(updatedAt);
              setExpectedSession((current) => current ? { ...current, slidesUrl: url } : current);
              setValue('slidesUrl', url, { shouldDirty: true });
            }}
          />
        ) : null}
        {field('slidesUrl', 'Slides URL')}
        {field('videoUrl', 'Video URL')}
        <p className="text-sm text-gray-600">
          Upload a PDF, PPTX, KEY, or ODP up to 50 MB, or paste a public http or https link.
        </p>
      </fieldset>
      {result && (
        <div role="alert" tabIndex={-1} ref={notice} className="space-y-2 rounded-lg bg-red-50 p-4 text-sm text-red-900">
          <p>{result.error}</p>
          {conflict && (
            <>
              <p>Copy your changes before reloading. Reloading will replace this draft.</p>
              <button type="button" onClick={() => window.location.reload()} className="font-semibold underline">
                Reload latest version
              </button>
            </>
          )}
        </div>
      )}
      <button type="submit" disabled={pending || conflict}
        className="rounded-lg bg-[#0055FF] px-5 py-3 font-semibold text-white disabled:opacity-60">
        {pending ? 'Saving…' : 'Save changes'}
      </button>
    </form>
  );
}
