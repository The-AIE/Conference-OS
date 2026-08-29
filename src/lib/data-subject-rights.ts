/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * GDPR/CCPA data-subject rights (#140): export + erase/anonymize.
 *
 * Erasure anonymizes PII in place (no hard deletes) so financial/order
 * referential integrity is preserved. Export is scoped strictly to the
 * subject email and any clerkUserId values found on that subject's rows.
 */

import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { openRegistrationAnswerValue } from '@/lib/registration-answer-encryption';

export const REDACTED_NAME = 'Redacted';
const ERASED_EMAIL_DOMAIN = 'erased.invalid';

export type DataSubjectRequestType = 'EXPORT' | 'ERASURE';
export type DataSubjectRequestStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'FAILED';

/**
 * Delegate surface used inside export/erase. Intentionally omits
 * `$transaction`: Prisma's interactive `TransactionClient` is the same
 * model delegates without `$transaction` / `$connect` / `$extends`, so
 * `tx` is a structural match for this Pick (verified against
 * `Prisma.TransactionClient`, not assumed).
 */
export type DataSubjectDb = Pick<
  PrismaClient,
  | 'registration'
  | 'registrationAnswer'
  | 'scholarshipApplication'
  | 'virtualRegistration'
  | 'ticketOrder'
  | 'groupSeat'
  | 'cfpSubmission'
  | 'speakerComm'
  | 'dataSubjectRequest'
  | 'auditLog'
>;

/**
 * Outer client for `eraseDataSubject`. `$transaction` lives only here so
 * the inner `tx` remains assignable to `DataSubjectDb`.
 */
export type DataSubjectTransactionalDb = DataSubjectDb &
  Pick<PrismaClient, '$transaction'>;

/**
 * Interactive-transaction budget for one subject's erasure.
 *
 * Prisma's default interactive-transaction `timeout` is 5s. A subject with
 * many registrations (plus answers, scholarships, orders, seats, CFP rows,
 * and speaker comms) runs seven sequential per-row read/update loops; 5s
 * is tight at that volume. 30s / 10s maxWait is a measured judgment for
 * current per-event subject scale — revisit (and escalate to the #1608 1b
 * step-machine) if real subjects exceed it.
 */
export const ERASE_DATA_SUBJECT_TX_TIMEOUT_MS = 30_000;
export const ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS = 10_000;

export function normalizeSubjectEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidSubjectEmail(email: string): boolean {
  const normalized = normalizeSubjectEmail(email);
  // Practical DSAR gate — not a full RFC parser.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized);
}

/** Non-reversible anonymized mailbox for an erased subject. */
export function anonymizeEmail(email: string): string {
  const normalized = normalizeSubjectEmail(email);
  const digest = createHash('sha256').update(normalized).digest('hex').slice(0, 12);
  return `erased+${digest}@${ERASED_EMAIL_DOMAIN}`;
}

export function isAnonymizedEmail(email: string): boolean {
  const normalized = normalizeSubjectEmail(email);
  return (
    normalized.startsWith('erased+') &&
    normalized.endsWith(`@${ERASED_EMAIL_DOMAIN}`)
  );
}

export type RegistrationPiiSnapshot = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  emailVerifyTokenHash: string | null;
  phoneVerifyCodeHash: string | null;
  transferTokenHash?: string | null;
};

/** True when registration PII already matches the erasure shape (idempotent). */
export function isRegistrationErased(reg: RegistrationPiiSnapshot): boolean {
  return (
    reg.firstName === REDACTED_NAME &&
    reg.lastName === REDACTED_NAME &&
    isAnonymizedEmail(reg.email) &&
    reg.phone == null &&
    reg.emailVerifyTokenHash == null &&
    reg.phoneVerifyCodeHash == null &&
    (reg.transferTokenHash == null || reg.transferTokenHash === undefined)
  );
}

/**
 * Prisma update payload for Registration PII. Uses the *current* email as the
 * hash input when still live; if already anonymized, keeps that email.
 */
