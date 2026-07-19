import { defineConfig } from 'vitest/config';
import path from 'path';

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
