/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
