/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import { createHash } from 'node:crypto';
import type { Lead, Prisma } from '@prisma/client';
import { LEAD_CONTACT_FIELDS, isBadgeCodeShape } from '@/lib/booth-lead-capture';
import { isAnonymizedEmail } from '@/lib/data-subject-rights/alias';
import { prisma } from '@/lib/db';
import type { IdentityActor } from '@/lib/identity/types';
import { withOpenedLeadContactFields } from '@/lib/lead-contact-encryption';
import { emailIsOnSponsorRecord } from '@/lib/partner-onboarding-core';
import { escapeCsvField } from '@/lib/reports/csv';
import { sponsorAccessForUser, type SponsorAccess } from '@/lib/sponsor-access';
import {
  BADGE_SCAN_SHARING_PURPOSE, SPONSOR_DATA_SHARING_PURPOSE,
  currentBadgeScanSharing, lockSponsorConsentForDisclosure, normalizeConsentEmail,
} from '@/lib/sponsor-consent';

type Tx = Prisma.TransactionClient;
type Contact = Pick<Lead, typeof LEAD_CONTACT_FIELDS[number]>;
type Candidate = { id: string; tokenId: string };
type Evidence = {
  actorId: string; actorType: string; entityId: string; entityType: string;
  leadId: string | null; eventId: string | null; eventSponsorId: string | null;
  hash: string | null; basis: string | null; orphan: boolean;
};
const BATCH_SIZE = 100;
const header = '\uFEFFFirst name,Last name,Email,Company,Job title';

export function leadCsvRow(contact: Contact) {
  return LEAD_CONTACT_FIELDS.map(key => {
    const raw = contact[key] ?? '';
    // Some spreadsheet readers discard controls and invisible prefixes.
    return escapeCsvField(/^[\s\p{Cc}\p{Cf}]*[=+@-]/u.test(raw) ? "'" + raw : raw);
  }).join(',');
}

