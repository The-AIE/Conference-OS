/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import tseslint from "typescript-eslint";

/**
 * ConferenceOS ESLint (flat config).
 *
 * Base: Next core-web-vitals + typescript.
 * Plus: a small type-aware rule set (not full recommendedTypeChecked —
 * that surface is 200+ pre-existing errors; enable in a follow-up cleanup).
 *
 * Ratchet:
 * - no-floating-promises / no-misused-promises / await-thenable: error (#1322).
 * - no-explicit-any: warn → error later.
 * - no-console: error after logger codemod (#1322); logger/client-errors exempt.
 */
const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Base eslint unused-vars fights @typescript-eslint version
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/consistent-type-imports": [
        "warn",
        { prefer: "type-imports", fixStyle: "separate-type-imports" },
      ],
      // Type-aware high-signal (promoted after #1322 cleanup)
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: { attributes: false } },
      ],
      "@typescript-eslint/await-thenable": "error",
      // Structured logger is the only console.* path in app code (#1322).
      "no-console": "error",
      // #348: requireAdmin stays the implementation existing mocks stub.
      // New call sites name the site or the event. Warn, not error — the
      // other ~300 call sites move in later phases, and a warning does
      // not fail `eslint .`.
      "no-restricted-syntax": [
        "warn",
        {
          selector: "CallExpression[callee.name='requireAdmin']",
          message:
            "Use requireSiteAdmin() or requireEventPermission() from @/lib/event-permission. requireAdmin() is deprecated (#348).",
        },
      ],
      "no-restricted-imports": [
        "warn",
        {
          paths: [
            {
              name: "@/lib/auth",
              importNames: ["requireAdmin"],
              message:
                "Import requireSiteAdmin or requireEventPermission from @/lib/event-permission. requireAdmin is deprecated (#348).",
            },
          ],
        },
      ],
      // Noise under Next / vitest / dynamic import()
      "@typescript-eslint/no-require-imports": "off",
      "@typescript-eslint/ban-ts-comment": [
        "warn",
        { "ts-expect-error": "allow-with-description" },
      ],
    },
  },
  // File size (§6). Warn-only — reported, never blocking (same as CI).
  // One exported React component per file → 600 for .tsx.
  {
    files: ["**/*.tsx"],
    rules: {
      "max-lines": [
        "warn",
        { max: 600, skipBlankLines: false, skipComments: false },
      ],
    },
  },
  // actions.ts splits by domain at 800 lines; the split domain files under
  // ./actions/ carry the same budget.
  {
    files: ["**/actions.ts", "**/actions/*.ts"],
    rules: {
      "max-lines": [
        "warn",
        { max: 800, skipBlankLines: false, skipComments: false },
      ],
    },
  },
  // Logger implementations write JSON lines via console (intentional).
  {
    files: ["src/lib/logger.ts", "src/lib/client-errors.ts"],
    rules: {
      "no-console": "off",
    },
  },
  // Seeds and test harnesses may use console; prisma/ is not product runtime.
  {
    files: ["prisma/**/*.{ts,tsx,js,mjs}", "tests/**/*.{ts,tsx,js,mjs}"],
    rules: {
      "no-console": "off",
      // Seed fixtures intentionally leave destructured names for readability.
      "@typescript-eslint/no-unused-vars": "off",
    },
  },
  {
    files: [
      "**/*.{js,mjs,cjs}",
      "scripts/**/*.{js,mjs,cjs,ts}",
      "*.config.*",
      "eslint.config.mjs",
    ],
    ...tseslint.configs.disableTypeChecked,
    rules: {
      "@typescript-eslint/no-floating-promises": "off",
      "@typescript-eslint/no-misused-promises": "off",
      "@typescript-eslint/await-thenable": "off",
      "@typescript-eslint/no-unused-vars": "off",
      "no-unused-vars": "off",
      "no-console": "off",
    },
  },
  // #348: this module is the delegation. It must call requireAdmin.
  {
    files: ["src/lib/event-permission.ts"],
    rules: {
      "no-restricted-syntax": "off",
      "no-restricted-imports": "off",
    },
  },
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "coverage/**",
    "test-results/**",
    "playwright-report/**",
    "node_modules/**",
    "src/generated/prisma/**",
    // Skill marketplaces ship sample apps outside the app tsconfig
    ".agents/**",
    "plugins/**",
    // Local scratch
    ".audit/**",
    "uiux_*.mjs",
  ]),
]);

export default eslintConfig;
