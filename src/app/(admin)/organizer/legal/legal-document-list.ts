/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * Server-safe shapes and helpers shared by the legal documents page (a Server
 * Component) and its client editor. Keep runtime helpers the page calls during
 * render here, never in the 'use client' module: on the server, a named export
 * of a client module is a client reference, not a callable function, so calling
 * it fails the Server Components render (#712).
 */

import type { OrganizationLegalDocument } from '@prisma/client';
import type { LegalDocTypeValue } from '@/lib/legal-documents';

export interface LegalDocListItem {
  docType: LegalDocTypeValue;
  path: string;
  defaultTitle: string;
  shortLabel: string;
  document: {
    id: string;
    title: string;
    body: string;
    isPublished: boolean;
    effectiveDate: string | null;
    updatedAt: string;
  } | null;
}

/** Serialize a Prisma row for the client (dates → ISO strings). */
export function serializeLegalDocument(
  doc: Pick<
    OrganizationLegalDocument,
    'id' | 'title' | 'body' | 'isPublished' | 'effectiveDate' | 'updatedAt'
  > | null
): LegalDocListItem['document'] {
  if (!doc) return null;
  return {
    id: doc.id,
    title: doc.title,
    body: doc.body,
    isPublished: doc.isPublished,
    effectiveDate: doc.effectiveDate
      ? doc.effectiveDate.toISOString().slice(0, 10)
      : null,
    updatedAt: doc.updatedAt.toISOString(),
  };
}
