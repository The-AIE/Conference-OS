/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { afterEach, expect, it } from "vitest";
import { rmSync } from "node:fs";
import {
  BOOLEAN_KILL,
  createMutationProofFixture,
  runExecuteCli,
} from "../../scripts/agent-mutation-proof-execute-test-helpers.mjs";

const fixtures: string[] = [];

afterEach(() => {
  for (const dir of fixtures.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("named test detects a boolean-literal mutation of the executor path", () => {
  const fixture = createMutationProofFixture({
    ...BOOLEAN_KILL,
    body: `- Mutation-proof: inverted returned boolean never failed -> ${BOOLEAN_KILL.namedTestPath} #1487\n`,
  });
  fixtures.push(fixture.dir);
  const result = runExecuteCli(fixture);
  expect(result.verdict).toBe("KILLED");
  expect(result.status).toBe(0);
});
