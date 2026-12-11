/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { appRoot, repositoryRoot, boundaryCause, createModuleGraph, moduleDependencies, within, displayPath } from './module-dependencies.mjs';

const isLib = file => within(file, `${repositoryRoot}/src/lib`);
const graph = createModuleGraph(undefined, { stop: isLib });
const isApp = file => within(file, appRoot);
export const libAppBoundaryRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { app: 'Library modules must not depend on src/app; move the shared producer into the domain layer (#412). {{trail}}', unreadable: 'Cannot verify library dependency boundary; {{cause}}.' },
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
                  data: { trail: [graph.canonical(context.filename), ...trail].map(file => displayPath(file)).join(' -> ') } });
                break;
              }
            }
          });
        } catch (error) {
          // Fail closed on permission errors or races; never crash the lint run.
          context.report({ node: source.ast, messageId: 'unreadable', data: { cause: boundaryCause(error) } });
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