// Recheck the exact portal grant after entering the transaction. Hold the
// sponsorship, demo flag and granting rows through the audit commit.
async function lockAccess(tx: Tx, id: string, user: IdentityActor, grant?: SponsorAccess) {
  const [scope] = await tx.$queryRaw<SponsorAccess[]>`
    SELECT s.id, s."eventId", s."sponsorId"
    FROM "EventSponsor" s JOIN "Event" e ON e.id = s."eventId"
    WHERE s.id = ${id} AND e."demoMode" = false FOR SHARE OF s, e`;
  if (!scope || user.role === 'admin') return scope;
  if (!grant || grant.eventId !== scope.eventId || grant.sponsorId !== scope.sponsorId) return null;
  const members = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "EventSponsorRep" WHERE "eventSponsorId" = ${id}
      AND "clerkUserId" = ${user.id} AND "isSponsorAdmin" AND "removedAt" IS NULL FOR SHARE`;
  if (members.length) return scope;
  if (!user.email) return null;
  // FOR UPDATE also prevents insertion of a first contact (which would
  // replace the legacy embedded email as the authoritative contact list).
  const [sponsor] = await tx.$queryRaw<{ contactEmail: string }[]>`
    SELECT "contactEmail" FROM "Sponsor" WHERE id = ${scope.sponsorId}
      AND "clerkUserId" = ${user.id} FOR UPDATE`;
  if (!sponsor) return null;
  const contacts = await tx.$queryRaw<{ email: string }[]>`
    SELECT email FROM "OrgPartnerContact" WHERE "sponsorId" = ${scope.sponsorId} FOR SHARE`;
  return emailIsOnSponsorRecord(user.email, sponsor, contacts) ? scope : null;
}

// Both booth capture branches write BOOTH_SCAN without registrationId.
// Only a badge transaction also appends a Registration disclosure naming
// the lead. Match by lead first, before checking scope, so a contradictory
// record can never silently turn a badge into a manual contact.
async function badgeEvidence(tx: Tx, scope: SponsorAccess, rows: Candidate[]) {
  const actors = new Set(rows.map(row => 'booth_token:' + row.tokenId));
  const ids = rows.map(row => row.id);
  const evidence = await tx.$queryRaw<Evidence[]>`
    SELECT a."actorId", a."actorType", a."entityId", a."entityType",
      a.diff->>'leadId' AS "leadId", a.diff->>'eventId' AS "eventId",
      a.diff->>'eventSponsorId' AS "eventSponsorId", a.diff->>'badgeCodeHash' AS hash,
      a.diff->>'basis' AS basis, l.id IS NULL AS orphan
    FROM "AuditLog" a LEFT JOIN "Lead" l ON l.id = a.diff->>'leadId'
      AND l."eventSponsorId" = ${scope.id} AND ('booth_token:' || l."capturedByTokenId") = a."actorId"
    WHERE a.action = 'sponsor_attendee.booth_scan_disclose'
      AND (a.diff->>'leadId' = ANY(${ids}) OR a."actorId" = ANY(${[...actors]})
        OR a.diff->>'eventSponsorId' = ${scope.id})`;
  const byLead = new Map<string, Evidence | null>();
  const uncertain = new Set<string>();
  let unattributed = false;
  for (const item of evidence) {
    if (item.orphan) {
      if (actors.has(item.actorId)) uncertain.add(item.actorId);
      else if (item.eventSponsorId === scope.id) unattributed = true;
    }
    if (item.leadId) byLead.set(item.leadId, byLead.has(item.leadId) ? null : item);
  }
  const result = new Map<string, Evidence | 'manual'>();
  for (const { id, tokenId } of rows) {
    const actor = 'booth_token:' + tokenId;
    const item = byLead.get(id);
    if (item === undefined) {
      // Capture replay treats no disclosure as verbal consent. A broken
      // token trail makes that inference unsafe, even for a partial entry.
      if (!unattributed && !uncertain.has(actor)) result.set(id, 'manual');
    } else if (item && !item.orphan && item.actorType === 'API_KEY' && item.actorId === actor &&
        item.entityType === 'Registration' && item.entityId && item.basis === 'badge_scan_consent' &&
        item.eventId === scope.eventId && item.eventSponsorId === scope.id && item.hash) {
      result.set(id, item);
    }
  }
  return result;
}

type Captured = { contact: Contact; evidence: Evidence | 'manual' };

async function readCaptures(tx: Tx, scope: SponsorAccess) {
  // Freeze membership and order once, including ties and offline inserts.
  // Row locks also prevent an erasure from racing the contact read.
  const candidates = await tx.$queryRaw<Candidate[]>`
    SELECT l.id, t.id AS "tokenId" FROM "Lead" l
    JOIN "BoothStaffToken" t ON t.id = l."capturedByTokenId" AND t."eventSponsorId" = l."eventSponsorId"
    WHERE l."eventSponsorId" = ${scope.id} AND l.source = 'BOOTH_SCAN' AND l."registrationId" IS NULL
    ORDER BY l."capturedAt", l.id FOR SHARE OF l`;
  if (!candidates.length) return [];
  const origins = await badgeEvidence(tx, scope, candidates);
  const leads: Captured[] = [];
  for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
    const ids = candidates.slice(i, i + BATCH_SIZE).map(row => row.id);
    const batch = await tx.lead.findMany({
      where: { eventSponsorId: scope.id, id: { in: ids }, source: 'BOOTH_SCAN' },
      select: { id: true, firstName: true, lastName: true, email: true, companyName: true, jobTitle: true },
      orderBy: [{ capturedAt: 'asc' }, { id: 'asc' }],
    });
    for (const row of batch) {
      const evidence = origins.get(row.id);
      if (!evidence) continue;
      const contact = withOpenedLeadContactFields(row, scope.id);
      if (contact.email && isAnonymizedEmail(contact.email)) continue;
      if (LEAD_CONTACT_FIELDS.some(key => contact[key]?.trim())) leads.push({ contact, evidence });
    }
  }
  return leads;
}

type Badge = { id: string; email: string; qrCode: string };

async function eligibleRows(tx: Tx, eventId: string, leads: Captured[]) {
  const emails = new Set<string>();
  const registrations = new Set<string>();
  for (const { contact, evidence } of leads) {
    if (evidence === 'manual' || !contact.email?.trim()) continue;
    emails.add(normalizeConsentEmail(contact.email));
    registrations.add(evidence.entityId);
  }
  // The attendee-only badge opt-out doesn't take the event-wide lock.
  // Read after waiting under READ COMMITTED. Hold every lock until audit.
  for (const email of [...emails].sort()) await lockSponsorConsentForDisclosure(tx, eventId, email);
  const current = new Map<string, Badge>();
  if (registrations.size) {
    const holders = await tx.$queryRaw<Badge[]>`
      SELECT id, email, "qrCode" FROM "Registration"
      WHERE "eventId" = ${eventId} AND id = ANY(${[...registrations]})
        AND status IN ('CONFIRMED', 'CHECKED_IN') ORDER BY id FOR SHARE`;
    for (const holder of holders) current.set(holder.id, holder);
  }
  const consent = emails.size ? await tx.attendeeConsent.findMany({
    where: { eventId, attendeeEmail: { in: [...emails] },
      purpose: { in: [BADGE_SCAN_SHARING_PURPOSE, SPONSOR_DATA_SHARING_PURPOSE] } },
    select: { id: true, purpose: true, grantedAt: true, createdAt: true, granted: true,
      withdrawnAt: true, attendeeEmail: true },
  }) : [];
  const byEmail = new Map<string, typeof consent>();
  for (const row of consent) {
    const group = byEmail.get(row.attendeeEmail) ?? [];
    group.push(row);
    byEmail.set(row.attendeeEmail, group);
  }
  const output: string[] = [];
  for (const { contact, evidence } of leads) {
    if (evidence !== 'manual') {
      const holder = current.get(evidence.entityId);
      const address = normalizeConsentEmail(contact.email ?? '');
      if (!address || !holder || normalizeConsentEmail(holder.email) !== address ||
          !isBadgeCodeShape(holder.qrCode) ||
          createHash('sha256').update(holder.qrCode).digest('hex') !== evidence.hash ||
          !currentBadgeScanSharing(byEmail.get(address) ?? []).sharing) continue;
    }
    output.push(leadCsvRow(contact));
  }
  return output;
}

export async function exportSponsorLeads(id: string, user: IdentityActor) {
  const grant = user.role === 'admin' ? undefined :
    (await sponsorAccessForUser(user.id, user.email, { id })).find(row => row.id === id);
  if (!grant && user.role !== 'admin') return null;
  return prisma.$transaction(async tx => {
    const scope = await lockAccess(tx, id, user, grant);
    if (!scope) return null;
    const rows = await eligibleRows(tx, scope.eventId, await readCaptures(tx, scope));
    await tx.auditLog.create({
      data: {
        actorType: 'HUMAN', actorId: user.id, action: 'sponsor_leads.export',
        entityType: 'EventSponsor', entityId: id,
        diff: { eventId: scope.eventId, count: rows.length },
      },
    });
    return { csv: [header, ...rows].join('\r\n'), count: rows.length };
  }, { isolationLevel: 'ReadCommitted', maxWait: 5000, timeout: 30000 });
}
