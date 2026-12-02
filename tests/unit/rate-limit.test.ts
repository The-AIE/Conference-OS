/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _compositeKeyForTests,
  _resetRateLimitForTests,
  _setRateLimitBackendForTests,
  _setRateLimitStoreForTests,
  checkRateLimit,
  checkRateLimitPreset,
  clientIpFromRequest,
  isRateLimitProductionRuntime,
  RATE_LIMIT_PRESETS,
  rateLimitResponse,
  resolveRateLimitBackend,
  type RateLimitPreset,
} from '@/lib/rate-limit';
import * as logger from '@/lib/logger';

const originalDisabled = process.env.RATE_LIMIT_DISABLED;
const originalEnabled = process.env.RATE_LIMIT_ENABLED;
const originalBackend = process.env.RATE_LIMIT_BACKEND;
const originalAllowMemory = process.env.RATE_LIMIT_ALLOW_MEMORY_IN_PRODUCTION;
const originalVercelEnv = process.env.VERCEL_ENV;
const originalAppEnv = process.env.NEXT_PUBLIC_APP_ENV;

beforeEach(() => {
  _resetRateLimitForTests();
  delete process.env.RATE_LIMIT_DISABLED;
  delete process.env.RATE_LIMIT_ENABLED;
  delete process.env.RATE_LIMIT_BACKEND;
  delete process.env.RATE_LIMIT_ALLOW_MEMORY_IN_PRODUCTION;
  delete process.env.VERCEL_ENV;
  delete process.env.NEXT_PUBLIC_APP_ENV;
});

