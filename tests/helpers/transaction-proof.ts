/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import { expect, chai } from 'vitest';
import { isDriverSerializationConflict } from '@/lib/serializable-retry-policy';
import { createArrivalBarrier } from './postgres-harness';

/** Coordinate real database reads; the deadline fails, never releases a successful race. */
export function readBarrier(parties = 2) {
  let arrivals = 0;
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return async () => {
    if (++arrivals === parties) release();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([ready, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Database read barrier timed out")), 3000);
      })]);
    } finally { clearTimeout(timer); }
  };
}

/** One waiter per operation, including retries; a failed worker aborts all peers. */
export async function runProofWorkers<T>(workers: ((wait: () => Promise<void>) => Promise<T>)[]) {
  const gate = createArrivalBarrier(workers.length);
  const runs = workers.map(worker => Promise.resolve().then(() => worker(gate.createWaiter())).catch(error => {
    gate.abort(error instanceof Error ? error : new Error('Proof worker failed'));
    throw error;
  }));
  try { return await Promise.allSettled(runs); }
  finally { gate.close(); }
}

export type TransactionTrace = { attempts: number; conflicts: number };
/** Observe real transaction rejection/commit, without replacing the operation or retry policy. */
export function traceTransactions(client: PrismaClient, trace: TransactionTrace): PrismaClient {
  return new Proxy(client, { get(target, key) {
    if (key === '$transaction') return async (...args: Parameters<PrismaClient['$transaction']>) => {
      trace.attempts++;
      try { return await Reflect.apply(target.$transaction, target, args); }
      catch (error) { if (isDriverSerializationConflict(error)) trace.conflicts++; throw error; }
    };
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}
export function assertSerializationRetry(traces: TransactionTrace[]) {
  expect(traces.map(trace => trace.attempts).sort()).toEqual([1, 2]);
  expect(traces.map(trace => trace.conflicts).sort()).toEqual([0, 1]);
  for (const trace of traces) expect(trace.attempts).toBe(trace.conflicts + 1);
}

const names = new Set(['Error', 'TypeError', 'AssertionError', 'DiscountNotUsableError', 'TicketInventoryError', 'PrismaClientKnownRequestError', 'DriverAdapterError', 'AppError']);
const codes = new Set(['P2002', 'P2025', 'P2028', 'P2034', 'PROOF_BARRIER_TIMEOUT', '40001', '40P01', 'USAGE_LIMIT', 'ERR_API_006', 'ERR_ASSERTION']);
function own(error: unknown, key: string): unknown {
  if (!error || typeof error !== 'object') return undefined;
  return Object.getOwnPropertyDescriptor(error, key)?.value;
}
function safeScalar(value: unknown): unknown {
  if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) < 1_000_000)) return value;
  if (Array.isArray(value) && value.length <= 10) return value.map(item => typeof item === 'number' || typeof item === 'boolean' ? safeScalar(item) : '[redacted]');
  if (value && typeof value === 'object' && Object.keys(value).length === 2 && Object.keys(value).every(key => key === 'name' || key === 'code')) return safeProofError(value);
  return '[redacted]';
}
/** Deliberately never retain messages, stacks, causes, payloads, or arbitrary strings. */
export function safeProofError(error: unknown): Record<string, unknown> {
  try {
    const name = (error instanceof chai.AssertionError ? 'AssertionError' : undefined) ?? own(error, 'name') ?? (error && typeof error === 'object' ? own(Object.getPrototypeOf(error), 'name') : undefined) ?? (error instanceof TypeError ? 'TypeError' : error instanceof Error ? 'Error' : undefined);
    const code = own(error, 'code');
    const diagnostic: Record<string, unknown> = {
      name: typeof name === 'string' && names.has(name) ? name : '[redacted]',
      code: typeof code === 'string' && codes.has(code) ? code : '[redacted]',
    };
    for (const key of ['actual', 'expected']) {
      const value = own(error, key);
      if (value !== undefined) diagnostic[key] = safeScalar(value);
    }
    return diagnostic;
  } catch { return { name: '[redacted]', code: '[redacted]' }; }
}
export function assertUsageLimit(error: unknown) {
  expect(safeProofError(error)).toMatchObject({ name: 'DiscountNotUsableError', code: 'USAGE_LIMIT' });
  expect(own(error, 'message') === 'This discount code has reached its usage limit').toBe(true);
}

