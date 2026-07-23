'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from 'react';
import { regenerateConnectQrAction } from './actions';

type Props = {
  eventSlug: string;
  connectUrl: string;
  qrSvg: string;
  profileVisible: boolean;
};

export function DirectoryQrCard({
  eventSlug,
  connectUrl,
  qrSvg,
  profileVisible,
}: Props) {
  const [url, setUrl] = useState(connectUrl);
  const [svg, setSvg] = useState(qrSvg);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function copyLink() {
    void navigator.clipboard.writeText(url).then(
      () => {
        setMessage('Connect link copied.');
        setError(null);
      },
      () => {
        setError('Could not copy link. Select and copy it manually.');
        setMessage(null);
      }
    );
  }

  function regenerate() {
    setMessage(null);
    setError(null);
    startTransition(async () => {
      const result = await regenerateConnectQrAction({ eventSlug });
      if (!result.success) {
        setError(result.error);
        return;
      }
      setUrl(result.connectUrl);
      setSvg(result.qrSvg);
      setMessage(
        'QR regenerated. Old printed codes and links will no longer work.'
      );
    });
  }

  return (
    <section
      className="rounded-2xl border border-nebula-200 bg-white p-6 shadow-sm print:border-gray-400 print:shadow-none"
      aria-labelledby="directory-qr-heading"
    >
      <h2
        id="directory-qr-heading"
        className="text-lg font-semibold text-gray-900"
      >
        Your connect QR
      </h2>
      <p className="mt-1 text-sm text-gray-600">
        Others scan this at the event to see the fields you chose to share and
        connect or message you (subject to your contact policy). Email and phone
        never appear.
      </p>

      {!profileVisible && (
        <p
          className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
          role="status"
        >
          You are not listed in the directory yet. Opt in above so scanners see
          your projected profile. The link still works for connect once you
          appear.
        </p>
      )}

      <div className="mt-6 flex flex-col items-center gap-6 sm:flex-row sm:items-start">
        <div
          className="shrink-0 rounded-xl border border-gray-200 bg-white p-3"
          // SVG is generated server-side from our opaque URL only.
          dangerouslySetInnerHTML={{ __html: svg }}
        />
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
              Deep link
            </p>
            <p className="mt-1 break-all font-mono text-xs text-gray-800 sm:text-sm">
              {url}
            </p>
          </div>
          <div className="flex flex-wrap gap-2 print:hidden">
            <button
              type="button"
              onClick={copyLink}
              className="inline-flex items-center justify-center rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
            >
              Copy link
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center justify-center rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
            >
              Print
            </button>
            <button
              type="button"
              onClick={regenerate}
              disabled={pending}
              className="inline-flex items-center justify-center rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 disabled:opacity-60"
            >
              {pending ? 'Regenerating…' : 'Regenerate QR'}
            </button>
          </div>
          <p className="text-xs text-gray-500 print:hidden">
            Regenerating invalidates old codes. Message history is unchanged.
          </p>
        </div>
      </div>

      {message && (
        <p className="mt-4 text-sm font-medium text-green-700" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="mt-4 text-sm font-medium text-red-700" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
