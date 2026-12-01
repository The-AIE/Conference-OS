/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';


/**
 * Require termsAccepted to be strictly true on every public purchase and insert the immutable
 * TermsAcceptance snapshot in the same transaction as Registration so no ticket exists without
 * evidence. Bind acceptance to the exact version token rendered, including the published updatedAt
 * and interpolated refund-deadline label when used, and reject stale tokens rather than storing
 * text the buyer did not see.
 */

import type { LegalDocType, Prisma } from '@prisma/client';
import { isPublishedLegalDocument } from '@/lib/legal-documents';
import {
  TERMS_OF_SERVICE_TEMPLATE_TEXT,
  TERMS_TEMPLATE_DOCUMENT_UPDATED_AT,
} from '@/lib/terms-template-content';
import {
  REFUND_DEADLINE_TOKEN,
  formatTicketRefundTransferDeadline,
  substituteRefundDeadlineToken,
} from '@/lib/ticket-refund-deadline';

export const TERMS_ACCEPTANCE_REQUIRED_ERROR =
  'You must accept the Terms of Service to register';

/**
 * Form-binding token when the page rendered the in-repo TERMS template
 * (no published OrganizationLegalDocument override).
 */
export const TERMS_TEMPLATE_VERSION_TOKEN = 'template';

export const TERMS_UPDATED_WHILE_REGISTERING_ERROR =
  'The Terms of Service were updated while you were registering. Please review the current terms and accept again.';

/**
 * Thrown when the buyer’s form-bound TERMS version no longer matches the
 * document resolved at accept time (published text changed, or
 * template↔published flipped). Server actions map this to `{ error }`.
 */
export class TermsDocumentStaleError extends Error {
  constructor(message = TERMS_UPDATED_WHILE_REGISTERING_ERROR) {
    super(message);
    this.name = 'TermsDocumentStaleError';
  }
}

export type TermsAcceptedResult =
  | { ok: true }
  | { ok: false; error: string };

/**
 * Hard boolean gate: only the literal `true` passes.
 * Unchecked (false) and omitted (undefined) both reject.
 */
export function assertTermsAccepted(raw: unknown): TermsAcceptedResult {
  if (raw === true) return { ok: true };
  return { ok: false, error: TERMS_ACCEPTANCE_REQUIRED_ERROR };
}

export type TermsSnapshot = {
  docType: LegalDocType;
  contentSnapshot: string;
  documentUpdatedAt: Date;
  /**
   * Form-binding token: `TERMS_TEMPLATE_VERSION_TOKEN` ("template") when the
   * in-repo fallback applies; otherwise the published doc’s `updatedAt` as
   * an ISO-8601 string, with `|deadline=<label>` appended only when the
   * published body interpolates `{{REFUND_DEADLINE}}`.
   */
  versionToken: string;
};

type TermsSnapshotClient = {
  organization: {
    findFirst: () => Promise<{
      id: string;
      featuredEventId?: string | null;
    } | null>;
  };
  event?: {
    findUnique: (args: {
      where: Prisma.EventWhereUniqueInput;
      select: { startDate: true; timezone: true };
    }) => Promise<{ startDate: Date; timezone: string } | null>;
  };
  organizationLegalDocument: {
    findUnique: (args: {
      where: {
        organizationId_docType: {
          organizationId: string;
          docType: LegalDocType;
        };
      };
      select: {
        body: true;
        isPublished: true;
        updatedAt: true;
      };
    }) => Promise<{
      body: string;
      isPublished: boolean;
      updatedAt: Date;
    } | null>;
  };
};

async function featuredEventDeadlineLabel(
  db: TermsSnapshotClient,
  featuredEventId: string | null | undefined
): Promise<string | null> {
  if (!featuredEventId || !db.event?.findUnique) return null;
  const event = await db.event.findUnique({
    where: { id: featuredEventId, AND: [publicEventListingWhere()] },
    select: { startDate: true, timezone: true },
  });
  if (!event) return null;
  return formatTicketRefundTransferDeadline(event.startDate, event.timezone);
}

function templateSnapshot(): TermsSnapshot {
  return {
    docType: 'TERMS',
    contentSnapshot: TERMS_OF_SERVICE_TEMPLATE_TEXT,
    documentUpdatedAt: TERMS_TEMPLATE_DOCUMENT_UPDATED_AT,
    versionToken: TERMS_TEMPLATE_VERSION_TOKEN,
  };
}

/**
 * Load the TERMS snapshot currently in force (no form-binding check).
 *
 * Tolerate only the same connectivity/schema codes `getPublishedLegalDocument`
 * treats as soft-degrade (P2021 / P1001 / ECONNREFUSED). Any other error
 * rethrows so acceptance fails closed rather than recording the wrong document.
 */
