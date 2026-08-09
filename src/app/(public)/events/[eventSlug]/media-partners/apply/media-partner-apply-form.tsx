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
import { submitMediaPartnerApplication } from '../actions';
import {
  mediaPartnerApplicationFormSchema,
  type MediaPartnerApplicationFormData,
} from '@/lib/media-partner-application';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';

const inputClass =
  'w-full px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white placeholder-slate-500 dark:placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-nebula-500';

const labelClass =
  'mb-1 flex items-center gap-1.5 text-sm font-medium text-slate-900 dark:text-white';

type TierOption = {
  id: string;
  name: string;
  description: string | null;
};

export default function MediaPartnerApplyForm({
  eventSlug,
  eventName,
  tiers,
}: {
  eventSlug: string;
  eventName: string;
  tiers: TierOption[];
}) {
  const router = useRouter();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<MediaPartnerApplicationFormData>({
    resolver: zodResolver(mediaPartnerApplicationFormSchema),
    mode: 'onBlur',
    defaultValues: {
      tierId: tiers[0]?.id ?? '',
      ctaLabel: 'Learn more',
    },
  });

  const fieldErrorId = (field: string) => `mp-${field}-error`;
  const describedBy = (
    fieldKey: string,
    field: keyof MediaPartnerApplicationFormData
  ) => {
    const ids = [fieldHelpDescribedById(fieldKey)];
    if (errors[field]) ids.push(fieldErrorId(field));
    return ids.join(' ');
  };

  const onSubmit = async (data: MediaPartnerApplicationFormData) => {
    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const result = await submitMediaPartnerApplication(eventSlug, data);

      if (result.success && result.applicationId) {
        const params = new URLSearchParams({ id: result.applicationId });
        if (result.emailSent === false) {
          params.set('emailSent', '0');
        }
        router.push(
          `/events/${eventSlug}/media-partners/confirm?${params.toString()}`
        );
      } else if (result.success) {
        router.push(`/events/${eventSlug}/media-partners/confirm`);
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
            Become a media partner
          </h1>
          <p className="text-slate-600 dark:text-slate-400 mb-8">
            Partner with {eventName} in exchange for logo placement, thank-you
            recognition, and optional comp tickets or sponsored press
            credentials. We will email you when your request is reviewed.
          </p>

          {tiers.length === 0 ? (
            <p className="text-slate-600 dark:text-slate-400" role="alert">
              Media partner tiers are not available for this event yet. Please
              contact the organizer.
            </p>
          ) : null}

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

          <form
            onSubmit={handleSubmit(onSubmit)}
            className="space-y-6"
            noValidate
          >
            {/* Honeypot */}
            <div
              className="absolute -left-[9999px] h-0 w-0 overflow-hidden opacity-0"
              aria-hidden="true"
            >
              <label htmlFor="mp-companyUrl">Company URL</label>
              <input
                {...register('companyUrl')}
                type="text"
                id="mp-companyUrl"
                name="companyUrl"
                tabIndex={-1}
                autoComplete="off"
              />
            </div>

            <div>
              <label htmlFor="mp-orgName" className={labelClass}>
                Organization name *
                <FieldHelp
                  fieldKey="media-partner.orgName"
                  label="Organization name"
                />
              </label>
              <input
                {...register('orgName')}
                type="text"
                id="mp-orgName"
                name="orgName"
                required
                aria-required="true"
                autoComplete="organization"
                aria-invalid={errors.orgName ? true : undefined}
                aria-describedby={describedBy('media-partner.orgName', 'orgName')}
                className={inputClass}
                placeholder="Outlet Media Group"
              />
              {errors.orgName ? (
                <p
                  id={fieldErrorId('orgName')}
                  role="alert"
                  className="mt-1 text-sm text-red-600 dark:text-red-400"
                >
                  {errors.orgName.message}
                </p>
              ) : null}
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="mp-website" className={labelClass}>
                  Website
                  <FieldHelp
                    fieldKey="media-partner.website"
                    label="Website"
                  />
                </label>
                <input
                  {...register('website')}
                  type="url"
                  id="mp-website"
                  name="website"
                  aria-invalid={errors.website ? true : undefined}
                  aria-describedby={describedBy(
                    'media-partner.website',
                    'website'
                  )}
                  className={inputClass}
                  placeholder="https://example.com"
                />
                {errors.website ? (
                  <p
                    id={fieldErrorId('website')}
                    role="alert"
                    className="mt-1 text-sm text-red-600 dark:text-red-400"
                  >
                    {errors.website.message}
                  </p>
                ) : null}
              </div>
              <div>
                <label htmlFor="mp-logoUrl" className={labelClass}>
                  Logo URL
                  <FieldHelp
                    fieldKey="media-partner.logoUrl"
                    label="Logo URL"
                  />
                </label>
                <input
                  {...register('logoUrl')}
                  type="url"
                  id="mp-logoUrl"
                  name="logoUrl"
                  aria-invalid={errors.logoUrl ? true : undefined}
                  aria-describedby={describedBy(
                    'media-partner.logoUrl',
                    'logoUrl'
                  )}
                  className={inputClass}
                  placeholder="https://example.com/logo.png"
                />
                {errors.logoUrl ? (
                  <p
                    id={fieldErrorId('logoUrl')}
                    role="alert"
                    className="mt-1 text-sm text-red-600 dark:text-red-400"
                  >
                    {errors.logoUrl.message}
                  </p>
                ) : null}
              </div>
            </div>

            <div>
              <label htmlFor="mp-description" className={labelClass}>
                Description
                <FieldHelp
                  fieldKey="media-partner.description"
                  label="Description"
                />
              </label>
              <textarea
                {...register('description')}
                id="mp-description"
                name="description"
                rows={3}
                aria-invalid={errors.description ? true : undefined}
                aria-describedby={describedBy(
                  'media-partner.description',
                  'description'
                )}
                className={inputClass}
                placeholder="Short blurb for your public media-partner page"
              />
              {errors.description ? (
                <p
                  id={fieldErrorId('description')}
                  role="alert"
                  className="mt-1 text-sm text-red-600 dark:text-red-400"
                >
                  {errors.description.message}
                </p>
              ) : null}
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="mp-contactName" className={labelClass}>
                  Contact name *
                  <FieldHelp
                    fieldKey="media-partner.contactName"
                    label="Contact name"
                  />
                </label>
                <input
                  {...register('contactName')}
                  type="text"
                  id="mp-contactName"
                  name="contactName"
                  required
                  aria-required="true"
                  autoComplete="name"
                  aria-invalid={errors.contactName ? true : undefined}
                  aria-describedby={describedBy(
                    'media-partner.contactName',
                    'contactName'
                  )}
                  className={inputClass}
                />
                {errors.contactName ? (
                  <p
                    id={fieldErrorId('contactName')}
                    role="alert"
                    className="mt-1 text-sm text-red-600 dark:text-red-400"
                  >
                    {errors.contactName.message}
                  </p>
                ) : null}
              </div>
              <div>
                <label htmlFor="mp-contactEmail" className={labelClass}>
                  Contact email *
                  <FieldHelp
                    fieldKey="media-partner.contactEmail"
                    label="Contact email"
                  />
                </label>
                <input
                  {...register('contactEmail')}
                  type="email"
                  id="mp-contactEmail"
                  name="contactEmail"
                  required
                  aria-required="true"
                  autoComplete="email"
                  aria-invalid={errors.contactEmail ? true : undefined}
                  aria-describedby={describedBy(
                    'media-partner.contactEmail',
                    'contactEmail'
                  )}
                  className={inputClass}
                />
                {errors.contactEmail ? (
                  <p
                    id={fieldErrorId('contactEmail')}
                    role="alert"
                    className="mt-1 text-sm text-red-600 dark:text-red-400"
                  >
                    {errors.contactEmail.message}
                  </p>
                ) : null}
              </div>
            </div>

            <fieldset>
              <legend className={`${labelClass} mb-2`}>
                Partnership tier *
                <FieldHelp
                  fieldKey="media-partner.tierId"
                  label="Partnership tier"
                />
              </legend>
              <div className="space-y-3">
                {tiers.map((tier) => (
                  <label
                    key={tier.id}
                    className="flex items-start gap-3 rounded-lg border border-slate-200 dark:border-slate-600 p-3 cursor-pointer hover:border-nebula-500"
                  >
                    <input
                      {...register('tierId')}
                      type="radio"
                      value={tier.id}
                      className="mt-1"
                    />
                    <span>
                      <span className="block font-medium text-slate-900 dark:text-white">
                        {tier.name}
                      </span>
                      {tier.description ? (
                        <span className="block text-sm text-slate-600 dark:text-slate-400 mt-0.5">
                          {tier.description}
                        </span>
                      ) : null}
                    </span>
                  </label>
                ))}
              </div>
              {errors.tierId ? (
                <p
                  id={fieldErrorId('tierId')}
                  role="alert"
                  className="mt-1 text-sm text-red-600 dark:text-red-400"
                >
                  {errors.tierId.message}
                </p>
              ) : null}
            </fieldset>

            <div className="border-t border-slate-200 dark:border-slate-700 pt-6 space-y-4">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                Public call-to-action (optional)
              </h2>
              <div>
                <label htmlFor="mp-ctaTitle" className={labelClass}>
                  CTA title
                  <FieldHelp
                    fieldKey="media-partner.ctaTitle"
                    label="CTA title"
                  />
                </label>
                <input
                  {...register('ctaTitle')}
                  type="text"
                  id="mp-ctaTitle"
                  name="ctaTitle"
                  aria-describedby={describedBy(
                    'media-partner.ctaTitle',
                    'ctaTitle'
                  )}
                  className={inputClass}
                  placeholder="Subscribe to our newsletter"
                />
              </div>
              <div>
                <label htmlFor="mp-ctaUrl" className={labelClass}>
                  CTA URL
                  <FieldHelp fieldKey="media-partner.ctaUrl" label="CTA URL" />
                </label>
                <input
                  {...register('ctaUrl')}
                  type="url"
                  id="mp-ctaUrl"
                  name="ctaUrl"
                  aria-invalid={errors.ctaUrl ? true : undefined}
                  aria-describedby={describedBy(
                    'media-partner.ctaUrl',
                    'ctaUrl'
                  )}
                  className={inputClass}
                  placeholder="https://example.com/subscribe"
                />
                {errors.ctaUrl ? (
                  <p
                    id={fieldErrorId('ctaUrl')}
                    role="alert"
                    className="mt-1 text-sm text-red-600 dark:text-red-400"
                  >
                    {errors.ctaUrl.message}
                  </p>
                ) : null}
              </div>
              <div>
                <label htmlFor="mp-ctaLabel" className={labelClass}>
                  CTA button label
                  <FieldHelp
                    fieldKey="media-partner.ctaLabel"
                    label="CTA button label"
                  />
                </label>
                <input
                  {...register('ctaLabel')}
                  type="text"
                  id="mp-ctaLabel"
                  name="ctaLabel"
                  aria-describedby={describedBy(
                    'media-partner.ctaLabel',
                    'ctaLabel'
                  )}
                  className={inputClass}
                  placeholder="Learn more"
                />
              </div>
              <div>
                <label htmlFor="mp-ctaDescription" className={labelClass}>
                  CTA description
                  <FieldHelp
                    fieldKey="media-partner.ctaDescription"
                    label="CTA description"
                  />
                </label>
                <textarea
                  {...register('ctaDescription')}
                  id="mp-ctaDescription"
                  name="ctaDescription"
                  rows={2}
                  aria-describedby={describedBy(
                    'media-partner.ctaDescription',
                    'ctaDescription'
                  )}
                  className={inputClass}
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={isSubmitting || tiers.length === 0}
              className="w-full rounded-lg bg-nebula-600 px-4 py-3 text-sm font-semibold text-white hover:bg-nebula-700 disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-nebula-500 focus:ring-offset-2"
            >
              {isSubmitting ? 'Submitting…' : 'Submit application'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
