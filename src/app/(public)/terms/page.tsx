/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Metadata } from 'next';
import { getOrganization } from '@/lib/organization';
import { TERMS_TEMPLATE_LAST_UPDATED } from '@/lib/terms-template-content';
import { LegalDocumentPage } from '../_components/legal-document-page';
import { TermsTemplateFallback } from './terms-template-fallback';

// Reads OrganizationLegalDocument at request time — do not prerender without DB.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Terms of Service — ConferenceOS',
  description:
    'Template terms of service for ticket purchase, registration, liability, and acceptable use on this conference platform. Review with counsel before launch.',
};

export default async function TermsOfServicePage() {
  // Same org resolution path as LegalDocumentPage / getPublishedLegalDocument
  // (getOrganization singleton). Used only for template-fallback substitution;
  // published overrides never emit this template.
  //
  // Failure-tolerant on purpose: getOrganization() swallows P2021 (table
  // missing) and P2022 (column missing) and re-throws connection-level
  // errors (P1001/ECONNREFUSED), but this page must
  // keep the same degrade-to-template behavior getPublishedLegalDocument()
  // guarantees — a DB outage renders the generic template (placeholder name),
  // never a 500 on the public terms page.
  let legalEntityName: string | null = null;
  try {
    const organization = await getOrganization();
    legalEntityName = organization?.legalEntityName ?? null;
  } catch {
    legalEntityName = null;
  }

  return (
    <LegalDocumentPage
      docType="TERMS"
      fallbackTitle="Terms of Service"
      legalEntityName={legalEntityName}
      // Force majeure, assumption-of-risk, and arbitration clauses added
      // 2026-08-10 — the template's revision date must reflect material
      // changes, not inherit the shell's older default. Same constant as
      // TERMS_TEMPLATE_DOCUMENT_UPDATED_AT (#1408).
      fallbackLastUpdated={TERMS_TEMPLATE_LAST_UPDATED}
      fallback={<TermsTemplateFallback legalEntityName={legalEntityName} />}
    />
  );
}

// Re-export for callers/tests that previously imported from the page module.
export {
  TermsTemplateFallback,
  resolveOrganisationNameDisplay,
  type TermsTemplateFallbackProps,
} from './terms-template-fallback';
