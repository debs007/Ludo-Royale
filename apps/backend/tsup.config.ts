import { defineConfig } from 'tsup';

// Flat, predictable output names: dist/server.js, dist/socket-server.js, dist/worker.js, dist/migrate.js, dist/seed.js
export default defineConfig({
  entry: {
    server: 'src/server.ts',
    'socket-server': 'src/socket-server.ts',
    worker: 'src/worker.ts',
    migrate: 'src/database/migrate.ts',
    seed: 'src/database/seed.ts',
  },
  format: ['esm'],
  target: 'node20',
  clean: true,
  sourcemap: true,
});