afterEach(() => {
  vi.unstubAllEnvs();
  _resetRateLimitForTests();
  if (originalDisabled === undefined) delete process.env.RATE_LIMIT_DISABLED;
  else process.env.RATE_LIMIT_DISABLED = originalDisabled;
  if (originalEnabled === undefined) delete process.env.RATE_LIMIT_ENABLED;
  else process.env.RATE_LIMIT_ENABLED = originalEnabled;
  if (originalBackend === undefined) delete process.env.RATE_LIMIT_BACKEND;
  else process.env.RATE_LIMIT_BACKEND = originalBackend;
  if (originalAllowMemory === undefined) {
    delete process.env.RATE_LIMIT_ALLOW_MEMORY_IN_PRODUCTION;
  } else {
    process.env.RATE_LIMIT_ALLOW_MEMORY_IN_PRODUCTION = originalAllowMemory;
  }
  if (originalVercelEnv === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = originalVercelEnv;
  if (originalAppEnv === undefined) delete process.env.NEXT_PUBLIC_APP_ENV;
  else process.env.NEXT_PUBLIC_APP_ENV = originalAppEnv;
});

describe('checkRateLimit', () => {
  it('allows requests under the limit', async () => {
    const now = 1_000_000;
    for (let i = 0; i < 5; i++) {
      const result = await checkRateLimit({
        bucket: 'test:under',
        key: '10.0.0.1',
        limit: 5,
        windowMs: 60_000,
        now,
      });
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(5 - (i + 1));
      expect(result.limit).toBe(5);
    }
  });

  it('blocks over limit with remaining=0', async () => {
    const now = 2_000_000;
    const opts = {
      bucket: 'test:over',
      key: '10.0.0.2',
      limit: 3,
      windowMs: 60_000,
      now,
    } as const;

    expect((await checkRateLimit(opts)).allowed).toBe(true);
    expect((await checkRateLimit(opts)).allowed).toBe(true);
    expect((await checkRateLimit(opts)).allowed).toBe(true);

    const blocked = await checkRateLimit(opts);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.limit).toBe(3);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
    expect(blocked.resetAt).toBe(now + 60_000);
  });

  it('resets after the window boundary', async () => {
    const windowMs = 60_000;
    const t0 = 10_000_000;
    const optsBase = {
      bucket: 'test:window',
      key: '10.0.0.9',
      limit: 1,
      windowMs,
    } as const;

    expect(
      (await checkRateLimit({ ...optsBase, now: t0 })).allowed
    ).toBe(true);
    expect(
      (await checkRateLimit({ ...optsBase, now: t0 + 1 })).allowed
    ).toBe(false);

    // Exactly at resetAt the previous entry is expired (now > resetAt is false
    // at equality for the memory store: now > entry.resetAt). Move past it.
    const after = await checkRateLimit({
      ...optsBase,
      now: t0 + windowMs + 1,
    });
    expect(after.allowed).toBe(true);
    expect(after.remaining).toBe(0);
  });

  it('does not share counters across buckets', async () => {
    const now = 3_000_000;
    const key = '10.0.0.3';
    for (let i = 0; i < 2; i++) {
      await checkRateLimit({
        bucket: 'bucket-a',
        key,
        limit: 2,
        windowMs: 60_000,
        now,
      });
    }
    const blockedA = await checkRateLimit({
      bucket: 'bucket-a',
      key,
      limit: 2,
      windowMs: 60_000,
      now,
    });
    expect(blockedA.allowed).toBe(false);

    const otherBucket = await checkRateLimit({
      bucket: 'bucket-b',
      key,
      limit: 2,
      windowMs: 60_000,
      now,
    });
    expect(otherBucket.allowed).toBe(true);
  });

  it('does not share counters across IPs', async () => {
    const now = 4_000_000;
    const bucket = 'test:ips';
    for (let i = 0; i < 2; i++) {
      await checkRateLimit({
        bucket,
        key: '203.0.113.1',
        limit: 2,
        windowMs: 60_000,
        now,
      });
    }
    expect(
      (
        await checkRateLimit({
          bucket,
          key: '203.0.113.1',
          limit: 2,
          windowMs: 60_000,
          now,
        })
      ).allowed
    ).toBe(false);

    expect(
      (
        await checkRateLimit({
          bucket,
          key: '203.0.113.2',
          limit: 2,
          windowMs: 60_000,
          now,
        })
      ).allowed
    ).toBe(true);
  });

  it('always allows when RATE_LIMIT_DISABLED=true', async () => {
    process.env.RATE_LIMIT_DISABLED = 'true';
    const now = 5_000_000;
    for (let i = 0; i < 50; i++) {
      const result = await checkRateLimit({
        bucket: 'test:disabled',
        key: '10.0.0.4',
        limit: 1,
        windowMs: 60_000,
        now,
      });
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(1);
    }
  });

  it('_resetRateLimitForTests clears state', async () => {
    const now = 6_000_000;
    const opts = {
      bucket: 'test:reset',
      key: '10.0.0.5',
      limit: 1,
      windowMs: 60_000,
      now,
    } as const;
    expect((await checkRateLimit(opts)).allowed).toBe(true);
    expect((await checkRateLimit(opts)).allowed).toBe(false);

    _resetRateLimitForTests();
    expect((await checkRateLimit(opts)).allowed).toBe(true);
  });
});

