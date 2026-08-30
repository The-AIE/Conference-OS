/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Minimal in-memory IndexedDB for spec tests that must prove the real
 * `offline-checkin-queue` store is written and cleared. Covers the subset
 * ConferenceOS uses: open + upgrade, objectStore get/put/delete/clear,
 * index.getAll(key), and transaction complete.
 */

type Row = Record<string, unknown>;

class MemoryIDBRequest<T> {
  result!: T;
  error: DOMException | Error | null = null;
  onsuccess: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onupgradeneeded: ((ev?: unknown) => void) | null = null;

  succeed(result: T): void {
    this.result = result;
    queueMicrotask(() => this.onsuccess?.());
  }
}

class MemoryIDBIndex {
  constructor(
    private readonly store: MemoryObjectStore,
    private readonly keyPath: string
  ) {}

  getAll(query?: unknown): MemoryIDBRequest<Row[]> {
    const request = new MemoryIDBRequest<Row[]>();
    this.store.transaction?.noteRequest();
    const rows = [...this.store.rows.values()].filter(
      (row) => query === undefined || row[this.keyPath] === query
    );
    queueMicrotask(() => {
      request.succeed(rows);
      this.store.transaction?.noteRequestDone();
    });
    return request;
  }
}

class MemoryObjectStore {
  readonly rows = new Map<string, Row>();
  readonly indexes = new Map<string, string>();
  transaction: MemoryIDBTransaction | null = null;

  constructor(private readonly keyPath: string) {}

  createIndex(name: string, keyPath: string): MemoryIDBIndex {
    this.indexes.set(name, keyPath);
    return new MemoryIDBIndex(this, keyPath);
  }

  index(name: string): MemoryIDBIndex {
    const keyPath = this.indexes.get(name);
    if (!keyPath) throw new Error(`Unknown index: ${name}`);
    return new MemoryIDBIndex(this, keyPath);
  }

  get(id: string): MemoryIDBRequest<Row | undefined> {
    const request = new MemoryIDBRequest<Row | undefined>();
    this.transaction?.noteRequest();
    const row = this.rows.get(id);
    queueMicrotask(() => {
      request.succeed(row ? { ...row } : undefined);
      this.transaction?.noteRequestDone();
    });
    return request;
  }

  put(row: Row): MemoryIDBRequest<string> {
    const request = new MemoryIDBRequest<string>();
    this.transaction?.noteRequest();
    const id = String(row[this.keyPath]);
    this.rows.set(id, { ...row });
    queueMicrotask(() => {
      request.succeed(id);
      this.transaction?.noteRequestDone();
    });
    return request;
  }

  delete(id: string): MemoryIDBRequest<undefined> {
    const request = new MemoryIDBRequest<undefined>();
    this.transaction?.noteRequest();
    this.rows.delete(id);
    queueMicrotask(() => {
      request.succeed(undefined);
      this.transaction?.noteRequestDone();
    });
    return request;
  }

  clear(): MemoryIDBRequest<undefined> {
    const request = new MemoryIDBRequest<undefined>();
    this.transaction?.noteRequest();
    this.rows.clear();
    queueMicrotask(() => {
      request.succeed(undefined);
      this.transaction?.noteRequestDone();
    });
    return request;
  }
}

class MemoryIDBTransaction {
  onerror: ((ev?: unknown) => void) | null = null;
  onabort: ((ev?: unknown) => void) | null = null;
  error: Error | null = null;
  private pending = 0;
  private completed = false;
  private completeHandler: ((ev?: unknown) => void) | null = null;

  constructor(
    private readonly stores: Map<string, MemoryObjectStore>,
    private readonly storeName: string
  ) {}

  get oncomplete(): ((ev?: unknown) => void) | null {
    return this.completeHandler;
  }

  set oncomplete(handler: ((ev?: unknown) => void) | null) {
    this.completeHandler = handler;
    this.maybeComplete();
  }

  objectStore(name: string): MemoryObjectStore {
    const store = this.stores.get(name);
    if (!store || name !== this.storeName) {
      throw new Error(`Unknown object store: ${name}`);
    }
    store.transaction = this;
    return store;
  }

  noteRequest(): void {
    this.pending += 1;
  }

  noteRequestDone(): void {
    this.pending -= 1;
    this.maybeComplete();
  }

  private maybeComplete(): void {
    if (this.completed || this.pending !== 0 || !this.completeHandler) return;
    queueMicrotask(() => {
      if (this.completed || this.pending !== 0 || !this.completeHandler) return;
      this.completed = true;
      this.completeHandler();
    });
  }
}

class MemoryIDBDatabase {
  constructor(
    readonly name: string,
    readonly version: number,
    private readonly stores: Map<string, MemoryObjectStore>
  ) {}

  createObjectStore(
    name: string,
    options: { keyPath: string }
  ): MemoryObjectStore {
    const store = new MemoryObjectStore(options.keyPath);
    this.stores.set(name, store);
    return store;
  }

  transaction(storeName: string, _mode: IDBTransactionMode): MemoryIDBTransaction {
    return new MemoryIDBTransaction(this.stores, storeName);
  }

  close(): void {
    // no-op: tests recreate the factory between cases
  }
}

class MemoryIDBFactory {
  private readonly databases = new Map<
    string,
    { version: number; stores: Map<string, MemoryObjectStore> }
  >();

  open(name: string, version = 1): MemoryIDBRequest<MemoryIDBDatabase> {
    const request = new MemoryIDBRequest<MemoryIDBDatabase>();
    queueMicrotask(() => {
      const existing = this.databases.get(name);
      const needsUpgrade = !existing || existing.version < version;
      if (!existing || needsUpgrade) {
        this.databases.set(name, {
          version,
          stores: existing?.stores ?? new Map(),
        });
      }
      const record = this.databases.get(name)!;
      const database = new MemoryIDBDatabase(name, record.version, record.stores);
      request.result = database;
      if (needsUpgrade) request.onupgradeneeded?.();
      request.onsuccess?.();
    });
    return request;
  }

  deleteDatabase(name: string): MemoryIDBRequest<undefined> {
    const request = new MemoryIDBRequest<undefined>();
    this.databases.delete(name);
    queueMicrotask(() => request.succeed(undefined));
    return request;
  }
}

export function installMemoryIndexedDb(): () => void {
  const previous = globalThis.indexedDB;
  const factory = new MemoryIDBFactory();
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    writable: true,
    value: factory,
  });
  return () => {
    if (previous === undefined) {
      Reflect.deleteProperty(globalThis, "indexedDB");
    } else {
      Object.defineProperty(globalThis, "indexedDB", {
        configurable: true,
        writable: true,
        value: previous,
      });
    }
  };
}
