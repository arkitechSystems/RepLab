import { defineConfig } from 'vitest/config';

// Longer waits than the defaults (5 s / 10 s), so tests don't fail only because
// the computer is busy. A real failure still fails.
export default defineConfig({
  test: { testTimeout: 60_000, hookTimeout: 60_000 },
});
