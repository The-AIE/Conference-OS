import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/spec/**/*.spec.ts'],
    environment: 'node',
    // Spec suites are executable documentation: test.todo entries are the
    // contract agents must implement. CI fails on .only, never on .todo.
    forbidOnly: true,
  },
});
