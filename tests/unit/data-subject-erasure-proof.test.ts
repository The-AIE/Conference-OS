/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

it.each([
  "not-a-url",
  "postgresql://proof@remote.invalid/dsar_coverage_proof",
  "postgresql://proof@127.0.0.1/production",
  "postgresql://proof@127.0.0.1/dsar_coverage_proof?host=remote.invalid",
])("erasure proof refuses unsafe target without echoing it: %s", databaseUrl => {
  const result = spawnSync(process.execPath, ["--conditions=react-server", "--import", "tsx", "tests/integration/data-subject-erasure.integration.ts"], {
    env: { ...process.env, DATABASE_URL: databaseUrl }, encoding: "utf8", timeout: 15000,
  });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe('{"proof":"erasure","status":"REFUSED"}\n');
}, 20000);
