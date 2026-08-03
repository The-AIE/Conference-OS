'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { submitMediaRegistration } from '../actions';
import {
  mediaRegistrationFormSchema,
  type MediaRegistrationFormData,
} from '@/lib/media-registration';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';

const inputClass =
  'w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white placeholder-slate-500 dark:placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-nebula-500';

const labelClass =
  'mb-1 flex items-center gap-1.5 text-sm font-medium text-slate-900 dark:text-white';

export default function MediaApplyForm({ eventSlug }: { eventSlug: string }) {
  const router = useRouter();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<MediaRegistrationFormData>({
    resolver: zodResolver(mediaRegistrationFormSchema),
    mode: 'onBlur',
  });

  // Wires each field's validation error into the accessibility tree
  // (#791 round 2 MEDIUM finding — errors previously rendered visually but
  // were never announced or connected via aria-invalid/error ids).
  const fieldErrorId = (field: string) => `media-${field}-error`;
  const describedBy = (
    fieldKey: string,
    field: keyof MediaRegistrationFormData
  ) => {
    const ids = [fieldHelpDescribedById(fieldKey)];
    if (errors[field]) ids.push(fieldErrorId(field));
    return ids.join(' ');
  };

  const onSubmit = async (data: MediaRegistrationFormData) => {
    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const result = await submitMediaRegistration(eventSlug, data);

      if (result.success && result.applicationId) {
        // emailSent flows through as a non-PII boolean so the confirmation
        // page never claims delivery succeeded when it didn't (#791 round 2
        // HIGH finding — sendEmail() failures were previously ignored).
        const params = new URLSearchParams({ id: result.applicationId });
        if (result.emailSent === false) {
          params.set('emailSent', '0');
        }
        router.push(`/events/${eventSlug}/media/confirm?${params.toString()}`);
      } else if (result.success) {
        // Honeypot path — pretend success without a real application id.
        router.push(`/events/${eventSlug}/media/confirm`);
      } else {
        setSubmitError(
          result.error || 'Failed to submit application. Please try again.'
        );
      }
    } catch {
      setSubmitError('An unexpected error occurred. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white dark:from-slate-950 dark:to-slate-900 py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-2xl mx-auto">
        <div className="bg-white dark:bg-slate-800 rounded-lg shadow-lg p-8 border border-slate-200 dark:border-slate-700">
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white mb-2">
            Media credentials application
          </h1>
          <p className="text-slate-600 dark:text-slate-400 mb-8">
            Apply for press or media access. We will email you when your request
            is reviewed.
          </p>

          {submitError ? (
            <div
              className="mb-6 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-900 rounded-lg"
              role="alert"
              aria-live="assertive"
            >
              <p className="text-red-700 dark:text-red-200 text-sm font-medium">
                {submitError}
              </p>
            </div>
          ) : null}

          <form onSubmit={handleSubmit(onSubmit)} className="space-y-6" noValidate>
            {/* Honeypot — hidden from humans (#499) */}
            <div
              className="absolute -left-[9999px] h-0 w-0 overflow-hidden opacity-0"
              aria-hidden="true"
            >
              <label htmlFor="media-website">Website</label>
              <input
                {...register('website')}
                type="text"
                id="media-website"
                name="website"
                tabIndex={-1}
                autoComplete="off"
              />
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="media-firstName" className={labelClass}>
                  First name *
                  <FieldHelp fieldKey="media.firstName" label="First name" />
                </label>
                <input
                  {...register('firstName')}
                  type="text"
                  id="media-firstName"
                  name="firstName"
                  required
                  aria-required="true"
                  autoComplete="given-name"
                  aria-invalid={errors.firstName ? true : undefined}
                  aria-describedby={describedBy('media.firstName', 'firstName')}
                  className={inputClass}
                  placeholder="Jordan"
                />
                {errors.firstName ? (
                  <p
                    id={fieldErrorId('firstName')}
                    role="alert"
                    className="mt-1 text-sm text-red-600 dark:text-red-400"
                  >
                    {errors.firstName.message}
                  </p>
                ) : null}
              </div>
              <div>
                <label htmlFor="media-lastName" className={labelClass}>
                  Last name *
                  <FieldHelp fieldKey="media.lastName" label="Last name" />
                </label>
                <input
                  {...register('lastName')}
                  type="text"
                  id="media-lastName"
                  name="lastName"
                  required
                  aria-required="true"
                  autoComplete="family-name"
                  aria-invalid={errors.lastName ? true : undefined}
                  aria-describedby={describedBy('media.lastName', 'lastName')}
                  className={inputClass}
                  placeholder="Lee"
                />
                {errors.lastName ? (
                  <p
                    id={fieldErrorId('lastName')}
                    role="alert"
                    className="mt-1 text-sm text-red-600 dark:text-red-400"
                  >
                    {errors.lastName.message}
                  </p>
                ) : null}
              </div>
            </div>

            <div>
              <label htmlFor="media-email" className={labelClass}>
                Email *
                <FieldHelp fieldKey="media.email" label="Email" />
              </label>
              <input
                {...register('email')}
                type="email"
                id="media-email"
                name="email"
                required
                aria-required="true"
                autoComplete="email"
                aria-invalid={errors.email ? true : undefined}
                aria-describedby={describedBy('media.email', 'email')}
                className={inputClass}
                placeholder="you@outlet.example"
              />
              {errors.email ? (
                <p
                  id={fieldErrorId('email')}
                  role="alert"
                  className="mt-1 text-sm text-red-600 dark:text-red-400"
                >
                  {errors.email.message}
                </p>
              ) : null}
            </div>

            <div>
              <label htmlFor="media-outlet" className={labelClass}>
                Outlet *
                <FieldHelp fieldKey="media.outlet" label="Outlet" />
              </label>
              <input
                {...register('outlet')}
                type="text"
                id="media-outlet"
                name="outlet"
                required
                aria-required="true"
                autoComplete="organization"
                aria-invalid={errors.outlet ? true : undefined}
                aria-describedby={describedBy('media.outlet', 'outlet')}
                className={inputClass}
                placeholder="Publication or network"
              />
              {errors.outlet ? (
                <p
                  id={fieldErrorId('outlet')}
                  role="alert"
                  className="mt-1 text-sm text-red-600 dark:text-red-400"
                >
                  {errors.outlet.message}
                </p>
              ) : null}
            </div>

            <div>
              <label htmlFor="media-roleTitle" className={labelClass}>
                Role / title *
                <FieldHelp fieldKey="media.roleTitle" label="Role / title" />
              </label>
              <input
                {...register('roleTitle')}
                type="text"
                id="media-roleTitle"
                name="roleTitle"
                required
                aria-required="true"
                autoComplete="organization-title"
                aria-invalid={errors.roleTitle ? true : undefined}
                aria-describedby={describedBy('media.roleTitle', 'roleTitle')}
                className={inputClass}
                placeholder="Reporter, editor, producer…"
              />
              {errors.roleTitle ? (
                <p
                  id={fieldErrorId('roleTitle')}
                  role="alert"
                  className="mt-1 text-sm text-red-600 dark:text-red-400"
                >
                  {errors.roleTitle.message}
                </p>
              ) : null}
            </div>

            <div>
              <label htmlFor="media-portfolioUrl" className={labelClass}>
                Portfolio or masthead URL
                <FieldHelp
                  fieldKey="media.portfolioUrl"
                  label="Portfolio or masthead URL"
                />
              </label>
              <input
                {...register('portfolioUrl')}
                type="url"
                id="media-portfolioUrl"
                name="portfolioUrl"
                aria-invalid={errors.portfolioUrl ? true : undefined}
                aria-describedby={describedBy(
                  'media.portfolioUrl',
                  'portfolioUrl'
                )}
                className={inputClass}
                placeholder="https://…"
              />
              {errors.portfolioUrl ? (
                <p
                  id={fieldErrorId('portfolioUrl')}
                  role="alert"
                  className="mt-1 text-sm text-red-600 dark:text-red-400"
                >
                  {errors.portfolioUrl.message}
                </p>
              ) : null}
            </div>

            <div>
              <label htmlFor="media-coverageIntent" className={labelClass}>
                What do you intend to cover? *
                <FieldHelp
                  fieldKey="media.coverageIntent"
                  label="What do you intend to cover?"
                />
              </label>
              <textarea
                {...register('coverageIntent')}
                id="media-coverageIntent"
                name="coverageIntent"
                required
                aria-required="true"
                minLength={20}
                maxLength={2000}
                rows={4}
                aria-invalid={errors.coverageIntent ? true : undefined}
                aria-describedby={describedBy(
                  'media.coverageIntent',
                  'coverageIntent'
                )}
                className={inputClass}
                placeholder="Keynotes, product announcements, a specific beat…"
              />
              {errors.coverageIntent ? (
                <p
                  id={fieldErrorId('coverageIntent')}
                  role="alert"
                  className="mt-1 text-sm text-red-600 dark:text-red-400"
                >
                  {errors.coverageIntent.message}
                </p>
              ) : null}
            </div>

            <div>
              <label htmlFor="media-datesAttending" className={labelClass}>
                Dates attending *
                <FieldHelp
                  fieldKey="media.datesAttending"
                  label="Dates attending"
                />
              </label>
              <input
                {...register('datesAttending')}
                type="text"
                id="media-datesAttending"
                name="datesAttending"
                required
                aria-required="true"
                aria-invalid={errors.datesAttending ? true : undefined}
                aria-describedby={describedBy(
                  'media.datesAttending',
                  'datesAttending'
                )}
                className={inputClass}
                placeholder="e.g. Day 1 only, or Oct 12–14"
              />
              {errors.datesAttending ? (
                <p
                  id={fieldErrorId('datesAttending')}
                  role="alert"
                  className="mt-1 text-sm text-red-600 dark:text-red-400"
                >
                  {errors.datesAttending.message}
                </p>
              ) : null}
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full bg-nebula-500 hover:bg-nebula-600 disabled:bg-slate-400 dark:bg-nebula-500 dark:hover:bg-nebula-500 dark:disabled:bg-slate-600 text-white font-semibold py-3 px-6 rounded-lg transition-colors focus:outline-none focus:ring-2 focus:ring-nebula-500 focus:ring-offset-2 dark:focus:ring-offset-slate-800"
            >
              {isSubmitting ? 'Submitting…' : 'Submit application'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
