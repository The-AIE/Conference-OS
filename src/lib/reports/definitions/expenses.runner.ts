/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import { buildExpenseReportRows } from "../expense-rows";
import {
  finalize,
} from "../runner-utils";
import type { ReportRunner } from "../runner-types";


const runner: ReportRunner = async ({ eventId, filters }) => {
  // Fetch only; rollups come from computeExpenseSummary via buildExpenseReportRows
  // so this export cannot diverge from the Budget tab (issue #260).
  const categories = await prisma.expenseCategory.findMany({
    where: { eventId },
    orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
    include: {
      items: {
        orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }],
        ...(filters.paid ? { where: { paid: filters.paid === "Yes" } } : {}),
      },
    },
  });
  return finalize(buildExpenseReportRows(categories));
};

export default runner;
