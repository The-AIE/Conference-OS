/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { appRoot, createModuleGraph, moduleDependencies, within } from './module-dependencies.mjs';

// Cache parsed dependency edges, including type-only edges, until the file changes.
// Search with a per-walk visited set: caching a negative result in a cycle can
// incorrectly mark a node safe before all of its outgoing edges are explored.
const graph = createModuleGraph();
export const libAppBoundaryRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { app: 'Library modules must not depend on src/app; move the shared producer into the domain layer (#412).' },
  },
  create(context) {
    return {
      Program() {
        const source = context.sourceCode;
        for (const edge of moduleDependencies(source.text, context.filename)) {
          if (graph.targets(edge, context.filename).some(target => graph.reaches(target, file => within(file, appRoot)))) {
            context.report({ loc: { start: source.getLocFromIndex(edge.start), end: source.getLocFromIndex(edge.end) }, messageId: 'app' });
          }
        }
      },
    };
  },
};
export const libAppBoundaryConfig = {
  files: ['src/lib/**/*.{cjs,cts,js,jsx,mjs,mts,ts,tsx}'],
  plugins: { 'domain-boundary': { rules: { 'no-app-imports': libAppBoundaryRule } } },
  rules: { 'domain-boundary/no-app-imports': 'error' },
};
