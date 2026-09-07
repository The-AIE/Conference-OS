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

  it('invalidates the public count cache from every inventory mutation boundary', () => {
    const inventory = source(
      'src/app/(public)/events/[eventSlug]/register/inventory.ts',
    );
    const canonicalTicketActions = source(
      'src/app/(admin)/organizer/events/[slug]/tickets/actions/_shared.ts',
    );
    const legacyTicketActions = source(
      'src/app/(admin)/organizer/events/[slug]/settings/actions/ticket-config.ts',
    );
    const eventDetails = source(
      'src/app/(admin)/organizer/events/[slug]/settings/actions/details.ts',
    );
    const eventLifecycle = source(
      'src/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle.ts',
    );
    const checkout = source('src/app/api/checkout/route.ts');
    const groupCheckout = source('src/app/api/checkout/group/route.ts');
    const stripeWebhook = source('src/app/api/webhooks/stripe/route.ts');
    const registrations = source(
      'src/app/(admin)/organizer/events/[slug]/tickets/actions/registrations.ts',
    );
    const eventbrite = source('src/lib/eventbrite/write.ts');
    const eventApi = source('src/app/api/v1/events/[slug]/route.ts');
    const mcpEventWriter = source('src/lib/mcp-tools/handlers.ts');

    for (const writer of [
      inventory,
      canonicalTicketActions,
      legacyTicketActions,
      eventDetails,
      eventLifecycle,
      checkout,
      groupCheckout,
      stripeWebhook,
      registrations,
      eventbrite,
      eventApi,
      mcpEventWriter,
    ]) {
      expect(writer).toContain('invalidatePublicTicketRemainingCounts');
    }
  });
});
