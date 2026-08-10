'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { reEnrichCrmContactAction } from '../../../actions';

export type EnrichmentSideBySideRow = {
  field: string;
  label: string;
  entered: string | null;
  enriched: string | null;
};

export default function CrmEnrichmentPanel({
  slug,
  kind,
  subjectId,
  contactId,
  sideBySide,
  provider,
  fetchedAt,
}: {
  slug: string;
  kind: string;
  subjectId: string;
  contactId: string;
  sideBySide: EnrichmentSideBySideRow[];
  provider: string | null;
  fetchedAt: string | null;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function onReEnrich() {
    setError(null);
    setMessage(null);
    startTransition(async () => {
      const result = await reEnrichCrmContactAction(
        slug,
        contactId,
        kind,
        subjectId,
      );
      if (!result.success) {
        setError(result.error ?? 'Re-enrich failed');
        return;
      }
      setMessage(result.message ?? 'Enrichment refreshed');
      router.refresh();
    });
  }

  // Entered values are the source of truth and must remain visible even when
  // no enrichment row exists (the realistic production case with the no-op
  // provider as default). Never gate the definition list on enriched data alone.
  const hasAnyEntered = sideBySide.some((row) => Boolean(row.entered?.trim()));
  const hasAnyEnriched = sideBySide.some((row) => Boolean(row.enriched?.trim()));
  const showSideBySide = hasAnyEntered || hasAnyEnriched;

  return (
    <section
      className="rounded-lg border border-gray-700 bg-gray-950/60 p-4"
      aria-labelledby="crm-enrichment-heading"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2
            id="crm-enrichment-heading"
            className="text-lg font-semibold text-white"
          >
            Entered vs. enriched
          </h2>
          <p className="mt-0.5 text-xs text-gray-400">
            Entered contact fields are source of truth and are never overwritten.
            {provider
              ? ` Provider: ${provider}.`
              : ' No enrichment row yet — run re-enrich to fetch the fixture.'}
            {fetchedAt ? ` Last fetched ${new Date(fetchedAt).toLocaleString()}.` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={onReEnrich}
          disabled={isPending}
          className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
        >
          {isPending ? 'Re-enriching…' : 'Re-enrich'}
        </button>
      </div>

      {error ? (
        <p className="mb-3 text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}
      {message ? (
        <p className="mb-3 text-sm text-green-400" role="status">
          {message}
        </p>
      ) : null}

      {!showSideBySide ? (
        <p className="text-sm text-gray-400">
          No entered or enriched values yet. Use Re-enrich to populate the
          fixture provider data alongside the entered fields.
        </p>
      ) : (
        <dl className="space-y-3">
          {sideBySide.map((row) => (
            <div
              key={row.field}
              className="grid gap-1 border-b border-gray-800 pb-3 last:border-0 sm:grid-cols-[8rem_1fr]"
            >
              <dt className="text-sm font-medium text-gray-400">{row.label}</dt>
              <dd className="text-sm text-gray-200">
                <span className="mr-2">
                  <span className="text-gray-500">entered:</span>{' '}
                  <span className="font-medium">
                    {row.entered?.trim() ? row.entered : '—'}
                  </span>
                </span>
                <span className="text-gray-600" aria-hidden>
                  ·
                </span>
                <span className="ml-2">
                  <span className="text-gray-500">enriched:</span>{' '}
                  <span className="font-medium text-sky-300">
                    {row.enriched?.trim() ? row.enriched : '—'}
                  </span>
                </span>
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
