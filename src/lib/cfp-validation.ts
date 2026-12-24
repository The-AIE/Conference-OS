/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { z } from 'zod';
import { normalizeSafeText } from '@/lib/input-security';
import {
  MODERATION_REJECTION_MESSAGE,
  detectDisallowedContent,
} from '@/lib/moderation';
import { httpUrlSchema, optionalHttpUrlSchema } from '@/lib/url-validation';
import { RECORDING_RELEASE_REQUIRED_MESSAGE } from '@/lib/recording-release-consent';

export const CFP_URL_MAX_LENGTH = 2_048;

export const cfpDecisionOptionsSchema = z.object({ notify: z.boolean().optional() }).optional();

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

/** Required http(s) URL with a clear message when left blank. */
const requiredHttpUrl = (label: string, maximum: number, kind?: 'image' | 'link') =>
  z
    .string({ error: () => `${label} is required` })
    .trim()
    .min(1, `${label} is required`)
    .pipe(httpUrlSchema(label, maximum, kind));

const optionalEnum = <T extends readonly [string, ...string[]]>(values: T) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.enum(values).optional()
  );

/** Most co-presenters one proposal can name (the submitter is not counted). */
export const CFP_MAX_CO_PRESENTERS = 4;

/**
 * #723: one co-presenter named by the submitter. Display identity only (no
 * contact details): the submitter stays the contact for the proposal, and bio
 * and headshot are collected after acceptance.
 */
export const cfpCoPresenterSchema = z
  .object({
    name: requiredText(1, 200, 'Co-presenter name is required (200 characters max)'),
    jobTitle: optionalText(200),
    organization: optionalText(200),
    linkedinUrl: optionalHttpUrlSchema('LinkedIn URL', CFP_URL_MAX_LENGTH),
  })
  .strict();

export type CfpCoPresenterData = z.infer<typeof cfpCoPresenterSchema>;

const personKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

/** Stored form of the list on CfpSubmission.coPresentersJson; null when empty. */
export function serializeCfpCoPresenters(
  list: readonly CfpCoPresenterData[] | undefined
): string | null {
  return list && list.length > 0 ? JSON.stringify(list) : null;
}

const storedCoPresentersSchema = z
  .array(
    z.object({
      name: z.string().min(1),
      jobTitle: z.string().optional(),
      organization: z.string().optional(),
      linkedinUrl: z.string().optional(),
    })
  )
  .max(CFP_MAX_CO_PRESENTERS);

/**
 * Read CfpSubmission.coPresentersJson. A solo proposal, an erased submission
 * (null) or an unreadable value all yield an empty list rather than throwing.
 */
export function parseCfpCoPresenters(
  raw: string | null | undefined
): CfpCoPresenterData[] {
  if (!raw) return [];
  try {
    const parsed = storedCoPresentersSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function buildCfpFields(profileRequired: boolean) {
  return z
  .object({
    firstName: requiredText(1, 100, 'First name is required and must be 100 characters or fewer'),
    lastName: requiredText(1, 100, 'Last name is required and must be 100 characters or fewer'),
    email: z
      .string()
      .trim()
      .max(254, 'Email must be 254 characters or fewer')
      .email('Valid email is required'),
    bio: requiredText(50, 10_000, 'Bio must be 50 to 10,000 characters'),
    photoUrl: profileRequired
      ? requiredHttpUrl('Photo URL', CFP_URL_MAX_LENGTH, 'image')
      : optionalHttpUrlSchema('Photo URL', CFP_URL_MAX_LENGTH, 'image'),
    organization: profileRequired
      ? requiredText(1, 200, 'Organization is required (200 characters max)')
      : optionalText(200),
    jobTitle: profileRequired
      ? requiredText(1, 200, 'Job title is required (200 characters max)')
      : optionalText(200),
    linkedinUrl: profileRequired
      ? requiredHttpUrl('LinkedIn URL', CFP_URL_MAX_LENGTH)
      : optionalHttpUrlSchema('LinkedIn URL', CFP_URL_MAX_LENGTH),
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
    // An empty list normalizes to undefined so a proposal without
    // co-presenters keeps the exact payload digest (and request ID) it had
    // before this field existed.
    coPresenters: z
      .array(cfpCoPresenterSchema)
      .max(CFP_MAX_CO_PRESENTERS, `List up to ${CFP_MAX_CO_PRESENTERS} co-presenters`)
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
    travelNeeds: z.boolean().default(false),
    travelDetails: optionalText(5_000),
    avNeeds: optionalText(5_000),
    shirtSize: optionalEnum(['XS', 'S', 'M', 'L', 'XL', 'XXL']),
    /** Require explicit recording and photo release before accepting the CFP submission. */
    recordingRelease: z.literal(true, {
      error: () => RECORDING_RELEASE_REQUIRED_MESSAGE,
    }),
  })
  .strict();
}

type CfpDisplayFields = Pick<z.output<ReturnType<typeof buildCfpFields>>,
  'bio' | 'talkTitle' | 'talkAbstract' | 'firstName' | 'lastName' | 'coPresenters'>;

function checkCfpDisplayFields(data: CfpDisplayFields, ctx: z.RefinementCtx) {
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

    // Co-presenters reach the public program when the talk is scheduled, so
    // their display fields pass the same gate. Each person is listed once and
    // the submitter is not their own co-presenter.
    const seen = new Set([personKey(`${data.firstName} ${data.lastName}`)]);
    (data.coPresenters ?? []).forEach((person, index) => {
      for (const key of ['name', 'jobTitle', 'organization'] as const) {
        const value = person[key];
        if (typeof value === 'string' && detectDisallowedContent(value).flagged) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: MODERATION_REJECTION_MESSAGE,
            path: ['coPresenters', index, key],
          });
        }
      }
      const key = personKey(person.name);
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            index === 0 || key === personKey(`${data.firstName} ${data.lastName}`)
              ? 'List only your co-presenters here; each person once, and not yourself'
              : 'This co-presenter is already listed',
          path: ['coPresenters', index, 'name'],
        });
      }
      seen.add(key);
    });
}

function buildCfpSubmissionSchema(profileRequired: boolean) {
  return buildCfpFields(profileRequired).superRefine(checkCfpDisplayFields);
}

// Only speaker-supplied profile and proposal fields. No ownership, decisions,
// recording consent, or logistics. Future create fields stay opt-in here.
export const cfpEditSchema = z.strictObject({
  submissionId: z.string().trim().min(1).max(200),
  expectedUpdatedAt: z.iso.datetime({ precision: 3 }),
  fields: buildCfpFields(true).pick({
    firstName: true, lastName: true, bio: true, photoUrl: true,
    organization: true, jobTitle: true, linkedinUrl: true, xHandle: true,
    youtubeUrl: true, websiteUrl: true, talkTitle: true, talkAbstract: true,
    talkFormat: true, talkLevel: true, trackPreference: true, slidesUrl: true,
    videoUrl: true, speakerNotes: true, coPresenters: true,
  }).superRefine(checkCfpDisplayFields),
});

/** New proposals: the speaker profile (photo, organization, job title, LinkedIn) is required. */
export const cfpSubmissionSchema = buildCfpSubmissionSchema(true);

/**
 * Replay recognition only (never used to create): proposals committed before
 * the profile fields became required carry a payload without them, and a
 * retry of that exact request must still resolve to the existing submission.
 */
export const cfpLegacyReplaySchema = buildCfpSubmissionSchema(false);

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
