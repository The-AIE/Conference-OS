/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// Self-contained test input; the operator-identifiers test pins the public CI example
// to these values so neither copy can silently drift. Never use operator inventory.
export const identifiers = {
  "orgId": "org-example-00000000",
  "canonicalProductionProject": "example-prod-1234",
  "canonicalPreviewProject": "example-preview-1234",
  "pinnedProject": "example-pinned-1234",
  "demoProductionProject": "example-demo-1234",
  "demoPreviewProject": "example-demo-preview-1234",
  "canonicalProductionEndpoint": "ep-example-prod",
  "pinnedProductionEndpoint": "ep-example-pinned",
  "demoProductionEndpoint": "ep-example-demo",
  "canonicalProductionName": "example-production"
};
export const PROD_ENDPOINT = identifiers.canonicalProductionEndpoint;
export const PINNED_ENDPOINT = identifiers.pinnedProductionEndpoint;
export const DEMO_ENDPOINT = identifiers.demoProductionEndpoint;
export const DEV_ENDPOINT = "ep-example-dev";
export const OTHER_DEV_ENDPOINT = "ep-example-other-dev";
// Test harness only: never imported by production code.
process.env.CONFERENCEOS_DATABASE_IDENTIFIERS = JSON.stringify(identifiers);
