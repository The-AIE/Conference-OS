/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import { runMarketingAttributionReport } from "@/lib/marketing-attribution-report-server";
import type { ReportRunner } from "../runner-types";

const runner: ReportRunner = runMarketingAttributionReport;

export default runner;
