/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync, existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import * as inventory from '@/lib/inventory';
import * as transactions from '@/lib/inventory/transactions';
import * as reservations from '@/lib/inventory/reservations';
import { executableInvalidationCount } from '../helpers/ticket-remaining-publication-counter';

vi.mock('@/lib/db', () => ({ prisma: {} }));

describe('inventory domain producer (#412 unit 1)', () => {
  it('exposes the same reservation and transaction functions through the public entry', () => {
    expect(inventory.TicketInventoryError).toBe(reservations.TicketInventoryError);
    expect(inventory.occupyingInventoryWhere).toBe(reservations.occupyingInventoryWhere);
    expect(inventory.hasActiveInventoryReservation).toBe(reservations.hasActiveInventoryReservation);
    expect(inventory.createRegistrationInInventoryTransaction).toBe(transactions.createRegistrationInInventoryTransaction);
    expect(transactions.occupyingInventoryWhere).toBe(reservations.occupyingInventoryWhere);
  });

  it('removes the route-owned producers rather than leaving a second implementation', () => {
    for (const file of ['inventory.ts', 'inventory-core.ts']) {
      expect(existsSync(`src/app/(public)/events/[eventSlug]/register/${file}`)).toBe(false);
    }
  });

  it('keeps discount occupancy below transaction validation without a dependency cycle', () => {
    const discount = readFileSync('src/lib/discount-usage.ts', 'utf8');
    expect(discount).toContain("from '@/lib/inventory/reservations'");
    expect(discount).not.toContain("from '@/lib/inventory/transactions'");
    const predicates = readFileSync('src/lib/inventory/reservations.ts', 'utf8');
    expect(predicates).not.toContain('@/lib/discount-usage');
    expect(predicates).not.toContain('./transactions');
  });

  it('wires invoice, sponsorship, organizer, checkout and webhook to one domain entry', () => {
    for (const file of [
      'src/lib/payments/ticket-invoice.ts',
      'src/lib/services/sponsorship.ts',
      'src/app/(admin)/organizer/events/[slug]/tickets/actions/registrations.ts',
      'src/app/api/checkout/route.ts',
      'src/app/api/webhooks/stripe/route.ts',
    ]) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).toMatch(/from ["']@\/lib\/inventory["']/);
      expect(source, file).not.toContain('/register/inventory');
    }
    const lifecycle = readFileSync('src/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle.ts', 'utf8');
    expect(lifecycle).toContain("from '@/lib/payments/ticket-invoice'");
  });

  it('retains the exact publication guard entry and detects a missing invalidation', () => {
    const guard = readFileSync('tests/unit/ticket-remaining-publication-contract.test.ts', 'utf8');
    expect(guard).toContain("['src/lib/inventory/index.ts', 3]");
    expect(guard).toContain("path === 'src/lib/inventory/index.ts'");
    expect(guard).toContain(
      "from '../helpers/ticket-remaining-publication-counter'",
    );
    const producer = readFileSync('src/lib/inventory/index.ts', 'utf8');
    const count = (source: string) => source.match(/\binvalidatePublicTicketRemainingCounts\(\);/g)?.length ?? 0;
    const mutation = producer.replace(
      'if (expired > 0) invalidatePublicTicketRemainingCounts();',
      [
        '// invalidatePublicTicketRemainingCounts();',
        'const publishRemainingInventory = invalidatePublicTicketRemainingCounts;',
        'if (expired > 0) publishRemainingInventory();',
      ].join('\n  '),
    );
    expect(count(producer)).toBe(3);
    expect(executableInvalidationCount(producer)).toBe(3);
    expect(count(mutation)).toBe(3);
    expect(executableInvalidationCount(mutation)).toBe(2);
  });
});
