/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

function source(path: string): string {
  return readFileSync(resolve(path), 'utf8');
}

function executableInvalidationCount(contents: string): number {
  const withoutComments = contents
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  return withoutComments.match(
    /\binvalidatePublicTicketRemainingCounts\(\);/g,
  )?.length ?? 0;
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

  it('invokes count invalidation from every required inventory mutation boundary', () => {
    const requiredInvocations = [
      ['src/lib/inventory/index.ts', 3],
      ['src/app/(admin)/organizer/events/[slug]/tickets/actions/_shared.ts', 1],
      ['src/app/(admin)/organizer/events/[slug]/settings/actions/ticket-config.ts', 4],
      ['src/app/(admin)/organizer/events/[slug]/settings/actions/details.ts', 1],
      ['src/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle.ts', 3],
      ['src/app/api/checkout/route.ts', 1],
      ['src/app/api/checkout/group/route.ts', 1],
      ['src/app/api/webhooks/stripe/route.ts', 2],
      ['src/app/(admin)/organizer/events/[slug]/tickets/actions/registrations.ts', 3],
      ['src/lib/eventbrite/write.ts', 1],
      ['src/app/api/v1/events/[slug]/route.ts', 1],
      ['src/lib/mcp-tools/handlers/events.ts', 1],
    ] as const;

    for (const [path, minimumCalls] of requiredInvocations) {
      const invocations = executableInvalidationCount(source(path));
      if (path === 'src/lib/inventory/index.ts') {
        expect(invocations, path).toBe(minimumCalls);
      } else {
        expect(invocations, path).toBeGreaterThanOrEqual(minimumCalls);
      }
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
