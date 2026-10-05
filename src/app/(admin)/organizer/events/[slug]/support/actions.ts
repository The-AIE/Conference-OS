/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// Split by domain (§6). Public surface is unchanged — every symbol that was
// exported from this module before the split is re-exported here.
export * from "./actions/cases";
export * from "./actions/queues";
export * from "./actions/routing";
export * from "./actions/views";
export type { SupportActionResult } from "./actions/_shared";
