/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";

import { prisma } from "@/lib/db";
import { runMarketingAttributionReportWithClient } from "@/lib/marketing-attribution-report";

export async function runMarketingAttributionReport(
  context: Parameters<typeof runMarketingAttributionReportWithClient>[1],
) {
  return runMarketingAttributionReportWithClient(prisma, context);
}
