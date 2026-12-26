/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it } from 'vitest';
// Exact calls: submission writes use toRegistrationAnswerCreateRows; the DSR write only redacts.
const allowed: string[] = [
  'src/app/(public)/events/[eventSlug]/invite/actions.ts:7d5f8491e73b21b5b2fe1f25b69a1b767038c9f451c6511235a7e7cba8e1daec',
  'src/app/(public)/events/[eventSlug]/register/actions.ts:7d5f8491e73b21b5b2fe1f25b69a1b767038c9f451c6511235a7e7cba8e1daec',
  'src/app/(public)/events/[eventSlug]/register/actions.ts:7d5f8491e73b21b5b2fe1f25b69a1b767038c9f451c6511235a7e7cba8e1daec',
  'src/app/(public)/events/[eventSlug]/register/group/actions.ts:6264a71e1a3bbffd3631843173665fb39626aa783bd3b88071d788882d58e387',
  'src/lib/data-subject-rights/erasure-adapters.ts:e614984dc413688cb676ddbf8302338ebe790035c9669dd6c859aae1e5b19656',
  'src/lib/eventbrite/write.ts:056cf101b5e4836461c3a7cd621f51e83aab84988a78bc0f62d9f85dd01de12f',
  'src/lib/services/sponsor-passes.ts:7d5f8491e73b21b5b2fe1f25b69a1b767038c9f451c6511235a7e7cba8e1daec',
];
function writers(file: string, source: string): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && /registrationAnswer["']?\]?\s*(?:\.|\[)/.test(node.expression.getText(tree)) &&
        /(?:create|createMany|createManyAndReturn|upsert|update|updateMany|updateManyAndReturn)["']?\]?$/.test(node.expression.getText(tree))) {
      found.push(`${file}:${createHash('sha256').update(node.getText(tree).replace(/\s+/g, '')).digest('hex')}`);
    }
    // Nested relation writes must be explicitly reviewed too; none are permitted today.
    if (ts.isPropertyAssignment(node) && node.name.getText(tree) === 'answers' && ts.isObjectLiteralExpression(node.initializer) &&
        node.initializer.properties.some(p => p.name && /^(create|createMany|upsert|update|updateMany)$/.test(p.name.getText(tree)))) found.push(`${file}:nested-answer-write`);
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return found;
}
it('allows only the reviewed answer write entries (#534)', () => {
  const files = execFileSync('git', ['ls-files', 'src', 'scripts', 'prisma/seed.ts'], { encoding: 'utf8' }).trim().split('\n');
  expect(files.filter(f => /\.(ts|tsx|mjs|js)$/.test(f) && !f.endsWith('.test.mjs'))
    .flatMap(f => writers(f, readFileSync(f, 'utf8'))).sort()).toEqual([...allowed].sort());
}, 30_000); // parses every tracked source file
it.each([
  'db.registrationAnswer.updateMany({data:{value: "[redacted]"}})',
  'db.registrationAnswer.create({data:{value: input}})',
  'db.registrationAnswer["upsert"]({create:{value: input}})',
  'db["registrationAnswer"].create({data:{value: input}})',
  'db.registration.create({data:{answers:{create:{value: input}}}})',
])('detects a new or altered writer: %s (#534)', source => {
  const entries = writers(source.includes('updateMany') ? 'src/lib/data-subject-rights/erase.ts' : 'src/lib/eventbrite/write.ts', source);
  expect(entries).toHaveLength(1);
  expect(allowed).not.toContain(entries[0]);
});
