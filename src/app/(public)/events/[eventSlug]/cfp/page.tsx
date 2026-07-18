'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import { format } from 'date-fns';
import { Upload, CheckCircle, ArrowRight, AlertCircle } from 'lucide-react';
import { submitCfpProposal } from './actions';

interface CfpPageProps {
  params: Promise<{
    eventSlug: string;
  }>;
}

const cfpFormSchema = z.object({
  firstName: z.string().min(1, 'First name is required'),
  lastName: z.string().min(1, 'Last name is required'),
  email: z.string().email('Valid email is required'),
  bio: z.string().min(50, 'Bio must be at least 50 characters'),
  organization: z.string().optional(),
  jobTitle: z.string().optional(),
  linkedinUrl: z.string().url('Valid LinkedIn URL').optional().or(z.literal('')),
  xHandle: z.string().optional(),
  youtubeUrl: z.string().url('Valid YouTube URL').optional().or(z.literal('')),
  websiteUrl: z.string().url('Valid website URL').optional().or(z.literal('')),
  photoUrl: z.string().url('Valid photo URL').optional().or(z.literal('')),
  talkTitle: z.string().min(5, 'Talk title must be at least 5 characters'),
  talkAbstract: z.string().min(100, 'Abstract must be at least 100 characters'),
  talkFormat: z.enum(['SESSION', 'KEYNOTE', 'WORKSHOP', 'LIGHTNING', 'PANEL']),
  talkLevel: z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'ALL_LEVELS']),
  trackPreference: z.string().optional(),
  slidesUrl: z.string().url('Valid slides URL').optional().or(z.literal('')),
  videoUrl: z.string().url('Valid video URL').optional().or(z.literal('')),
  speakerNotes: z.string().optional(),
  travelNeeds: z.boolean().default(false),
  travelDetails: z.string().optional(),
  avNeeds: z.string().optional(),
  shirtSize: z.enum(['XS', 'S', 'M', 'L', 'XL', 'XXL']).optional(),
});

type CfpFormData = z.infer<typeof cfpFormSchema>;

export default async function CfpPage({ params }: CfpPageProps) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      tracks: {
        orderBy: { name: 'asc' },
      },
    },
  });

  if (!event) {
    notFound();
  }

  if (!event.cfpOpen) {
    return (
      <div className="min-h-screen bg-gray-50 py-12">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="rounded-lg border border-yellow-200 bg-yellow-50 p-8 text-center">
            <AlertCircle className="mx-auto mb-4 h-12 w-12 text-yellow-600" />
            <h1 className="text-2xl font-bold text-yellow-900 mb-2">
              CFP Currently Closed
            </h1>
            <p className="text-yellow-800">
              The call for proposals for {event.name} is not currently open.
            </p>
            {event.cfpCloseDate && (
              <p className="text-sm text-yellow-700 mt-2">
                CFP closed on {format(event.cfpCloseDate, 'MMMM d, yyyy')}
              </p>
            )}
          </div>
        </div>
      </div>
    );
  }

  return <CfpPageContent event={event} />;
}

interface EventWithTracks {
  id: string;
  name: string;
  cfpOpen: boolean;
  cfpCloseDate: Date | null;
  tracks: Array<{
    id: string;
    name: string;
  }>;
}

