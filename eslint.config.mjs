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
 * - Type-aware async rules start as **warn** so this tooling PR stays green.
 * - Promote no-floating-promises / no-misused-promises / await-thenable to
 *   **error** after a short cleanup PR (~10-25 call sites).
 * - no-explicit-any: warn → error later.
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
      // Type-aware high-signal (warn until cleanup PR)
      "@typescript-eslint/no-floating-promises": "warn",
      "@typescript-eslint/no-misused-promises": [
        "warn",
        { checksVoidReturn: { attributes: false } },
      ],
      "@typescript-eslint/await-thenable": "warn",
      // Noise under Next / vitest / dynamic import()
      "@typescript-eslint/no-require-imports": "off",
      "@typescript-eslint/ban-ts-comment": [
        "warn",
        { "ts-expect-error": "allow-with-description" },
      ],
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
    // Skill marketplaces ship sample apps outside the app tsconfig
    ".agents/**",
    "plugins/**",
    // Local scratch
    "uiux_*.mjs",
  ]),
]);

export default eslintConfig;
