'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useRef, useState } from 'react';
import { useForm, useWatch, type FieldErrors } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { CheckCircle, ArrowRight } from 'lucide-react';
import { toast } from 'sonner';
import { createCfpRequestId, cfpSubmissionSchema, type CfpSubmissionFormInput } from '@/lib/cfp-validation';
import {
  CFP_STEP_FIELDS,
  firstStepWithErrors,
  offStepErrorMessage,
  type CfpFieldName,
  type CfpStep,
} from '@/lib/cfp-form-steps';
import { extractUploadRejectionMessage } from '@/lib/project-collab-core';
import { UploadButton } from '@/lib/uploadthing';
import { submitCfpProposal } from './actions';
import { CfpCoPresentersField } from './cfp-co-presenters-field';

/** Preview only https URLs. A typed `javascript:` or `data:` value must not become an img src. */
function httpsPhotoPreview(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Inline zod message for one field; renders nothing when the field is clean. */
function FieldError({
  errors,
  name,
}: {
  errors: FieldErrors<CfpSubmissionFormInput>;
  name: CfpFieldName;
}) {
  const message = errors[name]?.message;
  if (!message) return null;
  return (
    <p className="text-sm text-red-600 mt-1" role="alert">
      {String(message)}
    </p>
  );
}

export interface CfpFormEvent {
  id: string;
  name: string;
  cfpOpen: boolean;
  cfpCloseDate: string | null;
  tracks: Array<{
    id: string;
    name: string;
  }>;
}

export interface CfpPastTalkExample {
  id: string;
  title: string;
  abstractSnippet: string;
  format: string;
  level: string;
  eventName: string;
  speakerName: string;
}

export default function CfpForm({
  event,
  pastTalkExamples = [],
  statusLine,
  defaults,
}: {
  event: CfpFormEvent;
  /** Prefill from the signed-in account; the speaker can edit every value. */
  defaults?: Partial<Pick<CfpSubmissionFormInput, 'firstName' | 'lastName' | 'email' | 'photoUrl'>>;
  pastTalkExamples?: CfpPastTalkExample[];
  /** Open-state sentence from resolveCfpPublicCopy (when the CFP closes). */
  statusLine?: string;
}) {
  const [step, setStep] = useState<CfpStep>(1);
  const [submitSuccess, setSubmitSuccess] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [stepError, setStepError] = useState<string | null>(null);
  const [submitNotice, setSubmitNotice] = useState<string | null>(null);
  const [firstTimeSpeaker, setFirstTimeSpeaker] = useState(false);
  const [requestNonce] = useState(() => crypto.randomUUID());

  const {
    register,
    handleSubmit,
    control,
    trigger,
    setValue, getValues, unregister, formState: { errors, isSubmitting },
  } = useForm<CfpSubmissionFormInput>({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    resolver: zodResolver(cfpSubmissionSchema) as any,
    defaultValues: defaults,
  });

  const pastTalkDrafts = useRef<Pick<CfpSubmissionFormInput, 'videoUrl' | 'slidesUrl'>>({}); const setPastTalksHidden = (hidden: boolean) => {
    if (hidden) { pastTalkDrafts.current = { videoUrl: getValues('videoUrl'), slidesUrl: getValues('slidesUrl') }; unregister(['videoUrl', 'slidesUrl']); }
    else { setValue('videoUrl', pastTalkDrafts.current.videoUrl); setValue('slidesUrl', pastTalkDrafts.current.slidesUrl); }
    setFirstTimeSpeaker(hidden); };

  /**
   * Validate the current step before advancing. Allow backward navigation without validation so
   * speakers can return to correct earlier fields.
   */
  const goToStep = async (target: CfpStep) => {
    if (target > step) {
      const valid = await trigger(CFP_STEP_FIELDS[step] as CfpFieldName[], { shouldFocus: true });
      if (!valid) {
        setStepError('Please fix the highlighted fields before continuing.');
        return;
      }
    }
    setStepError(null);
    setStep(target);
  };

  /**
   * Submit was blocked by validation. If the failing fields live on an earlier
   * step they are unmounted and invisible, so jump back to the first one.
   */
  const onInvalid = (fieldErrors: FieldErrors<CfpSubmissionFormInput>) => {
    const target = firstStepWithErrors(Object.keys(fieldErrors));
    if (target !== null && target !== step) {
      setStepError(offStepErrorMessage(target));
      setStep(target);
      return;
    }
    setStepError('Please fix the highlighted fields before submitting.');
  };

  const onSubmit = async (data: CfpSubmissionFormInput) => {
    setSubmitError(null);
    setStepError(null);
    try {
      const requestId = await createCfpRequestId(
        event.id,
        cfpSubmissionSchema.parse(data),
        requestNonce
      );
      const result = await submitCfpProposal(event.id, requestId, data);

      if (result.success) {
        setSubmitNotice(result.data?.notice ?? null);
        setSubmitSuccess(true);
        setStep(3);
      } else {
        setSubmitError(result.error || 'Failed to submit proposal');
      }
    } catch (error) {
      setSubmitError(
        error instanceof Error ? error.message : 'An error occurred'
      );
    }
  };

  const talkTitle = useWatch({ control, name: 'talkTitle' });
  const talkFormat = useWatch({ control, name: 'talkFormat' });
  const travelNeeds = useWatch({ control, name: 'travelNeeds' });
  const photoUrl = useWatch({ control, name: 'photoUrl' });
  const photoPreview = httpsPhotoPreview(photoUrl);

  if (submitSuccess && step === 3) {
    return (
      <div className="min-h-screen bg-gray-50 py-12">
        <div className="mx-auto max-w-2xl px-4 sm:px-6 lg:px-8">
          <div className="rounded-lg border border-green-200 bg-green-50 p-12 text-center">
            <CheckCircle className="mx-auto mb-4 h-16 w-16 text-green-600" />
            <h1 className="text-3xl font-bold text-green-900 mb-4">
              Proposal Submitted Successfully
            </h1>
            <p className="text-lg text-green-800 mb-2">
              Thank you for submitting your talk proposal!
            </p>
            <p className="text-green-700 mb-6">
              We have received your submission and our review committee will
              evaluate it. You will be notified of the outcome via email.
            </p>
            {submitNotice ? (
              <p role="status" className="text-green-800">
                {submitNotice}
              </p>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 py-12">
      <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="mb-12">
          <h1 className="text-4xl font-bold text-gray-900 mb-4">
            Submit a Talk Proposal
          </h1>
          <p className="text-xl text-gray-600 mb-2">
            Join us at {event.name} as a speaker
          </p>
          {statusLine ? (
            <p className="text-lg text-gray-600 mb-2">{statusLine}</p>
          ) : null}
          <p className="mt-4 text-base text-gray-600">
            A strong talk is a specific story from work: what you built, what
            broke, and what you would do differently.
          </p>
        </div>

        {pastTalkExamples.length > 0 && (
          <section
            aria-labelledby="cfp-past-talks-heading"
            className="mb-10 rounded-xl border border-nebula-100 bg-nebula-50/50 p-6"
            data-testid="cfp-past-talk-examples"
          >
            <h2
              id="cfp-past-talks-heading"
              className="text-lg font-semibold text-gray-900"
            >
              Past talks that landed well
            </h2>
            <p className="mt-1 text-sm text-gray-600">
              Inspiration from accepted proposals — first-time speakers are
              welcome; use these as a bar for clarity and concreteness, not as
              copy-paste templates.
            </p>
            <ul className="mt-4 grid gap-3 sm:grid-cols-2">
              {pastTalkExamples.map((ex) => (
                <li
                  key={ex.id}
                  className="rounded-lg border border-white bg-white/90 p-4 shadow-sm"
                >
                  <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
                    {ex.format.replace(/_/g, ' ')} · {ex.level.replace(/_/g, ' ')}
                  </p>
                  <p className="mt-1 font-semibold text-gray-900">{ex.title}</p>
                  <p className="mt-1 text-sm text-gray-600">{ex.abstractSnippet}</p>
                  <p className="mt-2 text-xs text-gray-400">
                    {ex.speakerName}
                    {ex.eventName ? ` · ${ex.eventName}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Progress Indicator */}
        <div className="mb-8 flex items-center justify-center gap-4">
          {[1, 2, 3].map((s) => (
            <div key={s} className="flex items-center gap-4">
              <div
                className={`flex h-10 w-10 items-center justify-center rounded-full font-semibold ${
                  s <= step
                    ? 'bg-nebula-500 text-white'
                    : 'bg-gray-200 text-gray-600'
                }`}
              >
                {s === 3 && step > 2 ? <CheckCircle className="h-6 w-6" /> : s}
              </div>
              {s < 3 && (
                <div
                  className={`h-1 w-12 ${s < step ? 'bg-nebula-500' : 'bg-gray-200'}`}
                />
              )}
            </div>
          ))}
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit(onSubmit, onInvalid)} method="post" className="bg-white rounded-lg shadow-sm border border-gray-200 p-8" noValidate>
          {submitError && (
            <div className="mb-6 rounded-lg border border-red-200 bg-red-50 p-4 text-red-700">
              {submitError}
            </div>
          )}
          {stepError && (
            <div
              role="alert"
              className="mb-6 rounded-lg border border-red-200 bg-red-50 p-4 text-red-700"
            >
              {stepError}
            </div>
          )}

          {/* Step 1: Speaker Info */}
          {step === 1 && (
            <div className="space-y-6">
              <h2 className="text-2xl font-bold text-gray-900">Speaker Information</h2>

              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                <div>
                  <label htmlFor="cfp-first-name" className="block text-sm font-medium text-gray-700 mb-1">
                    First Name *
                  </label>
                  <input
                    {...register('firstName')}
                    id="cfp-first-name"
                    name="firstName"
                    type="text"
                    required
                    aria-required="true"
                    autoComplete="given-name"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="John"
                  />
                  {errors.firstName && (
                    <p className="text-sm text-red-600 mt-1">
                      {errors.firstName.message}
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="cfp-last-name" className="block text-sm font-medium text-gray-700 mb-1">
                    Last Name *
                  </label>
                  <input
                    {...register('lastName')}
                    id="cfp-last-name"
                    name="lastName"
                    type="text"
                    required
                    aria-required="true"
                    autoComplete="family-name"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="Doe"
                  />
                  {errors.lastName && (
                    <p className="text-sm text-red-600 mt-1">
                      {errors.lastName.message}
                    </p>
                  )}
                </div>
              </div>

              <div>
                <label htmlFor="cfp-email" className="block text-sm font-medium text-gray-700 mb-1">
                  Email Address *
                </label>
                <input
                  {...register('email')}
                  id="cfp-email"
                  name="email"
                  type="email"
                  required
                  aria-required="true"
                  autoComplete="email"
                  className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                  placeholder="john@example.com"
                />
                {errors.email && (
                  <p className="text-sm text-red-600 mt-1">
                    {errors.email.message}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="cfp-bio" className="block text-sm font-medium text-gray-700 mb-1">
                  Bio (50+ characters) *
                </label>
                <textarea
                  {...register('bio')}
                  id="cfp-bio"
                  name="bio"
                  required
                  aria-required="true"
                  minLength={50}
                  rows={4}
                  className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                  placeholder="Tell us about yourself, your experience, and expertise..."
                />
                {errors.bio && (
                  <p className="text-sm text-red-600 mt-1">
                    {errors.bio.message}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                <div>
                  <label htmlFor="cfp-organization" className="block text-sm font-medium text-gray-700 mb-1">
                    Organization *
                  </label>
                  <input
                    {...register('organization')}
                    id="cfp-organization"
                    name="organization"
                    required
                    aria-required="true"
                    type="text"
                    autoComplete="organization"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="Your Company"
                  />
                  <FieldError errors={errors} name="organization" />
                </div>

                <div>
                  <label htmlFor="cfp-job-title" className="block text-sm font-medium text-gray-700 mb-1">
                    Job Title *
                  </label>
                  <input
                    {...register('jobTitle')}
                    id="cfp-job-title"
                    name="jobTitle"
                    required
                    aria-required="true"
                    type="text"
                    autoComplete="organization-title"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="Senior Engineer"
                  />
                  <FieldError errors={errors} name="jobTitle" />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                <div>
                  <label htmlFor="cfp-linkedin" className="block text-sm font-medium text-gray-700 mb-1">
                    LinkedIn URL *
                  </label>
                  <input
                    {...register('linkedinUrl')}
                    id="cfp-linkedin"
                    name="linkedinUrl"
                    required
                    aria-required="true"
                    type="url"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="https://linkedin.com/in/..."
                  />
                  <FieldError errors={errors} name="linkedinUrl" />
                </div>

                <div>
                  <label htmlFor="cfp-x-handle" className="block text-sm font-medium text-gray-700 mb-1">
                    X Handle
                  </label>
                  <input
                    {...register('xHandle')}
                    id="cfp-x-handle"
                    name="xHandle"
                    type="text"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="@yourhandle"
                  />
                  <FieldError errors={errors} name="xHandle" />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                <div>
                  <label htmlFor="cfp-website" className="block text-sm font-medium text-gray-700 mb-1">
                    Website URL
                  </label>
                  <input
                    {...register('websiteUrl')}
                    id="cfp-website"
                    name="websiteUrl"
                    type="url"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="https://yourwebsite.com"
                  />
                  <FieldError errors={errors} name="websiteUrl" />
                </div>

                <div>
                  <label htmlFor="cfp-youtube" className="block text-sm font-medium text-gray-700 mb-1">
                    YouTube URL
                  </label>
                  <input
                    {...register('youtubeUrl')}
                    id="cfp-youtube"
                    name="youtubeUrl"
                    type="url"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="https://youtube.com/@yourchannel"
                  />
                  <FieldError errors={errors} name="youtubeUrl" />
                </div>
              </div>

              <fieldset>
                <legend className="block text-sm font-medium text-gray-700 mb-1">
                  Headshot *
                </legend>
                <p className="mb-2 text-sm text-gray-600">
                  Upload a headshot, or paste a link. One of the two is required.
                </p>
                {photoPreview ? (
                  <div className="mb-3 h-20 w-20 overflow-hidden rounded-full border border-gray-200 bg-gray-50">
                    {/* eslint-disable-next-line @next/next/no-img-element -- remote host varies (UploadThing or a pasted https URL) */}
                    <img
                      src={photoPreview}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  </div>
                ) : null}
                <div
                  className={
                    isSubmitting
                      ? 'pointer-events-none opacity-50'
                      : '[&_label]:cursor-pointer'
                  }
                  aria-disabled={isSubmitting || undefined}
                >
                  <UploadButton
                    endpoint="speakerHeadshot"
                    onClientUploadComplete={(res) => {
                      try {
                        const rejectionMessage = extractUploadRejectionMessage(res);
                        if (rejectionMessage) {
                          toast.error(rejectionMessage);
                          return;
                        }
                        const first = res?.[0];
                        const serverData = first?.serverData as
                          | { ok?: boolean; url?: string }
                          | undefined;
                        const url =
                          (serverData?.ok !== false && serverData?.url) ||
                          first?.ufsUrl ||
                          first?.url;
                        if (!url || typeof url !== 'string') {
                          toast.error('Upload completed but no URL was returned');
                          return;
                        }
                        setValue('photoUrl', url, { shouldValidate: true });
                        toast.success('Headshot uploaded');
                      } catch {
                        toast.error(
                          'Could not save your headshot. Check your connection and try again.'
                        );
                      }
                    }}
                    onUploadError={(uploadError) => {
                      toast.error(uploadError.message || 'Upload failed');
                    }}
                    appearance={{
                      button:
                        'ut-ready:bg-nebula-500 ut-uploading:bg-nebula-600 text-sm font-semibold text-white rounded-lg px-4 py-2 border border-transparent hover:bg-nebula-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2',
                      allowedContent: 'text-xs text-gray-500',
                      container: 'flex flex-col items-start gap-1',
                    }}
                    content={{
                      button({ ready, isUploading }) {
                        if (isUploading) return 'Uploading…';
                        if (ready) return 'Upload a headshot';
                        return 'Preparing…';
                      },
                      allowedContent: 'PNG, JPG, or WebP · max 4MB',
                    }}
                  />
                </div>
                <label htmlFor="cfp-photo" className="mt-3 block text-sm font-medium text-gray-700 mb-1">
                  or paste a link
                </label>
                <input
                  {...register('photoUrl')}
                  id="cfp-photo"
                  name="photoUrl"
                  aria-required="true"
                  type="url"
                  className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                  placeholder="https://yoursite.com/photo.jpg"
                />
                <FieldError errors={errors} name="photoUrl" />
              </fieldset>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => void goToStep(2)}
                  className="inline-flex items-center gap-2 rounded-lg bg-nebula-500 px-6 py-3 font-semibold text-white hover:bg-nebula-600 transition-colors"
                >
                  Next
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {/* Step 2: Talk Details */}
          {step === 2 && (
            <div className="space-y-6">
              <h2 className="text-2xl font-bold text-gray-900">Talk Details</h2>

              <div>
                <label htmlFor="cfp-talk-title" className="block text-sm font-medium text-gray-700 mb-1">
                  Talk Title *
                </label>
                <input
                  {...register('talkTitle')}
                  id="cfp-talk-title"
                  name="talkTitle"
                  type="text"
                  required
                  aria-required="true"
                  className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                  placeholder="Your Compelling Talk Title"
                />
                {errors.talkTitle && (
                  <p className="text-sm text-red-600 mt-1">
                    {errors.talkTitle.message}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="cfp-talk-abstract" className="block text-sm font-medium text-gray-700 mb-1">
                  Abstract (100+ characters) *
                </label>
                <textarea
                  {...register('talkAbstract')}
                  id="cfp-talk-abstract"
                  name="talkAbstract"
                  required
                  aria-required="true"
                  minLength={100}
                  rows={5}
                  className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                  placeholder="Describe your talk, what attendees will learn, and why it matters..."
                />
                {errors.talkAbstract && (
                  <p className="text-sm text-red-600 mt-1">
                    {errors.talkAbstract.message}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                <div>
                  <label htmlFor="cfp-talk-format" className="block text-sm font-medium text-gray-700 mb-1">
                    Talk Format *
                  </label>
                  <select
                    {...register('talkFormat')}
                    id="cfp-talk-format"
                    name="talkFormat"
                    required
                    aria-required="true"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 focus:border-nebula-500 focus:ring-nebula-500"
                  >
                    <option value="">Select a format</option>
                    <option value="SESSION">Session (30-45 min)</option>
                    <option value="KEYNOTE">Keynote (45-60 min)</option>
                    <option value="WORKSHOP">Workshop (60-90 min)</option>
                    <option value="LIGHTNING">Lightning Talk (5-10 min)</option>
                    <option value="PANEL">Panel Discussion</option>
                  </select>
                  {errors.talkFormat && (
                    <p className="text-sm text-red-600 mt-1">
                      {errors.talkFormat.message}
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="cfp-talk-level" className="block text-sm font-medium text-gray-700 mb-1">
                    Experience Level *
                  </label>
                  <select
                    {...register('talkLevel')}
                    id="cfp-talk-level"
                    name="talkLevel"
                    required
                    aria-required="true"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 focus:border-nebula-500 focus:ring-nebula-500"
                  >
                    <option value="">Select a level</option>
                    <option value="BEGINNER">Beginner</option>
                    <option value="INTERMEDIATE">Intermediate</option>
                    <option value="ADVANCED">Advanced</option>
                    <option value="ALL_LEVELS">All Levels</option>
                  </select>
                  {errors.talkLevel && (
                    <p className="text-sm text-red-600 mt-1">
                      {errors.talkLevel.message}
                    </p>
                  )}
                </div>
              </div>

              {event.tracks.length > 0 && (
                <div>
                  <label htmlFor="cfp-track" className="block text-sm font-medium text-gray-700 mb-1">
                    Preferred Track
                  </label>
                  <select
                    {...register('trackPreference')}
                    id="cfp-track"
                    name="trackPreference"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 focus:border-nebula-500 focus:ring-nebula-500"
                  >
                    <option value="">No preference</option>
                    {event.tracks.map((track) => (
                      <option key={track.id} value={track.id}>
                        {track.name}
                      </option>
                    ))}
                  </select>
                  <FieldError errors={errors} name="trackPreference" />
                </div>
              )}

              <CfpCoPresentersField control={control} register={register} errors={errors} />

              <div>
                <label htmlFor="cfp-speaker-notes" className="block text-sm font-medium text-gray-700 mb-1">
                  Speaker Notes
                </label>
                <textarea
                  {...register('speakerNotes')}
                  id="cfp-speaker-notes"
                  name="speakerNotes"
                  rows={3}
                  className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                  placeholder="Any additional notes for reviewers..."
                />
                <FieldError errors={errors} name="speakerNotes" />
              </div>

              <fieldset className="rounded-lg border border-gray-200 bg-gray-50/80 p-4">
                <legend className="px-1 text-sm font-semibold text-gray-900">
                  Past talks (optional)
                </legend>
                <p className="mb-3 text-sm text-gray-600">
                  Links to a prior recording or slides help reviewers. First-time
                  speakers are welcome — check the box below if this is new ground.
                </p>
                <label className="mb-4 flex items-start gap-2 text-sm text-gray-700">
                  <input
                    type="checkbox"
                    checked={firstTimeSpeaker}
                    onChange={(e) => setPastTalksHidden(e.target.checked)}
                    className="mt-0.5 rounded border-gray-300"
                  />
                  <span>
                    I haven&apos;t spoken before — please treat me as a new speaker
                    (not a gap in experience).
                  </span>
                </label>
                {!firstTimeSpeaker && (
                  <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                    <div>
                      <label htmlFor="cfp-video" className="block text-sm font-medium text-gray-700 mb-1">
                        Past talk recording URL
                      </label>
                      <input
                        {...register('videoUrl')}
                        id="cfp-video"
                        name="videoUrl"
                        type="url"
                        className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                        placeholder="https://youtube.com/..."
                      />
                      {errors.videoUrl && (
                        <p className="text-sm text-red-600 mt-1">
                          {errors.videoUrl.message}
                        </p>
                      )}
                    </div>
                    <div>
                      <label htmlFor="cfp-slides" className="block text-sm font-medium text-gray-700 mb-1">
                        Past slides URL
                      </label>
                      <input
                        {...register('slidesUrl')}
                        id="cfp-slides"
                        name="slidesUrl"
                        type="url"
                        className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                        placeholder="https://..."
                      />
                      {errors.slidesUrl && (
                        <p className="text-sm text-red-600 mt-1">
                          {errors.slidesUrl.message}
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </fieldset>

              <div className="flex justify-between">
                <button
                  type="button"
                  onClick={() => void goToStep(1)}
                  className="rounded-lg border-2 border-gray-300 px-6 py-3 font-semibold text-gray-700 hover:bg-gray-50 transition-colors"
                >
                  Back
                </button>
                <button
                  type="button"
                  onClick={() => void goToStep(3)}
                  className="inline-flex items-center gap-2 rounded-lg bg-nebula-500 px-6 py-3 font-semibold text-white hover:bg-nebula-600 transition-colors"
                >
                  Next
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {/* Step 3: Logistics */}
          {step === 3 && (
            <div className="space-y-6">
              <h2 className="text-2xl font-bold text-gray-900">Logistics & Final Details</h2>

              <div>
                <label htmlFor="cfp-travel-needs" className="flex items-center gap-3 cursor-pointer">
                  <input
                    {...register('travelNeeds')}
                    id="cfp-travel-needs"
                    name="travelNeeds"
                    type="checkbox"
                    className="h-4 w-4 rounded border-gray-300 text-nebula-600 focus:ring-nebula-500"
                  />
                  <span className="text-sm font-medium text-gray-700">
                    I require travel assistance
                  </span>
                </label>
              </div>

              {travelNeeds && (
                <div>
                  <label htmlFor="cfp-travel-details" className="block text-sm font-medium text-gray-700 mb-1">
                    Travel Details
                  </label>
                  <textarea
                    {...register('travelDetails')}
                    id="cfp-travel-details"
                    name="travelDetails"
                    rows={3}
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="Tell us about your travel needs..."
                  />
                  <FieldError errors={errors} name="travelDetails" />
                </div>
              )}

              <div>
                <label htmlFor="cfp-av-needs" className="block text-sm font-medium text-gray-700 mb-1">
                  AV/Equipment Needs
                </label>
                <textarea
                  {...register('avNeeds')}
                  id="cfp-av-needs"
                  name="avNeeds"
                  rows={3}
                  className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                  placeholder="List any special equipment or AV requirements..."
                />
                <FieldError errors={errors} name="avNeeds" />
              </div>

              <div>
                <label htmlFor="cfp-shirt-size" className="block text-sm font-medium text-gray-700 mb-1">
                  T-Shirt Size
                </label>
                <select
                  {...register('shirtSize')}
                  id="cfp-shirt-size"
                  name="shirtSize"
                  className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 focus:border-nebula-500 focus:ring-nebula-500"
                >
                  <option value="">Select size</option>
                  <option value="XS">Extra Small</option>
                  <option value="S">Small</option>
                  <option value="M">Medium</option>
                  <option value="L">Large</option>
                  <option value="XL">Extra Large</option>
                  <option value="XXL">2X Large</option>
                </select>
                <FieldError errors={errors} name="shirtSize" />
              </div>

              <fieldset className="rounded-lg border border-gray-200 bg-gray-50/80 p-4">
                <legend className="px-1 text-sm font-semibold text-gray-900">
                  Recording &amp; photo release *
                </legend>
                <label
                  htmlFor="cfp-recording-release"
                  className="flex items-start gap-3 cursor-pointer text-sm text-gray-700"
                >
                  <input
                    {...register('recordingRelease')}
                    id="cfp-recording-release"
                    name="recordingRelease"
                    type="checkbox"
                    required
                    aria-required="true"
                    className="mt-0.5 h-4 w-4 rounded border-gray-300 text-nebula-600 focus:ring-nebula-500"
                  />
                  <span>
                    I grant {event.name} and its organizers permission to
                    photograph and/or record me as a speaker, and to use those
                    photos, audio, and video for event coverage, promotion,
                    education, and archival purposes. This release is required
                    to submit a proposal.
                  </span>
                </label>
                {errors.recordingRelease && (
                  <p className="text-sm text-red-600 mt-1">
                    {errors.recordingRelease.message}
                  </p>
                )}
              </fieldset>

              <div className="rounded-lg bg-nebula-50 border border-nebula-200 p-4">
                <h3 className="font-semibold text-nebula-900 mb-2">Proposal Summary</h3>
                <dl className="space-y-1 text-sm text-nebula-800">
                  <div className="flex justify-between">
                    <dt className="font-medium">Title:</dt>
                    <dd>{talkTitle || '(Not provided)'}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="font-medium">Format:</dt>
                    <dd>{talkFormat || '(Not selected)'}</dd>
                  </div>
                </dl>
              </div>

              <p className="text-sm text-gray-600">
                By submitting, you agree to receive speaker-program email about {event.name}.
              </p>

              <div className="flex justify-between">
                <button
                  type="button"
                  onClick={() => void goToStep(2)}
                  className="rounded-lg border-2 border-gray-300 px-6 py-3 font-semibold text-gray-700 hover:bg-gray-50 transition-colors"
                >
                  Back
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-2 rounded-lg bg-rocket-500 px-6 py-3 font-semibold text-white hover:bg-rocket-600 transition-colors disabled:bg-gray-400 disabled:cursor-not-allowed"
                >
                  {isSubmitting ? 'Submitting...' : 'Submit Proposal'}
                </button>
              </div>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
