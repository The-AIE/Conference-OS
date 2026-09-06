/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedCampaignPhase } from '@/lib/campaign-phase';
import {
  HomepageCampaignPhaseBridge,
  HomepageCampaignPhaseProvider,
} from '@/app/(public)/homepage-campaign-phase-client';

const phase = Object.freeze({
  key: 'tickets',
  label: 'Tickets available',
  startsAt: '2026-09-15T12:00:00.000Z',
  primaryCta: Object.freeze({
    text: 'Join updates',
    href: '#subscribe',
    external: false,
  }),
  secondaryCta: null,
  showKeys: Object.freeze([]),
  hideKeys: Object.freeze([]),
}) satisfies ResolvedCampaignPhase;

describe('homepage campaign phase soft-navigation bridge', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('hands the mounted homepage phase to the persistent layout and clears it on exit', () => {
    const setPhase = vi.fn();

    act(() => {
      root.render(
        createElement(
          HomepageCampaignPhaseProvider,
          { setPhase },
          createElement(HomepageCampaignPhaseBridge, { phase }),
        ),
      );
    });
    expect(setPhase).toHaveBeenLastCalledWith(phase);

    act(() => {
      root.render(
        createElement(HomepageCampaignPhaseProvider, { setPhase }, null),
      );
    });
    expect(setPhase).toHaveBeenLastCalledWith(null);
  });
});
