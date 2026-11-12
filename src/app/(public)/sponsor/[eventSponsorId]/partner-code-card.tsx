'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Partner portal card (#27): the partner's community code and the partner
 * page link that applies it automatically, each with a copy button.
 */

import { useState } from 'react';
import { Check, Copy, Ticket } from 'lucide-react';

export type PartnerCodeCardProps = {
  code: string;
  label: string | null;
  /** False when the code is expired or at its use limit (checkout rejects it). */
  live: boolean;
  partnerPagePath: string;
};

function CopyRow({
  title,
  value,
  absolute = false,
}: {
  title: string;
  value: string;
  /** Copy as a full URL on this site (value is a path). */
  absolute?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  // Set when the clipboard refuses: show the full text to copy by hand.
  const [manual, setManual] = useState<string | null>(null);
  const copy = async () => {
    const text = absolute ? `${window.location.origin}${value}` : value;
    try {
      await navigator.clipboard.writeText(text);
      setManual(null);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
      setManual(text);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-28 text-sm text-gray-500">{title}</span>
      <code className="min-w-0 break-all rounded bg-gray-100 px-2 py-1 text-sm text-gray-900">
        {value}
      </code>
      <button
        type="button"
        onClick={copy}
        className="inline-flex items-center gap-1 rounded-md border border-gray-300 px-2 py-1 text-xs text-gray-700 hover:bg-gray-50"
        aria-label={`Copy ${title.toLowerCase()}`}
      >
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        {copied ? 'Copied' : 'Copy'}
      </button>
      {manual && (
        <p role="alert" className="w-full text-xs text-amber-700">
          Couldn&apos;t copy automatically. Select and copy:{' '}
          <span className="select-all break-all font-mono text-gray-900">{manual}</span>
        </p>
      )}
    </div>
  );
}

export default function PartnerCodeCard({
  code,
  label,
  live,
  partnerPagePath,
}: PartnerCodeCardProps) {
  return (
    <section
      className="mt-10 rounded-lg border border-gray-200 bg-white p-5"
      aria-labelledby="partner-code-heading"
    >
      <h2
        id="partner-code-heading"
        className="flex items-center gap-2 text-lg font-semibold text-gray-900"
      >
        <Ticket className="h-5 w-5 text-[#0055FF]" /> Your community code
      </h2>
      {live ? (
        <>
          <p className="mt-1 text-sm text-gray-600">
            {label ? `${label} any ticket for your members.` : 'A discount for your members.'}{' '}
            Anyone who registers from your partner page gets it automatically.
          </p>
          <div className="mt-4 space-y-2">
            <CopyRow title="Code" value={code} />
            <CopyRow title="Partner page" value={partnerPagePath} absolute />
          </div>
        </>
      ) : (
        <p role="status" className="mt-1 text-sm text-amber-700">
          Your code {code} has expired or reached its limit, so it won&apos;t work at
          checkout. Ask the organizer for a new one.
        </p>
      )}
    </section>
  );
}
