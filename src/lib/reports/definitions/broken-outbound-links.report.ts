/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRegistration } from "../definition";

const registration: ReportRegistration = {
  order: 160,
  meta: {
    key: "broken-outbound-links",
    label: "Broken outbound links",
    description:
      "Recent outbound URL check failures (speaker/sponsor/slides/recording/booth CTAs) from the weekly link-check job. Use Edit path to fix rotting archive links.",
    category: "Operations",
    columns: [
      { key: "label", label: "Label" },
      { key: "url", label: "URL" },
      { key: "source", label: "Source field" },
      { key: "status", label: "HTTP status" },
      { key: "error", label: "Error" },
      { key: "checkedAt", label: "Checked at" },
      { key: "editPath", label: "Edit path" },
    ],
    filters: [],
    note:
      "Rows come from DomainEvent link.check.failure (no dedicated table). Weekly Inngest job + on-save format validation; CI still uses the Playwright internal-link crawl.",
  },
};

export default registration;
