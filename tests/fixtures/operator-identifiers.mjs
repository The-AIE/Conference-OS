/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from "node:fs";

export const identifiers = JSON.parse(readFileSync(new URL("../../config/database-identifiers.example.json", import.meta.url), "utf8"));
export const PROD_ENDPOINT = identifiers.canonicalProductionEndpoint;
export const PINNED_ENDPOINT = identifiers.pinnedProductionEndpoint;
export const DEMO_ENDPOINT = identifiers.demoProductionEndpoint;
export const DEV_ENDPOINT = "ep-example-dev";
export const OTHER_DEV_ENDPOINT = "ep-example-other-dev";
// Test harness only: never imported by production code.
process.env.CONFERENCEOS_DATABASE_IDENTIFIERS = JSON.stringify(identifiers);
