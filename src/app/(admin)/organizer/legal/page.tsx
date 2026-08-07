/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * Site-wide legal documents (#1108).
 *
 * Admin-level (requireAdmin), not event-scoped — same posture as
 * /organizer/organization. Public routes fall back to templates until a
 * document is saved and published here.
 */
export const dynamic = 'force-dynamic';

import type { Metadata } from 'next';
import { requireAdmin } from '@/lib/auth';
import { listLegalDocumentsForAdmin } from '@/lib/legal-documents-db';
import LegalDocumentsClient, { serializeLegalDocument } from './legal-client';

export const metadata: Metadata = {
  title: 'Legal documents',
  description: 'Edit site-wide terms, privacy, and other legal pages.',
};

export default async function LegalDocumentsPage() {
  await requireAdmin();

  const items = await listLegalDocumentsForAdmin();
  const clientItems = items.map((item) => ({
    docType: item.docType,
    path: item.path,
    defaultTitle: item.defaultTitle,
    shortLabel: item.shortLabel,
    document: serializeLegalDocument(item.document),
  }));

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:px-8">
      <header className="mb-8">
        <h1 className="text-2xl font-bold text-white">Legal documents</h1>
        <p className="mt-2 max-w-2xl text-sm text-gray-400">
          Site-wide policies served at /terms, /privacy, /cookies, /code-of-conduct,
          /accessibility, and /refunds. Paste counsel-reviewed Markdown for this
          install — never hardcode a customer&apos;s legal text into shared
          source. Until a document is published, the public page shows the
          ConferenceOS template with a clear template notice.
        </p>
      </header>

      <LegalDocumentsClient items={clientItems} />
    </div>
  );
}
