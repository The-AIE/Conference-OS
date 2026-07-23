/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/** @vitest-environment node */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  StripeTestCardHelp,
  StripeTestModeBanner,
} from '@/components/stripe-test-mode';

const originalPublishable = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;

afterEach(() => {
  if (originalPublishable === undefined) {
    delete process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
  } else {
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = originalPublishable;
  }
});

function renderBanner(): string {
  return renderToStaticMarkup(createElement(StripeTestModeBanner));
}

function renderHelp(): string {
  return renderToStaticMarkup(createElement(StripeTestCardHelp));
}

describe('StripeTestModeBanner', () => {
  it('renders the TEST MODE banner only when isTestMode is true', () => {
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_unit';
    const testHtml = renderBanner();
    expect(testHtml).toContain('data-stripe-test-mode-banner="true"');
    expect(testHtml).toContain('TEST MODE — no real charge');

    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_live_unit';
    expect(renderBanner()).toBe('');

    delete process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
    expect(renderBanner()).toBe('');
  });
});

describe('StripeTestCardHelp', () => {
  it('renders the test-card help panel only in test mode', () => {
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_unit';
    const html = renderHelp();
    expect(html).toContain('data-stripe-test-card-help="true"');
    expect(html).toContain('4242 4242 4242 4242');
    expect(html).toContain('4000 0000 0000 0002');
    expect(html).toContain('4000 0025 0000 3155');
    expect(html).toContain('https://docs.stripe.com/testing');
    expect(html).toContain('any future expiry');

    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_live_unit';
    expect(renderHelp()).toBe('');

    delete process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
    expect(renderHelp()).toBe('');
  });
});
