'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { requireSiteAdmin } from '@/lib/event-permission';
import { ExportRowLimitError } from '@/lib/data-subject-rights/export-read';
import { SubjectExportError } from '@/lib/data-subject-rights/export-error';
import { prisma } from '@/lib/db';
import {
  eraseDataSubject,
  exportDataSubject,
  isValidSubjectEmail,
  normalizeSubjectEmail,
} from '@/lib/data-subject-rights';

const COMPLIANCE_PATH = '/organizer/compliance/data-requests';

export type ExportActionResult =
  | {
      success: true;
      requestId: string;
      alreadyEmpty: boolean;
      json: string;
      csv: string;
      filenameBase: string;
    }
  | { success: false; error: string; code?: 'EXPORT_ROW_LIMIT_EXCEEDED'; requestId?: string };

export type EraseActionResult =
  | {
      success: true;
      requestId: string;
      reason?: 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED' | 'UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY' | 'UNVERIFIED_LINKED_ACCOUNT_ROWS_RETAINED; UNSUPPORTED_ACCOUNT_ID_ADDRESS_ONLY';
      alreadyErased: boolean;
      anonymizedEmail: string;
      registrationsUpdated: number;
      volunteerProfilesUpdated: number;
      volunteerBenefitGrantsUpdated: number;
    }
  | { success: false; error: string };

export async function exportDataSubjectAction(
  subjectEmailRaw: string
): Promise<ExportActionResult> {
  try {
    const clerkUserId = await requireSiteAdmin();
    const subjectEmail = normalizeSubjectEmail(subjectEmailRaw);
    if (!isValidSubjectEmail(subjectEmail)) {
      return { success: false, error: 'Enter a valid email address.' };
    }

    const result = await exportDataSubject(prisma, {
      subjectEmail,
      requestedByClerkId: clerkUserId,
    });

    revalidatePath(COMPLIANCE_PATH);
    return {
      success: true,
      requestId: result.requestId,
      alreadyEmpty: result.alreadyEmpty,
      json: result.json,
      csv: result.csv,
      filenameBase: 'dsar-export',
    };
  } catch (error) {
    if (error instanceof ExportRowLimitError) return {
      success: false, code: 'EXPORT_ROW_LIMIT_EXCEEDED',
      error: 'The export exceeded the 5,000-row limit and nothing was exported; fulfil the request with a database-side extract under the same ownership rules, or contact the maintainers.',
    };
    const requestId = error instanceof SubjectExportError ? error.requestId : undefined;
    return {
      success: false,
      error: `Export failed. No artifact was returned.${requestId ? ` Request ID: ${requestId}.` : ''}`,
      ...(requestId ? { requestId } : {}),
    };
  }
}

/**
 * Destructive: anonymizes PII in place. `confirmPhrase` must equal
 * `ERASE ${subjectEmail}` (case-insensitive email) after the UI confirm step.
 */
export async function eraseDataSubjectAction(
  subjectEmailRaw: string,
  confirmPhrase: string
): Promise<EraseActionResult> {
  try {
    const clerkUserId = await requireSiteAdmin();
    const subjectEmail = normalizeSubjectEmail(subjectEmailRaw);
    if (!isValidSubjectEmail(subjectEmail)) {
      return { success: false, error: 'Enter a valid email address.' };
    }

    const expected = `ERASE ${subjectEmail}`;
    if (confirmPhrase.trim().toLowerCase() !== expected.toLowerCase()) {
      return {
        success: false,
        error: `Type "${expected}" exactly to confirm irreversible erasure.`,
      };
    }

    const result = await eraseDataSubject(prisma, {
      subjectEmail,
      requestedByClerkId: clerkUserId,
      confirm: true,
    });

    revalidatePath(COMPLIANCE_PATH);
    return {
      success: true,
      requestId: result.requestId,
      reason: result.reason,
      alreadyErased: result.alreadyErased,
      anonymizedEmail: result.anonymizedEmail,
      registrationsUpdated: result.registrationsUpdated,
      volunteerProfilesUpdated: result.volunteerProfilesUpdated,
      volunteerBenefitGrantsUpdated: result.volunteerBenefitGrantsUpdated,
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Erasure failed',
    };
  }
}
