/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { createModuleGraph, moduleDependencies, repositoryRoot } from '../../scripts/module-dependencies.mjs';
import { describe, expect, it, vi } from 'vitest';
import * as inventory from '@/lib/inventory';
import * as transactions from '@/lib/inventory/transactions';
import * as reservations from '@/lib/inventory/reservations';
import { executableInvalidationCalls, executableInvalidationCount, requiredInvocations, publicationContractSatisfied } from '../helpers/ticket-remaining-publication-counter';

vi.mock('@/lib/db', () => ({ prisma: {} }));

describe('inventory domain producer (#412 unit 1)', () => {
  it('exposes the same reservation and transaction functions through the public entry', () => {
    expect(inventory.TicketInventoryError).toBe(reservations.TicketInventoryError);
    expect(inventory.occupyingInventoryWhere).toBe(reservations.occupyingInventoryWhere);
    expect(inventory.hasActiveInventoryReservation).toBe(reservations.hasActiveInventoryReservation);
    expect(inventory.createRegistrationInInventoryTransaction).toBe(transactions.createRegistrationInInventoryTransaction);
    expect(Object.keys(transactions).filter(name => name in reservations)).toEqual([]);
    const graph = createModuleGraph();
    expect(graph.dependencies(path.join(repositoryRoot, 'src/lib/inventory/transactions.ts'))
      .filter(edge => edge.kind === 'export')).toEqual([]);
    expect(graph.dependencies(path.join(repositoryRoot, 'src/lib/inventory/index.ts')))
      .toContainEqual(expect.objectContaining({ value: './reservations', kind: 'export' }));
  });

  it('removes the route-owned producers rather than leaving a second implementation', () => {
    for (const file of ['inventory.ts', 'inventory-core.ts']) {
      expect(existsSync(path.join(repositoryRoot, `src/app/(public)/events/[eventSlug]/register/${file}`))).toBe(false);
    }
  });

  it('keeps discount occupancy below transaction validation without a dependency cycle', () => {
    const graph = createModuleGraph();
    const transactionPath = path.join(repositoryRoot, 'src/lib/inventory/transactions.ts');
    const discountPath = path.join(repositoryRoot, 'src/lib/discount-usage.ts');
    expect(graph.dependencies(transactionPath).filter(edge => edge.value === '@/lib/discount-usage'))
      .toEqual([expect.objectContaining({ kind: 'static', dynamic: false })]);
    expect(graph.reaches(discountPath, file => file === transactionPath)).toBeNull();
    expect(graph.dependencies(discountPath)).toContainEqual(expect.objectContaining({ value: '@/lib/inventory/reservations' }));
  });

  it('wires invoice, sponsorship, organizer, checkout and webhook to one domain entry', () => {
    for (const file of [
      'src/lib/payments/ticket-invoice.ts',
      'src/lib/services/sponsorship.ts',
      'src/app/(admin)/organizer/events/[slug]/tickets/actions/registrations.ts',
      'src/app/api/checkout/route.ts',
      'src/app/api/webhooks/stripe/route.ts',
    ]) {
      const dependencies = moduleDependencies(readFileSync(path.join(repositoryRoot, file), 'utf8'), file);
      expect(dependencies, file).toContainEqual(expect.objectContaining({ value: '@/lib/inventory' }));
      expect(dependencies.some(edge => edge.value.includes('/register/inventory')), file).toBe(false);
    }
    const file = path.join(repositoryRoot, 'src/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle.ts');
    expect(moduleDependencies(readFileSync(file, 'utf8'), file)).toContainEqual(expect.objectContaining({ value: '@/lib/payments/ticket-invoice' }));
  });

  it('retains the exact publication guard entry and detects a missing invalidation', () => {
    const contract = requiredInvocations.find(([file]) => file === 'src/lib/inventory/index.ts');
    expect(contract).toEqual(['src/lib/inventory/index.ts', 3, 'exact']);
    const original = readFileSync(path.join(repositoryRoot, contract![0]), 'utf8');
    for (const producer of [original, original.replaceAll('invalidatePublicTicketRemainingCounts()', 'invalidatePublicTicketRemainingCounts ( )')]) {
      const [call] = executableInvalidationCalls(producer);
      const mutation = producer.slice(0, call.start) + 'publishRemainingInventory()' + producer.slice(call.end) +
        '\n// invalidatePublicTicketRemainingCounts();';
      expect(executableInvalidationCount(producer)).toBe(3);
      expect(publicationContractSatisfied(producer, contract!)).toBe(true);
      expect(executableInvalidationCount(mutation)).toBe(2);
      expect(publicationContractSatisfied(mutation, contract!)).toBe(false);
    }
  });
});