async function loadTermsSnapshot(
  db: TermsSnapshotClient
): Promise<TermsSnapshot> {
  try {
    const organization = await db.organization.findFirst();
    if (organization) {
      const doc = await db.organizationLegalDocument.findUnique({
        where: {
          organizationId_docType: {
            organizationId: organization.id,
            docType: 'TERMS',
          },
        },
        select: {
          body: true,
          isPublished: true,
          updatedAt: true,
        },
      });
      if (isPublishedLegalDocument(doc) && doc) {
        const deadlineLabel = await featuredEventDeadlineLabel(
          db,
          organization.featuredEventId
        );
        return {
          docType: 'TERMS',
          contentSnapshot: substituteRefundDeadlineToken(
            doc.body,
            deadlineLabel
          ),
          documentUpdatedAt: doc.updatedAt,
          // Bind a terms snapshot version to the featured event refund-deadline label when and only when the
          // published body interpolates that value, preventing an event move from storing terms the buyer
          // never saw. Do not append the deadline for documents that omit it, because byte-identical terms
          // must not become stale merely when the featured event moves.
          versionToken: doc.body.includes(REFUND_DEADLINE_TOKEN)
            ? `${doc.updatedAt.toISOString()}|deadline=${deadlineLabel ?? 'none'}`
            : doc.updatedAt.toISOString(),
        };
      }
    }
  } catch (error) {
    // Match getPublishedLegalDocument tolerated codes exactly; fail closed
    // on everything else (unlike the public legal page, which soft-falls
    // through more broadly for display availability).
    const code = (error as { code?: string })?.code;
    if (code !== 'P2021' && code !== 'ECONNREFUSED' && code !== 'P1001') {
      throw error;
    }
  }

  return templateSnapshot();
}

/**
 * Version token for register/group/invoice forms at page-load time.
 * Submit this back as `termsDocumentUpdatedAt` with the acceptance checkbox.
 */
export async function getTermsDocumentUpdatedAtForForm(
  db: TermsSnapshotClient
): Promise<string> {
  const snapshot = await loadTermsSnapshot(db);
  return snapshot.versionToken;
}

/**
 * Resolve the exact TERMS content to snapshot at accept time, bound to what
 * the buyer’s form claimed to show via `submittedDocumentUpdatedAt`.
 *
 * On version mismatch (doc revised while the tab was open, or
 * template-vs-published flipped), throws `TermsDocumentStaleError` — never
 * silently stores either version.
 */
export async function resolveTermsSnapshot(
  db: TermsSnapshotClient,
  submittedDocumentUpdatedAt: string
): Promise<TermsSnapshot> {
  const snapshot = await loadTermsSnapshot(db);
  if (submittedDocumentUpdatedAt !== snapshot.versionToken) {
    throw new TermsDocumentStaleError();
  }
  return snapshot;
}

export type CreateTermsAcceptanceInput = {
  registrationId: string;
  contentSnapshot: string;
  documentUpdatedAt: Date;
  docType?: LegalDocType;
  ip?: string | null;
  userAgent?: string | null;
  /**
   * Stripe Checkout Session ID, null at acceptance because registration is created before
   * /api/checkout starts the session. Backfilling from checkout for chargeback evidence remains
   * optional future work; this clickwrap writer does not perform that backfill.
   */
  stripeSessionId?: string | null;
};

function toTermsAcceptanceCreateData(input: CreateTermsAcceptanceInput) {
  if (!input.contentSnapshot.trim()) {
    throw new Error('TermsAcceptance contentSnapshot must be non-empty');
  }
  return {
    registrationId: input.registrationId,
    docType: input.docType ?? ('TERMS' as LegalDocType),
    // Preserve exact accepted text (including trailing newlines) for audit fidelity.
    contentSnapshot: input.contentSnapshot,
    documentUpdatedAt: input.documentUpdatedAt,
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
    // Null until a future checkout backfill (see field TODO above).
    stripeSessionId: input.stripeSessionId ?? null,
  };
}

/**
 * Insert a TermsAcceptance row. Call inside the same transaction that creates
 * the Registration so acceptance evidence is atomic with the ticket hold.
 */
export async function createTermsAcceptanceInTransaction(
  tx: Prisma.TransactionClient,
  input: CreateTermsAcceptanceInput
): Promise<void> {
  await tx.termsAcceptance.create({
    data: toTermsAcceptanceCreateData(input),
  });
}

/**
 * Batch-insert TermsAcceptance rows (group purchase: one buyer click → N seats).
 * Prefer this over sequential `create` inside inventory transactions so the
 * serialization-conflict window stays narrow under concurrent buyers.
 */
export async function createManyTermsAcceptancesInTransaction(
  tx: Prisma.TransactionClient,
  inputs: CreateTermsAcceptanceInput[]
): Promise<void> {
  if (inputs.length === 0) return;
  await tx.termsAcceptance.createMany({
    data: inputs.map(toTermsAcceptanceCreateData),
  });
}
