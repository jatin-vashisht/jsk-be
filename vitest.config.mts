import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.spec.ts', 'test/**/*.test.ts'],
    // Unit specs need no infrastructure; *.test.ts files hit the real Postgres/Redis
    // from docker-compose, using the separate test database.
    globalSetup: ['test/setup/global-setup.ts'],
    setupFiles: ['test/setup/env.ts'],
    // One database is shared, so test files run one after another.
    fileParallelism: false,
    hookTimeout: 60_000,
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // Bootstrap and dev-only scripts are exercised by running the app, not by unit tests.
      exclude: ['src/**/*.spec.ts', 'src/main.ts', 'src/db/migrate.ts', 'src/db/reset.ts', 'src/db/seed/index.ts', 'src/**/*.schema.ts'],
      reporter: ['text-summary', 'text'],
    },
  },
  // SWC keeps NestJS decorator metadata (esbuild does not).
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
