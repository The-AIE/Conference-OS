/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReactNode } from 'react';
import {
  getFeaturedEventRefundDeadlineLabel,
  getPublishedLegalDocument,
} from '@/lib/legal-documents-db';
import {
  markdownToSafeLegalHtml,
  resolveLegalDocumentSource,
  type LegalDocTypeValue,
} from '@/lib/legal-documents';
import { substituteRefundDeadlineToken } from '@/lib/ticket-refund-deadline';
import { LegalPageShell } from './legal-page-shell';

// Pages that render this component read OrganizationLegalDocument at request
// time. Force dynamic so build-time prerender does not need a live database
// (same posture as /news and /speakers).

export interface LegalDocumentPageProps {
  docType: LegalDocTypeValue;
  /** Title used when falling back to the in-repo template. */
  fallbackTitle: string;
  /** Template JSX — only rendered when no published override exists. */
  fallback: ReactNode;
  /**
   * Organizer-configured entity name, threaded into the template notice so
   * the banner matches the body's substitution (never shown on published
   * overrides, which suppress the notice entirely).
   */
  legalEntityName?: string | null;
  /**
   * Revision date for the in-repo template fallback. Published overrides use
   * their own row's lastUpdated; this only affects the template path.
   */
  fallbackLastUpdated?: string;
}

/**
 * Public legal route body (#1108).
 *
 * Loads the Organization singleton's document for `docType`. When present and
 * published, renders sanitized markdown and never emits template language.
 * Otherwise renders the hardcoded template with the template notice.
 */
export async function LegalDocumentPage({
  docType,
  fallbackTitle,
  fallback,
  legalEntityName,
  fallbackLastUpdated,
}: LegalDocumentPageProps) {
  const row = await getPublishedLegalDocument(docType);
  const source = resolveLegalDocumentSource(row);

  if (source.kind === 'override') {
    const deadlineLabel = await getFeaturedEventRefundDeadlineLabel();
    const resolvedBody = substituteRefundDeadlineToken(
      source.body,
      deadlineLabel
    );
    const safeHtml = markdownToSafeLegalHtml(resolvedBody);
    return (
      <LegalPageShell
        title={source.title}
        lastUpdated={source.lastUpdated ?? undefined}
        showTemplateNotice={false}
      >
        {/* Body is escaped then sanitized in markdownToSafeLegalHtml. */}
        <div dangerouslySetInnerHTML={{ __html: safeHtml }} />
      </LegalPageShell>
    );
  }

  return (
    <LegalPageShell
      title={fallbackTitle}
      showTemplateNotice={true}
      legalEntityName={legalEntityName}
      lastUpdated={fallbackLastUpdated}
    >
      {fallback}
    </LegalPageShell>
  );
}