describe('backend failure policy', () => {
  it('fails closed on store errors for mutation class', async () => {
    _setRateLimitStoreForTests({
      hit: async () => {
        throw new Error('simulated db outage');
      },
    });

    const result = await checkRateLimit({
      bucket: 'test:fail-closed',
      key: '10.0.0.6',
      limit: 5,
      windowMs: 60_000,
      now: 7_000_000,
      failOpenOnBackendError: false,
    });

    expect(result.allowed).toBe(false);
    expect(result.backendError).toBe(true);
    expect(result.remaining).toBe(0);
    expect(result.retryAfterSec).toBeGreaterThan(0);
  });

  it('fails open on store errors for analytics class', async () => {
    _setRateLimitStoreForTests({
      hit: async () => {
        throw new Error('simulated db outage');
      },
    });

    const result = await checkRateLimit({
      bucket: 'test:fail-open',
      key: '10.0.0.7',
      limit: 5,
      windowMs: 60_000,
      now: 8_000_000,
      failOpenOnBackendError: true,
    });

    expect(result.allowed).toBe(true);
    expect(result.backendError).toBe(true);
    expect(result.remaining).toBe(5);
  });

  it('fails open via authenticatedApi preset on store errors (#1264)', async () => {
    // Would fail if authenticatedApi.failOpenOnBackendError were still false.
    _setRateLimitStoreForTests({
      hit: async () => {
        throw new Error('simulated db outage');
      },
    });

    const result = await checkRateLimitPreset(
      'mcp:principal',
      'key_test_principal',
      'authenticatedApi',
      8_500_000
    );

    expect(result.allowed).toBe(true);
    expect(result.backendError).toBe(true);
    expect(result.remaining).toBe(RATE_LIMIT_PRESETS.authenticatedApi.limit);
    expect(result.limit).toBe(60);
  });

  it('publicForm preset still fails closed on store errors (#1264)', async () => {
    _setRateLimitStoreForTests({
      hit: async () => {
        throw new Error('simulated db outage');
      },
    });

    const result = await checkRateLimitPreset(
      'public:register',
      '10.0.0.20',
      'publicForm',
      8_600_000
    );

    expect(result.allowed).toBe(false);
    expect(result.backendError).toBe(true);
    expect(result.remaining).toBe(0);
  });

  it('logWarns with stable fields on fail-open backend failure (#1264)', async () => {
    const warnSpy = vi.spyOn(logger, 'logWarn').mockImplementation(() => {});
    _setRateLimitStoreForTests({
      hit: async () => {
        throw new Error('simulated db outage');
      },
    });

    await checkRateLimit({
      bucket: 'mcp:principal',
      key: 'key_log_fields',
      limit: 60,
      windowMs: 60_000,
      now: 8_700_000,
      failOpenOnBackendError: true,
    });

    expect(warnSpy).toHaveBeenCalledWith(
      'rate limiter backend failure — failing open',
      expect.objectContaining({
        scope: 'rate-limit',
        bucket: 'mcp:principal',
        failOpen: true,
      })
    );
    // backend must be present and one of the known stores
    const fields = warnSpy.mock.calls.find(
      (c) => c[0] === 'rate limiter backend failure — failing open'
    )?.[1] as { backend?: string } | undefined;
    expect(fields?.backend === 'memory' || fields?.backend === 'db').toBe(true);
    warnSpy.mockRestore();
  });

  it('never soft-falls-back to memory when the injected durable store fails', async () => {
    // Even with a working memory map available, a store failure must not
    // silently switch to in-process counters.
    _setRateLimitBackendForTests('db');
    _setRateLimitStoreForTests({
      hit: async () => {
        throw new Error('db path broken');
      },
    });

    const denied = await checkRateLimit({
      bucket: 'test:no-soft-fallback',
      key: '10.0.0.8',
      limit: 100,
      windowMs: 60_000,
      now: 9_000_000,
      failOpenOnBackendError: false,
    });
    expect(denied.allowed).toBe(false);
    expect(denied.backendError).toBe(true);

    // Clear the broken store but keep backend=db so real dbHit would run —
    // here we only assert the failure path did not populate memory by
    // switching to memoryHit under the hood.
    _setRateLimitStoreForTests(null);
    _setRateLimitBackendForTests('memory');
    const underMemory = await checkRateLimit({
      bucket: 'test:no-soft-fallback',
      key: '10.0.0.8',
      limit: 100,
      windowMs: 60_000,
      now: 9_000_000,
    });
    // Fresh memory bucket starts at count=1 — proves prior fail-closed path
    // did not leave a inflated soft counter for the same key.
    expect(underMemory.allowed).toBe(true);
    expect(underMemory.remaining).toBe(99);
  });
});

describe('RATE_LIMIT_PRESETS (#1264 authenticated machine API)', () => {
  it('only publicTrack and authenticatedApi fail open; mutation presets stay closed', () => {
    // Full-universe policy table: every RateLimitPreset key must appear.
    // Adding a preset without updating this map fails the test (and TS if
    // the expected map is incomplete against Record<RateLimitPreset, boolean>).
    // publicTrack was already fail-open (analytics). authenticatedApi is the
    // new machine-API class. Everything else must remain fail-closed.
    const expectedFailOpen: Record<RateLimitPreset, boolean> = {
      eventPassword: false,
      publicForm: false,
      publicSensitive: false,
      publicBurst: false,
      publicTrack: true,
      publicApi: false,
      apiKeyFail: false,
      aiSpend: false,
      authenticatedApi: true,
    };

    const actualFailOpen = Object.fromEntries(
      Object.entries(RATE_LIMIT_PRESETS).map(([k, v]) => [
        k,
        v.failOpenOnBackendError,
      ])
    ) as Record<RateLimitPreset, boolean>;

    expect(actualFailOpen).toEqual(expectedFailOpen);

    expect(RATE_LIMIT_PRESETS.authenticatedApi).toEqual({
      limit: 60,
      windowMs: 60_000,
      failOpenOnBackendError: true,
    });
  });
});

