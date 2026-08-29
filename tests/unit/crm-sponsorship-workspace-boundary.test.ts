/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workspaceReadPath = "src/lib/crm/sponsorship-workspace-read.ts";
const routePath =
  "src/app/(admin)/organizer/events/[slug]/crm/pipeline/page.tsx";
const presentationPath =
  "src/app/(admin)/organizer/events/[slug]/crm/pipeline/sponsorship-portfolio.tsx";
const hotspotPaths = [
  "src/lib/crm/local.ts",
  "src/lib/crm/local-core.ts",
  "src/lib/crm/contact-spine.ts",
  "src/lib/mcp-crm.ts",
  "src/app/(admin)/organizer/events/[slug]/crm/actions.ts",
  "src/lib/services/sponsorship.ts",
  "src/lib/support/crm-history.ts",
  "src/lib/support/index.ts",
] as const;

describe("CRM sponsorship workspace architecture boundary", () => {
  it("keeps the read model server-only and independent of unsafe join helpers", () => {
    const source = readFileSync(workspaceReadPath, "utf8");

    expect(source).toContain('import "server-only"');
    expect(source).not.toContain("resolveCrmLinkForSender");
    expect(source).not.toContain("countOpenSupportCasesForOrgs");
    expect(source).not.toContain("listSupportHistoryForCrmSubject");
  });

  it("requires route and presentation code to consume the focused read model instead of Prisma or hotspot modules", () => {
    const route = readFileSync(routePath, "utf8");
    const presentation = readFileSync(presentationPath, "utf8");
    const surface = `${route}\n${presentation}`;

    expect(route).toContain('from "@/lib/crm/sponsorship-workspace-read"');
    for (const forbidden of [
      "@/lib/db",
      "@prisma/client",
      "@/lib/auth",
      "@/lib/crm/local",
      "@/lib/crm/local-core",
      "@/lib/crm/contact-spine",
      "@/lib/crm/pipeline-read",
      "@/lib/crm/sponsor-pipeline",
      "@/lib/services/sponsorship",
      "@/lib/support/crm-history",
      "@/lib/support/index",
    ]) {
      expect(surface).not.toContain(forbidden);
    }
  });

  it("does not let existing CRM, sponsorship, or support hotspots absorb the new orchestration entrypoint", () => {
    for (const path of hotspotPaths) {
      expect(readFileSync(path, "utf8"), path).not.toContain(
        "sponsorship-workspace-read",
      );
    }
  });
});
