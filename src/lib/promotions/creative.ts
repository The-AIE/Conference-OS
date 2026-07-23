/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  clampToMaxLength,
  sanitizeFreeText,
} from '@/lib/input-security';
import type { AdCopyVariant, AdCreativeAsset, EventAdContext } from './types';
import type { CampaignIntent } from './types';
import { intentLabel } from './types';

/**
 * Shared style suffix aligned with B22 session-image catalog defaults
 * (docs/session-images/prompt-library.json). Keeps ad creative on-brand
 * with the same palette language as session feature images.
 */
export const AD_CREATIVE_STYLE_SUFFIX =
  'Cinematic editorial photograph, modern, high-contrast, photorealistic, shallow depth of field. All Things AI palette: nebula blue (#307fe2) and rocket orange (#ef8b39) accent lighting on a deep navy (#0B1426) background. Optimistic, sleek, 2026 tech-forward. No text, no logos, no watermark.';

const NANO_BANANA_ENDPOINT =
  'https://api.nanobanana.com/v1/images/generate';

export function buildAdCreativePrompt(input: {
  event: EventAdContext;
  intent: CampaignIntent | string;
  copy?: AdCopyVariant | null;
  variantIndex?: number;
}): string {
  const place = [input.event.venueCity, input.event.venueState]
    .filter(Boolean)
    .join(', ');
  const intentBit = intentLabel(input.intent);
  const headline = input.copy?.headline
    ? clampToMaxLength(sanitizeFreeText(input.copy.headline), 70)
    : input.event.name;

  const sceneHints: string[] = [
    `Conference promotional still for "${input.event.name}" (${intentBit}).`,
    place ? `Setting suggests ${place}.` : 'Modern conference venue energy.',
    'Diverse professional audience, practical tech atmosphere, stage or lobby moment.',
    `Mood supports the ad line: "${headline}".`,
    input.variantIndex != null
      ? `Composition variation ${input.variantIndex + 1}.`
      : '',
  ].filter(Boolean);

  const prompt = `${sceneHints.join(' ')} ${AD_CREATIVE_STYLE_SUFFIX}`;
  return clampToMaxLength(prompt, 1_800);
}

function hashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

/**
 * Deterministic placeholder image when Nano Banana is not configured.
 * Uses Picsum seeds so variants stay stable across reloads.
 */
export function placeholderCreativeUrl(
  eventSlug: string,
  variantIndex: number
): string {
  const seed = hashCode(`${eventSlug}:ad:${variantIndex}`);
  return `https://picsum.photos/seed/${seed}/1200/628`;
}

export interface GenerateCreativeInput {
  event: EventAdContext;
  intent: CampaignIntent | string;
  copy?: AdCopyVariant | null;
  variantIndex?: number;
  /** Injected for tests. */
  fetchImpl?: typeof fetch;
  apiKey?: string | null;
}

/**
 * Generate (or plan) a creative asset. Prefers Nano Banana when
 * NANO_BANANA_API_KEY is set (same provider documented for event graphics);
 * otherwise returns a catalog-style prompt + deterministic placeholder URL
 * so organizers can still export channel-ready packages.
 */
export async function generateAdCreative(
  input: GenerateCreativeInput
): Promise<AdCreativeAsset> {
  const imagePrompt = buildAdCreativePrompt(input);
  const alt = `${input.event.name} — ${intentLabel(input.intent)} ad creative`;
  const variantIndex = input.variantIndex ?? 0;

  const apiKey =
    input.apiKey !== undefined
      ? input.apiKey
      : process.env.NANO_BANANA_API_KEY ?? null;

  if (!apiKey) {
    return {
      imageUrl: placeholderCreativeUrl(input.event.slug, variantIndex),
      imagePrompt,
      alt,
      provider: 'placeholder',
    };
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(NANO_BANANA_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        prompt: imagePrompt,
        width: 1200,
        height: 628,
        // 1.91:1-ish social ad ratio used by Meta/LinkedIn feed ads
      }),
    });

    if (!res.ok) {
      throw new Error(`Nano Banana HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      url?: string;
      image_url?: string;
      data?: { url?: string };
    };
    const imageUrl =
      data.url ?? data.image_url ?? data.data?.url ?? null;

    if (!imageUrl) {
      throw new Error('Nano Banana response missing image URL');
    }

    return {
      imageUrl,
      imagePrompt,
      alt,
      provider: 'nano-banana',
    };
  } catch (err) {
    console.error(
      '[promotions] creative generation failed, using placeholder:',
      err
    );
    return {
      imageUrl: placeholderCreativeUrl(input.event.slug, variantIndex),
      imagePrompt,
      alt,
      provider: 'placeholder',
    };
  }
}

/**
 * Build a dry-run generation plan reusing the B22 "plan not agent" idea:
 * deterministic request descriptors channel adapters / batch jobs can run.
 */
export function planAdCreativeBatch(input: {
  event: EventAdContext;
  intent: CampaignIntent | string;
  copies: AdCopyVariant[];
}): {
  kind: 'ad-creative-generation-plan';
  version: 1;
  requests: Array<{
    requestId: string;
    prompt: string;
    aspectRatio: '1.91:1';
    width: 1200;
    height: 628;
  }>;
} {
  return {
    kind: 'ad-creative-generation-plan',
    version: 1,
    requests: input.copies.map((copy, index) => ({
      requestId: `${input.event.slug}-ad-${input.intent}-${index}`,
      prompt: buildAdCreativePrompt({
        event: input.event,
        intent: input.intent,
        copy,
        variantIndex: index,
      }),
      aspectRatio: '1.91:1' as const,
      width: 1200 as const,
      height: 628 as const,
    })),
  };
}
