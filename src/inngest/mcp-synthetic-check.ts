/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { inngest } from "./client";
import { appError, mapDatabaseError } from "@/lib/errors";
import { createLogger } from "@/lib/logger";
import { runMcpSyntheticCheck } from "@/lib/mcp-synthetic-check";

const jobLog = createLogger("inngest-mcp-synthetic-check");

/**
 * Probe authenticated MCP tools/list every five minutes, staying inert when
 * MCP_SYNTHETIC_CHECK_API_KEY is unset. Disable retries and log then rethrow failures so the
 * terminal outage signal is not delayed beyond the next probe.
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
