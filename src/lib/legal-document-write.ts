/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared OrganizationLegalDocument write checks (#2084).
 *
 * `saveLegalDocument` still inlines its own (weaker) checks — the organizer
 * form is intentionally unchanged in this change. MCP calls this function.
 * The action can switch to it later without copying the rules.
 *
 * Publish-time rules are stricter than the organizer form on purpose: a
 * published row hides the template notice and is what TermsAcceptance
 * snapshots. Drafts (isPublished false) may still contain placeholders.
 */

import {
  findUnresolvedLegalPlaceholders,
  isLegalDocType,
  isUnmodifiedLegalFallbackTemplate,
  parseIsoDateOnly,
  validateLegalDocumentInput,
  type LegalDocTypeValue,
  type LegalDocumentFormInput,
} from "./legal-documents";
import { unpublishedLegalTemplateTokenError } from "./ticket-refund-deadline";

export type LegalDocumentWriteIssue = {
  field: "docType" | "title" | "body" | "effectiveDate" | "isPublished";
  message: string;
};

export type LegalDocumentWritePlan = {
  docType: LegalDocTypeValue;
  title: string;
  body: string;
  effectiveDate: Date | null;
  isPublished: boolean;
};

export type LegalDocumentWriteResult =
  | { ok: true; plan: LegalDocumentWritePlan }
  | { ok: false; issue: LegalDocumentWriteIssue };

/**
 * Field checks shared with the organizer form, then the stricter publish
 * gate. `refundDeadlineLabel` is the featured-event substitution for
 * `{{REFUND_DEADLINE}}` (null when there is no featured event). No I/O.
 */
/** Organizer-form field checks only. No I/O. Does not apply the publish gate. */
export function legalDocumentFieldIssue(
  input: LegalDocumentFormInput
): LegalDocumentWriteIssue | null {
  if (!isLegalDocType(input.docType)) {
    return { field: "docType", message: "Unknown document type." };
  }
  const errors = validateLegalDocumentInput(input);
  const fieldOrder = ["docType", "title", "body", "effectiveDate"] as const;
  for (const field of fieldOrder) {
    const message = errors[field];
    if (message) return { field, message };
  }
  return null;
}

export function prepareLegalDocumentWrite(
  input: LegalDocumentFormInput,
  refundDeadlineLabel: string | null
): LegalDocumentWriteResult {
  const fieldIssue = legalDocumentFieldIssue(input);
  if (fieldIssue) return { ok: false, issue: fieldIssue };
  if (!isLegalDocType(input.docType)) {
    return {
      ok: false,
      issue: { field: "docType", message: "Unknown document type." },
    };
  }

  const title = input.title.trim();
  const body = input.body;
  const effectiveDate =
    input.effectiveDate && input.effectiveDate.trim() !== ""
      ? parseIsoDateOnly(input.effectiveDate)
      : null;
  if (input.effectiveDate && input.effectiveDate.trim() !== "" && !effectiveDate) {
    return {
      ok: false,
      issue: {
        field: "effectiveDate",
        message: "That date is not valid.",
      },
    };
  }

  if (input.isPublished) {
    const tokenError = unpublishedLegalTemplateTokenError(body, {
      REFUND_DEADLINE: refundDeadlineLabel,
    });
    if (tokenError) {
      return { ok: false, issue: { field: "body", message: tokenError } };
    }
    const placeholders = findUnresolvedLegalPlaceholders(body);
    if (placeholders.length > 0) {
      return {
        ok: false,
        issue: {
          field: "body",
          message: `Unresolved legal placeholders cannot be published: ${placeholders.join(", ")}.`,
        },
      };
    }
    if (isUnmodifiedLegalFallbackTemplate(body)) {
      return {
        ok: false,
        issue: {
          field: "body",
          message:
            "Refusing to publish an unmodified legal fallback template. A published row suppresses the template notice and is snapshotted into TermsAcceptance.",
        },
      };
    }
  }

  return {
    ok: true,
    plan: {
      docType: input.docType,
      title,
      body,
      effectiveDate,
      isPublished: input.isPublished,
    },
  };
}
