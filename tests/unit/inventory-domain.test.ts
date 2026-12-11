/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import * as inventory from '@/lib/inventory';
import * as transactions from '@/lib/inventory/transactions';
import * as reservations from '@/lib/inventory/reservations';
import { executableInvalidationCalls, executableInvalidationCount, requiredInvocations, publicationContractSatisfied } from '../helpers/ticket-remaining-publication-counter';

vi.mock('@/lib/db', () => ({ prisma: {} }));
const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

describe('inventory domain producer (#412 unit 1)', () => {
  it('exposes the same reservation and transaction functions through the public entry', () => {
    expect(inventory.TicketInventoryError).toBe(reservations.TicketInventoryError);
    expect(inventory.occupyingInventoryWhere).toBe(reservations.occupyingInventoryWhere);
    expect(inventory.hasActiveInventoryReservation).toBe(reservations.hasActiveInventoryReservation);
    expect(inventory.createRegistrationInInventoryTransaction).toBe(transactions.createRegistrationInInventoryTransaction);
    expect(Object.keys(transactions).filter(name => name in reservations)).toEqual([]);
  });

  it('retains the minimum publication guard entry and detects a missing invalidation', () => {
    const contract = requiredInvocations.find(([file]) => file === 'src/lib/inventory/index.ts');
    expect(contract).toEqual(['src/lib/inventory/index.ts', 3]);
    const original = readFileSync(path.join(repositoryRoot, contract![0]), 'utf8');
    for (const producer of [original, original + '\ninvalidatePublicTicketRemainingCounts();', original.replaceAll('invalidatePublicTicketRemainingCounts()', 'invalidatePublicTicketRemainingCounts ( )')]) {
      const calls = executableInvalidationCalls(producer);
      // Leave exactly two executable calls, even if the producer adds legitimate invalidations.
      const mutation = calls.slice(2).reverse().reduce((text, call) =>
        text.slice(0, call.start) + 'publishRemainingInventory()' + text.slice(call.end), producer) +
        '\n// invalidatePublicTicketRemainingCounts();';
      expect(executableInvalidationCount(producer)).toBeGreaterThanOrEqual(3);
      expect(publicationContractSatisfied(producer, contract!)).toBe(true);
      expect(executableInvalidationCount(mutation)).toBe(2);
      expect(publicationContractSatisfied(mutation, contract!)).toBe(false);
    }
  });
});
