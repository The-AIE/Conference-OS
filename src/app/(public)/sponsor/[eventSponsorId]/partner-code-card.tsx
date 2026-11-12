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
  partnerPagePath: string;
};

function CopyRow({ title, value }: { title: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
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
    </div>
  );
}

export default function PartnerCodeCard({ code, label, partnerPagePath }: PartnerCodeCardProps) {
  const pageUrl =
    typeof window === 'undefined' ? partnerPagePath : `${window.location.origin}${partnerPagePath}`;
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
      <p className="mt-1 text-sm text-gray-600">
        {label ? `${label} any ticket for your members.` : 'A discount for your members.'}{' '}
        Anyone who registers from your partner page gets it automatically.
      </p>
      <div className="mt-4 space-y-2">
        <CopyRow title="Code" value={code} />
        <CopyRow title="Partner page" value={pageUrl} />
      </div>
    </section>
  );
}
