/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const appRoot = path.resolve(repositoryRoot, "src/app");

// Resolve paths rather than matching '../app': nested traversal and normalized
// aliases must obey the same boundary as a direct @/app import.
export const libAppBoundaryRule = {
  meta: {
    type: "problem",
    schema: [],
    messages: { app: "Library modules must not depend on src/app; move the shared producer into the domain layer (#412)." },
  },
  create(context) {
    function check(node) {
      const value = node?.type === "TemplateLiteral" && node.expressions.length === 0
        ? node.quasis[0].value.cooked
        : node?.value;
      if (typeof value !== "string") return;
      const target = value.startsWith("@/")
        ? path.resolve(repositoryRoot, "src", value.slice(2).replace(/^[\\/]+/, ""))
        : value.startsWith(".")
          ? path.resolve(path.dirname(context.filename), value)
          : path.isAbsolute(value)
            ? path.resolve(value)
            : null;
      if (target === appRoot || target?.startsWith(appRoot + path.sep)) {
        context.report({ node, messageId: "app" });
      }
    }
    return {
      ImportDeclaration: node => check(node.source),
      ExportNamedDeclaration: node => check(node.source),
      ExportAllDeclaration: node => check(node.source),
      ImportExpression: node => check(node.source),
      TSImportType: node => check(node.source),
      TSExternalModuleReference: node => check(node.expression),
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require") check(node.arguments[0]);
      },
    };
  },
};

export const libAppBoundaryConfig = {
  files: ["src/lib/**/*.{cjs,cts,js,jsx,mjs,mts,ts,tsx}"],
  plugins: { "domain-boundary": { rules: { "no-app-imports": libAppBoundaryRule } } },
  rules: { "domain-boundary/no-app-imports": "error" },
};
