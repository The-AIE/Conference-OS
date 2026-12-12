/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyzeSource } from '../../scripts/check-server-action-guards.mjs';

const file = 'src/app/(public)/events/[eventSlug]/schedule/actions.ts';
const source = readFileSync(file, 'utf8');
const guard = `const user = await requirePageActor(\`/events/\${eventSlug}/schedule\`).catch(
      () => null
    );`;
const limiter = `const rateLimit = await assertPublicActionRateLimit('public:session-signup', 'publicForm');`;

function signupViolation(text: string) {
  const result = analyzeSource(file, text);
  expect(result.fatal).toEqual([]);
  return result.violations.find((item: { function: string }) => item.function === 'signUpForSession');
}

describe('session signup first-await guard contract (#35)', () => {
  it('passes the real sensor without an exception or baseline entry', () => {
    expect(signupViolation(source)).toBeUndefined();
  });

  it('rejects moving authentication before the limiter', () => {
    expect(source).toContain(guard);
    expect(source).toContain(limiter);
    const mutant = source.replace(limiter, '').replace(guard, `${guard}\n${limiter}`);
    expect(mutant).not.toBe(source);
    expect(signupViolation(mutant)).toMatchObject({
      code: 'unguarded-await',
      detail: 'assertPublicActionRateLimit must precede its directly adjacent authentication guard',
    });
  });

  it('rejects removing authentication', () => {
    expect(source).toContain(guard);
    const mutant = source.replace(guard, 'const user = null;');
    expect(mutant).not.toBe(source);
    expect(signupViolation(mutant)).toMatchObject({ code: 'unguarded-await' });
  });
});
