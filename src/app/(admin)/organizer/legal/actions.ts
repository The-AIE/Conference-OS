'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  LEGAL_DOC_META,
  isLegalDocType,
  parseIsoDateOnly,
  validateLegalDocumentInput,
  type LegalDocumentFieldErrors,
  type LegalDocumentFormInput,
  type LegalDocTypeValue,
} from '@/lib/legal-documents';
import { getFeaturedEventRefundDeadlineLabel } from '@/lib/legal-documents-db';
import { getOrCreateOrganization } from '@/lib/organization';
import { unpublishedLegalTemplateTokenError } from '@/lib/ticket-refund-deadline';

export interface SaveLegalDocumentResult {
  ok: boolean;
  errors?: LegalDocumentFieldErrors;
  message?: string;
}

/**
 * Create or update the singleton Organization's document for a docType.
 * Site-admin only (not event-scoped). Upserts on (organizationId, docType).
 */
export async function saveLegalDocument(
  input: LegalDocumentFormInput
): Promise<SaveLegalDocumentResult> {
  await requireAdmin();

  const errors = validateLegalDocumentInput(input);
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  if (!isLegalDocType(input.docType)) {
    return { ok: false, errors: { docType: 'Unknown document type.' } };
  }
  const docType: LegalDocTypeValue = input.docType;

  const title = input.title.trim();
  const body = input.body;
  const isPublished = Boolean(input.isPublished);
  const effectiveDate =
    input.effectiveDate && input.effectiveDate.trim() !== ''
      ? parseIsoDateOnly(input.effectiveDate)
      : null;

  if (isPublished) {
    const deadlineLabel = await getFeaturedEventRefundDeadlineLabel();
    const tokenError = unpublishedLegalTemplateTokenError(body, {
      REFUND_DEADLINE: deadlineLabel,
    });
    if (tokenError) {
      return { ok: false, errors: { body: tokenError } };
    }
  }

  try {
    const organization = await getOrCreateOrganization();

    await prisma.organizationLegalDocument.upsert({
      where: {
        organizationId_docType: {
          organizationId: organization.id,
          docType,
        },
      },
      create: {
        organizationId: organization.id,
        docType,
        title,
        body,
        effectiveDate,
        isPublished,
      },
      update: {
        title,
        body,
        effectiveDate,
        isPublished,
      },
    });
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === 'P2021') {
      return {
        ok: false,
        message:
          'The OrganizationLegalDocument table does not exist yet. Apply the pending database migration, then try again.',
      };
    }
    throw error;
  }

  const publicPath = LEGAL_DOC_META[docType].path;
  revalidatePath(publicPath);
  revalidatePath('/organizer/legal');

  return { ok: true };
}
