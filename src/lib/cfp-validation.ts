/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { z } from 'zod';
import { normalizeSafeText } from '@/lib/input-security';
import {
  MODERATION_REJECTION_MESSAGE,
  detectDisallowedContent,
} from '@/lib/moderation';
import { optionalHttpUrlSchema } from '@/lib/url-validation';
import { RECORDING_RELEASE_REQUIRED_MESSAGE } from '@/lib/recording-release-consent';

export const CFP_URL_MAX_LENGTH = 2_048;

export const cfpEventIdSchema = z
  .string()
  .trim()
  .min(1, 'Choose a valid event')
  .max(200, 'Choose a valid event');

const CFP_REQUEST_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[0-9a-f]{64}$/i;

export const cfpRequestIdSchema = z
  .string()
  .max(101, 'Invalid submission request')
  .regex(CFP_REQUEST_ID_PATTERN, 'Invalid submission request');

/** Required free text: strip controls/null bytes, then enforce min/max. */
const requiredText = (minimum: number, maximum: number, message: string) =>
  z
    .string()
    .transform((value) => normalizeSafeText(value))
    .pipe(z.string().min(minimum, message).max(maximum, message));

/** Optional free text: strip controls/null bytes; empty → undefined. */
const optionalText = (maximum: number) =>
  z
    .string()
    .transform((value) => normalizeSafeText(value))
    .pipe(
      z
        .string()
        .max(maximum, `Must be ${maximum.toLocaleString()} characters or fewer`)
    )
    .transform((value) => value || undefined)
    .optional();

const optionalEnum = <T extends readonly [string, ...string[]]>(values: T) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.enum(values).optional()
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
    photoUrl: optionalHttpUrlSchema('Photo URL', CFP_URL_MAX_LENGTH, 'image'),
    organization: optionalText(200),
    jobTitle: optionalText(200),
    linkedinUrl: optionalHttpUrlSchema('LinkedIn URL', CFP_URL_MAX_LENGTH),
    xHandle: optionalText(100),
    youtubeUrl: optionalHttpUrlSchema('YouTube URL', CFP_URL_MAX_LENGTH),
    websiteUrl: optionalHttpUrlSchema('Website URL', CFP_URL_MAX_LENGTH),
    talkTitle: requiredText(5, 200, 'Talk title must be 5 to 200 characters'),
    talkAbstract: requiredText(100, 20_000, 'Abstract must be 100 to 20,000 characters'),
    talkFormat: z.enum(['KEYNOTE', 'SESSION', 'LIGHTNING', 'WORKSHOP', 'PANEL']),
    talkLevel: z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'ALL_LEVELS']),
    trackPreference: optionalText(200),
    slidesUrl: optionalHttpUrlSchema('Slides URL', CFP_URL_MAX_LENGTH),
    videoUrl: optionalHttpUrlSchema('Video URL', CFP_URL_MAX_LENGTH),
    speakerNotes: optionalText(5_000),
    travelNeeds: z.boolean().default(false),
    travelDetails: optionalText(5_000),
    avNeeds: optionalText(5_000),
    shirtSize: optionalEnum(['XS', 'S', 'M', 'L', 'XL', 'XXL']),
    /** #795: required recording/photo release at CFP commit. */
    recordingRelease: z.literal(true, {
      error: () => RECORDING_RELEASE_REQUIRED_MESSAGE,
    }),
  })
  .strict()
  .superRefine((data, ctx) => {
    // Public / program-facing free text only. Private logistics notes
    // (travelDetails, avNeeds, speakerNotes) are organizer-only and are not
    // blocked by this gate.
    const publicFields: Array<{ key: keyof typeof data; label: string }> = [
      { key: 'bio', label: 'Bio' },
      { key: 'talkTitle', label: 'Talk title' },
      { key: 'talkAbstract', label: 'Abstract' },
      { key: 'firstName', label: 'First name' },
      { key: 'lastName', label: 'Last name' },
    ];
    for (const { key } of publicFields) {
      const value = data[key];
      if (typeof value === 'string' && detectDisallowedContent(value).flagged) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: MODERATION_REJECTION_MESSAGE,
          path: [key],
        });
      }
    }
  });

export type CfpSubmissionData = z.infer<typeof cfpSubmissionSchema>;
export type CfpSubmissionFormInput = z.input<typeof cfpSubmissionSchema>;

async function cfpPayloadDigest(
  eventId: string,
  data: CfpSubmissionData
): Promise<string> {
  const payload = new TextEncoder().encode(JSON.stringify([eventId, data]));
  const digest = await crypto.subtle.digest('SHA-256', payload);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

export async function createCfpRequestId(
  eventId: string,
  data: CfpSubmissionData,
  nonce = crypto.randomUUID()
): Promise<string> {
  const parsedNonce = z.string().uuid().parse(nonce);
  return `${parsedNonce}.${await cfpPayloadDigest(eventId, data)}`;
}

export async function matchesCfpRequestId(
  requestId: string,
  eventId: string,
  data: CfpSubmissionData
): Promise<boolean> {
  const parsed = cfpRequestIdSchema.safeParse(requestId);
  if (!parsed.success) return false;
  const separator = parsed.data.indexOf('.');
  const nonce = parsed.data.slice(0, separator);
  return parsed.data === (await createCfpRequestId(eventId, data, nonce));
}
