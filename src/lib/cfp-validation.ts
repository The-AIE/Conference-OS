/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { z } from 'zod';

export const CFP_URL_MAX_LENGTH = 2_048;

export const cfpEventIdSchema = z
  .string()
  .trim()
  .min(1, 'Choose a valid event')
  .max(200, 'Choose a valid event');

export const cfpRequestIdSchema = z.string().uuid('Invalid submission request');

const requiredText = (minimum: number, maximum: number, message: string) =>
  z.string().trim().min(minimum, message).max(maximum, message);

const optionalText = (maximum: number) =>
  z
    .string()
    .trim()
    .max(maximum, `Must be ${maximum.toLocaleString()} characters or fewer`)
    .transform((value) => value || undefined)
    .optional();

const optionalEnum = <T extends readonly [string, ...string[]]>(values: T) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.enum(values).optional()
  );

const optionalHttpUrl = (label: string) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z
      .string()
      .trim()
      .max(CFP_URL_MAX_LENGTH, `${label} must be ${CFP_URL_MAX_LENGTH} characters or fewer`)
      .transform((value, context) => {
        let url: URL;
        try {
          url = new URL(value);
        } catch {
          context.addIssue({ code: 'custom', message: `${label} must be a valid HTTP(S) URL` });
          return z.NEVER;
        }

        if (
          (url.protocol !== 'http:' && url.protocol !== 'https:') ||
          url.username ||
          url.password
        ) {
          context.addIssue({
            code: 'custom',
            message: `${label} must be an HTTP(S) URL without credentials`,
          });
          return z.NEVER;
        }

        const normalized = url.toString();
        if (normalized.length > CFP_URL_MAX_LENGTH) {
          context.addIssue({
            code: 'custom',
            message: `${label} must be ${CFP_URL_MAX_LENGTH} characters or fewer after normalization`,
          });
          return z.NEVER;
        }

        return normalized;
      })
      .optional()
  );

export const cfpSubmissionSchema = z
  .object({
    firstName: requiredText(1, 100, 'First name is required and must be 100 characters or fewer'),
    lastName: requiredText(1, 100, 'Last name is required and must be 100 characters or fewer'),
    email: z
      .string()
      .trim()
      .max(254, 'Email must be 254 characters or fewer')
      .email('Valid email is required'),
    bio: requiredText(50, 10_000, 'Bio must be 50 to 10,000 characters'),
    photoUrl: optionalHttpUrl('Photo URL'),
    organization: optionalText(200),
    jobTitle: optionalText(200),
    linkedinUrl: optionalHttpUrl('LinkedIn URL'),
    xHandle: optionalText(100),
    youtubeUrl: optionalHttpUrl('YouTube URL'),
    websiteUrl: optionalHttpUrl('Website URL'),
    talkTitle: requiredText(5, 200, 'Talk title must be 5 to 200 characters'),
    talkAbstract: requiredText(100, 20_000, 'Abstract must be 100 to 20,000 characters'),
    talkFormat: z.enum(['KEYNOTE', 'SESSION', 'LIGHTNING', 'WORKSHOP', 'PANEL']),
    talkLevel: z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'ALL_LEVELS']),
    trackPreference: optionalText(200),
    slidesUrl: optionalHttpUrl('Slides URL'),
    videoUrl: optionalHttpUrl('Video URL'),
    speakerNotes: optionalText(5_000),
    travelNeeds: z.boolean().default(false),
    travelDetails: optionalText(5_000),
    avNeeds: optionalText(5_000),
    shirtSize: optionalEnum(['XS', 'S', 'M', 'L', 'XL', 'XXL']),
  })
  .strict();

export type CfpSubmissionData = z.infer<typeof cfpSubmissionSchema>;
export type CfpSubmissionFormInput = z.input<typeof cfpSubmissionSchema>;
