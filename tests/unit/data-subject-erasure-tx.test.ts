/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Write-transaction queries must be primary-key id lookups. An email
 * predicate, insensitive mode, contains, or startsWith is a scan.
 */

import { Prisma, type PrismaClient } from '@prisma/client';
import { expect, it } from 'vitest';
import { eraseDataSubject } from '../../src/lib/data-subject-rights';
import { EMAIL_COLUMNS, lowerEmailIdsSql, type EmailLookupTable } from '../../src/lib/data-subject-rights/email-lookup';
import { describeWithPostgres } from '../helpers/postgres-harness';

const GUARDED = new Set([
  'findMany', 'findFirst', 'findUnique', 'update', 'updateMany', 'delete', 'deleteMany', 'count',
]);
const BANNED = /insensitive|startsWith|contains/i;

function assertIdOnly(where: unknown, path: string): void {
  const blob = JSON.stringify(where ?? null);
  if (BANNED.test(blob)) throw new Error(`${path} uses a non-id predicate: ${blob}`);
  if (!where || typeof where !== 'object' || Array.isArray(where)) {
    throw new Error(`${path} is not an id predicate`);
  }
  const record = where as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 1 || keys[0] !== 'id') {
    throw new Error(`${path} uses ${keys.join(',') || 'empty'}`);
  }
  const id = record.id;
  if (typeof id === 'string' && id.length > 0) return;
  if (
    id &&
    typeof id === 'object' &&
    !Array.isArray(id) &&
    Object.keys(id as object).length === 1 &&
    Array.isArray((id as { in?: unknown }).in)
  ) {
    return;
  }
  throw new Error(`${path} id predicate is not an id or id in`);
}

function captureWrites(client: PrismaClient) {
  const queries: Array<{ model?: string; operation: string; args: unknown }> = [];
  let inWrite = false;
  // Top-level $allOperations also sees $queryRaw / $executeRaw issued through tx.
  const logging = client.$extends({
    query: {
      async $allOperations({ model, operation, args, query }) {
        if (inWrite) queries.push({ model, operation, args });
        return query(args);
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
      if (prop === '$queryRaw' || prop === '$queryRawUnsafe' || prop === '$executeRaw') {
        return (...args: unknown[]) => {
          if (inWrite) throw new Error(`discovery query inside the write transaction: ${String(prop)}`);
          const raw = Reflect.get(target, prop, receiver);
          return (raw as (...inner: unknown[]) => unknown).apply(target, args);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { db, queries };
}

describeWithPostgres('erasure write transaction predicates', (getDb) => {
  it('issues only primary-key id lookups inside the write transaction', async () => {
    const { client } = getDb();
    const slug = `erasure-tx-${Date.now()}`;
    const event = await client.event.create({
      data: {
        name: 'Erasure write tx',
        slug,
        startDate: new Date('2026-11-01T00:00:00.000Z'), endDate: new Date('2026-11-02T00:00:00.000Z'),
      },
    });
    const ticket = await client.ticketType.create({
      data: { eventId: event.id, name: 'GA', price: 0, quantity: 10 },
    });
    const subject = await client.registration.create({
      data: {
        eventId: event.id, ticketTypeId: ticket.id, firstName: 'Ada', lastName: 'Lovelace', email: 'ada-tx@example.com', clerkUserId: 'user_ada_tx',
      },
    });
    const other = await client.registration.create({
      data: {
        eventId: event.id, ticketTypeId: ticket.id, firstName: 'Grace', lastName: 'Hopper', email: 'grace-tx@example.com',
      },
    });
    await client.volunteerProfile.create({
      data: {
        eventId: event.id, email: 'ada-tx@example.com', emailNormalized: 'ada-tx@example.com', name: 'Ada Lovelace',
      },
    });
    const org = await client.organization.create({ data: { name: `Erasure tx ${slug}` } });
    const contact = await client.crmContact.create({
      data: { organizationId: org.id, email: 'ADA-TX@example.com', firstName: 'Ada' },
    });
    const enrichment = await client.crmContactEnrichment.create({
      data: { contactId: contact.id, companyName: 'Engines', jobTitle: 'Math' },
    });
    await client.auditLog.create({
      data: { actorType: 'HUMAN', actorId: 'ada-tx@example.com', action: 'test.erasure_tx', entityType: 'Event', entityId: event.id },
    });
    const { db, queries } = captureWrites(client);
    const result = await eraseDataSubject(db as never, {
      subjectEmail: 'ada-tx@example.com', requestedByClerkId: 'admin_tx', confirm: true,
    });
    expect(result.status).toBe('COMPLETED');
    expect(result.registrationsUpdated).toBe(1);
    expect(queries.some((query) => query.model === 'Registration' && query.operation === 'updateMany')).toBe(true);
    for (const query of queries) {
      if (query.operation.startsWith('$')) {
        throw new Error(`raw query inside the write transaction: ${query.operation}`);
      }
      if (!GUARDED.has(query.operation)) continue;
      assertIdOnly((query.args as { where?: unknown }).where, `${query.model}.${query.operation}`);
    }
    expect(queries.some((query) => query.model === 'CrmContactEnrichment' && query.operation === 'updateMany')).toBe(true);
    expect(queries.some((query) => query.model === 'AuditLog' && query.operation === 'findMany')).toBe(true);
    const after = await client.registration.findMany({ where: { id: { in: [subject.id, other.id] } } });
    expect(after.find((row) => row.id === subject.id)?.firstName).toBe('Redacted');
    expect(after.find((row) => row.id === other.id)?.email).toBe('grace-tx@example.com');
    const enriched = await client.crmContactEnrichment.findUnique({ where: { id: enrichment.id } });
    expect(enriched?.companyName).toBeNull();
    expect(enriched?.jobTitle).toBeNull();
  }, 120_000);

  it('serves every discovery email lookup from its lower() expression index', async () => {
    const { client } = getDb();
    for (const [table, fields] of Object.entries(EMAIL_COLUMNS) as Array<[EmailLookupTable, readonly string[]]>) {
      for (const field of fields) {
        const plan = await client.$transaction(async (tx) => {
          await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
          return tx.$queryRaw<Array<{ 'QUERY PLAN': string }>>(
            Prisma.sql`EXPLAIN ${lowerEmailIdsSql(table, field, ['ada@example.com'])}`,
          );
        });
        const text = plan.map((row) => row['QUERY PLAN']).join('\n');
        expect(text, `${table}.${field}`).toContain(`${table}_${field}_lower_idx`);
      }
    }
  }, 120_000);
});
