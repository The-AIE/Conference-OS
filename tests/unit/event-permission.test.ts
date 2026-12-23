/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));

import {
  eventPermissionRefFromInput,
  requireEventPermission,
  requireSiteAdmin,
  UNPARSED_EVENT_REF,
} from '@/lib/event-permission';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('event permission phase 1 (#348)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('requireSiteAdmin returns the same promise requireAdmin returns', () => {
    const allowed = Promise.resolve('subject-allow');
    mocks.requireAdmin.mockReturnValueOnce(allowed);

    expect(requireSiteAdmin()).toBe(allowed);
    expect(mocks.requireAdmin).toHaveBeenCalledTimes(1);
    expect(mocks.requireAdmin).toHaveBeenCalledWith();
  });

  it('requireSiteAdmin rejects with the same reason requireAdmin rejects', async () => {
    const unauthorized = new Error('NEXT_REDIRECT:/unauthorized');
    mocks.requireAdmin.mockRejectedValueOnce(unauthorized);

    await expect(requireSiteAdmin()).rejects.toBe(unauthorized);
    expect(mocks.requireAdmin).toHaveBeenCalledTimes(1);
  });

  it('requireEventPermission returns the same promise for an event id', () => {
    const allowed = Promise.resolve('subject-allow');
    mocks.requireAdmin.mockReturnValueOnce(allowed);

    expect(
      requireEventPermission('event:manage', { eventId: 'event-1' }),
    ).toBe(allowed);
    expect(mocks.requireAdmin).toHaveBeenCalledTimes(1);
    expect(mocks.requireAdmin).toHaveBeenCalledWith();
  });

  it('requireEventPermission returns the same promise for a slug', () => {
    const allowed = Promise.resolve('subject-slug');
    mocks.requireAdmin.mockReturnValueOnce(allowed);

    expect(
      requireEventPermission('event:manage', { eventSlug: 'summit' }),
    ).toBe(allowed);
    expect(mocks.requireAdmin).toHaveBeenCalledTimes(1);
  });

  it('requireEventPermission returns the same promise for a child id', () => {
    const allowed = Promise.resolve('subject-child');
    mocks.requireAdmin.mockReturnValueOnce(allowed);

    expect(
      requireEventPermission('event:manage', {
        resource: 'track',
        id: 'track-1',
      }),
    ).toBe(allowed);
    expect(mocks.requireAdmin).toHaveBeenCalledTimes(1);
  });

  it('a different action still delegates to requireAdmin', () => {
    const allowed = Promise.resolve('subject-other-action');
    mocks.requireAdmin.mockReturnValueOnce(allowed);

    expect(
      requireEventPermission('organizer:view', { eventId: 'event-1' }),
    ).toBe(allowed);
    expect(mocks.requireAdmin).toHaveBeenCalledTimes(1);
  });

  it('rejects with the unauthorized reason requireAdmin produced', async () => {
    const unauthorized = new Error('NEXT_REDIRECT:/unauthorized');
    mocks.requireAdmin.mockRejectedValueOnce(unauthorized);

    await expect(
      requireEventPermission('event:manage', { eventId: 'event-1' }),
    ).rejects.toBe(unauthorized);
  });

  it('rejects with the signed-out reason requireAdmin produced', async () => {
    const signedOut = new Error('NEXT_REDIRECT:/sign-in');
    mocks.requireAdmin.mockRejectedValueOnce(signedOut);

    await expect(
      requireEventPermission('event:manage', { eventSlug: 'summit' }),
    ).rejects.toBe(signedOut);
  });

  it('rejects with the unconfigured-provider reason requireAdmin produced', async () => {
    const unconfigured = new Error('NEXT_REDIRECT:/setup-required');
    mocks.requireAdmin.mockRejectedValueOnce(unconfigured);

    await expect(
      requireEventPermission('event:manage', {
        resource: 'session',
        id: 'session-1',
      }),
    ).rejects.toBe(unconfigured);
  });

  it('a populated event ref does not turn a requireAdmin rejection into success', async () => {
    const unauthorized = new Error('NEXT_REDIRECT:/unauthorized');
    mocks.requireAdmin.mockRejectedValueOnce(unauthorized);

    await expect(
      requireEventPermission('event:manage', { eventId: 'event-real' }),
    ).rejects.toBe(unauthorized);
    expect(mocks.requireAdmin).toHaveBeenCalledTimes(1);
  });

  it('an unparsed ref does not admit when requireAdmin rejects', async () => {
    const unauthorized = new Error('NEXT_REDIRECT:/unauthorized');
    mocks.requireAdmin.mockRejectedValueOnce(unauthorized);

    await expect(
      requireEventPermission('event:manage', {
        resource: 'session',
        id: UNPARSED_EVENT_REF,
      }),
    ).rejects.toBe(unauthorized);
    expect(mocks.requireAdmin).toHaveBeenCalledTimes(1);
  });

  it('an unparsed ref still returns requireAdmin when the admin is allowed', () => {
    const allowed = Promise.resolve('subject-unparsed');
    mocks.requireAdmin.mockReturnValueOnce(allowed);

    expect(
      requireEventPermission('event:manage', {
        resource: 'session',
        id: UNPARSED_EVENT_REF,
      }),
    ).toBe(allowed);
  });

  it('propagates a synchronous throw from requireAdmin', () => {
    const boom = new Error('identity resolver threw');
    mocks.requireAdmin.mockImplementationOnce(() => {
      throw boom;
    });

    expect(() =>
      requireEventPermission('event:manage', { eventId: 'event-1' }),
    ).toThrow(boom);
  });
});

