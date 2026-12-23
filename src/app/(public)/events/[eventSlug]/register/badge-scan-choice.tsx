'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import Link from 'next/link';

interface BadgeScanChoiceProps {
  eventName: string;
  eventSlug: string;
  optOut: boolean;
  onOptOutChange: (optOut: boolean) => void;
}

/**
 * The badge-scan disclosure and its opt-out. Badge scans share by default (a
 * scan is consent to share with the scanning sponsor), so this states what a
 * scan shares and offers the way out. The wording must match
 * buildBadgeScanDisclosureText, which is stored as evidence with the choice;
 * badge-scan-choice-disclosure.test.ts fails if the two drift apart.
 */
export function BadgeScanChoice({
  eventName,
  eventSlug,
  optOut,
  onOptOutChange,
}: BadgeScanChoiceProps) {
  const name = eventName.trim() || 'this event';
  return (
    <div className="mt-4 text-sm text-gray-600">
      <p>
        <span className="font-medium text-gray-700">
          Badge scans at sponsor booths
        </span>
        {' — '}
        When you let a sponsor scan your badge at {name}, that sponsor
        receives your name, email, organization, and job title. You can turn
        this off now or at any time from the{' '}
        <Link
          href={`/events/${eventSlug}/privacy`}
          className="underline hover:text-gray-900"
        >
          event privacy page
        </Link>
        ; after that, badge scans share nothing about you.
      </p>
      <label className="mt-2 flex items-start gap-2">
        <input
          type="checkbox"
          checked={optOut}
          onChange={(e) => onOptOutChange(e.target.checked)}
          className="mt-0.5 rounded"
        />
        <span>Don&apos;t share my details when sponsors scan my badge</span>
      </label>
    </div>
  );
}
