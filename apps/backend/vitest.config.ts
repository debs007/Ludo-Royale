import { defineConfig } from 'vitest/config';

// Unit tests only; the end-to-end suite (test/e2e) runs against live services via `npm run test:e2e`.
export default defineConfig({ test: { include: ['test/unit/**/*.test.ts'] } });