describe('eventPermissionRefFromInput (#348)', () => {
  it('prefers eventId over a later child id', () => {
    expect(
      eventPermissionRefFromInput(
        { eventId: 'event-1', sessionId: 'session-1' },
        'session',
        ['eventId', 'sessionId'],
      ),
    ).toEqual({ eventId: 'event-1' });
  });

  it('uses eventSlug when that key is asked for', () => {
    expect(
      eventPermissionRefFromInput({ eventSlug: 'summit', sessionId: 's' }, 'session', [
        'eventSlug',
        'sessionId',
      ]),
    ).toEqual({ eventSlug: 'summit' });
  });

  it('records a child id when no event id is present', () => {
    expect(
      eventPermissionRefFromInput({ sessionId: 'session-1' }, 'session', [
        'eventId',
        'sessionId',
      ]),
    ).toEqual({ resource: 'session', id: 'session-1' });
  });

  it('skips a non-string eventId and uses the next key', () => {
    expect(
      eventPermissionRefFromInput(
        { eventId: 5, sessionId: 'session-1' },
        'session',
        ['eventId', 'sessionId'],
      ),
    ).toEqual({ resource: 'session', id: 'session-1' });
  });

  it('records a submission id when that is the child key', () => {
    expect(
      eventPermissionRefFromInput({ submissionId: 'sub-1' }, 'submission', [
        'eventId',
        'submissionId',
      ]),
    ).toEqual({ resource: 'submission', id: 'sub-1' });
  });

  it('does not throw and records unparsed when the input has no id', () => {
    const hostile: unknown[] = [null, undefined, 1, 'x', [], { eventId: '' }, {}];
    for (const input of hostile) {
      expect(() =>
        eventPermissionRefFromInput(input, 'session', ['eventId', 'sessionId']),
      ).not.toThrow();
      expect(
        eventPermissionRefFromInput(input, 'session', ['eventId', 'sessionId']),
      ).toEqual({ resource: 'session', id: UNPARSED_EVENT_REF });
    }
  });
});

// The ratchet rules are syntactic. Running only them, without the type-aware
// program, keeps their severity from the real config while skipping a
// whole-repo TypeScript build per call. The lint job still runs every rule
// on both files on every pull request.
const RATCHET_RULES = new Set(['no-restricted-syntax', 'no-restricted-imports']);
function ratchetESLint() {
  return new ESLint({
    cwd: repoRoot,
    ruleFilter: ({ ruleId }) => RATCHET_RULES.has(ruleId),
    overrideConfig: {
      files: ['**/*.{ts,tsx,mts,cts}'],
      languageOptions: { parserOptions: { projectService: false, project: null } },
    },
  });
}

describe('requireAdmin eslint ratchet (#348)', () => {
  it('warns, and does not error, on a requireAdmin import and call', async () => {
    const eslint = ratchetESLint();
    const results = await eslint.lintFiles([
      'tests/fixtures/require-admin-deprecated-probe.ts',
    ]);
    const messages = results.flatMap((result) => result.messages);
    const restricted = messages.filter(
      (message) =>
        message.ruleId === 'no-restricted-syntax' ||
        message.ruleId === 'no-restricted-imports',
    );

    expect(restricted.map((message) => message.ruleId).sort()).toEqual([
      'no-restricted-imports',
      'no-restricted-syntax',
    ]);
    expect(restricted.every((message) => message.severity === 1)).toBe(true);
    expect(results.every((result) => result.errorCount === 0)).toBe(true);
  }, 60_000);

  it('does not warn on the module that must call requireAdmin', async () => {
    const eslint = ratchetESLint();
    const results = await eslint.lintFiles(['src/lib/event-permission.ts']);
    const restricted = results.flatMap((result) =>
      result.messages.filter(
        (message) =>
          message.ruleId === 'no-restricted-syntax' ||
          message.ruleId === 'no-restricted-imports',
      ),
    );

    expect(restricted).toEqual([]);
    expect(results.every((result) => result.errorCount === 0)).toBe(true);
  }, 60_000);
});
