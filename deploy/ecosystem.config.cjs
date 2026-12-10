/**
 * PM2 process layout (no Docker). Start / reload with:
 *   pm2 startOrReload deploy/ecosystem.config.cjs --env production
 *
 * - ludo-api     : stateless REST API, PM2 cluster mode (one per core you can spare)
 * - ludo-socket-N: Socket.IO gateways on separate ports; Nginx balances them with ip_hash.
 *                  All match state is in Redis, so any instance can serve any match.
 * - ludo-worker  : BullMQ workers (timers, bots, matchmaking, tournaments, maintenance).
 *                  Safe to run 2+ for redundancy: every job is idempotent.
 */
const path = require('node:path');

const cwd = path.resolve(__dirname, '../apps/backend');
const common = {
  cwd,
  env_production: { NODE_ENV: 'production' },
  max_memory_restart: '700M',
  kill_timeout: 15000, // allow graceful shutdown (in-flight requests / jobs)
  listen_timeout: 10000,
  time: true,
  merge_logs: true,
  out_file: '/var/log/ludo/out.log',
  error_file: '/var/log/ludo/error.log',
  node_args: '--enable-source-maps',
};

const SOCKET_INSTANCES = Number(process.env.SOCKET_INSTANCES || 2);
const SOCKET_BASE_PORT = Number(process.env.SOCKET_BASE_PORT || 4100);

module.exports = {
  apps: [
    {
      ...common,
      name: 'ludo-api',
      script: 'dist/server.js',
      exec_mode: 'cluster',
      instances: Number(process.env.API_INSTANCES || 2),
    },
    ...Array.from({ length: SOCKET_INSTANCES }, (_, i) => ({
      ...common,
      name: `ludo-socket-${i + 1}`,
      script: 'dist/socket-server.js',
      exec_mode: 'fork',
      env_production: { NODE_ENV: 'production', SOCKET_PORT: String(SOCKET_BASE_PORT + i) },
    })),
    {
      ...common,
      name: 'ludo-worker',
      script: 'dist/worker.js',
      exec_mode: 'fork',
      instances: Number(process.env.WORKER_INSTANCES || 1),
      max_memory_restart: '500M',
    },
  ],
};
