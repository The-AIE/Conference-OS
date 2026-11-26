/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Write-transaction queries must be by id or an identifier column.
 */

import type { PrismaClient } from '@prisma/client';
import { expect, it } from 'vitest';
import { eraseDataSubject } from '../../src/lib/data-subject-rights';
import { COVERAGE_MODELS } from '../../src/lib/data-subject-rights/coverage-models';
import { describeWithPostgres } from '../helpers/postgres-harness';

const IDENTIFIER = new Set([
  'id', 'email', 'emailNormalized', 'clerkUserId', 'registrationId', 'profileId',
  'actorId', 'entityId', 'inviteEmail', 'purchaserEmail', 'billingEmail',
  'recipientEmail', 'subjectEmail', 'phone',
]);
for (const spec of COVERAGE_MODELS) {
  for (const field of spec.email ?? []) IDENTIFIER.add(field);
  for (const field of spec.emailList ?? []) IDENTIFIER.add(field);
  for (const [field, , kind] of spec.id ?? []) {
    IDENTIFIER.add(field);
    if (kind) IDENTIFIER.add(kind);
  }
}
const OPS = new Set(['equals', 'in', 'notIn', 'has', 'startsWith', 'mode']);
const GUARDED = new Set([
  'findMany', 'findFirst', 'findUnique', 'update', 'updateMany', 'delete', 'deleteMany', 'count',
]);

function assertIndexed(where: unknown, path: string): void {
  if (!where || typeof where !== 'object' || Array.isArray(where)) {
    throw new Error(`${path} is not an indexed predicate`);
  }
  const entries = Object.entries(where as Record<string, unknown>);
  if (entries.length === 0) throw new Error(`${path} is empty`);
  for (const [key, value] of entries) {
    if (key === 'OR' || key === 'AND' || key === 'NOT') {
      const list = Array.isArray(value) ? value : [value];
      if (list.length === 0) throw new Error(`${path}.${key} is empty`);
      for (const item of list) assertIndexed(item, `${path}.${key}`);
      continue;
    }
    if (!IDENTIFIER.has(key)) throw new Error(`${path} uses ${key}`);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const op of Object.keys(value as object)) {
        if (!OPS.has(op) && !IDENTIFIER.has(op)) throw new Error(`${path}.${key} uses ${op}`);
      }
    }
  }
}

function captureWrites(client: PrismaClient) {
  const queries: Array<{ model?: string; operation: string; args: unknown }> = [];
  let inWrite = false;
  const logging = client.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (inWrite) queries.push({ model, operation, args });
          return query(args);
        },
      },
    },
  });
  const db = new Proxy(logging, {
    get(target, prop, receiver) {
      if (prop === '$transaction') {
        return (fn: unknown, options: unknown) => {
          inWrite = true;
          return Promise.resolve(
            (target.$transaction as (fn: unknown, options: unknown) => Promise<unknown>)(fn, options),
          ).finally(() => {
            inWrite = false;
          });
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { db, queries };
}

describeWithPostgres('erasure write transaction predicates', (getDb) => {
  it('issues only id or identifier lookups inside the write transaction', async () => {
    const { client } = getDb();
    const slug = `erasure-tx-${Date.now()}`;
    const event = await client.event.create({
      data: {
        name: 'Erasure write tx',
        slug,
        startDate: new Date('2026-11-01T00:00:00.000Z'),
        endDate: new Date('2026-11-02T00:00:00.000Z'),
      },
    });
    const ticket = await client.ticketType.create({
      data: { eventId: event.id, name: 'GA', price: 0, quantity: 10 },
    });
    const subject = await client.registration.create({
      data: {
        eventId: event.id,
        ticketTypeId: ticket.id,
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada-tx@example.com',
        clerkUserId: 'user_ada_tx',
      },
    });
    const other = await client.registration.create({
      data: {
        eventId: event.id,
        ticketTypeId: ticket.id,
        firstName: 'Grace',
        lastName: 'Hopper',
        email: 'grace-tx@example.com',
      },
    });
    await client.volunteerProfile.create({
      data: {
        eventId: event.id,
        email: 'ada-tx@example.com',
        emailNormalized: 'ada-tx@example.com',
        name: 'Ada Lovelace',
      },
    });
    const { db, queries } = captureWrites(client);
    const result = await eraseDataSubject(db as never, {
      subjectEmail: 'ada-tx@example.com',
      requestedByClerkId: 'admin_tx',
      confirm: true,
    });
    expect(result.status).toBe('COMPLETED');
    expect(result.registrationsUpdated).toBe(1);
    expect(queries.some((query) => query.model === 'Registration' && query.operation === 'updateMany')).toBe(true);
    for (const query of queries) {
      if (!GUARDED.has(query.operation)) continue;
      assertIndexed((query.args as { where?: unknown }).where, `${query.model}.${query.operation}`);
    }
    const after = await client.registration.findMany({ where: { id: { in: [subject.id, other.id] } } });
    expect(after.find((row) => row.id === subject.id)?.firstName).toBe('Redacted');
    expect(after.find((row) => row.id === other.id)?.email).toBe('grace-tx@example.com');
  }, 120_000);
});
