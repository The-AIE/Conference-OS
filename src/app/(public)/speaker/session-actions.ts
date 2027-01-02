'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { isClerkConfigured, requirePageActor } from '@/lib/auth';
import { DemoModeMutationError } from '@/lib/demo-mode-guard';
import {
  saveSpeakerSessionEdit,
  type SpeakerSessionEditResult,
} from '@/lib/speaker-session-edit';
import { speakerSessionEditSchema } from '@/lib/speaker-session-edit-schema';

export async function editSpeakerSession(input: unknown): Promise<SpeakerSessionEditResult> {
  const signIn = { ok: false, error: 'Sign in to edit your session.' } as const;
  if (!isClerkConfigured) return signIn;
  const actor = await requirePageActor('/speaker').catch(() => null);
  if (!actor?.id?.trim()) return signIn;
  const parsed = speakerSessionEditSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'Check the session fields and try again.' };

  let result: SpeakerSessionEditResult;
  try {
    result = await saveSpeakerSessionEdit(actor, parsed.data);
  } catch (error) {
    return { ok: false, error: error instanceof DemoModeMutationError
      ? 'Sessions cannot be edited in demo mode.' : 'Could not save this session.' };
  }
  if (result.ok) revalidatePath('/speaker');
  return result;
}
