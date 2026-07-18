"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Printer } from "lucide-react";

export default function PrintReportButton() {
  return (
    <button
      className="inline-flex items-center gap-2 rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 print:hidden"
      onClick={() => window.print()}
      type="button"
    >
      <Printer aria-hidden="true" className="h-4 w-4" />
      Print report
    </button>
  );
}
