/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { inngest } from "./client";
import { appError, mapDatabaseError } from "@/lib/errors";
import { createLogger } from "@/lib/logger";
import { runMcpSyntheticCheck } from "@/lib/mcp-synthetic-check";

const jobLog = createLogger("inngest-mcp-synthetic-check");

/**
 * Periodic authenticated MCP tools/list probe (#1265).
 *
 * Every 5 minutes so a total /api/mcp outage pages within minutes rather than
 * never. When MCP_SYNTHETIC_CHECK_API_KEY is unset the pure check returns a
 * skipped result and this function does not throw (inert until provisioned).
 *
 * retries: 0 — availability probes need a fast failure signal. Inngest's
 * default (several retries with backoff) would delay the terminal failed-run
 * state past the next cron tick and obscure the outage window.
 *
 * Failure path mirrors link-check.ts: map → jobLog.appError → rethrow so the
 * Inngest run is marked failed.
 */
export const mcpSyntheticCheck = inngest.createFunction(
  {
    id: "mcp-synthetic-check",
    triggers: { cron: "*/5 * * * *" },
    retries: 0,
  },
  async ({ step }) => {
    return step.run("run-mcp-synthetic-check", async () => {
      try {
        return await runMcpSyntheticCheck();
      } catch (error) {
        const mapped =
          mapDatabaseError(error) ??
          appError("ERR_JOB_001", {
            message: "MCP synthetic check failed",
            cause: error,
          });
        jobLog.appError(mapped, { functionId: "mcp-synthetic-check" });
        throw mapped;
      }
    });
  }
);
