/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Write-transaction queries must be primary-key id lookups. An email
 * predicate, insensitive mode, contains, or startsWith is a scan.
 */

import { Prisma, type PrismaClient } from '@prisma/client';
import { expect, it } from 'vitest';
import { exportDataSubject, eraseDataSubject } from '../../src/lib/data-subject-rights';
import { EMAIL_COLUMNS, lowerEmailIdsSql, lowerEmailPrefixIdsSql, findIdsByLowerPrefix, type EmailLookupTable } from '../../src/lib/data-subject-rights/email-lookup';
import { PHONE_COLUMNS, findIdsByPhone, type PhoneLookupTable } from '../../src/lib/data-subject-rights/phone-lookup';
import { anonymizeEmail, subjectLedgerKey } from '../../src/lib/data-subject-rights/alias';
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
          // Verification is a read-only snapshot, separate from id-only write passes.
          inWrite = (options as { isolationLevel?: string })?.isolationLevel !== 'RepeatableRead';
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

  it('admits only one simultaneous erasure for a subject and allows retry after completion', async () => {
    const { client } = getDb();
    const email = 'concurrent-erasure@example.com';
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const paused = new Promise<void>((resolve) => { release = resolve; });
    let visits = 0;
    const db = client.$extends({ query: { dataSubjectRequest: { async create({ args, query }) {
      const row = await query(args);
      if (++visits === 1) { entered(); await paused; }
      return row;
    } } } });
    const input = { subjectEmail: email, requestedByClerkId: null, confirm: true as const };
    const first = eraseDataSubject(db as never, input);
    await started;
    try {
      await expect(eraseDataSubject(client, { ...input, subjectEmail: email.toUpperCase() }))
        .rejects.toThrow(/already.*processing/i);
      expect(await client.dataSubjectRequest.count({ where: { subjectEmail: subjectLedgerKey(email), status: 'PROCESSING', type: 'ERASURE' } })).toBe(1);
    } finally { release(); await first; }
    await expect(eraseDataSubject(client, input)).resolves.toMatchObject({ status: 'COMPLETED' });
  }, 120_000);

  it('arbitrates two empty admission reads with the database unique claim', async () => {
    const { client } = getDb();
    let arrivals = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    const db = client.$extends({ query: { dataSubjectRequest: { async create({ args, query }) {
      if (++arrivals === 2) release();
      await barrier;
      return query(args);
    } } } });
    const input = { subjectEmail: 'empty-race@example.com', requestedByClerkId: null, confirm: true as const };
    const results = await Promise.allSettled([eraseDataSubject(db as never, input), eraseDataSubject(db as never, input)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason.message).toMatch(/already.*processing/i);
    const receipts = await client.dataSubjectRequest.findMany({ where: { subjectEmail: subjectLedgerKey(input.subjectEmail) } });
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ status: 'COMPLETED', activeErasureKey: null });
  }, 120_000);

  it('retires stale claims with evidence, rejects live plaintext requests, and releases failed claims', async () => {
    const { client } = getDb();
    const input = { subjectEmail: 'stale-claim@example.com', requestedByClerkId: null, confirm: true as const };
    const key = subjectLedgerKey(input.subjectEmail);
    const stale = await client.dataSubjectRequest.create({ data: {
      type: 'ERASURE', status: 'PROCESSING', subjectEmail: key, activeErasureKey: key,
      updatedAt: new Date(Date.now() - 16 * 60_000),
    } });
    await expect(eraseDataSubject(client, input)).resolves.toMatchObject({ status: 'COMPLETED' });
    expect(await client.dataSubjectRequest.findUnique({ where: { id: stale.id } })).toMatchObject({ status: 'FAILED', activeErasureKey: null });
    expect(await client.auditLog.count({ where: { entityId: stale.id, action: 'data_subject.watchdog_failed' } })).toBe(1);
    const legacy = await client.dataSubjectRequest.create({ data: { type: 'ERASURE', status: 'PROCESSING', subjectEmail: input.subjectEmail.toUpperCase() } });
    await expect(eraseDataSubject(client, input)).rejects.toThrow(/already.*processing/i);
    await client.dataSubjectRequest.update({ where: { id: legacy.id }, data: { status: 'FAILED' } });
    const broken = client.$extends({ query: { auditLog: { async findMany() { throw new Error('Injected discovery failure'); } } } });
    await expect(eraseDataSubject(broken as never, input)).rejects.toThrow('Injected discovery failure');
    expect(await client.dataSubjectRequest.count({ where: { activeErasureKey: key } })).toBe(0);
    await expect(eraseDataSubject(client, input)).resolves.toMatchObject({ status: 'COMPLETED' });
  }, 120_000);

  it('keeps late answers pending when coverage changes between verification reads', async () => {
    const { client } = getDb();
    const email = 'snapshot-erasure@example.com';
    const event = await client.event.create({ data: { name: 'Snapshot erasure', slug: `snapshot-erasure-${Date.now()}`, startDate: new Date(), endDate: new Date() } });
    const ticket = await client.ticketType.create({ data: { eventId: event.id, name: 'GA', price: 0, quantity: 10 } });
    const registration = await client.registration.create({ data: { eventId: event.id, ticketTypeId: ticket.id, email, firstName: 'Ada', lastName: 'Lovelace' } });
    const question = await client.registrationQuestion.create({ data: { eventId: event.id, label: 'Notes', type: 'TEXT' } });
    let lateAuditId: string | undefined;
    let inserted = false;
    const db = client.$extends({ query: {
      auditLog: { async create({ args, query }) {
        const result = await query(args);
        if (args.data.action === 'data_subject.erasure' && !lateAuditId) {
          const audit = await client.auditLog.create({ data: { actorId: email, actorType: 'HUMAN', action: 'profile.changed', entityType: 'Registration', entityId: registration.id, diff: { email } } });
          lateAuditId = audit.id;
        }
        return result;
      } },
      registrationAnswer: { async findMany({ args, query }) {
        const result = await query(args);
        if (lateAuditId && !inserted) {
          inserted = true;
          await client.$transaction([
            client.registrationAnswer.create({ data: { registrationId: registration.id, questionId: question.id, value: 'Late private answer' } }),
            client.auditLog.update({ where: { id: lateAuditId }, data: { actorId: '[redacted]', diff: {} } }),
          ]);
        }
        return result;
      } },
    } });
    await expect(eraseDataSubject(db as never, { subjectEmail: email, requestedByClerkId: null, confirm: true })).resolves.toMatchObject({ status: 'COMPLETED' });
    expect(inserted).toBe(true);
    expect(await client.registrationAnswer.findMany({ where: { registrationId: registration.id }, select: { value: true } })).toEqual([{ value: '[redacted]' }]);
  }, 120_000);

  it('sanitizes PROCESSING export ledger rows without changing the Prisma watchdog timestamp', async () => {
    const { client } = getDb();
    const email = 'processing-ledger@example.com';
    const updatedAt = new Date('2026-01-01');
    const legacy = await client.dataSubjectRequest.create({ data: { subjectEmail: email, type: 'EXPORT', status: 'PROCESSING', updatedAt } });
    await eraseDataSubject(client, { subjectEmail: email, requestedByClerkId: null, confirm: true });
    expect(await client.dataSubjectRequest.findUnique({ where: { id: legacy.id } })).toMatchObject({ subjectEmail: subjectLedgerKey(email), status: 'PROCESSING', updatedAt });
  }, 120_000);

  it('does not export a directory profile created after its registration transfers to another person', async () => {
    const { client } = getDb();
    const event = await client.event.create({ data: { name: 'Export transfer', slug: `export-transfer-${Date.now()}`, startDate: new Date(), endDate: new Date() } });
    const ticket = await client.ticketType.create({ data: { eventId: event.id, name: 'GA', price: 0, quantity: 10 } });
    const registration = await client.registration.create({ data: { eventId: event.id, ticketTypeId: ticket.id, email: 'export-transfer@example.com', firstName: 'Ada', lastName: 'Lovelace' } });
    let moved = false;
    const db = client.$extends({ query: { registration: { async findMany({ args, query }) {
      const rows = await query(args);
      if (!moved && rows.some((row) => row.id === registration.id)) {
        moved = true;
        await client.registration.update({ where: { id: registration.id }, data: { email: 'grace-export@example.com', firstName: 'Grace', lastName: 'Hopper' } });
        await client.directoryProfile.create({ data: { registrationId: registration.id, eventId: event.id, bio: 'Grace private biography' } });
      }
      return rows;
    } } } });
    const result = await exportDataSubject(db as never, { subjectEmail: 'export-transfer@example.com', requestedByClerkId: null });
    expect(moved).toBe(true);
    expect(result.bundle.coverage.DirectoryProfile).toBeUndefined();
    expect(result.json).not.toContain('Grace private biography');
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
  it('normalizes phone discovery outside id-only writes and preserves preference uniqueness', async () => {
    const { client } = getDb();
    const email = 'ada-phone-only@example.com';
    const phone = '+14155550123';
    const rows = await Promise.all([email, email.toUpperCase(), 'alternate-one@example.com', 'alternate-two@example.com', 'other-person@example.com'].map((email, index) =>
      client.commPreference.create({ data: { email, phone: index < 4 ? '+1 (415) 555-0123' : '+14155550999', channel: 'SMS', category: 'event_updates' } }),
    ));
    const delegateOnly = new Proxy(client, { get(target, key, receiver) {
      if (key === '$queryRaw') return undefined;
      const value = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    const byEmail = await exportDataSubject(delegateOnly, { subjectEmail: email, requestedByClerkId: null });
    expect((byEmail.bundle.coverage.CommPreference as Array<{ id: string }>).map((row) => row.id).sort())
      .toEqual(rows.slice(0, 2).map((row) => row.id).sort());
    const bundle = await exportDataSubject(client, { subjectEmail: email, subjectPhone: phone, requestedByClerkId: null });
    expect((bundle.bundle.coverage.CommPreference as Array<{ id: string }>).map((row) => row.id).sort()).toEqual(rows.slice(0, 4).map((row) => row.id).sort());
    const { db, queries } = captureWrites(client);
    await eraseDataSubject(db as never, { subjectEmail: email, subjectPhone: phone, requestedByClerkId: null, confirm: true });
    for (const query of queries) {
      expect(query.operation.startsWith('$')).toBe(false);
      if (GUARDED.has(query.operation)) assertIdOnly((query.args as { where?: unknown }).where, `${query.model}.${query.operation}`);
    }
    const after = await client.commPreference.findMany({ where: { id: { in: rows.map((row) => row.id) } } });
    const own = after.filter((row) => row.id !== rows[4]!.id);
    expect(new Set(own.map((row) => row.email)).size).toBe(4);
    expect(own.every((row) => row.phone === null && row.email.endsWith('@erased.invalid'))).toBe(true);
    expect(after.find((row) => row.id === rows[4]!.id)).toEqual(rows[4]);
    // Re-discovery of derived aliases repairs a partially redacted old row.
    await client.commPreference.update({ where: { id: rows[0]!.id }, data: { phone: 'residual phone' } });
    await eraseDataSubject(client, { subjectEmail: email, requestedByClerkId: null, confirm: true });
    expect((await client.commPreference.findUniqueOrThrow({ where: { id: rows[0]!.id } })).phone).toBeNull();
  }, 120_000);

  it('uses C-collated indexes for aliases even on a non-C ICU column', async (context) => {
    const { client } = getDb();
    const alias = anonymizeEmail('collation@example.com');
    const prefix = alias.slice(0, alias.indexOf('@')) + '.';
    const [capability] = await client.$queryRaw<Array<{ supported: boolean }>>`
      SELECT EXISTS (SELECT 1 FROM pg_collation WHERE collprovider = 'i') AS supported
    `;
    if (!capability?.supported) context.skip('PostgreSQL was built without ICU collations');
    // Private test cluster only.
    await client.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("CREATE COLLATION dsar_icu (provider = icu, locale = 'en-u-ks-level1', deterministic = false)");
      await tx.$executeRawUnsafe('CREATE TEMP TABLE "DsarCollationProof" ("id" text, "email" text COLLATE dsar_icu)');
      await tx.$executeRawUnsafe('INSERT INTO "DsarCollationProof" VALUES ($1, $2)', 'proof', prefix + 'abcdef0123456789@erased.invalid');
      // Same generated SQL expression against a private table with a different collation.
      const query = lowerEmailPrefixIdsSql('VolunteerProfile', 'email', prefix);
      const ids = await tx.$queryRawUnsafe(query.text.replace('"VolunteerProfile"', '"DsarCollationProof"'), ...query.values);
      expect(ids).toEqual([{ id: 'proof' }]);
    });
  }, 120_000);

  it('serves alias range lookups from C-collated indexes without requiring ICU', async () => {
    const { client } = getDb();
    const alias = anonymizeEmail('collation@example.com');
    const prefix = alias.slice(0, alias.indexOf('@')) + '.';
    for (const field of ['email', 'emailNormalized']) {
      const plan = await client.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
        return tx.$queryRaw<Array<{ 'QUERY PLAN': string }>>(Prisma.sql`EXPLAIN ${lowerEmailPrefixIdsSql('VolunteerProfile', field, prefix)}`);
      });
      expect(plan.map((row) => row['QUERY PLAN']).join('\n')).toContain(`VolunteerProfile_${field}_lower_c_idx`);
    }
    expect(await findIdsByLowerPrefix(client, 'VolunteerProfile', 'email', [prefix])).toEqual([]);
  }, 120_000);

  it('serves every normalized phone selector with an expression index and rejects short phones', async () => {
    const { client } = getDb();
    for (const [table, fields] of Object.entries(PHONE_COLUMNS)) {
      for (const field of fields) {
        let sql: Prisma.Sql | undefined;
        await findIdsByPhone({ $queryRaw: async (query: Prisma.Sql) => { sql = query; return []; } }, table as PhoneLookupTable, field, ['+1 (415) 555-0123']);
        const plan = await client.$transaction(async (tx) => {
          await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
          return tx.$queryRaw<Array<{ 'QUERY PLAN': string }>>(Prisma.sql`EXPLAIN ${sql!}`);
        });
        expect(plan.map((row) => row['QUERY PLAN']).join('\n')).toContain(`${table}_${field}_digits_idx`);
        expect(await findIdsByPhone(client, table as PhoneLookupTable, field, ['1234'])).toEqual([]);
      }
    }
  }, 120_000);

});
