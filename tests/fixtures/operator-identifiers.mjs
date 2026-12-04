/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// Independent fictional input; operator-identifiers tests pin the public CI example to it.
export const identifiers = {
  "orgId": "org-example-00000000", "canonicalProductionProject": "example-prod-1234",
  "canonicalPreviewProject": "example-preview-1234", "pinnedProject": "example-pinned-1234",
  "demoProductionProject": "example-demo-1234", "demoPreviewProject": "example-demo-preview-1234",
  "canonicalProductionEndpoint": "ep-example-prod", "pinnedProductionEndpoint": "ep-example-pinned",
  "demoProductionEndpoint": "ep-example-demo", "canonicalProductionName": "example-production"
};
export const PROD_ENDPOINT = identifiers.canonicalProductionEndpoint,
  PINNED_ENDPOINT = identifiers.pinnedProductionEndpoint, DEMO_ENDPOINT = identifiers.demoProductionEndpoint;
export const DEV_ENDPOINT = "ep-example-dev", OTHER_DEV_ENDPOINT = "ep-example-other-dev";
// Test harness only: never imported by production code.
process.env.CONFERENCEOS_DATABASE_IDENTIFIERS = JSON.stringify(identifiers);
