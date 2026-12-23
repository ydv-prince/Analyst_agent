import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['**/*.vitest.{js,mjs,ts}'],
    testTimeout: 30000
  }
});
