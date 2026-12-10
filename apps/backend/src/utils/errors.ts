export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const Errors = {
  validation: (details: unknown) => new AppError('VALIDATION_ERROR', 'Invalid request', 422, details),
  unauthorized: (msg = 'Authentication required') => new AppError('UNAUTHORIZED', msg, 401),
  forbidden: (msg = 'You do not have permission to do this') => new AppError('FORBIDDEN', msg, 403),
  notFound: (what = 'Resource') => new AppError('NOT_FOUND', `${what} not found`, 404),
  conflict: (code: string, msg: string) => new AppError(code, msg, 409),
  insufficientBalance: () => new AppError('INSUFFICIENT_BALANCE', 'Not enough points', 402),
  rateLimited: () => new AppError('RATE_LIMITED', 'Too many requests, slow down', 429),
  maintenance: () => new AppError('MAINTENANCE', 'The game is under maintenance. Please try again soon.', 503),
};
