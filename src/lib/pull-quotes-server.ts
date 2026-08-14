/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createLogger } from "@/lib/logger";
import 'server-only';

import Anthropic from '@anthropic-ai/sdk';
import {
  clampToMaxLength,
  detectPromptInjection,
  sanitizeFreeText,
} from '@/lib/input-security';
import {
  extractPullQuotesHeuristic,
  parseAiPullQuotePayload,
  type ExtractedPullQuoteCandidate,
} from '@/lib/pull-quotes';

const log = createLogger("lib-pull-quotes-server");

/**
 * Extract 2–3 (up to 6) pull-quote candidates. Uses Claude Haiku when
 * ANTHROPIC_API_KEY is set; always falls back to pure heuristics so the
 * organizer flow never hard-depends on the provider.
 */
export async function extractPullQuoteCandidates(input: {
  transcript: string;
  speakerName?: string | null;
  sessionTitle?: string | null;
  limit?: number;
}): Promise<{ candidates: ExtractedPullQuoteCandidate[]; usedAi: boolean }> {
  const heuristic = extractPullQuotesHeuristic(input.transcript, {
    speakerName: input.speakerName,
    sessionTitle: input.sessionTitle,
    limit: input.limit,
  });

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return { candidates: heuristic, usedAi: false };
  }

  const safeTitle = clampToMaxLength(
    sanitizeFreeText(input.sessionTitle ?? 'Session'),
    200,
  );
  const safeSpeaker = clampToMaxLength(
    sanitizeFreeText(input.speakerName ?? 'Speaker'),
    120,
  );
  // Bound transcript to keep cost + injection surface small for the model.
  const safeTranscript = clampToMaxLength(
    sanitizeFreeText(input.transcript),
    12_000,
  );

  if (detectPromptInjection(`${safeTitle}\n${safeTranscript}`).flagged) {
    return { candidates: heuristic, usedAi: false };
  }

  try {
    const client = new Anthropic({ apiKey });
    const prompt = `You extract shareable speaker pull-quotes from a conference session transcript.

Rules:
- Return ONLY a JSON array of 2 to 3 objects (max 3).
- Each object: {"quote":"...","speakerName":"${safeSpeaker}","excerpt":"short nearby context"}
- Quotes must be faithful to the transcript (no invention).
- Prefer punchy, self-contained lines of 40–160 characters.
- Never hyphenate "open source". Avoid hype words like "revolutionary" or "game-changer".
- Do not include stage directions, um/uh fillers, or "thank you" closings.

Session title: ${safeTitle}
Primary speaker: ${safeSpeaker}

TRANSCRIPT:
${safeTranscript}`;

    const message = await client.messages.create({
      model: 'claude-3-haiku-20240307',
      max_tokens: 800,
      messages: [{ role: 'user', content: prompt }],
    });

    const content = message.content[0];
    if (content.type !== 'text') {
      return { candidates: heuristic, usedAi: false };
    }

    const ai = parseAiPullQuotePayload(content.text, {
      speakerName: input.speakerName,
    });
    if (ai.length === 0) {
      return { candidates: heuristic, usedAi: false };
    }
    return { candidates: ai.slice(0, input.limit ?? 3), usedAi: true };
  } catch (err) {
    log.error('Pull-quote AI extraction failed; using heuristics', err);
    return { candidates: heuristic, usedAi: false };
  }
}
