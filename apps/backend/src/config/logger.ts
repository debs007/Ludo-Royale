import pino from 'pino';
import { env, isProd } from './env';

export const logger = pino({
  level: env.LOG_LEVEL,
  base: { app: env.APP_NAME, pid: process.pid },
  redact: {
    paths: ['req.headers.authorization', 'password', '*.password', 'refreshToken', '*.refreshToken', 'credential', '*.credential'],
    censor: '[redacted]',
  },
  transport: isProd ? undefined : { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:HH:MM:ss' } },
});

export type Logger = typeof logger;
