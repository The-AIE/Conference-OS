/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { z } from 'zod';
import { CFP_URL_MAX_LENGTH } from '@/lib/cfp-validation';
import { normalizeSafeText } from '@/lib/input-security';
import {
  detectDisallowedContent,
  MODERATION_REJECTION_MESSAGE,
} from '@/lib/moderation';
import { httpUrlOrEmptySchema } from '@/lib/url-validation';

const requiredText = (minimum: number, maximum: number, message: string) =>
  z
    .string()
    .transform((value) => normalizeSafeText(value))
    .pipe(z.string().min(minimum, message).max(maximum, message));

const optionalText = (maximum: number) =>
  z
    .string()
    .transform((value) => normalizeSafeText(value))
    .pipe(z.string().max(maximum, `Must be ${maximum.toLocaleString()} characters or fewer`))
    .optional();

export const speakerSessionEditSchema = z.strictObject({
  submissionId: z.string().trim().min(1).max(200),
  expectedUpdatedAt: z.iso.datetime({ precision: 3 }),
  expectedSession: z.strictObject({
    title: z.string().max(200),
    description: z.string().max(20_000).nullable(),
    slidesUrl: z.string().max(CFP_URL_MAX_LENGTH).nullable(),
    sessionType: z.enum(['TALK', 'KEYNOTE', 'WORKSHOP', 'PANEL', 'BREAK', 'LUNCH', 'NETWORKING', 'LIGHTNING']),
  }).nullable(),
  fields: z.strictObject({
    talkTitle: requiredText(5, 200, 'Talk title must be 5 to 200 characters'),
    talkAbstract: requiredText(100, 20_000, 'Abstract must be 100 to 20,000 characters'),
    description: optionalText(20_000),
    talkFormat: z.enum(['KEYNOTE', 'SESSION', 'LIGHTNING', 'WORKSHOP', 'PANEL']),
    talkLevel: z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'ALL_LEVELS']),
    speakerNotes: optionalText(5_000),
    avNeeds: optionalText(5_000),
    videoUrl: httpUrlOrEmptySchema('Video URL', CFP_URL_MAX_LENGTH),
    slidesUrl: httpUrlOrEmptySchema('Slides URL', CFP_URL_MAX_LENGTH),
  }).superRefine((fields, ctx) => {
    for (const key of ['talkTitle', 'talkAbstract', 'description'] as const) {
      const value = fields[key];
      if (typeof value === 'string' && detectDisallowedContent(value).flagged) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: MODERATION_REJECTION_MESSAGE,
          path: [key],
        });
      }
    }
  }),
});

export type SpeakerSessionEditInput = z.output<typeof speakerSessionEditSchema>;
export type SpeakerSessionEditFields = SpeakerSessionEditInput['fields'];
