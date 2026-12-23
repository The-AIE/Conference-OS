'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { DemoPreviewContinueButton } from '@/components/demo-discovery';

/**
 * Keep the public demo interstitial as a thin client boundary. Delegate cookie opt-in and
 * navigation to demo-discovery so the flows cannot diverge.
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