/** Scope output suppression to the synthetic proof; always restore the exact prior writers. */
export function withPrivateProofLogs<Args extends unknown[]>(work: (...args: Args) => Promise<void>) {
  return async (...args: Args) => {
    const saved = { log: console.log, info: console.info, debug: console.debug, warn: console.warn, error: console.error };
    try {
      for (const key of Object.keys(saved) as (keyof typeof saved)[]) console[key] = () => {};
      await work(...args);
    } finally { Object.assign(console, saved); }
  };
}

/** Only wrap the outer test, never the production operation or transaction callback. */
export function privateProof<Args extends unknown[]>(
  work: (...args: Args) => Promise<void>, policy: 'synthetic' | 'erasure' = 'synthetic',
) {
  const definitionLocation = proofLocation(new Error().stack, policy === 'synthetic' ? anyProofFrame : namedProofFrame);
  return async (...args: Args) => {
    try { await work(...args); }
    catch (error) {
      let location: string | undefined;
      try {
        const stack = error instanceof Error ? error.stack : undefined;
        location = proofLocation(stack, policy === 'synthetic' ? anyProofFrame : namedProofFrame)
          ?? (policy === 'synthetic' ? definitionLocation : undefined);
      } catch { /* Untrusted accessors and proxies fail closed. */ }
      // Erasure's established privacy contract deliberately exposes only numeric coordinates.
      if (policy === 'erasure') {
        const coordinates = location?.match(/^data-subject-concurrency\.integration\.ts:(\d+:\d+)$/)?.[1];
        throw new Error(coordinates ? `Proof case failed at line ${coordinates}` : 'Proof case failed');
      }
      const diagnostic = safeProofError(error);
      throw new Error(`Transactional proof failed${location ? ` at ${location}` : ''}: ${JSON.stringify(diagnostic)}`, { cause: diagnostic });
    }
  };
}

const namedProofFrame = /((?:transaction-proof\.test|unpaid-payment-settlement\.integration|sponsorship-inventory\.integration|discount-cap\.integration|data-subject-concurrency\.integration)\.ts:\d+:\d+)/;
/** Synthetic proofs keep the base behavior: any integration file's frame names the failure. */
const anyProofFrame = /((?:transaction-proof\.test|[\w-]+\.integration)\.ts:\d+:\d+)/;

function proofLocation(stack: unknown, pattern: RegExp): string | undefined {
  return typeof stack === 'string' ? stack.match(pattern)?.[1] : undefined;
}

type ReadArgs<M extends Prisma.ModelName, O extends keyof Prisma.TypeMap['model'][M]['operations']> =
  Prisma.TypeMap['model'][M]['operations'][O] extends { args: infer A } ? A : never;
/** Pause one completed, matching real read per client, never a retry or unrelated query. */
export function pauseAfterFirstRead<M extends Prisma.ModelName, O extends keyof Prisma.TypeMap['model'][M]['operations']>(
  client: PrismaClient, model: M, operation: O, matches: (args: ReadArgs<M, O>) => boolean,
  wait: () => Promise<void>, onRead: () => void,
): PrismaClient {
  let first = true;
  return client.$extends({ query: { $allModels: { $allOperations: async call => {
    const result = await call.query(call.args);
    if (first && call.model === model && call.operation === operation && matches(call.args as ReadArgs<M, O>)) {
      first = false;
      onRead();
      await wait();
    }
    return result;
  } } } }) as unknown as PrismaClient;
}
