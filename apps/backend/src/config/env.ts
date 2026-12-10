import 'dotenv/config';
import { z } from 'zod';

const bool = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  APP_NAME: z.string().default('Ludo Royale'),
  API_HOST: z.string().default('0.0.0.0'),
  API_PORT: z.coerce.number().int().default(4000),
  SOCKET_PORT: z.coerce.number().int().default(4100),
  // Socket gateways sit behind Nginx, so they only need to listen locally.
  SOCKET_HOST: z.string().default('127.0.0.1'),
  PUBLIC_API_URL: z.string().default('http://localhost:4000'),
  CORS_ORIGINS: z.string().default('http://localhost:5173,http://localhost:5174'),
  TRUST_PROXY: bool,

  DB_HOST: z.string().default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().default(3306),
  DB_USER: z.string().default('ludo'),
  DB_PASSWORD: z.string().default(''),
  DB_NAME: z.string().default('ludo'),
  DB_POOL_SIZE: z.coerce.number().int().default(20),
  /** Unix socket path (recommended when MySQL runs on the same host, e.g. /var/run/mysqld/mysqld.sock). */
  DB_SOCKET: z.string().optional(),
  /** Use TLS for TCP connections to a remote MySQL server. */
  DB_SSL: bool,

  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
  REDIS_PREFIX: z.string().default('ludo:'),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_ADMIN_SECRET: z.string().min(32, 'JWT_ADMIN_SECRET must be at least 32 characters'),
  ACCESS_TOKEN_TTL: z.coerce.number().int().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().default(30),
  ADMIN_TOKEN_TTL: z.coerce.number().int().default(28800),

  /** OAuth 2.0 Web client id(s) from Google Cloud Console (comma-separated if you use more than one). */
  GOOGLE_CLIENT_ID: z.string().optional(),
  /** Google's signing keys. Only overridden in automated tests; production must use Google's URL. */
  GOOGLE_JWKS_URL: z.string().url().default('https://www.googleapis.com/oauth2/v3/certs'),

  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),

  UPLOAD_DIR: z.string().default('./storage/uploads'),
  UPLOAD_PUBLIC_PATH: z.string().default('/uploads'),
  MAX_UPLOAD_MB: z.coerce.number().default(2),

  WORKER_CONCURRENCY: z.coerce.number().int().default(20),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
if (env.NODE_ENV === 'production' && env.GOOGLE_JWKS_URL !== 'https://www.googleapis.com/oauth2/v3/certs') {
  console.error('GOOGLE_JWKS_URL must not be overridden in production (it would allow forged Google sign-ins).');
  process.exit(1);
}
export const isProd = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
