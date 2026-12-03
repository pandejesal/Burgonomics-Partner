import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'path'
import { SYNTHETIC_TEST_ENV } from './tests/testEnv.ts'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.{ts,tsx}'],
    setupFiles: ['./vitest.setup.ts'],
    // Single source of truth: tests/testEnv.ts. Do not inline literals here.
    env: { ...SYNTHETIC_TEST_ENV },
    // TIMEOUT POLICY — budgets import/worker cost, not slow assertions.
    //
    // isolate stays on, so every test FILE gets a fresh forked worker and pays
    // a cold transform+import of its module graph (React + .tsx screens cost
    // ~600ms idle for one import). A full run forks this 300-file suite across
    // 2 physical cores, so import cost is contended and spiky: a test whose
    // body takes 5ms can report "Test timed out in 5000ms" purely from module
    // loading, then pass alone. That is a false red.
    //
    // 20s/60s absorbs that import+setup cost. It is NOT permission to tolerate
    // a slow assertion: a test that needs more than ~1s of its OWN work is
    // still wrong — split it, or inject/fake the thing being awaited. Do not
    // raise these numbers to cover a hang, and never add retries: retries turn
    // a reproducible failure into an intermittent one.
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
})
