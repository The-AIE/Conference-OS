'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useForm, type FieldPath } from 'react-hook-form';
import { CfpCoPresentersField } from '@/app/(public)/events/[eventSlug]/cfp/cfp-co-presenters-field';
import { cfpEditSchema, type CfpSubmissionFormInput } from '@/lib/cfp-validation';
import type { CfpEditResult } from '@/lib/cfp-submission-edit';
import type { SpeakerProposalEditor } from '@/lib/speaker-proposal-editor';
import { editCfpSubmission } from '../../../submission-actions';

const inputClass = 'mt-1 block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-base text-gray-900 focus:outline-2 focus:outline-[#0055FF]';
const sectionClass = 'min-w-0 space-y-4 rounded-xl border border-gray-200 bg-white p-4 sm:p-6';
const gridClass = 'grid gap-4 sm:grid-cols-2';
const previousTrack = '__keep_previous_track__';

type FieldName = Exclude<keyof SpeakerProposalEditor['fields'], 'coPresenters'>;
type FieldOptions = {
  required?: boolean;
  rows?: number;
  options?: Array<{ id: string; name: string }>;
};

export function ProposalEditor({ editor }: { editor: SpeakerProposalEditor }) {
  // Keep the version paired with these defaults even if the server component refreshes.
  const [initial] = useState(editor);
  const [firstTime, setFirstTime] = useState(false);
  const [result, setResult] = useState<CfpEditResult | null>(null);
  const [pending, setPending] = useState(false);
  const notice = useRef<HTMLDivElement>(null);

  // Announce a new save response once. Keep focus on the user's next control.
  useEffect(() => {
    if (result) notice.current?.focus();
  }, [result]);

  const { register, control, handleSubmit, setError, clearErrors, formState: { errors } } =
    useForm<CfpSubmissionFormInput>({
      defaultValues: {
        ...initial.fields,
        trackPreference: initial.previousTrack ? previousTrack : initial.fields.trackPreference,
      },
    });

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
    const fields = { ...values };
    if (initial.previousTrack && fields.trackPreference === previousTrack) delete fields.trackPreference;
    if (firstTime) {
      delete fields.videoUrl;
      delete fields.slidesUrl;
    }
    if (!fields.coPresenters?.length && !initial.fields.coPresenters.length) delete fields.coPresenters;

    // Validate the edit subset. Send the raw values so explicit blank fields
    // survive transport and are normalized by the existing server action.
    const parsed = cfpEditSchema.shape.fields.safeParse(fields);
    if (!parsed.success) {
      parsed.error.issues.forEach((issue, index) => {
        const name = issue.path.join('.') as FieldPath<CfpSubmissionFormInput>;
        setError(name, { message: issue.message }, { shouldFocus: index === 0 });
      });
      return;
    }

    setPending(true);
    try {
      setResult(await editCfpSubmission({
        submissionId: initial.submissionId, expectedUpdatedAt: initial.expectedUpdatedAt, fields,
      }));
    } catch {
      setResult({ ok: false, error: 'Could not save this proposal. Try again.' });
    } finally {
      setPending(false);
    }
  });

  if (result?.ok) return (
    <div className="mt-6 space-y-3" role="status" tabIndex={-1} ref={notice}>
      <p className="font-semibold text-green-800">Changes saved.</p>
      <Link className="text-[#0055FF] underline" href="/speaker">View your submissions</Link>
    </div>
  );

  const conflict = result?.code === 'CONFLICT';
  return (
    <form className="mt-4 space-y-6" onSubmit={save} noValidate method="post">
      <p className="text-sm text-gray-600">Fields marked * are required.</p>
      <fieldset className={sectionClass} disabled={pending}>
        <legend className="px-1 text-lg font-semibold">Talk details</legend>
        {field('talkTitle', 'Talk title', { required: true })}
        {field('talkAbstract', 'Abstract (at least 100 characters)', { required: true, rows: 6 })}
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
        {(initial.previousTrack || initial.tracks.length > 0) && field('trackPreference', 'Preferred track', { options: [
          ...(initial.previousTrack ? [{ id: previousTrack, name: 'Keep ' + initial.previousTrack }] : []),
          { id: '', name: 'No preference' }, ...initial.tracks,
        ] })}
        {field('speakerNotes', 'Notes for reviewers', { rows: 3 })}
        <CfpCoPresentersField control={control} register={register} errors={errors} />
      </fieldset>
      <fieldset className={sectionClass} disabled={pending}>
        <legend className="px-1 text-lg font-semibold">Speaker profile</legend>
        <div className={gridClass}>
          {field('firstName', 'First name', { required: true })}
          {field('lastName', 'Last name', { required: true })}
        </div>
        <label className="block text-sm font-medium text-gray-700">
          Email (locked)
          <input className={inputClass + ' disabled:bg-gray-100'} value={initial.email} type="email" disabled />
        </label>
        {field('bio', 'Bio (at least 50 characters)', { required: true, rows: 5 })}
        <div className={gridClass}>
          {field('organization', 'Organization', { required: true })}
          {field('jobTitle', 'Job title', { required: true })}
        </div>
        {field('photoUrl', 'Photo URL', { required: true })}
        {field('linkedinUrl', 'LinkedIn URL', { required: true })}
        {field('websiteUrl', 'Website URL')}
        {field('youtubeUrl', 'YouTube URL')}
        {field('xHandle', 'X handle')}
      </fieldset>
      <fieldset className={sectionClass} disabled={pending}>
        <legend className="px-1 text-lg font-semibold">Past talks</legend>
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" checked={firstTime} onChange={event => setFirstTime(event.target.checked)} />
          I’m a first-time speaker
        </label>
        {firstTime ? (
          <p className="text-sm text-gray-600">Any previously saved links will stay unchanged. To remove them, uncheck this box and clear the links.</p>
        ) : (
          <>
            {field('videoUrl', 'Video URL')}
            {field('slidesUrl', 'Slides URL')}
          </>
        )}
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
