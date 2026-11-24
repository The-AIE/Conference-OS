'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  grantSponsorDataSharingAction,
  withdrawSponsorDataSharingAction,
} from './actions';
import { formatConsentTime } from "./consent-time";

type ConsentStatus = 'granted' | 'refused' | 'withdrawn' | 'none';

interface PrivacyControlsProps {
  eventSlug: string;
  eventName: string;
  consentText: string;
  consentVersion: string;
  status: ConsentStatus;
  grantedAt: string | null;
  withdrawnAt: string | null;
  /**
   * True when the attendee has made no badge-scan choice, so badge scans
   * follow this sponsor-sharing answer (currentBadgeScanSharing): withdrawing
   * turns scans off and granting turns them on.
   */
  badgeScansFollowThis?: boolean;
}

export function PrivacyControls({
  eventSlug,
  eventName,
  consentText,
  consentVersion,
  status,
  grantedAt,
  withdrawnAt,
  badgeScansFollowThis = false,
}: PrivacyControlsProps) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const active = status === 'granted';

  const run = (fn: () => Promise<{ success: boolean; error?: string }>, ok: string) => {
    setError(null);
    setMessage(null);
    startTransition(async () => {
      const result = await fn();
      if (!result.success) {
        setError(result.error || 'Something went wrong');
        return;
      }
      setMessage(ok);
      router.refresh();
    });
  };

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
      <h2 className="text-lg font-semibold text-gray-900">
        Share registration details with every sponsor
      </h2>
      <p className="mt-2 text-sm text-gray-600">
        Optional, and separate from badge scans: this lets all of the event&apos;s
        sponsors receive your details without scanning your badge. Refusing or
        withdrawing never affects your ticket or access to {eventName}.
      </p>

      <div className="mt-4 rounded-lg border border-gray-100 bg-gray-50 p-4 text-sm text-gray-700">
        <p className="font-medium text-gray-800">Disclosure text (evidence)</p>
        <p className="mt-2 leading-relaxed">{consentText}</p>
        <p className="mt-3 text-xs text-gray-500">Version: {consentVersion}</p>
      </div>

      <dl className="mt-4 grid gap-2 text-sm text-gray-700 sm:grid-cols-2">
        <div>
          <dt className="text-xs uppercase tracking-wide text-gray-500">
            Current status
          </dt>
          <dd className="mt-0.5 font-medium capitalize text-gray-900">
            {status === 'none' ? 'No choice recorded' : status}
          </dd>
        </div>
        {grantedAt && (
          <div>
            <dt className="text-xs uppercase tracking-wide text-gray-500">
              Last grant
            </dt>
            <dd className="mt-0.5">{formatConsentTime(grantedAt)}</dd>
          </div>
        )}
        {withdrawnAt && (
          <div>
            <dt className="text-xs uppercase tracking-wide text-gray-500">
              Withdrawn
            </dt>
            <dd className="mt-0.5">{formatConsentTime(withdrawnAt)}</dd>
          </div>
        )}
      </dl>

      <div className="mt-6 flex flex-wrap gap-3">
        {active ? (
          <button
            type="button"
            disabled={isPending}
            onClick={() =>
              run(
                () => withdrawSponsorDataSharingAction(eventSlug),
                badgeScansFollowThis
                  ? "Consent withdrawn. Sponsors no longer receive your details without a badge scan, and because you haven't made a badge-scan choice, badge scans now save nothing about you either. Change that under Badge scans."
                  : 'Consent withdrawn. Sponsors no longer receive your details without a badge scan. Badge scans keep your badge-scan choice.'
              )
            }
            className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
          >
            {isPending ? 'Saving…' : 'Withdraw consent'}
          </button>
        ) : (
          <button
            type="button"
            disabled={isPending}
            onClick={() =>
              run(
                () => grantSponsorDataSharingAction(eventSlug),
                badgeScansFollowThis
                  ? "Consent saved. Event sponsors may receive your registration details, and because you haven't made a badge-scan choice, badge scans share them too. Change that under Badge scans."
                  : 'Consent saved. Event sponsors may receive your registration details.'
              )
            }
            className="rounded-lg bg-nebula-600 px-4 py-2 text-sm font-medium text-white hover:bg-nebula-700 disabled:opacity-60"
          >
            {isPending ? 'Saving…' : 'I agree — share with sponsors'}
          </button>
        )}
      </div>

      {error && (
        <p role="alert" className="mt-4 text-sm text-red-700">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="mt-4 text-sm text-green-700">
          {message}
        </p>
      )}
    </section>
  );
}
