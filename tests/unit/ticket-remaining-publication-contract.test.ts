/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { requiredInvocations, publicationContractSatisfied } from '../helpers/ticket-remaining-publication-counter';

function source(path: string): string {
  return readFileSync(resolve(path), 'utf8');
}

describe('ticket remaining publication contract (#1832)', () => {
  it('stores an additive default-off TicketType opt-in with a matching migration', () => {
    const schema = source('prisma/schema.prisma');
    const migration = source(
      'prisma/migrations/20260906234000_ticket_type_publish_remaining_count_1832/migration.sql',
    );

    expect(schema).toContain(
      'publishRemainingCount   Boolean                  @default(false)',
    );
    expect(migration).toContain(
      'ADD COLUMN "publishRemainingCount" BOOLEAN NOT NULL DEFAULT false',
    );
    expect(migration).not.toMatch(/DROP|DELETE|UPDATE/i);
  });

  it('keeps the organizer checkbox default off and persists explicit create/edit choices', () => {
    const manager = source(
      'src/app/(admin)/organizer/events/[slug]/tickets/ticket-types-manager.tsx',
    );
    const actions = source(
      'src/app/(admin)/organizer/events/[slug]/tickets/actions/ticket-types.ts',
    );

    expect(manager).toContain('publishRemainingCount: false');
    expect(manager).toContain('ticket.publishRemainingCount');
    expect(manager).toContain('Publish exact seats remaining');
    expect(actions).toContain('publishRemainingCount?: boolean');
    expect(actions).toContain(
      'publishRemainingCount: input.publishRemainingCount === true',
    );
  });

  it('suppresses existing public scarcity copy unless the tier opted in', () => {
    const register = source(
      'src/app/(public)/events/[eventSlug]/register/register-client.tsx',
    );
    expect(register).toContain('ticket.publishRemainingCount');
    expect(register).toContain('formatPublishedTicketRemainingLabel');
  });

  it('meets the minimum invalidation count at every required inventory mutation boundary', () => {
    for (const contract of requiredInvocations) {
      expect(publicationContractSatisfied(source(contract[0]), contract), contract[0]).toBe(true);
    }
  });

  it('leaves rollback-only race-loser branches free of direct invalidation', () => {
    const sponsorship = source('src/lib/services/sponsorship.ts');
    const invite = source(
      'src/app/(public)/events/[eventSlug]/invite/actions.ts',
    );
    const sponsorshipRace = sponsorship.slice(
      sponsorship.indexOf('if (claimed.count !== 1)'),
      sponsorship.indexOf('return {', sponsorship.indexOf('if (claimed.count !== 1)')),
    );
    const inviteRace = invite.slice(
      invite.indexOf('if (claimed.count !== 1)'),
      invite.indexOf('return {', invite.indexOf('if (claimed.count !== 1)')),
    );

    expect(sponsorshipRace).toContain('status: "CANCELLED"');
    expect(sponsorshipRace).toContain('throw new Error');
    expect(sponsorshipRace).not.toContain(
      'invalidatePublicTicketRemainingCounts()',
    );
    expect(inviteRace).toContain("status: 'CANCELLED'");
    expect(inviteRace).toContain('throw new Error');
    expect(inviteRace).not.toContain('invalidatePublicTicketRemainingCounts()');
  });

  it('orders invoice-paid invalidation after the committed transaction result', () => {
    const registrations = source(
      'src/app/(admin)/organizer/events/[slug]/tickets/actions/registrations.ts',
    );
    const action = registrations.slice(
      registrations.indexOf('export async function markInvoicePaid'),
      registrations.indexOf('export async function sendInvoiceWithStripe'),
    );

    expect(action).toContain("return markInvoicePaidInTransaction(tx, invoiceId, eventId)");
    expect(source("src/lib/payments/ticket-invoice.ts")).toContain("data: { status: 'CONFIRMED'");
    expect(action).toMatch(
      /const result = await runInventoryTransaction\([\s\S]*?\}\);\s*if \(!result\.alreadyPaid\) invalidatePublicTicketRemainingCounts\(\);/,
    );
  });
});
