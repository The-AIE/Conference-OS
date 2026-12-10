/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import * as trackers from '@/lib/tracker-hosts';
import { buildContentSecurityPolicy } from '@/lib/security-headers';
import { nextWithCsp } from '@/lib/middleware/request-id';
import { rewriteCustomDomainHost } from '@/lib/middleware/custom-domain';
vi.mock('@/lib/middleware/event-access', () => ({ resolveEventAccessReference: async () => 'conference', enforceEventAccess: async () => null }));
import { NextRequest } from 'next/server';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
it('keeps the Edge security-header import graph free of generic URL validation and zod', () => {
  const seen = new Set<string>();
  function visit(file: string) {
    if (seen.has(file)) return;
    seen.add(file);
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue;
      const name = (statement.moduleSpecifier as ts.StringLiteral).text;
      expect(name).not.toMatch(/zod|url-validation/);
      if (name.startsWith('.')) visit(path.resolve(path.dirname(file), name + '.ts'));
      if (name.startsWith('@/')) visit(path.resolve('src', name.slice(2) + '.ts'));
    }
  }
  visit(path.resolve('src/lib/security-headers.ts'));
});
it('parses tracker configuration once per policy and preserves literal image sources', () => {
  vi.stubEnv('TRACKER_VENDORS', 'ga,meta,linkedin');
  vi.stubEnv('VERCEL_ENV', 'production');
  const spy = vi.spyOn(trackers, 'trackerCspSources');
  const csp = buildContentSecurityPolicy({ nonce: 'test-nonce' });
  expect(spy).toHaveBeenCalledTimes(1);
  const img = csp.split('; ').find(value => value.startsWith('img-src '))!.split(' ');
  expect(img).toEqual(expect.arrayContaining(["'self'", 'data:', 'blob:', 'https://www.google-analytics.com', 'https://www.facebook.com']));
  expect(img).not.toContain('https:');
});
it.each(['https://install.example.org', 'https://preview-144.vercel.app', 'https://www.install.example.org', 'http://localhost:3111'])('overwrites spoofed origin metadata with the serving origin %s', origin => {
  const response = nextWithCsp(new NextRequest(origin + '/organizer', { headers: { 'x-csp-request-origin': 'https://untrusted.example.org' } }));
  expect(response.headers.get('x-middleware-request-x-csp-request-origin')).toBe(origin);
});

it('forwards the original serving origin on custom-domain rewrites', async () => {
  const response = await rewriteCustomDomainHost(new NextRequest('https://conference.example.org/cfp', {
    headers: { host: 'conference.example.org', 'x-csp-request-origin': 'https://untrusted.example.org' },
  }));
  expect(response?.headers.get('x-middleware-request-x-csp-request-origin')).toBe('https://conference.example.org');
  expect(response?.headers.get('x-middleware-rewrite')).toBe('https://conference.example.org/events/conference/cfp');
});
