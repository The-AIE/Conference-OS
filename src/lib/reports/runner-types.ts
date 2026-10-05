/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { ReportRow } from "./types";

export interface RunnerContext {
  eventId: string;
  timezone: string;
  filters: Record<string, string>;
}

export interface RunnerResult {
  rows: ReportRow[];
  truncated: boolean;
}

export type ReportRunner = (context: RunnerContext) => Promise<RunnerResult>;
