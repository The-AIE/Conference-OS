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

  it('rejects moving the limiter before authentication', () => {
    expect(source).toContain(guard);
    expect(source).toContain(limiter);
    const mutant = source.replace(guard, '').replace(limiter, `${limiter}\n${guard}`);
    expect(mutant).not.toBe(source);
    expect(signupViolation(mutant)).toMatchObject({ code: 'unguarded-await', detail: 'the first straight-line await is assertPublicActionRateLimit' });
  });

  it('rejects removing authentication', () => {
    expect(source).toContain(guard);
    const mutant = source.replace(guard, 'const user = null;');
    expect(mutant).not.toBe(source);
    expect(signupViolation(mutant)).toMatchObject({ code: 'unguarded-await' });
  });
});