function CfpPageContent({ event }: { event: EventWithTracks }) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [submitSuccess, setSubmitSuccess] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
    watch,
  } = useForm<CfpFormData>({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    resolver: zodResolver(cfpFormSchema) as any,
  });

  const onSubmit = async (data: CfpFormData) => {
    setSubmitError(null);
    try {
      const result = await submitCfpProposal(event.id, data);

      if (result.success) {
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

  const talkTitle = watch('talkTitle');
  const talkFormat = watch('talkFormat');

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
          {event.cfpCloseDate && (
            <p className="text-sm text-gray-500">
              CFP closes on {format(event.cfpCloseDate, 'MMMM d, yyyy')}
            </p>
          )}
        </div>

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
        <form onSubmit={handleSubmit(onSubmit)} className="bg-white rounded-lg shadow-sm border border-gray-200 p-8">
          {submitError && (
            <div className="mb-6 rounded-lg border border-red-200 bg-red-50 p-4 text-red-700">
              {submitError}
            </div>
          )}

          {/* Step 1: Speaker Info */}
          {step === 1 && (
            <div className="space-y-6">
              <h2 className="text-2xl font-bold text-gray-900">Speaker Information</h2>

              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    First Name *
                  </label>
                  <input
                    {...register('firstName')}
                    type="text"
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
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Last Name *
                  </label>
                  <input
                    {...register('lastName')}
                    type="text"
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
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Email Address *
                </label>
                <input
                  {...register('email')}
                  type="email"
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
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Bio (50+ characters) *
                </label>
                <textarea
                  {...register('bio')}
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
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Organization
                  </label>
                  <input
                    {...register('organization')}
                    type="text"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="Your Company"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Job Title
                  </label>
                  <input
                    {...register('jobTitle')}
                    type="text"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="Senior Engineer"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    LinkedIn URL
                  </label>
                  <input
                    {...register('linkedinUrl')}
                    type="url"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="https://linkedin.com/in/..."
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    X Handle
                  </label>
                  <input
                    {...register('xHandle')}
                    type="text"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="@yourhandle"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Website URL
                  </label>
                  <input
                    {...register('websiteUrl')}
                    type="url"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="https://yourwebsite.com"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    YouTube URL
                  </label>
                  <input
                    {...register('youtubeUrl')}
                    type="url"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="https://youtube.com/@yourchannel"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Photo URL
                </label>
                <input
                  {...register('photoUrl')}
                  type="url"
                  className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                  placeholder="https://yoursite.com/photo.jpg"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setStep(2)}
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
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Talk Title *
                </label>
                <input
                  {...register('talkTitle')}
                  type="text"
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
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Abstract (100+ characters) *
                </label>
                <textarea
                  {...register('talkAbstract')}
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
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Talk Format *
                  </label>
                  <select
                    {...register('talkFormat')}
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
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Experience Level *
                  </label>
                  <select
                    {...register('talkLevel')}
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
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Preferred Track
                  </label>
                  <select
                    {...register('trackPreference')}
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 focus:border-nebula-500 focus:ring-nebula-500"
                  >
                    <option value="">No preference</option>
                    {event.tracks.map((track) => (
                      <option key={track.id} value={track.id}>
                        {track.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Speaker Notes
                </label>
                <textarea
                  {...register('speakerNotes')}
                  rows={3}
                  className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                  placeholder="Any additional notes for reviewers..."
                />
              </div>

              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Slides URL
                  </label>
                  <input
                    {...register('slidesUrl')}
                    type="url"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="https://..."
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Video URL
                  </label>
                  <input
                    {...register('videoUrl')}
                    type="url"
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="https://..."
                  />
                </div>
              </div>

              <div className="flex justify-between">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="rounded-lg border-2 border-gray-300 px-6 py-3 font-semibold text-gray-700 hover:bg-gray-50 transition-colors"
                >
                  Back
                </button>
                <button
                  type="button"
                  onClick={() => setStep(3)}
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
                <label className="flex items-center gap-3 cursor-pointer">
                  <input
                    {...register('travelNeeds')}
                    type="checkbox"
                    className="h-4 w-4 rounded border-gray-300 text-nebula-600 focus:ring-nebula-500"
                  />
                  <span className="text-sm font-medium text-gray-700">
                    I require travel assistance
                  </span>
                </label>
              </div>

              {watch('travelNeeds') && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Travel Details
                  </label>
                  <textarea
                    {...register('travelDetails')}
                    rows={3}
                    className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                    placeholder="Tell us about your travel needs..."
                  />
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  AV/Equipment Needs
                </label>
                <textarea
                  {...register('avNeeds')}
                  rows={3}
                  className="w-full rounded-lg border border-gray-300 px-4 py-2 text-gray-900 placeholder-gray-400 focus:border-nebula-500 focus:ring-nebula-500"
                  placeholder="List any special equipment or AV requirements..."
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  T-Shirt Size
                </label>
                <select
                  {...register('shirtSize')}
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
              </div>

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

              <div className="flex justify-between">
                <button
                  type="button"
                  onClick={() => setStep(2)}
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