export function registrationErasureUpdate(
  currentEmail: string
): Prisma.RegistrationUpdateInput {
  const email = isAnonymizedEmail(currentEmail)
    ? normalizeSubjectEmail(currentEmail)
    : anonymizeEmail(currentEmail);
  return {
    firstName: REDACTED_NAME,
    lastName: REDACTED_NAME,
    email,
    phone: null,
    emailVerifyTokenHash: null,
    emailVerifyExpiresAt: null,
    phoneVerifyCodeHash: null,
    phoneVerifyExpiresAt: null,
    transferTokenHash: null,
    transferTokenExpiresAt: null,
  };
}

/** Emails to match when looking up a subject (original + deterministic erased). */
export function subjectEmailLookupValues(subjectEmail: string): string[] {
  const email = normalizeSubjectEmail(subjectEmail);
  const erased = anonymizeEmail(email);
  return email === erased ? [email] : [email, erased];
}

/**
 * Filter export rows so only the subject appears. Used by pure tests and as a
 * defense-in-depth check before serializing an export artifact.
 */
export function filterExportRowsToSubject<
  T extends { email?: string | null; clerkUserId?: string | null },
>(
  rows: T[],
  subjectEmail: string,
  subjectClerkUserIds: ReadonlySet<string>
): T[] {
  const emails = new Set(
    subjectEmailLookupValues(subjectEmail).map((e) => e.toLowerCase())
  );
  return rows.filter((row) => {
    if (row.email && emails.has(row.email.trim().toLowerCase())) return true;
    if (row.clerkUserId && subjectClerkUserIds.has(row.clerkUserId)) return true;
    return false;
  });
}

export type DataSubjectExportBundle = {
  exportedAt: string;
  subjectEmail: string;
  subjectClerkUserIds: string[];
  registrations: unknown[];
  scholarshipApplications: unknown[];
  virtualRegistrations: unknown[];
  ticketOrders: unknown[];
  groupSeats: unknown[];
  cfpSubmissions: unknown[];
  speakerComms: unknown[];
};

export type ExportDataSubjectResult = {
  requestId: string;
  status: 'COMPLETED';
  alreadyEmpty: boolean;
  bundle: DataSubjectExportBundle;
  json: string;
  csv: string;
};

export type EraseDataSubjectResult = {
  requestId: string;
  status: 'COMPLETED';
  alreadyErased: boolean;
  registrationsUpdated: number;
  scholarshipApplicationsUpdated: number;
  virtualRegistrationsUpdated: number;
  ticketOrdersUpdated: number;
  groupSeatsUpdated: number;
  cfpSubmissionsUpdated: number;
  speakerCommsUpdated: number;
  anonymizedEmail: string;
};

function registrationInclude() {
  return {
    answers: {
      include: {
        question: {
          select: {
            id: true,
            label: true,
            type: true,
          },
        },
      },
    },
    event: { select: { id: true, name: true, slug: true } },
    ticketType: { select: { id: true, name: true } },
    ticketOrder: {
      select: {
        id: true,
        amountCents: true,
        currency: true,
        paymentStatus: true,
        paymentMethod: true,
        purchaserEmail: true,
        createdAt: true,
      },
    },
    scholarshipApplication: true,
    virtualRegistrations: true,
    groupSeat: true,
  } as const;
}

async function findSubjectRegistrations(
  db: DataSubjectDb,
  subjectEmail: string
) {
  const emails = subjectEmailLookupValues(subjectEmail);
  const byEmail = await db.registration.findMany({
    where: {
      OR: emails.map((email) => ({
        email: { equals: email, mode: 'insensitive' as const },
      })),
    },
    include: registrationInclude(),
  });

  const clerkUserIds = [
    ...new Set(
      byEmail
        .map((r) => r.clerkUserId)
        .filter((id): id is string => typeof id === "string" && id.length > 0),
    ),
  ];

  if (clerkUserIds.length === 0) {
    return { registrations: byEmail, clerkUserIds };
  }

  const byClerk = await db.registration.findMany({
    where: {
      clerkUserId: { in: clerkUserIds },
      id: { notIn: byEmail.map((r) => r.id) },
    },
    include: registrationInclude(),
  });

  return {
    registrations: [...byEmail, ...byClerk],
    clerkUserIds,
  };
}

