/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Anthropic-backed session recap generation (#166).
 *
 * Isolated from pure helpers in session-recap.ts so unit tests can cover
 * prompt/parse/voice without loading the SDK.
 */

import Anthropic from '@anthropic-ai/sdk';
import {
  buildSessionRecapSystemPrompt,
  buildSessionRecapUserPrompt,
  finalizeGeneratedRecap,
  parseGeneratedRecapJson,
  type GeneratedSessionRecap,
  type SessionRecapSource,
} from '@/lib/session-recap';

const DEFAULT_MODEL = 'claude-sonnet-4-20250514';
const MAX_TOKENS = 700;

export type GenerateSessionRecapResult =
  | { ok: true; recap: GeneratedSessionRecap; model: string }
  | { ok: false; error: string };

/**
 * Call Claude to draft recap + newsletter summary for one session.
 * Does not write to the database and does not publish.
 */
export async function generateSessionRecapDraft(
  source: SessionRecapSource,
  options?: { apiKey?: string; model?: string }
): Promise<GenerateSessionRecapResult> {
  const apiKey = options?.apiKey ?? process.env.ANTHROPIC_API_KEY;
  if (!apiKey?.trim()) {
    return { ok: false, error: 'ANTHROPIC_API_KEY not configured' };
  }

  const model = options?.model ?? DEFAULT_MODEL;
  const client = new Anthropic({ apiKey });

  try {
    const message = await client.messages.create({
      model,
      max_tokens: MAX_TOKENS,
      system: buildSessionRecapSystemPrompt(),
      messages: [
        {
          role: 'user',
          content: buildSessionRecapUserPrompt(source),
        },
      ],
    });

    const textBlock = message.content.find((b) => b.type === 'text');
    if (!textBlock || textBlock.type !== 'text') {
      return { ok: false, error: 'Empty model response' };
    }

    const parsed = parseGeneratedRecapJson(textBlock.text);
    const recap = finalizeGeneratedRecap(parsed);

    // Soft-fail on voice violations: still return the draft so the organizer
    // can edit; surface violations for the UI.
    return { ok: true, recap, model };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg };
  }
}
