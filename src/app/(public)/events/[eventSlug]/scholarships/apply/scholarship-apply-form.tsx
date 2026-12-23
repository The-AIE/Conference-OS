'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { submitScholarshipApplication } from '../actions';
import { httpUrlOrEmptySchema } from '@/lib/url-validation';
import { SELF_ID_FIELD_META } from '@/lib/scholarship-self-id';
import {
  SCHOLARSHIP_LOCATION_CODES,
  SCHOLARSHIP_LOCATION_OPTIONS,
} from '@/lib/scholarship-location';

const scholarshipFormSchema = z.object({
  firstName: z.string().min(2, 'First name must be at least 2 characters'),
  lastName: z.string().min(2, 'Last name must be at least 2 characters'),
  email: z.string().email('Please enter a valid email address'),
  phone: z.string().regex(/^\+?[1-9]\d{1,14}$/, 'Please enter a valid phone number'),
  organization: z.string().min(1, 'Organization is required'),
  homeState: z.enum(SCHOLARSHIP_LOCATION_CODES, {
    message: 'Please choose the state or country where you live',
  }),
  category: z.enum([
    'UNDERREPRESENTED_IN_TECH',
    'VETERAN',
    'MILITARY_FAMILY',
    'STUDENT',
    'CAREER_TRANSITION',
    'NONPROFIT_PARTNER',
  ]),
  categoryDetail: z.string().optional(),
  careerSituation: z
    .string()
    .min(50, 'Please provide at least 50 characters')
    .max(1000, 'Please keep this under 1000 characters'),
  whyAttending: z
    .string()
    .min(50, 'Please provide at least 50 characters')
    .max(1000, 'Please keep this under 1000 characters'),
  linkedinUrl: httpUrlOrEmptySchema('LinkedIn URL'),
  xHandle: z.string().optional(),
  referredBy: z.string().optional(),
  // Keep self-identification and employment fields optional.
  selfIdGender: z.string().optional(),
  selfIdRaceEthnicity: z.string().optional(),
  selfIdDisability: z.string().optional(),
  employmentStatus: z.string().optional(),
  // Keep the honeypot available to bots but hidden from human applicants.
  website: z.string().optional(),
});

type ScholarshipFormData = z.infer<typeof scholarshipFormSchema>;

const CATEGORIES = [
  { value: 'UNDERREPRESENTED_IN_TECH', label: 'Underrepresented in Tech' },
  { value: 'VETERAN', label: 'Veteran' },
  { value: 'MILITARY_FAMILY', label: 'Military Family' },
  { value: 'STUDENT', label: 'Student' },
  { value: 'CAREER_TRANSITION', label: 'Career Transition' },
  { value: 'NONPROFIT_PARTNER', label: 'Nonprofit Partner' },
];

