'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { isClerkConfigured, requirePageActor } from '@/lib/auth';
import { saveCfpEdit, type CfpEditResult } from '@/lib/cfp-submission-edit';
import { cfpEditSchema } from '@/lib/cfp-validation';
import { DemoModeMutationError } from '@/lib/demo-mode-guard';

export async function editCfpSubmission(input: unknown): Promise<CfpEditResult> {
  const signIn = { ok: false, error: 'Sign in to edit your proposal.' } as const;
  if (!isClerkConfigured) return signIn;
  const actor = await requirePageActor('/speaker').catch(() => null);
  if (!actor?.id?.trim()) return signIn;
  const parsed = cfpEditSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'Check the proposal fields and try again.' };

  let result: CfpEditResult;
  try {
    result = await saveCfpEdit(actor, parsed.data);
  } catch (error) {
    return { ok: false, error: error instanceof DemoModeMutationError
      ? 'Proposals cannot be edited in demo mode.' : 'Could not save this proposal.' };
  }
  if (result.ok) revalidatePath('/speaker');
  return result;
}
