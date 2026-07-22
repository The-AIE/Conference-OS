import { defineConfig } from 'vitest/config';
import path from 'path';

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

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      // Next resolves this marker to an empty module for Server Components.
      // Vitest runs server modules in Node, so mirror that condition here.
      'server-only': path.resolve(__dirname, 'node_modules/server-only/empty.js'),
    },
  },
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/spec/**/*.spec.ts'],
    environment: 'node',
    // Spec suites are executable documentation: test.todo entries are the
    // contract agents must implement. CI fails on .only, never on .todo.
    allowOnly: false,
  },
});