describe('resolveRateLimitBackend', () => {
  it('defaults to memory outside production', () => {
    expect(resolveRateLimitBackend({})).toBe('memory');
    expect(resolveRateLimitBackend({ VERCEL_ENV: 'preview' })).toBe('memory');
  });

  it('defaults to db in production', () => {
    expect(resolveRateLimitBackend({ VERCEL_ENV: 'production' })).toBe('db');
    expect(
      resolveRateLimitBackend({ NEXT_PUBLIC_APP_ENV: 'production' })
    ).toBe('db');
  });

  it('refuses explicit memory in production without break-glass', () => {
    expect(
      resolveRateLimitBackend({
        VERCEL_ENV: 'production',
        RATE_LIMIT_BACKEND: 'memory',
      })
    ).toBe('db');
  });

  it('allows memory in production only with break-glass flag', () => {
    expect(
      resolveRateLimitBackend({
        VERCEL_ENV: 'production',
        RATE_LIMIT_BACKEND: 'memory',
        RATE_LIMIT_ALLOW_MEMORY_IN_PRODUCTION: 'true',
      })
    ).toBe('memory');
  });

  it('honors explicit db outside production', () => {
    expect(resolveRateLimitBackend({ RATE_LIMIT_BACKEND: 'db' })).toBe('db');
  });
});

describe('isRateLimitProductionRuntime', () => {
  it('detects VERCEL_ENV and NEXT_PUBLIC_APP_ENV', () => {
    expect(isRateLimitProductionRuntime({})).toBe(false);
    expect(isRateLimitProductionRuntime({ VERCEL_ENV: 'production' })).toBe(
      true
    );
    expect(
      isRateLimitProductionRuntime({ NEXT_PUBLIC_APP_ENV: 'production' })
    ).toBe(true);
  });
});

describe('clientIpFromRequest', () => {
  it('prefers x-vercel-forwarded-for over x-forwarded-for', () => {
    vi.stubEnv('VERCEL', '1');
    const headers = new Map<string, string>([
      ['x-vercel-forwarded-for', '198.51.100.10'],
      ['x-forwarded-for', '203.0.113.1, 10.0.0.1'],
      ['x-real-ip', '192.0.2.1'],
    ]);
    expect(
      clientIpFromRequest({
        headers: { get: (n) => headers.get(n) ?? null },
      })
    ).toBe('198.51.100.10');
  });

  it('uses first hop of x-forwarded-for when vercel header absent', () => {
    vi.stubEnv('VERCEL', '');
    vi.stubEnv('TRUSTED_PROXY_HOPS', '2');
    const headers = new Map<string, string>([
      ['x-forwarded-for', '203.0.113.1, 10.0.0.1'],
    ]);
    expect(
      clientIpFromRequest({
        headers: { get: (n) => headers.get(n) ?? null },
      })
    ).toBe('203.0.113.1');
  });
});

