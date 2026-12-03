/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// Expected results are independent of the production validator and ambient env.
export const resendConfigCases = [
  ["missing sender", "test-key", undefined, false],
  ["empty sender", "test-key", "", false],
  ["blank sender", "test-key", "   ", false],
  ["malformed sender", "test-key", "bad-address", false],
  ["invalid local part", "test-key", "a..b@example.org", false],
  ["invalid domain", "test-key", "a@-example.org", false],
  ["reserved invalid", "test-key", "Support <a@example.invalid>", false],
  ["reserved test", "test-key", "a@example.test", false],
  ["reserved example", "test-key", "a@example.example", false],
  ["reserved localhost", "test-key", "a@example.localhost", false],
  ["valid bare", "test-key", "a@example.org", true],
  ["valid display", "test-key", "Example Support <a@example.org>", true],
  ["casing and whitespace", " test-key ", "  Support < A@EXAMPLE.ORG >  ", true],
  ["missing key", undefined, "a@example.org", false],
  ["empty key", "", "a@example.org", false],
  ["blank key", "  ", "a@example.org", false],
] as const;
