'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  MAX_CHECK_IN_BATCH_SIZE,
  type CheckInScanResult,
} from '@/lib/checkin-contract';

const DATABASE_NAME = 'conference-os-check-in';
const DATABASE_VERSION = 1;
const STORE_NAME = 'queued-scans';
const EVENT_INDEX = 'eventSlug';

export type QueuedScanStatus = 'pending' | 'syncing' | 'conflict';

export interface QueuedCheckInScan {
  id: string;
  eventSlug: string;
  scannedAt: string;
  qrCode?: string;
  registrationId?: string;
  displayName?: string;
  status: QueuedScanStatus;
  conflictCode?: string;
  message?: string;
}

export interface QueueScanInput {
  qrCode?: string;
  registrationId?: string;
  displayName?: string;
}

function assertIndexedDb(): IDBFactory {
  if (typeof indexedDB === 'undefined') {
    throw new Error('Offline storage is unavailable in this browser.');
  }
  return indexedDB;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction failed'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction was aborted'));
  });
}

async function openDatabase(): Promise<IDBDatabase> {
  const request = assertIndexedDb().open(DATABASE_NAME, DATABASE_VERSION);
  request.onupgradeneeded = () => {
    const database = request.result;
    const store = database.createObjectStore(STORE_NAME, { keyPath: 'id' });
    store.createIndex(EVENT_INDEX, EVENT_INDEX, { unique: false });
  };
  return requestResult(request);
}

function queueId(eventSlug: string, input: QueueScanInput): string {
  const lookup = input.qrCode?.trim()
    ? `qr:${input.qrCode.trim()}`
    : `registration:${input.registrationId?.trim() ?? ''}`;
  return `${eventSlug}:${lookup}`;
}

export function createQueuedScan(
  eventSlug: string,
  input: QueueScanInput,
  now = new Date()
): QueuedCheckInScan {
  const qrCode = input.qrCode?.trim();
  const registrationId = input.registrationId?.trim();
  if (Boolean(qrCode) === Boolean(registrationId)) {
    throw new Error('A queued scan needs exactly one registration identifier.');
  }

  return {
    id: queueId(eventSlug, { qrCode, registrationId }),
    eventSlug,
    scannedAt: now.toISOString(),
    ...(qrCode ? { qrCode } : { registrationId: registrationId! }),
    ...(input.displayName ? { displayName: input.displayName } : {}),
    status: 'pending',
  };
}

export function mergeQueuedScan(
  existing: QueuedCheckInScan | undefined,
  next: QueuedCheckInScan
): { scan: QueuedCheckInScan; added: boolean } {
  if (existing) return { scan: existing, added: false };
  return { scan: next, added: true };
}

export function nextPendingSyncBatch(
  scans: QueuedCheckInScan[]
): QueuedCheckInScan[] {
  return scans
    .filter((scan) => scan.status === 'pending')
    .slice(0, MAX_CHECK_IN_BATCH_SIZE);
}

/**
 * A 401 means the local credential is no longer valid. Queued scans must
 * not keep retrying with a dead session (and must not keep attendee PII
 * in IndexedDB under that credential). 403/429/5xx are not auth-expiry
 * and must leave the queue intact.
 */
export function shouldPurgeOfflineQueueOnAuthFailure(status: number): boolean {
  return status === 401;
}

export async function listQueuedScans(
  eventSlug: string
): Promise<QueuedCheckInScan[]> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, 'readonly');
    const scans = await requestResult(
      transaction.objectStore(STORE_NAME).index(EVENT_INDEX).getAll(eventSlug)
    );
    await transactionComplete(transaction);
    return (scans as QueuedCheckInScan[])
      .map((scan) =>
        scan.status === 'syncing' ? { ...scan, status: 'pending' as const } : scan
      )
      .sort((left, right) => left.scannedAt.localeCompare(right.scannedAt));
  } finally {
    database.close();
  }
}

export async function enqueueCheckInScan(
  eventSlug: string,
  input: QueueScanInput
): Promise<{ scan: QueuedCheckInScan; added: boolean }> {
  const next = createQueuedScan(eventSlug, input);
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const existing = (await requestResult(store.get(next.id))) as
      | QueuedCheckInScan
      | undefined;
    const merged = mergeQueuedScan(existing, next);
    if (merged.added) store.put(merged.scan);
    await transactionComplete(transaction);
    return merged;
  } finally {
    database.close();
  }
}

async function updateScans(
  eventSlug: string,
  update: (scans: QueuedCheckInScan[], store: IDBObjectStore) => void
): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const scans = (await requestResult(
      store.index(EVENT_INDEX).getAll(eventSlug)
    )) as QueuedCheckInScan[];
    update(scans, store);
    await transactionComplete(transaction);
  } finally {
    database.close();
  }
}

export async function markScansSyncing(
  eventSlug: string,
  scanIds: string[]
): Promise<void> {
  const ids = new Set(scanIds);
  await updateScans(eventSlug, (scans, store) => {
    scans.forEach((scan) => {
      if (ids.has(scan.id) && scan.status === 'pending') {
        store.put({ ...scan, status: 'syncing' });
      }
    });
  });
}

export async function resetScansToPending(
  eventSlug: string,
  scanIds: string[]
): Promise<void> {
  const ids = new Set(scanIds);
  await updateScans(eventSlug, (scans, store) => {
    scans.forEach((scan) => {
      if (ids.has(scan.id) && scan.status === 'syncing') {
        store.put({ ...scan, status: 'pending' });
      }
    });
  });
}

export async function retryQueuedScan(
  eventSlug: string,
  scanId: string
): Promise<void> {
  await updateScans(eventSlug, (scans, store) => {
    const scan = scans.find((candidate) => candidate.id === scanId);
    if (scan) {
      store.put({
        ...scan,
        scannedAt: new Date().toISOString(),
        status: 'pending',
        conflictCode: undefined,
        message: undefined,
      });
    }
  });
}

export async function removeQueuedScan(scanId: string): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).delete(scanId);
    await transactionComplete(transaction);
  } finally {
    database.close();
  }
}

/** Drop every locally queued scan (the IndexedDB offline-queue store). */
export async function purgeAllQueuedScans(): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).clear();
    await transactionComplete(transaction);
  } finally {
    database.close();
  }
}

export async function applyCheckInResults(
  eventSlug: string,
  results: CheckInScanResult[]
): Promise<void> {
  const resultMap = new Map(results.map((result) => [result.clientScanId, result]));
  await updateScans(eventSlug, (scans, store) => {
    scans.forEach((scan) => {
      const result = resultMap.get(scan.id);
      if (!result) return;

      if (result.status === 'checked_in' || result.status === 'already_checked_in') {
        store.delete(scan.id);
        return;
      }

      store.put({
        ...scan,
        status: 'conflict',
        conflictCode: result.code,
        message: result.message,
        displayName: result.attendee
          ? `${result.attendee.firstName} ${result.attendee.lastName}`
          : scan.displayName,
      });
    });
  });
}
