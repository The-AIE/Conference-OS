'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { setBadgeScanSharingAction } from './actions';
import { formatConsentTime } from "./consent-time";
import type { BadgeScanSharing } from '@/lib/sponsor-consent';

type Basis = BadgeScanSharing['basis'];

interface BadgeScanControlsProps {
  eventSlug: string;
  disclosureText: string;
  disclosureVersion: string;
  sharing: boolean;
  basis: Basis;
  choiceAt: string | null;
}

export function statusLine(sharing: boolean, basis: Basis): string {
  if (basis === 'not-disclosed') return 'Off until you turn it on';
  if (basis === 'sponsor-sharing-granted') {
    return 'On (you agreed to share with sponsors)';
  }
  if (basis === 'sponsor-sharing-declined') {
    return 'Off (you declined sponsor sharing)';
  }
  return sharing ? 'On' : 'Off';
}

export function BadgeScanControls({
  eventSlug,
  disclosureText,
  disclosureVersion,
  sharing,
  basis,
  choiceAt,
}: BadgeScanControlsProps) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const change = (next: boolean) => {
    setError(null);
    setMessage(null);
    startTransition(async () => {
      const result = await setBadgeScanSharingAction(eventSlug, next);
      if (!result.success) {
        setError(result.error || 'Something went wrong');
        return;
      }
      setMessage(
        next
          ? 'Badge scans share your details with the sponsor that scans you.'
          : 'Badge scans no longer share your details. Sponsors that scan your badge save nothing about you.'
      );
      router.refresh();
    });
  };

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
      <h2 className="text-lg font-semibold text-gray-900">
        Badge scans at sponsor booths
      </h2>
      <p className="mt-2 text-sm text-gray-600">
        Letting a sponsor scan your badge shares your details with that sponsor
        only. Turning this off never affects your ticket or check-in.
      </p>

      <div className="mt-4 rounded-lg border border-gray-100 bg-gray-50 p-4 text-sm text-gray-700">
        <p className="font-medium text-gray-800">Disclosure text (evidence)</p>
        <p className="mt-2 leading-relaxed">{disclosureText}</p>
        <p className="mt-3 text-xs text-gray-500">Version: {disclosureVersion}</p>
      </div>

      <dl className="mt-4 grid gap-2 text-sm text-gray-700 sm:grid-cols-2">
        <div>
          <dt className="text-xs uppercase tracking-wide text-gray-500">
            Current status
          </dt>
          <dd className="mt-0.5 font-medium text-gray-900">
            {statusLine(sharing, basis)}
          </dd>
        </div>
        {choiceAt && (
          <div>
            <dt className="text-xs uppercase tracking-wide text-gray-500">
              Last changed
            </dt>
            <dd className="mt-0.5">{formatConsentTime(choiceAt)}</dd>
          </div>
        )}
      </dl>

      <div className="mt-6 flex flex-wrap gap-3">
        {sharing ? (
          <button
            type="button"
            disabled={isPending}
            onClick={() => change(false)}
            className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
          >
            {isPending ? 'Saving…' : 'Turn off badge-scan sharing'}
          </button>
        ) : (
          <button
            type="button"
            disabled={isPending}
            onClick={() => change(true)}
            className="rounded-lg bg-nebula-600 px-4 py-2 text-sm font-medium text-white hover:bg-nebula-700 disabled:opacity-60"
          >
            {isPending ? 'Saving…' : 'Share my details on badge scans'}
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
