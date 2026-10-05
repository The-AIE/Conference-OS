/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "server-only";

import { runMarketingAttributionReport } from "@/lib/marketing-attribution-report-server";
import type { ReportRunner } from "../runner-types";

const runner: ReportRunner = runMarketingAttributionReport;

export default runner;
