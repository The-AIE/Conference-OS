/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


/*
 * Keep legal-document database loaders server-only. Pure helpers in src/lib/legal-documents.ts must
 * remain usable by clients without bundling PostgreSQL or Prisma.
 */

import { createLogger } from "@/lib/logger";
import 'server-only';

import type { LegalDocType, OrganizationLegalDocument } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  LEGAL_DOC_META,
  LEGAL_DOC_TYPES,
  isPublishedLegalDocument,
  type LegalDocTypeValue,
} from '@/lib/legal-documents';
import { getOrganization } from '@/lib/organization';
import { formatTicketRefundTransferDeadline } from '@/lib/ticket-refund-deadline';

const log = createLogger("lib-legal-documents-db");

/**
 * Load the singleton org's document for a docType when published.
 * Returns null when the org is missing, the table is missing, or no
 * published non-empty row exists — callers use the template fallback.
 */
export async function getPublishedLegalDocument(
  docType: LegalDocTypeValue
): Promise<OrganizationLegalDocument | null> {
  try {
    const organization = await getOrganization();
    if (!organization) return null;

    const doc = await prisma.organizationLegalDocument.findUnique({
      where: {
        organizationId_docType: {
          organizationId: organization.id,
          docType,
        },
      },
    });
    return isPublishedLegalDocument(doc) ? doc : null;
  } catch (error) {
    // Table missing, DB down at build/prerender, or transient connectivity —
    // degrade to the in-repo template rather than 500 the public legal page.
    // getOrganization swallows P2021 (table missing) and P2022 (column
    // missing); ECONNREFUSED from Organization reads is handled here so
    // legal pages stay available offline.
    const code = (error as { code?: string })?.code;
    if (code !== 'P2021' && code !== 'ECONNREFUSED' && code !== 'P1001') {
      log.warn('[legal-documents] load failed; using template fallback', { code: code });
    }
    return null;
  }
}

/**
 * List all document types for the admin editor, with the current row when
 * present (including unpublished drafts).
 */
export async function listLegalDocumentsForAdmin(): Promise<
  Array<{
    docType: LegalDocTypeValue;
    path: string;
    defaultTitle: string;
    shortLabel: string;
    document: OrganizationLegalDocument | null;
  }>
> {
  const organization = await getOrganization();
  let byType = new Map<LegalDocType, OrganizationLegalDocument>();

  if (organization) {
    try {
      const rows = await prisma.organizationLegalDocument.findMany({
        where: { organizationId: organization.id },
      });
      byType = new Map(rows.map((row) => [row.docType, row]));
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code !== 'P2021') throw error;
    }
  }

  return LEGAL_DOC_TYPES.map((docType) => ({
    docType,
    path: LEGAL_DOC_META[docType].path,
    defaultTitle: LEGAL_DOC_META[docType].defaultTitle,
    shortLabel: LEGAL_DOC_META[docType].shortLabel,
    document: byType.get(docType) ?? null,
  }));
}

/**
 * Site-wide legal pages are not event-scoped. `{{REFUND_DEADLINE}}` therefore
 * resolves from the organization's featured event (the homepage current event).
 * Multi-event installs that should not name a single date should write
 * "one week before the event start date" in prose instead of the token.
 */
export async function getFeaturedEventRefundDeadlineLabel(): Promise<
  string | null
> {
  try {
    const organization = await getOrganization();
    if (!organization?.featuredEventId) return null;

    const event = await prisma.event.findUnique({
      where: { id: organization.featuredEventId, AND: [publicEventListingWhere()] },
      select: { startDate: true, timezone: true },
    });
    if (!event) return null;
    return formatTicketRefundTransferDeadline(event.startDate, event.timezone);
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code !== 'P2021' && code !== 'ECONNREFUSED' && code !== 'P1001') {
      log.warn('[legal-documents] featured-event deadline lookup failed', {
        code: code,
      });
    }
    return null;
  }
}