export default function ScholarshipApplyForm({
  eventSlug,
}: {
  eventSlug: string;
}) {
  const router = useRouter();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors },
    watch,
  } = useForm<ScholarshipFormData>({
    resolver: zodResolver(scholarshipFormSchema),
    mode: 'onBlur',
  });

  const selectedCategory = watch('category');

  const onSubmit = async (data: ScholarshipFormData) => {
    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const result = await submitScholarshipApplication(eventSlug, data);

      if (result.success && result.applicationId) {
        router.push(
          `/events/${eventSlug}/scholarships/confirm?id=${encodeURIComponent(result.applicationId)}`
        );
      } else if (result.success) {
        // Fallback: never show confirm without submission context.
        router.push(`/events/${eventSlug}/scholarships/apply`);
      } else {
        setSubmitError(result.error || 'Failed to submit application. Please try again.');
      }
    } catch (_error) {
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
            Scholarship Application
          </h1>
          <p className="text-slate-600 dark:text-slate-400 mb-8">
            Thank you for your interest! Please fill out the form below.
          </p>

          {submitError && (
            <div className="mb-6 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-900 rounded-lg">
              <p className="text-red-700 dark:text-red-200 text-sm font-medium">{submitError}</p>
            </div>
          )}

          <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
            {/*
             * Hide the honeypot from human applicants and assistive technology while leaving it available to
             * bots.
             */}
            <div
              className="absolute -left-[9999px] h-0 w-0 overflow-hidden opacity-0"
              aria-hidden="true"
            >
              <label htmlFor="website">Website</label>
              <input
                {...register('website')}
                type="text"
                id="website"
                name="website"
                tabIndex={-1}
                autoComplete="off"
              />
            </div>

            {/* Name Row */}
            <div className="grid md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="firstName" className="block text-sm font-medium text-slate-900 dark:text-white mb-1">
                  First Name *
                </label>
                <input
                  {...register('firstName')}
                  type="text"
                  id="firstName"
                  name="firstName"
                  required
                  aria-required="true"
                  autoComplete="given-name"
                  className="w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white placeholder-slate-500 dark:placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-nebula-500"
                  placeholder="John"
                />
                {errors.firstName && (
                  <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.firstName.message}</p>
                )}
              </div>
              <div>
                <label htmlFor="lastName" className="block text-sm font-medium text-slate-900 dark:text-white mb-1">
                  Last Name *
                </label>
                <input
                  {...register('lastName')}
                  type="text"
                  id="lastName"
                  name="lastName"
                  required
                  aria-required="true"
                  autoComplete="family-name"
                  className="w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white placeholder-slate-500 dark:placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-nebula-500"
                  placeholder="Doe"
                />
                {errors.lastName && (
                  <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.lastName.message}</p>
                )}
              </div>
            </div>

            {/* Email */}
            <div>
              <label htmlFor="email" className="block text-sm font-medium text-slate-900 dark:text-white mb-1">
                Email *
              </label>
              <input
                {...register('email')}
                type="email"
                id="email"
                name="email"
                required
                aria-required="true"
                autoComplete="email"
                className="w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white placeholder-slate-500 dark:placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-nebula-500"
                placeholder="john@example.com"
              />
              {errors.email && (
                <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.email.message}</p>
              )}
            </div>

            {/* Phone */}
            <div>
              <label htmlFor="phone" className="block text-sm font-medium text-slate-900 dark:text-white mb-1">
                Phone *
              </label>
              <input
                {...register('phone')}
                type="tel"
                id="phone"
                name="phone"
                required
                aria-required="true"
                autoComplete="tel"
                className="w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white placeholder-slate-500 dark:placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-nebula-500"
                placeholder="+1 (555) 123-4567"
              />
              {errors.phone && (
                <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.phone.message}</p>
              )}
            </div>

            {/* Organization */}
            <div>
              <label htmlFor="organization" className="block text-sm font-medium text-slate-900 dark:text-white mb-1">
                Organization / Company *
              </label>
              <input
                {...register('organization')}
                type="text"
                id="organization"
                name="organization"
                required
                aria-required="true"
                autoComplete="organization"
                className="w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white placeholder-slate-500 dark:placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-nebula-500"
                placeholder="Your organization"
              />
              {errors.organization && (
                <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.organization.message}</p>
              )}
            </div>

            {/* Where the applicant lives */}
            <div>
              <label htmlFor="homeState" className="block text-sm font-medium text-slate-900 dark:text-white mb-1">
                Where do you live? *
              </label>
              <select
                {...register('homeState')}
                id="homeState"
                name="homeState"
                required
                aria-required="true"
                defaultValue=""
                className="w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-nebula-500"
              >
                <option value="" disabled>
                  Choose your state, or outside the United States
                </option>
                {SCHOLARSHIP_LOCATION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {errors.homeState && (
                <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.homeState.message}</p>
              )}
            </div>

            {/* Category */}
            <div>
              <label htmlFor="category" className="block text-sm font-medium text-slate-900 dark:text-white mb-1">
                Scholarship Category *
              </label>
              <select
                {...register('category')}
                id="category"
                name="category"
                required
                aria-required="true"
                className="w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white placeholder-slate-500 dark:placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-nebula-500"
              >
                <option value="">Select a category</option>
                {CATEGORIES.map((cat) => (
                  <option key={cat.value} value={cat.value}>
                    {cat.label}
                  </option>
                ))}
              </select>
              {errors.category && (
                <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.category.message}</p>
              )}
            </div>

            {/* Category Detail (Optional) */}
            {selectedCategory && (
              <div>
                <label htmlFor="categoryDetail" className="block text-sm font-medium text-slate-900 dark:text-white mb-1">
                  Additional Details
                </label>
                <input
                  {...register('categoryDetail')}
                  type="text"
                  id="categoryDetail"
                  className="w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white placeholder-slate-500 dark:placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-nebula-500"
                  placeholder="e.g., Junior at University of X, or Software Engineer with 2 years experience"
                />
              </div>
            )}

            {/* Career Situation */}
            <div>
              <label htmlFor="careerSituation" className="block text-sm font-medium text-slate-900 dark:text-white mb-1">
                Tell us about your current career situation (50-1000 characters) *
              </label>
              <textarea
                {...register('careerSituation')}
                id="careerSituation"
                name="careerSituation"
                required
                aria-required="true"
                minLength={50}
                maxLength={1000}
                rows={4}
                className="w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white placeholder-slate-500 dark:placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-nebula-500"
                placeholder="Describe your current role, experience level, and background..."
              />
              {errors.careerSituation && (
                <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.careerSituation.message}</p>
              )}
            </div>

            {/* Why Attending */}
            <div>
              <label htmlFor="whyAttending" className="block text-sm font-medium text-slate-900 dark:text-white mb-1">
                Why do you want to attend this conference? (50-1000 characters) *
              </label>
              <textarea
                {...register('whyAttending')}
                id="whyAttending"
                name="whyAttending"
                required
                aria-required="true"
                minLength={50}
                maxLength={1000}
                rows={4}
                className="w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white placeholder-slate-500 dark:placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-nebula-500"
                placeholder="What are you hoping to learn or achieve at this conference?"
              />
              {errors.whyAttending && (
                <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.whyAttending.message}</p>
              )}
            </div>

            {/* Social Media */}
            <div className="grid md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="linkedinUrl" className="block text-sm font-medium text-slate-900 dark:text-white mb-1">
                  LinkedIn URL (optional)
                </label>
                <input
                  {...register('linkedinUrl')}
                  type="url"
                  id="linkedinUrl"
                  className="w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white placeholder-slate-500 dark:placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-nebula-500"
                  placeholder="https://linkedin.com/in/your-profile"
                />
                {errors.linkedinUrl && (
                  <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.linkedinUrl.message}</p>
                )}
              </div>
              <div>
                <label htmlFor="xHandle" className="block text-sm font-medium text-slate-900 dark:text-white mb-1">
                  X Handle (optional)
                </label>
                <input
                  {...register('xHandle')}
                  type="text"
                  id="xHandle"
                  className="w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white placeholder-slate-500 dark:placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-nebula-500"
                  placeholder="@yourhandle"
                />
              </div>
            </div>

            {/* Referred By */}
            <div>
              <label htmlFor="referredBy" className="block text-sm font-medium text-slate-900 dark:text-white mb-1">
                How did you hear about this scholarship? (optional)
              </label>
              <input
                {...register('referredBy')}
                type="text"
                id="referredBy"
                className="w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white placeholder-slate-500 dark:placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-nebula-500"
                placeholder="e.g., Friend, Social Media, Newsletter, etc."
              />
            </div>

            {/* Collect optional self-identification and employment details for reporting only. */}
            <fieldset className="rounded-lg border border-slate-200 dark:border-slate-600 p-4 space-y-4">
              <legend className="px-1 text-sm font-semibold text-slate-900 dark:text-white">
                Optional demographics
              </legend>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Optional, for reporting only — does not affect your application.
                Each question includes a “Prefer not to say” choice.
              </p>
              {(
                [
                  'selfIdGender',
                  'selfIdRaceEthnicity',
                  'selfIdDisability',
                  'employmentStatus',
                ] as const
              ).map((fieldKey) => {
                const meta = SELF_ID_FIELD_META[fieldKey];
                return (
                  <div key={fieldKey}>
                    <label
                      htmlFor={fieldKey}
                      className="block text-sm font-medium text-slate-900 dark:text-white mb-1"
                    >
                      {meta.label}{' '}
                      <span className="font-normal text-slate-500 dark:text-slate-400">
                        (optional)
                      </span>
                    </label>
                    <p className="mb-1 text-xs text-slate-500 dark:text-slate-400">
                      {meta.note}
                    </p>
                    <select
                      {...register(fieldKey)}
                      id={fieldKey}
                      name={fieldKey}
                      className="w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-nebula-500"
                      defaultValue=""
                    >
                      <option value="">Skip this question</option>
                      {meta.options.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </fieldset>

            {/* Submit Button */}
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full bg-nebula-500 hover:bg-nebula-600 disabled:bg-slate-400 dark:bg-nebula-500 dark:hover:bg-nebula-500 dark:disabled:bg-slate-600 text-white font-semibold py-3 px-6 rounded-lg transition-colors focus:outline-none focus:ring-2 focus:ring-nebula-500 focus:ring-offset-2 dark:focus:ring-offset-slate-800"
            >
              {isSubmitting ? 'Submitting...' : 'Submit Application'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
