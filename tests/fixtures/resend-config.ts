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
  ["invalid local part", "test-key", "a..b@example-mail.org", false],
  ["invalid domain", "test-key", "a@-example-mail.org", false],
  ["reserved invalid", "test-key", "Support <a@example.invalid>", false],
  ["reserved test", "test-key", "a@example.test", false],
  ["reserved example", "test-key", "a@example.example", false],
  ["reserved localhost", "test-key", "a@example.localhost", false],
  ...["invalid", "test", "example", "localhost", "com", "net", "org"].flatMap(tld =>
    [`a@example.${tld}`, `Support <A@EXAMPLE.${tld}>`, `a@sub.example.${tld}`].map(sender => ["reserved domain", "test-key", sender, false] as const)),
  ["adjacent prefix", "test-key", "a@notexample.com", true],
  ["adjacent suffix", "test-key", "a@example.org.net", true],
  ["valid bare", "test-key", "a@example-mail.org", true],
  ["valid display", "test-key", "Example Support <a@example-mail.org>", true],
  ["casing and whitespace", " test-key ", "  Support < A@EXAMPLE-MAIL.ORG >  ", true],
  ["missing key", undefined, "a@example-mail.org", false],
  ["empty key", "", "a@example-mail.org", false],
  ["blank key", "  ", "a@example-mail.org", false],
] as const;
