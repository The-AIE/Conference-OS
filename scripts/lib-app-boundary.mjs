/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import path from "node:path";

// Resolve paths rather than matching '../app': nested traversal and normalized
// aliases must obey the same boundary as a direct @/app import.
export const libAppBoundaryRule = {
  meta: {
    type: "problem",
    schema: [],
    messages: { app: "Library modules must not depend on src/app; move the shared producer into the domain layer (#412)." },
  },
  create(context) {
    const appRoot = path.resolve(context.cwd, "src/app");
    function check(node) {
      const value = node?.type === "TemplateLiteral" && node.expressions.length === 0
        ? node.quasis[0].value.cooked
        : node?.value;
      if (typeof value !== "string") return;
      const target = value.startsWith("@/")
        ? path.resolve(context.cwd, "src", value.slice(2))
        : value.startsWith(".")
          ? path.resolve(path.dirname(context.filename), value)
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
