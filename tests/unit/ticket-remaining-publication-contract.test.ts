/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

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

  it('invokes count invalidation from every required inventory mutation boundary', () => {
    const requiredInvocations = [
      ['src/app/(public)/events/[eventSlug]/register/inventory.ts', 2],
      ['src/app/(admin)/organizer/events/[slug]/tickets/actions/_shared.ts', 1],
      ['src/app/(admin)/organizer/events/[slug]/settings/actions/ticket-config.ts', 4],
      ['src/app/(admin)/organizer/events/[slug]/settings/actions/details.ts', 1],
      ['src/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle.ts', 3],
      ['src/app/api/checkout/route.ts', 1],
      ['src/app/api/checkout/group/route.ts', 1],
      ['src/app/api/webhooks/stripe/route.ts', 2],
      ['src/app/(admin)/organizer/events/[slug]/tickets/actions/registrations.ts', 2],
      ['src/lib/eventbrite/write.ts', 1],
      ['src/app/api/v1/events/[slug]/route.ts', 1],
      ['src/lib/mcp-tools/handlers.ts', 1],
      ['src/lib/services/sponsorship.ts', 1],
      ['src/app/(public)/events/[eventSlug]/invite/actions.ts', 1],
    ] as const;

    for (const [path, minimumCalls] of requiredInvocations) {
      const invocations = source(path).match(
        /\binvalidatePublicTicketRemainingCounts\(\);/g,
      );
      expect(invocations?.length ?? 0, path).toBeGreaterThanOrEqual(
        minimumCalls,
      );
    }
  });

  it('invalidates only after each race-loser registration is successfully cancelled', () => {
    const sponsorship = source('src/lib/services/sponsorship.ts');
    const invite = source(
      'src/app/(public)/events/[eventSlug]/invite/actions.ts',
    );

    expect(sponsorship).toMatch(
      /await tx\.registration\.update\(\{[\s\S]*?status: "CANCELLED"[\s\S]*?\}\);\s*invalidatePublicTicketRemainingCounts\(\);\s*throw new Error\("CLAIM:This complimentary pass has already been claimed\."\)/,
    );
    expect(invite).toMatch(
      /await tx\.registration\.update\(\{[\s\S]*?status: 'CANCELLED'[\s\S]*?\}\);\s*invalidatePublicTicketRemainingCounts\(\);\s*throw new Error\(/,
    );
  });

  it('does not attempt tag invalidation from render-time pending cleanup', () => {
    const inventory = source(
      'src/app/(public)/events/[eventSlug]/register/inventory.ts',
    );
    const cleanup = inventory.slice(
      inventory.indexOf('export async function cleanupExpiredPendingRegistrations'),
      inventory.indexOf('export async function getTicketInventoryCounts'),
    );

    expect(cleanup).not.toContain('invalidatePublicTicketRemainingCounts()');
  });
});
