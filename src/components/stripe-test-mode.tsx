/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  isTestMode,
  STRIPE_TEST_CARDS,
  STRIPE_TESTING_DOCS_URL,
} from '@/lib/stripe-mode';

/**
 * Persistent banner on register / checkout entry when Stripe is in test mode.
 * Hidden entirely in live mode (pk_live_) or when no publishable key is set.
 */
export function StripeTestModeBanner() {
  if (!isTestMode()) return null;

  return (
    <div
      role="status"
      data-stripe-test-mode-banner="true"
      className="mb-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-center text-sm font-semibold text-amber-950"
    >
      TEST MODE — no real charge
    </div>
  );
}

/**
 * Help panel listing Stripe's published test cards. Shown only in test mode.
 * Numbers are the well-known Stripe documentation strings only.
 */
export function StripeTestCardHelp() {
  if (!isTestMode()) return null;

  return (
    <aside
      data-stripe-test-card-help="true"
      aria-labelledby="stripe-test-card-help-heading"
      className="mb-6 rounded-lg border border-amber-200 bg-white px-4 py-4 text-sm text-gray-800 shadow-sm"
    >
      <h2
        id="stripe-test-card-help-heading"
        className="text-base font-semibold text-gray-900"
      >
        Stripe test cards
      </h2>
      <p className="mt-1 text-gray-600">
        Use any future expiry, any 3-digit CVC, and any ZIP. These numbers only
        work with Stripe test keys.
      </p>
      <ul className="mt-3 space-y-2">
        {STRIPE_TEST_CARDS.map((card) => (
          <li
            key={card.number}
            className="flex flex-col gap-0.5 rounded-md border border-gray-100 bg-gray-50 px-3 py-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
          >
            <code className="font-mono text-sm font-medium tracking-wide text-gray-900">
              {card.number}
            </code>
            <span className="text-gray-600">
              <span className="font-semibold text-gray-800">{card.label}</span>
              {' — '}
              {card.description}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-3">
        <a
          href={STRIPE_TESTING_DOCS_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-nebula-700 underline underline-offset-2 hover:text-nebula-800"
        >
          Stripe testing docs
        </a>
      </p>
    </aside>
  );
}
