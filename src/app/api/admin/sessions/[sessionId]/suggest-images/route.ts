/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createLogger } from "@/lib/logger";
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import Anthropic from '@anthropic-ai/sdk';
import {
  clampToMaxLength,
  detectPromptInjection,
  sanitizeFreeText,
} from '@/lib/input-security';
import { isNextControlFlowError } from '@/lib/api-validation';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';

const log = createLogger("sessionid-suggest-images-route");

/**
 * POST /api/admin/sessions/[sessionId]/suggest-images
 *
 * Uses Claude to derive 6 keyword-rich search terms from the session
 * title + description, then maps them to Unsplash Source URLs
 * (https://source.unsplash.com/featured/?{keyword}) which resolve to
 * real royalty-free photos with zero additional API key required.
 *
 * Falls back to deterministic Lorem Picsum URLs when ANTHROPIC_API_KEY
 * is absent, so the picker always renders something useful.
 *
 * Response: { images: Array<{ url: string; alt: string; keyword: string }> }
 */

interface SuggestedImage {
  url: string;
  alt: string;
  keyword: string;
}

// Deterministic fallback — Picsum seeded by a simple string hash
function hashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

function fallbackImages(title: string): SuggestedImage[] {
  const base = hashCode(title);
  const keywords = ['conference', 'technology', 'speaker', 'presentation', 'team', 'innovation'];
  return keywords.map((kw, i) => ({
    url: `https://picsum.photos/seed/${base + i}/800/450`,
    alt: `${kw} photo`,
    keyword: kw,
  }));
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  try {
    await requireAdmin();

    const { sessionId } = await params;

    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      select: { title: true, description: true, sessionType: true, tags: true },
    });

    if (!session) {
      return errorResponse('ERR_API_002', { message: 'Session not found' });
    }

    const apiKey = process.env.ANTHROPIC_API_KEY;

    if (!apiKey) {
      // Graceful degradation: return deterministic Picsum images
      return NextResponse.json({ images: fallbackImages(session.title) });
    }

    try {
      // Bound + strip controls before free text reaches the model. If the stored
      // description looks like injection bait, fall back to non-LLM keywords.
      const safeTitle = clampToMaxLength(sanitizeFreeText(session.title), 200);
      const safeDescription = session.description
        ? clampToMaxLength(sanitizeFreeText(session.description), 300)
        : '';
      // Treat tags as untrusted organizer text, applying the same sanitization, length limits, and
      // injection checks as the title and description.
      const safeTags = (session.tags ?? [])
        .map((tag) => clampToMaxLength(sanitizeFreeText(tag), 60))
        .filter((tag) => tag.length > 0)
        .slice(0, 20);
      const freeTextForModel = [safeTitle, safeDescription, ...safeTags].join('\n');
      if (detectPromptInjection(freeTextForModel).flagged) {
        return NextResponse.json({ images: fallbackImages(safeTitle || session.title) });
      }

      const client = new Anthropic({ apiKey });

      const prompt = `You are helping an event organizer find a feature image for a conference session.

Session title: ${safeTitle}
Session type: ${session.sessionType}
${safeDescription ? `Description: ${safeDescription}` : ''}
${safeTags.length ? `Tags: ${safeTags.join(', ')}` : ''}

Generate exactly 6 short, specific Unsplash search keywords (2-3 words each) that would find visually compelling, professional, on-topic images for this session. Return ONLY a JSON array of strings, nothing else. Example: ["machine learning","neural network","data visualization","AI chip","cloud computing","tech conference"]`;

      const message = await client.messages.create({
        model: 'claude-3-haiku-20240307',
        max_tokens: 200,
        messages: [{ role: 'user', content: prompt }],
      });

      const content = message.content[0];
      if (content.type !== 'text') throw new Error('Unexpected response type');

      // Parse the JSON array from Claude's response
      const jsonMatch = content.text.match(/\[[\s\S]*\]/);
      if (!jsonMatch) throw new Error('No JSON array in response');

      const keywords: string[] = JSON.parse(jsonMatch[0]);
      if (!Array.isArray(keywords) || keywords.length === 0) throw new Error('Empty keyword array');

      const images: SuggestedImage[] = keywords.slice(0, 6).map((kw) => ({
        // Unsplash Source: free, no API key, redirects to a relevant photo
        url: `https://source.unsplash.com/featured/800x450/?${encodeURIComponent(kw.replace(/\s+/g, ','))}`,
        alt: kw,
        keyword: kw,
      }));

      return NextResponse.json({ images });
    } catch (err) {
      log.error('Image suggestion failed, using fallback:', err);
      return NextResponse.json({ images: fallbackImages(session.title) });
    }
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
