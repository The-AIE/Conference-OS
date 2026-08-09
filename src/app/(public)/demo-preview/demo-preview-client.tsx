'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { DemoPreviewContinueButton } from '@/components/demo-discovery';

/**
 * Thin client boundary for the public deep-link interstitial (#1068).
 * Opt-in logic lives in demo-discovery — do not fork cookie-set + navigate.
 */
export default function DemoPreviewInterstitialClient({
  eventSlug,
  eventName,
  nextPath,
}: {
  eventSlug: string;
  eventName: string;
  nextPath: string;
}) {
  return (
    <DemoPreviewContinueButton
      eventSlug={eventSlug}
      eventName={eventName}
      nextPath={nextPath}
    />
  );
}
