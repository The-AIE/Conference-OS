/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it } from 'vitest';
import { executableInvalidationCount, requiredInvocations, publicationContractSatisfied } from '../helpers/ticket-remaining-publication-counter';
const call = 'invalidatePublicTicketRemainingCounts();';
it.each([
  `const url = 'https://example.test'; ${call}`,
  `const glob = 'src/**/*.ts'; ${call} /* real comment */`,
  `const glob = 'src/*.ts'; ${call} /* real comment */`,
  `// ${call}\n${call} /* ${call} */`,
  `const text = '${call}'; ${call}`,
  `invalidatePublicTicketRemainingCounts ( )`,
])('counts executable calls with strings/comments/formatting: %s', source => {
  expect(executableInvalidationCount(source)).toBe(1);
});
it('rejects renamed or moved calls and preserves exact versus minimum policy', () => {
  const exact = requiredInvocations.find(([, , policy]) => policy === 'exact')!;
  const minimum = requiredInvocations.find(([, , policy]) => policy === 'minimum')!;
  expect(publicationContractSatisfied(call.repeat(3), exact)).toBe(true);
  expect(publicationContractSatisfied(call.repeat(4), exact)).toBe(false);
  expect(publicationContractSatisfied(call.repeat(2), exact)).toBe(false);
  expect(publicationContractSatisfied(call.repeat(2) + 'publishRemaining();', exact)).toBe(false);
  expect(publicationContractSatisfied(call.repeat(2) + `// moved to another module: ${call}`, exact)).toBe(false);
  expect(publicationContractSatisfied(call.repeat(2), minimum)).toBe(true);
  expect(publicationContractSatisfied('', minimum)).toBe(false);
});
