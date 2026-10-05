/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";

import { loadRecentLinkCheckFailures } from "@/lib/link-check";
import { finalize } from "../runner-utils";
import type { ReportRow } from "../types";
import type { ReportRunner } from "../runner-types";

const runner: ReportRunner = async ({ eventId }) => {
  const failures = await loadRecentLinkCheckFailures({
    eventId,
    since: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
    limit: 500,
  });

  const rows: ReportRow[] = failures.map((f, index) => ({
    __rowId: `${f.entityId || f.url}:${f.checkedAt}:${index}`,
    label: f.label,
    url: f.url,
    source: f.source,
    status: f.status != null ? String(f.status) : "",
    error: f.error ?? "",
    checkedAt: f.checkedAt,
    editPath: f.editHref ?? "",
  }));

  return finalize(rows);
};

export default runner;
