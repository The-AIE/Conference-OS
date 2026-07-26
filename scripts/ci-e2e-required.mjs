/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const SUCCESS = "success";
const SKIPPED = "skipped";

/**
 * Decide whether the path detector and the complete build-e2e matrix reached
 * one of the two honest terminal states.
 */
export function evaluateE2ERequired({
  pathDetectionResult,
  e2eRequired,
  e2eResult,
}) {
  if (
    pathDetectionResult === SUCCESS &&
    e2eRequired === "false" &&
    e2eResult === SKIPPED
  ) {
    return {
      accepted: true,
      message: "E2E was legitimately path-skipped.",
    };
  }

  if (
    pathDetectionResult === SUCCESS &&
    e2eRequired === "true" &&
    e2eResult === SUCCESS
  ) {
    return {
      accepted: true,
      message: "All required build-e2e matrix shards succeeded.",
    };
  }

  return {
    accepted: false,
    message:
      "build-e2e-required rejected " +
      `path detection=${pathDetectionResult || "<empty>"}, ` +
      `required=${e2eRequired || "<empty>"}, ` +
      `matrix=${e2eResult || "<empty>"}.`,
  };
}

export function main(env = process.env) {
  const result = evaluateE2ERequired({
    pathDetectionResult: env.PATH_DETECTION_RESULT ?? "",
    e2eRequired: env.E2E_REQUIRED ?? "",
    e2eResult: env.E2E_RESULT ?? "",
  });

  if (result.accepted) {
    console.log(result.message);
    return 0;
  }

  console.error(`::error::${result.message}`);
  return 1;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