function registrationsToCsv(
  registrations: Array<{
    id: string;
    eventId: string;
    firstName: string;
    lastName: string;
    email: string;
    phone: string | null;
    organization: string | null;
    jobTitle: string | null;
    status: string;
    clerkUserId: string | null;
    createdAt: Date;
    event?: { slug: string; name: string } | null;
  }>
): string {
  const header = [
    'registrationId',
    'eventSlug',
    'eventName',
    'firstName',
    'lastName',
    'email',
    'phone',
    'organization',
    'jobTitle',
    'status',
    'clerkUserId',
    'createdAt',
  ];
  const escape = (value: string | null | undefined) => {
    const raw = value ?? '';
    // Prefix formula-triggering leading characters so Excel/Sheets treat the
    // cell as literal text. Quote-escaping still runs on the prefixed value.
    const s = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const lines = [header.join(',')];
  for (const r of registrations) {
    lines.push(
      [
        r.id,
        r.event?.slug ?? '',
        r.event?.name ?? '',
        r.firstName,
        r.lastName,
        r.email,
        r.phone,
        r.organization,
        r.jobTitle,
        r.status,
        r.clerkUserId,
        r.createdAt.toISOString(),
      ]
        .map((v) => escape(v == null ? '' : String(v)))
        .join(',')
    );
  }
  return lines.join('\n');
}

/**
 * EXPORT: gather the subject's data, create a COMPLETED DataSubjectRequest,
 * and write an AuditLog trail entry. Never includes other subjects' rows.
 */

/** Open sealed registration answers so DSR export never returns ciphertext. */
function withOpenedRegistrationAnswers<T extends { answers?: Array<{ value: unknown } & Record<string, unknown>> }>(
  registrations: T[]
): T[] {
  return registrations.map((reg) => {
    if (!reg.answers) return reg;
    return {
      ...reg,
      answers: reg.answers.map((answer) => ({
        ...answer,
        value: openRegistrationAnswerValue(answer.value),
      })),
    };
  });
}

export async function exportDataSubject(
  db: DataSubjectDb,
  input: {
    subjectEmail: string;
    requestedByClerkId: string | null;
    eventId?: string | null;
  }
): Promise<ExportDataSubjectResult> {
  const subjectEmail = normalizeSubjectEmail(input.subjectEmail);
  if (!isValidSubjectEmail(subjectEmail)) {
    throw new Error('Invalid subject email');
  }

  const request = await db.dataSubjectRequest.create({
    data: {
      type: 'EXPORT',
      subjectEmail,
      status: 'PROCESSING',
      requestedByClerkId: input.requestedByClerkId,
      eventId: input.eventId ?? null,
      notes: 'Export in progress',
    },
  });

  try {
    const { registrations, clerkUserIds } = await findSubjectRegistrations(
      db,
      subjectEmail
    );
    const clerkIdSet = new Set(clerkUserIds);
    const emails = subjectEmailLookupValues(subjectEmail);

    const emailOr: Prisma.ScholarshipApplicationWhereInput[] = emails.map(
      (email) => ({ email: { equals: email, mode: 'insensitive' as const } })
    );

    const [
      scholarshipApplications,
      virtualRegistrations,
      ticketOrders,
      groupSeats,
      cfpSubmissions,
      speakerComms,
    ] = await Promise.all([
      db.scholarshipApplication.findMany({
        where: { OR: emailOr },
      }),
      db.virtualRegistration.findMany({
        where: {
          OR: [
            ...emails.map((email) => ({
              email: { equals: email, mode: 'insensitive' as const },
            })),
            ...(registrations.length
              ? [{ registrationId: { in: registrations.map((r) => r.id) } }]
              : []),
          ],
        },
      }),
      db.ticketOrder.findMany({
        where: {
          OR: emails.flatMap((email) => [
            {
              purchaserEmail: {
                equals: email,
                mode: 'insensitive' as const,
              },
            },
            {
              billingEmail: { equals: email, mode: 'insensitive' as const },
            },
          ]),
        },
      }),
      db.groupSeat.findMany({
        where: {
          OR: [
            ...emails.map((email) => ({
              inviteEmail: { equals: email, mode: 'insensitive' as const },
            })),
            ...(registrations.length
              ? [{ registrationId: { in: registrations.map((r) => r.id) } }]
              : []),
          ],
        },
      }),
      db.cfpSubmission.findMany({
        where: {
          OR: [
            ...emails.map((email) => ({
              email: { equals: email, mode: 'insensitive' as const },
            })),
            ...(clerkUserIds.length
              ? [{ clerkUserId: { in: clerkUserIds } }]
              : []),
          ],
        },
      }),
      db.speakerComm.findMany({
        where: {
          OR: emails.map((email) => ({
            recipientEmail: {
              equals: email,
              mode: 'insensitive' as const,
            },
          })),
        },
      }),
    ]);

    // Defense in depth: drop any row that does not match subject email or clerk id.
    const scopedCfp = filterExportRowsToSubject(
      cfpSubmissions,
      subjectEmail,
      clerkIdSet
    );
    const scopedRegs = withOpenedRegistrationAnswers(
      filterExportRowsToSubject(
        registrations,
        subjectEmail,
        clerkIdSet
      )
    );

    const bundle: DataSubjectExportBundle = {
      exportedAt: new Date().toISOString(),
      subjectEmail,
      subjectClerkUserIds: clerkUserIds,
      registrations: scopedRegs,
      scholarshipApplications,
      virtualRegistrations,
      ticketOrders,
      groupSeats,
      cfpSubmissions: scopedCfp,
      speakerComms,
    };

    const json = JSON.stringify(bundle, null, 2);
    const csv = registrationsToCsv(scopedRegs);

    const completedAt = new Date();
    await db.dataSubjectRequest.update({
      where: { id: request.id },
      data: {
        status: 'COMPLETED',
        completedAt,
        notes: `Export completed: ${scopedRegs.length} registration(s), ${scholarshipApplications.length} scholarship app(s), ${virtualRegistrations.length} virtual reg(s), ${ticketOrders.length} order(s), ${cfpSubmissions.length} CFP submission(s).`,
        resultUrl: null,
      },
    });

    await db.auditLog.create({
      data: {
        actorType: 'HUMAN',
        actorId: input.requestedByClerkId ?? 'unknown',
        action: 'data_subject.export',
        entityType: 'DataSubjectRequest',
        entityId: request.id,
        diff: {
          subjectEmail,
          registrationIds: scopedRegs.map((r) => r.id),
          registrationCount: scopedRegs.length,
          scholarshipCount: scholarshipApplications.length,
          virtualRegistrationCount: virtualRegistrations.length,
          ticketOrderCount: ticketOrders.length,
          cfpSubmissionCount: scopedCfp.length,
        },
      },
    });

    return {
      requestId: request.id,
      status: 'COMPLETED',
      alreadyEmpty:
        scopedRegs.length === 0 &&
        scholarshipApplications.length === 0 &&
        virtualRegistrations.length === 0 &&
        ticketOrders.length === 0 &&
        scopedCfp.length === 0,
      bundle,
      json,
      csv,
    };
  } catch (err) {
    await db.dataSubjectRequest.update({
      where: { id: request.id },
      data: {
        status: 'FAILED',
        notes: err instanceof Error ? err.message : 'Export failed',
        completedAt: new Date(),
      },
    });
    throw err;
  }
}

/**
 * ERASE / ANONYMIZE: redacts PII in place across the subject's records.
 * Idempotent: already-erased subjects complete successfully with no further
 * field changes (still records a COMPLETED request + audit note).
 */
export async function eraseDataSubject(
  db: DataSubjectTransactionalDb,
  input: {
    subjectEmail: string;
    requestedByClerkId: string | null;
    eventId?: string | null;
    /** Must be exactly true — server actions enforce a UI confirmation step. */
    confirm: true;
  }
): Promise<EraseDataSubjectResult> {
  if (input.confirm !== true) {
    throw new Error('Erasure requires explicit confirmation');
  }

  const subjectEmail = normalizeSubjectEmail(input.subjectEmail);
  if (!isValidSubjectEmail(subjectEmail)) {
    throw new Error('Invalid subject email');
  }

  const anonymizedEmail = anonymizeEmail(subjectEmail);

  const request = await db.dataSubjectRequest.create({
    data: {
      type: 'ERASURE',
      subjectEmail,
      status: 'PROCESSING',
      requestedByClerkId: input.requestedByClerkId,
      eventId: input.eventId ?? null,
      notes: 'Erasure in progress',
    },
  });

  try {
    // PROCESSING row is created OUTSIDE the transaction so a crash still
    // leaves a watchdog-visible request. Erasure writes, the COMPLETED
    // receipt, and the audit trail commit together on `tx`; the catch-path
    // FAILED write stays on `db` so it can run after a rollback.
    return await db.$transaction(
      async (tx) => {
        const { registrations } = await findSubjectRegistrations(tx, subjectEmail);
        const emails = subjectEmailLookupValues(subjectEmail);
        const emailOr = emails.map((email) => ({
          email: { equals: email, mode: 'insensitive' as const },
        }));

        const liveRegs = registrations.filter((r) => !isRegistrationErased(r));
        // Empty subject (never had data) is still a successful COMPLETED erasure
        // for the ledger; "alreadyErased" when every matched reg is already redacted.
        const allMatchedAlreadyErased =
          registrations.length > 0 && liveRegs.length === 0;

        let registrationsUpdated = 0;
        let scholarshipApplicationsUpdated = 0;
        let virtualRegistrationsUpdated = 0;
        let ticketOrdersUpdated = 0;
        let groupSeatsUpdated = 0;
        let cfpSubmissionsUpdated = 0;
        let speakerCommsUpdated = 0;

        if (liveRegs.length > 0 || !allMatchedAlreadyErased) {
          // Anonymize each live registration using its own current email.
          for (const reg of liveRegs) {
            await tx.registration.update({
              where: { id: reg.id },
              data: registrationErasureUpdate(reg.email),
            });
            // Clear free-text answers that may contain residual PII.
            await tx.registrationAnswer.updateMany({
              where: { registrationId: reg.id },
              data: { value: '[redacted]' },
            });
            registrationsUpdated += 1;
          }

          // Scholarship apps by subject email (not already erased).
          const scholarships = await tx.scholarshipApplication.findMany({
            where: { OR: emailOr },
          });
          for (const row of scholarships) {
            if (
              row.firstName === REDACTED_NAME &&
              row.lastName === REDACTED_NAME &&
              isAnonymizedEmail(row.email) &&
              row.phone == null
            ) {
              continue;
            }
            await tx.scholarshipApplication.update({
              where: { id: row.id },
              data: {
                firstName: REDACTED_NAME,
                lastName: REDACTED_NAME,
                email: isAnonymizedEmail(row.email)
                  ? row.email
                  : anonymizeEmail(row.email),
                phone: null,
                organization: null,
                linkedinUrl: null,
                xHandle: null,
                referredBy: null,
                categoryDetail: null,
                careerSituation: '[redacted]',
                whyAttending: '[redacted]',
              },
            });
            scholarshipApplicationsUpdated += 1;
          }

          const virtuals = await tx.virtualRegistration.findMany({
            where: {
              OR: [
                ...emailOr,
                ...(registrations.length
                  ? [{ registrationId: { in: registrations.map((r) => r.id) } }]
                  : []),
              ],
            },
          });
          for (const row of virtuals) {
            if (
              row.firstName === REDACTED_NAME &&
              row.lastName === REDACTED_NAME &&
              isAnonymizedEmail(row.email)
            ) {
              continue;
            }
            await tx.virtualRegistration.update({
              where: { id: row.id },
              data: {
                firstName: REDACTED_NAME,
                lastName: REDACTED_NAME,
                email: isAnonymizedEmail(row.email)
                  ? row.email
                  : anonymizeEmail(row.email),
                organization: null,
              },
            });
            virtualRegistrationsUpdated += 1;
          }

          const orders = await tx.ticketOrder.findMany({
            where: {
              OR: emails.flatMap((email) => [
                {
                  purchaserEmail: {
                    equals: email,
                    mode: 'insensitive' as const,
                  },
                },
                {
                  billingEmail: { equals: email, mode: 'insensitive' as const },
                },
              ]),
            },
          });
          for (const order of orders) {
            const purchaserDone =
              order.purchaserFirstName === REDACTED_NAME &&
              isAnonymizedEmail(order.purchaserEmail);
            const billingDone =
              order.billingContactName === REDACTED_NAME &&
              isAnonymizedEmail(order.billingEmail);
            if (purchaserDone && billingDone) continue;
            await tx.ticketOrder.update({
              where: { id: order.id },
              data: {
                purchaserFirstName: REDACTED_NAME,
                purchaserLastName: REDACTED_NAME,
                purchaserEmail: isAnonymizedEmail(order.purchaserEmail)
                  ? order.purchaserEmail
                  : anonymizeEmail(order.purchaserEmail),
                billingCompany: order.billingCompany ? REDACTED_NAME : order.billingCompany,
                billingContactName: REDACTED_NAME,
                billingEmail: isAnonymizedEmail(order.billingEmail)
                  ? order.billingEmail
                  : anonymizeEmail(order.billingEmail),
                billingAddress: '[redacted]',
                taxId: null,
              },
            });
            ticketOrdersUpdated += 1;
          }

          const seats = await tx.groupSeat.findMany({
            where: {
              OR: [
                ...emails.map((email) => ({
                  inviteEmail: { equals: email, mode: 'insensitive' as const },
                })),
                ...(registrations.length
                  ? [{ registrationId: { in: registrations.map((r) => r.id) } }]
                  : []),
              ],
            },
          });
          for (const seat of seats) {
            if (seat.inviteEmail == null || isAnonymizedEmail(seat.inviteEmail)) {
              continue;
            }
            await tx.groupSeat.update({
              where: { id: seat.id },
              data: { inviteEmail: anonymizeEmail(seat.inviteEmail) },
            });
            groupSeatsUpdated += 1;
          }

          const clerkUserIds = [
            ...new Set(
              registrations
                .map((r) => r.clerkUserId)
                .filter(
                  (id): id is string => typeof id === "string" && id.length > 0,
                ),
            ),
          ];
          const cfps = await tx.cfpSubmission.findMany({
            where: {
              OR: [
                ...emailOr,
                ...(clerkUserIds.length
                  ? [{ clerkUserId: { in: clerkUserIds } }]
                  : []),
              ],
            },
          });
          for (const row of cfps) {
            if (
              row.firstName === REDACTED_NAME &&
              row.lastName === REDACTED_NAME &&
              isAnonymizedEmail(row.email)
            ) {
              continue;
            }
            await tx.cfpSubmission.update({
              where: { id: row.id },
              data: {
                firstName: REDACTED_NAME,
                lastName: REDACTED_NAME,
                email: isAnonymizedEmail(row.email)
                  ? row.email
                  : anonymizeEmail(row.email),
                bio: '[redacted]',
                photoUrl: null,
                organization: null,
                jobTitle: null,
                linkedinUrl: null,
                xHandle: null,
                youtubeUrl: null,
                websiteUrl: null,
                speakerNotes: null,
                travelDetails: null,
                avNeeds: null,
                shirtSize: null,
              },
            });
            cfpSubmissionsUpdated += 1;
          }

          const comms = await tx.speakerComm.findMany({
            where: {
              OR: emails.map((email) => ({
                recipientEmail: {
                  equals: email,
                  mode: 'insensitive' as const,
                },
              })),
            },
          });
          for (const row of comms) {
            if (
              row.recipientName === REDACTED_NAME &&
              isAnonymizedEmail(row.recipientEmail)
            ) {
              continue;
            }
            await tx.speakerComm.update({
              where: { id: row.id },
              data: {
                recipientName: REDACTED_NAME,
                recipientEmail: isAnonymizedEmail(row.recipientEmail)
                  ? row.recipientEmail
                  : anonymizeEmail(row.recipientEmail),
                body: '[redacted]',
                subject: row.subject ? '[redacted]' : row.subject,
              },
            });
            speakerCommsUpdated += 1;
          }
        }

        const alreadyErasedFinal =
          allMatchedAlreadyErased ||
          (registrationsUpdated === 0 &&
            scholarshipApplicationsUpdated === 0 &&
            virtualRegistrationsUpdated === 0 &&
            ticketOrdersUpdated === 0 &&
            groupSeatsUpdated === 0 &&
            cfpSubmissionsUpdated === 0 &&
            speakerCommsUpdated === 0 &&
            (allMatchedAlreadyErased ||
              isAnonymizedEmail(subjectEmail) ||
              registrations.some((r) => isRegistrationErased(r))));

        // Clarify: if we found nothing at all, still COMPLETED (no-op success).
        const noopSuccess =
          registrations.length === 0 &&
          registrationsUpdated === 0 &&
          scholarshipApplicationsUpdated === 0 &&
          virtualRegistrationsUpdated === 0 &&
          ticketOrdersUpdated === 0 &&
          groupSeatsUpdated === 0 &&
          cfpSubmissionsUpdated === 0 &&
          speakerCommsUpdated === 0;

        const completedAt = new Date();
        await tx.dataSubjectRequest.update({
          where: { id: request.id },
          data: {
            status: 'COMPLETED',
            completedAt,
            notes: noopSuccess
              ? 'Erasure completed (no matching records; no-op).'
              : alreadyErasedFinal || allMatchedAlreadyErased
                ? 'Erasure completed (already anonymized; idempotent no-op).'
                : `Erasure completed: anonymized ${registrationsUpdated} registration(s), ${scholarshipApplicationsUpdated} scholarship app(s), ${virtualRegistrationsUpdated} virtual reg(s), ${ticketOrdersUpdated} order(s), ${cfpSubmissionsUpdated} CFP submission(s).`,
          },
        });

        await tx.auditLog.create({
          data: {
            actorType: 'HUMAN',
            actorId: input.requestedByClerkId ?? 'unknown',
            action: 'data_subject.erasure',
            entityType: 'DataSubjectRequest',
            entityId: request.id,
            diff: {
              subjectEmail,
              anonymizedEmail,
              alreadyErased: alreadyErasedFinal || allMatchedAlreadyErased || noopSuccess,
              registrationsUpdated,
              registrationIds: registrations.map((r) => r.id),
              scholarshipApplicationsUpdated,
              virtualRegistrationsUpdated,
              ticketOrdersUpdated,
              groupSeatsUpdated,
              cfpSubmissionsUpdated,
              speakerCommsUpdated,
            },
          },
        });

        return {
          requestId: request.id,
          status: 'COMPLETED',
          alreadyErased:
            alreadyErasedFinal || allMatchedAlreadyErased || noopSuccess,
          registrationsUpdated,
          scholarshipApplicationsUpdated,
          virtualRegistrationsUpdated,
          ticketOrdersUpdated,
          groupSeatsUpdated,
          cfpSubmissionsUpdated,
          speakerCommsUpdated,
          anonymizedEmail,
        };
      },
      {
        timeout: ERASE_DATA_SUBJECT_TX_TIMEOUT_MS,
        maxWait: ERASE_DATA_SUBJECT_TX_MAX_WAIT_MS,
      }
    );
  } catch (err) {
    await db.dataSubjectRequest.update({
      where: { id: request.id },
      data: {
        status: 'FAILED',
        notes: err instanceof Error ? err.message : 'Erasure failed',
        completedAt: new Date(),
      },
    });
    throw err;
  }
}
