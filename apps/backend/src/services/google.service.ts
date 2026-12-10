import { createRemoteJWKSet, jwtVerify } from 'jose';
import { env } from '../config/env';
import { AppError } from '../utils/errors';

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string | null;
  givenName: string | null;
  picture: string | null;
}

const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

export const googleClientIds = () =>
  (env.GOOGLE_CLIENT_ID ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * Verifies a Google Identity Services ID token (the `credential` from the Sign in with Google button):
 * RS256 signature against Google's published keys (cached and rotated by jose), issuer, audience
 * (our OAuth client id), expiry, and a verified email.
 */
export async function verifyGoogleIdToken(credential: string): Promise<GoogleIdentity> {
  const audience = googleClientIds();
  if (!audience.length) throw new AppError('GOOGLE_NOT_CONFIGURED', 'Google sign-in is not configured on this server', 503);
  if (typeof credential !== 'string' || credential.split('.').length !== 3) throw new AppError('GOOGLE_TOKEN_INVALID', 'Invalid Google credential', 401);
  jwks ??= createRemoteJWKSet(new URL(env.GOOGLE_JWKS_URL), { cooldownDuration: 30_000, cacheMaxAge: 6 * 3600_000 });
  let payload: Record<string, unknown>;
  try {
    ({ payload } = await jwtVerify(credential, jwks, { issuer: ISSUERS, audience, algorithms: ['RS256'], clockTolerance: 30 }));
  } catch {
    throw new AppError('GOOGLE_TOKEN_INVALID', 'Google sign-in failed. Please try again.', 401);
  }
  if (typeof payload.sub !== 'string' || typeof payload.email !== 'string') {
    throw new AppError('GOOGLE_TOKEN_INVALID', 'Google account has no email address', 401);
  }
  if (payload.email_verified !== true && payload.email_verified !== 'true') {
    throw new AppError('GOOGLE_EMAIL_UNVERIFIED', 'Your Google email address is not verified', 403);
  }
  return {
    sub: payload.sub,
    email: payload.email.toLowerCase(),
    name: typeof payload.name === 'string' ? payload.name : null,
    givenName: typeof payload.given_name === 'string' ? payload.given_name : null,
    picture: typeof payload.picture === 'string' && payload.picture.startsWith('https://') ? payload.picture : null,
  };
}
