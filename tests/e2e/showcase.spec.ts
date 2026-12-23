/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { test } from "@playwright/test";
import { runShowcase } from "../browser/showcase-proof";

for (const count of [15, 16, 17, 40]) {
  test(`showcase browser proof with ${count} entries`, async () => {
    test.setTimeout(120_000);
    await runShowcase(count, count === 15 || count === 40);
  });
}