describe('rateLimitResponse', () => {
  it('returns 429 with Retry-After and rate-limit headers', async () => {
    const result = {
      allowed: false,
      remaining: 0,
      limit: 10,
      resetAt: 1_700_000_060_000,
      retryAfterSec: 42,
    };
    const res = rateLimitResponse(result);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('42');
    expect(res.headers.get('X-RateLimit-Limit')).toBe('10');
    expect(res.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(res.headers.get('X-RateLimit-Reset')).toBe('1700000060');
    const body = await res.json();
    expect(body.error).toMatch(/too many requests/i);
  });
});

describe('composite key (#1257)', () => {
  // Regression: the key used to join bucket and subject with a NUL byte.
  // Postgres cannot store 0x00 in a UTF8 text/varchar value, so every durable
  // dbHit() threw and every fail-closed caller returned a blanket 429 in
  // production. The in-memory Map tolerated it, hiding the bug everywhere else.
  const NUL = String.fromCharCode(0);
  const SEP = String.fromCharCode(31);
  const C1 = String.fromCharCode(0x85);

  it('never emits a NUL byte', () => {
    expect(_compositeKeyForTests('public:register', '203.0.113.9')).not.toContain(
      NUL
    );
  });

  it('never emits a NUL byte on the hashed long-subject path', () => {
    const longSubject = 'x'.repeat(600);
    const key = _compositeKeyForTests('public:register', longSubject);
    expect(key).not.toContain(NUL);
    expect(key.length).toBeLessThanOrEqual(240);
  });

  it('strips NUL bytes supplied by callers', () => {
    const key = _compositeKeyForTests(`bucket${NUL}x`, `1.2.3.4${NUL}`);
    expect(key).not.toContain(NUL);
  });

  it('is UTF8-encodable with no zero bytes (Postgres text requirement)', () => {
    const bytes = Buffer.from(
      _compositeKeyForTests('public:subscribe', '198.51.100.7'),
      'utf8'
    );
    expect(bytes.includes(0)).toBe(false);
  });

  it('still separates buckets and subjects distinctly', () => {
    const a = _compositeKeyForTests('a', 'bc');
    const b = _compositeKeyForTests('ab', 'c');
    expect(a).not.toEqual(b);
  });

  // Nothing in the module defaults the subject: ("", "") and ("", "unknown")
  // are different callers and must not share a bucket. The entry-point half
  // of this invariant is asserted through checkRateLimit below (review
  // rounds 2 and 3).
  it('does not itself substitute a default subject', () => {
    expect(_compositeKeyForTests('public:register', '')).not.toEqual(
      _compositeKeyForTests('public:register', 'unknown')
    );
  });

  // The first fix stripped control characters in place, which made the
  // mapping non-injective: a spoofed trailing separator would have charged
  // one caller's counter to another's bucket. Hash the whole tuple instead.
  it('does not collide when a subject carries a trailing separator', () => {
    const clean = _compositeKeyForTests('public:register', '198.51.100.7');
    const spoofed = _compositeKeyForTests(
      'public:register',
      `198.51.100.7${SEP}`
    );
    expect(spoofed).not.toEqual(clean);
    expect(spoofed).not.toContain(NUL);
  });

  it('does not collide when a bucket carries a trailing separator', () => {
    const a = _compositeKeyForTests(`a${SEP}`, 'bc');
    const b = _compositeKeyForTests('a', 'bc');
    expect(a).not.toEqual(b);
  });

  it('does not collide across NUL-bearing subjects', () => {
    const a = _compositeKeyForTests('public:register', `1.2.3.4${NUL}x`);
    const b = _compositeKeyForTests('public:register', `1.2.3.4${NUL}y`);
    expect(a).not.toEqual(b);
    expect(a).not.toContain(NUL);
    expect(b).not.toContain(NUL);
  });

  it('keeps distinct subjects distinct under a pathological bucket', () => {
    const bucket = 'b'.repeat(600);
    const a = _compositeKeyForTests(bucket, '1.2.3.4');
    const b = _compositeKeyForTests(bucket, '5.6.7.8');

    expect(a).not.toEqual(b);
    expect(a.length).toBeLessThanOrEqual(240);
    expect(b.length).toBeLessThanOrEqual(240);
  });

  it('keeps distinct long subjects distinct', () => {
    const a = _compositeKeyForTests('public:register', 'x'.repeat(600) + 'a');
    const b = _compositeKeyForTests('public:register', 'x'.repeat(600) + 'b');
    expect(a).not.toEqual(b);
  });

  it('handles astral characters without exceeding the varchar bound', () => {
    // Emoji are surrogate pairs: two JS code units, one Postgres character.
    const key = _compositeKeyForTests('public:register', 'x'.repeat(300));
    const astral = _compositeKeyForTests('public:register', '\u{1f600}'.repeat(200));

    expect(key.length).toBeLessThanOrEqual(240);
    expect(astral.length).toBeLessThanOrEqual(240);
    expect(astral).not.toContain(NUL);
    // Never split a surrogate pair into a lone half.
    expect(astral).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it('is stable for the same inputs', () => {
    expect(_compositeKeyForTests('public:register', '1.2.3.4')).toEqual(
      _compositeKeyForTests('public:register', '1.2.3.4')
    );
  });

  // Round 2 of the cross-vendor review reproduced this: with no namespace
  // tag, a caller passing the literal subject "h:<digest>" produced exactly
  // the id that a different caller's long subject hashed to.
  it('cannot forge a hashed id by passing one as the subject', () => {
    const bucket = 'public:register';
    const longSubject = 'x'.repeat(600);
    const hashedId = _compositeKeyForTests(bucket, longSubject);

    // Everything after the bucket and separator is the digest form.
    const digestPart = hashedId.slice(hashedId.indexOf(SEP) + 1);
    const forged = _compositeKeyForTests(bucket, digestPart);

    expect(forged).not.toEqual(hashedId);
  });

  it('keeps readable and hashed ids in disjoint namespaces', () => {
    const readable = _compositeKeyForTests('public:register', '1.2.3.4');
    const hashed = _compositeKeyForTests('public:register', 'x'.repeat(600));

    expect(readable.startsWith('r:')).toBe(true);
    expect(hashed.startsWith('h:')).toBe(true);
  });

  it('distinguishes lone surrogates instead of folding them to U+FFFD', () => {
    // UTF-8 encoding maps every unpaired surrogate to the same replacement
    // character; the digest hashes UTF-16LE bytes so these stay distinct.
    const a = _compositeKeyForTests('public:register', '\uD800');
    const b = _compositeKeyForTests('public:register', '\uD801');

    expect(a).not.toEqual(b);
    // Malformed Unicode must never be stored verbatim — Postgres would
    // reject it the same way it rejected NUL.
    expect(a.startsWith('h:')).toBe(true);
    expect(b.startsWith('h:')).toBe(true);
  });

  it('hashes C1 control characters rather than storing them raw', () => {
    const key = _compositeKeyForTests('public:register', `1.2.3.4${C1}`);
    expect(key.startsWith('h:')).toBe(true);
    expect(_compositeKeyForTests('public:register', '1.2.3.4')).not.toEqual(key);
  });

  // Round 3 of the review caught this: compositeKey stopped defaulting the
  // subject, but checkRateLimit still did `opts.key || 'unknown'`, so the
  // collision survived at the only entry point that matters. Assert through
  // the public API, not just the internal builder.
  it('does not merge an empty key into the "unknown" bucket', async () => {
    const seen: string[] = [];
    _setRateLimitBackendForTests('db');
    _setRateLimitStoreForTests({
      hit: async (id, windowMs, now) => {
        seen.push(id);
        return { count: 1, resetAt: now + windowMs };
      },
    });

    await checkRateLimit({ bucket: 'public:register', key: '' });
    await checkRateLimit({ bucket: 'public:register', key: 'unknown' });

    expect(seen).toHaveLength(2);
    expect(seen[0]).not.toEqual(seen[1]);
  });

  it('counts an empty key separately from an "unknown" key', async () => {
    _setRateLimitBackendForTests('memory');

    await checkRateLimit({ bucket: 'public:register', key: '', limit: 1 });
    const second = await checkRateLimit({
      bucket: 'public:register',
      key: 'unknown',
      limit: 1,
    });

    // If the two collapsed into one bucket, this second call would be the
    // bucket's second hit and would be denied.
    expect(second.allowed).toBe(true);
  });

  it('stays within the varchar bound on every path', () => {
    const cases: Array<[string, string]> = [
      ['public:register', '1.2.3.4'],
      ['public:register', 'x'.repeat(600)],
      ['b'.repeat(600), 'x'.repeat(600)],
      ['b'.repeat(200), '1.2.3.4'],
      [`b${SEP}`, 'x'.repeat(600)],
    ];

    for (const [bucket, subject] of cases) {
      expect(_compositeKeyForTests(bucket, subject).length).toBeLessThanOrEqual(
        240
      );
    }
  });
});
