/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { appRoot, createModuleGraph, moduleDependencies, within, canonicalPath, displayPath } from './module-dependencies.mjs';

const graph = createModuleGraph();
const isApp = file => within(file, appRoot);
export const libAppBoundaryRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { app: 'Library modules must not depend on src/app; move the shared producer into the domain layer (#412). {{trail}}', unreadable: 'Cannot verify library dependency boundary; dependency changed or could not be read.' },
  },
  create(context) {
    return {
      Program() {
        const source = context.sourceCode;
        try {
          graph.snapshot(() => {
            for (const edge of moduleDependencies(source.text, context.filename)) {
              for (const target of graph.targets(edge, context.filename)) {
                const trail = graph.reaches(target, isApp);
                if (!trail) continue;
                context.report({ loc: { start: source.getLocFromIndex(edge.start), end: source.getLocFromIndex(edge.end) }, messageId: 'app',
                  data: { trail: [canonicalPath(context.filename), ...trail].map(file => displayPath(file)).join(' -> ') } });
                break;
              }
            }
          });
        } catch {
          // Fail closed on permission errors or races; never crash the lint run.
          context.report({ node: source.ast, messageId: 'unreadable' });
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
