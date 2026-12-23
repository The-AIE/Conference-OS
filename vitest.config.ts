/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "./tests/fixtures/operator-identifiers.mjs";
import { configDefaults, defineConfig } from 'vitest/config';
import os from 'os';
import path from 'path';
import { isNightlyLane, NIGHTLY_ONLY_FILES } from './tests/lanes.mjs';

// React 19 ships `act` only in its development build (react.production.js has no
// `act` export). Component tests that `import { act } from 'react'` therefore
// throw "act is not a function" whenever the test runner inherits
// NODE_ENV=production — which happens in agent harnesses and any CI/shell that
// exports it. Tests must exercise React's development build, so pin the runner
// to a non-production NODE_ENV before Vite and React resolve which build to load.
if (process.env.NODE_ENV === 'production') {
  // Next.js augments ProcessEnv.NODE_ENV as readonly, so assign through a cast.
  (process.env as { NODE_ENV: string }).NODE_ENV = 'test';
}

// Public action/API unit tests call the same in-memory rate limiter many times
// under one synthetic IP ("unknown"). Disable by default so business-logic
// suites stay stable; rate-limit-specific tests re-enable via env.
if (process.env.RATE_LIMIT_DISABLED === undefined) {
  process.env.RATE_LIMIT_DISABLED = 'true';
}

// Pin the suite timezone so date assertions cannot silently become vacuous
// on a host whose zone coincides with the event zone under test (#1406).
// test.env applies it to workers; set it here too so the config process
// and any imported modules see the same zone.
process.env.TZ = 'UTC';

export default defineConfig({
  resolve: {
    alias: [
      // Exact match only — a string alias would also swallow
      // `@prisma/client/runtime/client`, which the generated client imports
      // from the real npm package.
      {
        find: /^@prisma\/client$/,
        replacement: path.resolve(__dirname, 'src/shims/prisma-client.ts'),
      },
      { find: '@', replacement: path.resolve(__dirname, 'src') },
      // Next resolves this marker to an empty module for Server Components.
      // Vitest runs server modules in Node, so mirror that condition here.
      {
        find: 'server-only',
        replacement: path.resolve(__dirname, 'node_modules/server-only/empty.js'),
      },
    ],
  },
  test: {
    env: {
      TZ: 'UTC',
      // Fixture repositories must not inherit a developer's global git setup.
      // A global commit.gpgsign helper made `git commit` in fixtures take
      // seconds and time out tests that pass on CI, where no global config
      // exists. Repository-local config (remotes, origin/main) still applies.
      GIT_CONFIG_GLOBAL: os.devNull,
      GIT_CONFIG_NOSYSTEM: '1',
      // Test harness only. Production erasure throws when this is unset.
      DATA_SUBJECT_ERASURE_KEY: 'test-only-data-subject-erasure-key-0123456789', // gitleaks:allow
    },
    include: ['tests/unit/**/*.test.ts', 'tests/unit/**/*.test.mjs', 'tests/spec/**/*.spec.ts'],
    // PR lane by default; `npm run test:nightly` adds the nightly-only files.
    exclude: [
      ...configDefaults.exclude,
      ...(isNightlyLane() ? [] : NIGHTLY_ONLY_FILES.map(({ file }) => file)),
    ],
    // Default stays node so action/lib suites do not pick up a DOM. Component
    // tests opt in per file with `/** @vitest-environment jsdom */` and import
    // the RTL harness from tests/helpers/component-render.ts (#1157).
    environment: 'node',
    // Vitest defaults to one worker per CPU minus one, which is a single
    // worker on a 2-vCPU CI runner. Workers spend much of each file waiting on
    // module transforms from the main process, so two workers on two CPUs
    // cut the suite from ~615s to ~375s (docs/testing-strategy.md). Three
    // workers were no faster and peaked near the runner's 7 GB of memory.
    maxWorkers: Math.max(os.availableParallelism() - 1, 2),
    // Two workers and the main process share two CPUs, and CI runner speed
    // varies by about 2x between runs. A CPU-bound test that takes 1.5s on an
    // idle host exceeded the 5s default on a slow runner.
    testTimeout: 20_000,
    // Spec suites are executable documentation: test.todo entries are the
    // contract agents must implement. CI fails on .only, never on .todo.
    allowOnly: false,
    // Informational only (docs/testing-strategy.md "Coverage instrumentation").
    // This repo's primary completeness signal is spec-driven (todos from spec
    // + matrix expansion + adversarial generation), not a line-coverage
    // percentage — a spec/matrix suite intentionally reads as "low coverage"
    // by this tool while a formally-specified requirement it exercises stays
    // fully covered in the sense that matters. No threshold is enforced here;
    // this exists to surface the opposite blind spot — a file with no test
    // suite at all, which the spec/matrix methodology can silently miss.
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'json-summary'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.d.ts',
        'src/app/**/generated.ts',
        'src/lib/reports/generated/**',
        'src/generated/prisma/**',
      ],
    },
  },
});
