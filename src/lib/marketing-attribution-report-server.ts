/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import { runMarketingAttributionReportWithClient } from "@/lib/marketing-attribution-report";

export async function runMarketingAttributionReport(
  context: Parameters<typeof runMarketingAttributionReportWithClient>[1],
) {
  return runMarketingAttributionReportWithClient(prisma, context);
}
