/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it } from 'vitest';
import { executableInvalidationCount, requiredInvocations, publicationContractSatisfied } from '../helpers/ticket-remaining-publication-counter';
const imported = `import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache';`;
const call = 'invalidatePublicTicketRemainingCounts();';
it.each([
  `const url = 'https://example.test'; ${call}`,
  `const glob = 'src/**/*.ts'; ${call} /* real comment */`,
  `const glob = 'src/*.ts'; ${call} /* real comment */`,
  `// ${call}\n${call} /* ${call} */`,
  `const text = '${call}'; ${call}`,
  `invalidatePublicTicketRemainingCounts ( )`,
])('counts executable calls with strings/comments/formatting: %s', source => {
  expect(executableInvalidationCount(imported + source)).toBe(1);
});
it('rejects renamed or moved calls while accepting additional publication coverage', () => {
  const inventory = requiredInvocations.find(([file]) => file === 'src/lib/inventory/index.ts')!;
  const minimum = requiredInvocations.find(([, count]) => count === 1)!;
  expect(publicationContractSatisfied(imported + call.repeat(3), inventory)).toBe(true);
  expect(publicationContractSatisfied(imported + call.repeat(4), inventory)).toBe(true);
  expect(publicationContractSatisfied(imported + call.repeat(2), inventory)).toBe(false);
  expect(publicationContractSatisfied(imported + call.repeat(2) + 'publishRemaining();', inventory)).toBe(false);
  expect(publicationContractSatisfied(imported + call.repeat(2) + `// moved to another module: ${call}`, inventory)).toBe(false);
  expect(publicationContractSatisfied(imported + call.repeat(2), minimum)).toBe(true);
  expect(publicationContractSatisfied('', minimum)).toBe(false);
});
it('counts direct aliases and namespace imports but rejects unrelated namespace calls', () => {
  for (const source of [
    `import { invalidatePublicTicketRemainingCounts as publish } from '@/lib/public-ticket-remaining-cache'; publish();`,
    `import * as cache from '@/lib/public-ticket-remaining-cache'; cache.invalidatePublicTicketRemainingCounts();`,
  ]) {
    expect(executableInvalidationCount(source)).toBe(1);
    expect(executableInvalidationCount(source.replace(/\w+\(\);$/, 'unrelated();'))).toBe(0);
  }
  expect(executableInvalidationCount(`import * as cache from 'unrelated'; cache.invalidatePublicTicketRemainingCounts();`)).toBe(0);
});
it('does not count local or shadowed functions as publication', () => {
  for (const source of [
    'function invalidatePublicTicketRemainingCounts() {} invalidatePublicTicketRemainingCounts();',
    `import { invalidatePublicTicketRemainingCounts } from '@/lib/public-ticket-remaining-cache'; function run(invalidatePublicTicketRemainingCounts) { invalidatePublicTicketRemainingCounts(); }`,
    `import * as cache from '@/lib/public-ticket-remaining-cache'; function run(cache) { cache.invalidatePublicTicketRemainingCounts(); }`,
  ]) expect(executableInvalidationCount(source)).toBe(0);
});
