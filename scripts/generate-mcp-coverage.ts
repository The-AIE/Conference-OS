/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { renderReviewedMcpCoverageManifest } from "../tests/unit/mcp-coverage";

const outputPath = path.resolve(process.argv[2] ?? "docs/mcp-coverage.json");
writeFileSync(outputPath, renderReviewedMcpCoverageManifest());
