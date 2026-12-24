import { configDefaults, defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    globals: true,
    setupFiles: './tests/setup.ts',
    fileParallelism: process.env.LE_SOFT_TEST_PG !== '1',
    exclude: [...configDefaults.exclude, '**/*.live.test.ts', 'mobile-portal/**'],
  },
});
