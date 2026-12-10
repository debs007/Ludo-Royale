import jwt from 'jsonwebtoken';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { env } from '../config/env';
import { execute, pool, query, queryOne, withTransaction } from '../database/pool';
import { AppError, Errors } from '../utils/errors';
import { randomToken, sha256, userCode, uuid } from '../utils/crypto';
import { wallet, SYS } from '../wallet/wallet.service';
import { settings } from './settings.service';
import { verifyGoogleIdToken, type GoogleIdentity } from './google.service';

export interface AccessClaims {
  sub: string;
  sid: number;
  typ: 'access';
  guest?: boolean;
}

export interface SessionMeta {
  ip?: string;
  userAgent?: string;
}

export interface UserRow extends RowDataPacket {
  id: number;
  user_code: string;
  username: string;
  email: string | null;
  google_sub: string | null;
  is_guest: number;
  status: 'active' | 'suspended' | 'banned';
  status_reason: string | null;
}

export function signAccessToken(userId: number, sessionId: number, guest = false) {
  const claims: AccessClaims = { sub: String(userId), sid: sessionId, typ: 'access', guest };
  return jwt.sign(claims, env.JWT_SECRET, { expiresIn: env.ACCESS_TOKEN_TTL, algorithm: 'HS256', issuer: 'ludo-api' });
}

export function verifyAccessToken(token: string): AccessClaims {
  try {
    const c = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'], issuer: 'ludo-api' }) as unknown as AccessClaims;
    if (c.typ !== 'access') throw new Error('wrong token type');
    return c;
  } catch {
    throw Errors.unauthorized('Session expired. Please sign in again.');
  }
}

function assertActive(u: Pick<UserRow, 'status' | 'status_reason'>) {
  if (u.status === 'banned') throw new AppError('ACCOUNT_BANNED', u.status_reason ? `Account banned: ${u.status_reason}` : 'This account has been banned', 403);
  if (u.status === 'suspended') throw new AppError('ACCOUNT_SUSPENDED', u.status_reason ? `Account suspended: ${u.status_reason}` : 'This account is suspended', 403);
}

async function createSession(userId: number, meta: SessionMeta, familyId: string = uuid(), guest = false) {
  const refreshToken = randomToken();
  const res = await execute(
    pool,
    `INSERT INTO user_sessions (user_id, family_id, refresh_token_hash, user_agent, ip, expires_at)
     VALUES (?,?,?,?,?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? DAY))`,
    [userId, familyId, sha256(refreshToken), meta.userAgent?.slice(0, 255) ?? null, meta.ip ?? null, env.REFRESH_TOKEN_TTL_DAYS],
  );
  await execute(pool, 'UPDATE users SET last_login_at = UTC_TIMESTAMP(3), last_login_ip = ? WHERE id = ?', [meta.ip ?? null, userId]);
  return {
    accessToken: signAccessToken(userId, res.insertId, guest),
    refreshToken,
    expiresIn: env.ACCESS_TOKEN_TTL,
    sessionId: res.insertId,
  };
}

/** Username from the Google profile: letters/digits/underscore, 3–20 chars; numbers appended on collision. */
function usernameBase(g: Pick<GoogleIdentity, 'givenName' | 'name' | 'email'>) {
  const raw = (g.givenName || g.name || g.email.split('@')[0]).normalize('NFKD').replace(/[^A-Za-z0-9_]/g, '');
  const base = raw.slice(0, 15);
  return base.length >= 3 ? base : `player${base}`.slice(0, 15);
}

const displayNameFrom = (g: GoogleIdentity) =>
  (g.name ?? g.givenName ?? g.email.split('@')[0]).replace(/[^\p{L}\p{N} _.'-]/gu, '').trim().slice(0, 40) || 'Player';

async function createUser(
  conn: PoolConnection,
  u: { usernameBase: string; email?: string | null; googleSub?: string | null; guest?: boolean; deviceId?: string | null; displayName: string; avatarUrl?: string | null },
) {
  let userId = 0;
  for (let attempt = 0; attempt < 8 && !userId; attempt++) {
    const username = attempt === 0 ? u.usernameBase : `${u.usernameBase.slice(0, 15)}${Math.floor(1000 + Math.random() * 90000)}`;
    try {
      await conn.query('SAVEPOINT new_user');
      const res = await execute(
        conn,
        `INSERT INTO users (user_code, username, email, google_sub, is_guest, device_id, email_verified_at)
         VALUES (?,?,?,?,?,?, ${u.email ? 'UTC_TIMESTAMP(3)' : 'NULL'})`,
        [userCode(), username, u.email ?? null, u.googleSub ?? null, u.guest ? 1 : 0, u.deviceId ?? null],
      );
      userId = res.insertId;
    } catch (err) {
      const e = err as { code?: string; sqlMessage?: string };
      await conn.query('ROLLBACK TO SAVEPOINT new_user');
      if (e.code === 'ER_DUP_ENTRY' && (e.sqlMessage?.includes('uq_users_code') || e.sqlMessage?.includes('uq_users_username'))) continue;
      if (e.code === 'ER_DUP_ENTRY') throw Errors.conflict('ACCOUNT_EXISTS', 'This Google account already has a player');
      throw err;
    }
  }
  if (!userId) throw new AppError('SIGNUP_FAILED', 'Could not create your account, please retry', 500);
  await execute(conn, 'INSERT INTO user_profiles (user_id, display_name, avatar_url) VALUES (?, ?, ?)', [userId, u.displayName, u.avatarUrl ?? null]);
  await wallet.create(conn, userId);
  const bonus = await settings.get('wallet.signup_bonus');
  if (bonus > 0) {
    await wallet.credit(conn, {
      userId, type: 'signup_bonus', amount: bonus, referenceType: 'signup', referenceId: String(userId), source: SYS.promotions, description: 'Welcome bonus',
    });
  }
  return userId;
}

async function guardMaintenance() {
  if (await settings.get('platform.maintenance_mode')) throw new AppError('MAINTENANCE', await settings.get('platform.maintenance_message'), 503);
}

export const auth = {
  /**
   * Sign in (or sign up) with a Google ID token. Matching order: Google account id, then a
   * pre-existing player with the same verified email (linked on first Google sign-in).
   */
  async google(credential: string, meta: SessionMeta, deviceId?: string) {
    await guardMaintenance();
    const g = await verifyGoogleIdToken(credential);
    let u = await queryOne<UserRow>(pool, 'SELECT * FROM users WHERE google_sub = ? AND deleted_at IS NULL', [g.sub]);
    let isNew = false;
    if (!u) {
      const byEmail = await queryOne<UserRow>(pool, 'SELECT * FROM users WHERE email = ? AND google_sub IS NULL AND deleted_at IS NULL', [g.email]);
      if (byEmail) {
        await execute(pool, 'UPDATE users SET google_sub = ?, email_verified_at = IFNULL(email_verified_at, UTC_TIMESTAMP(3)) WHERE id = ?', [g.sub, byEmail.id]);
        u = byEmail;
      } else {
        const id = await withTransaction((conn) =>
          createUser(conn, { usernameBase: usernameBase(g), email: g.email, googleSub: g.sub, deviceId, displayName: displayNameFrom(g), avatarUrl: g.picture }),
        ).catch(async (e) => {
          // Two first sign-ins racing: the other one created the account; use it.
          if ((e as AppError).code !== 'ACCOUNT_EXISTS') throw e;
          const raced = await queryOne<UserRow>(pool, 'SELECT id FROM users WHERE google_sub = ?', [g.sub]);
          if (!raced) throw Errors.conflict('EMAIL_IN_USE', 'This email is already used by another player');
          return raced.id;
        });
        u = await queryOne<UserRow>(pool, 'SELECT * FROM users WHERE id = ?', [id]);
        isNew = true;
      }
    }
    assertActive(u!);
    return { ...(await createSession(u!.id, meta)), isNew };
  },

  /**
   * Device-bound throwaway account. Players can no longer sign up this way (there is no route for it);
   * it remains for the test and load-test harnesses. Existing guests can still link Google.
   */
  async guest(deviceId: string, meta: SessionMeta) {
    await guardMaintenance();
    const existing = await queryOne<UserRow>(pool, 'SELECT * FROM users WHERE device_id = ? AND is_guest = 1 AND deleted_at IS NULL', [deviceId]);
    if (existing) {
      assertActive(existing);
      return createSession(existing.id, meta, uuid(), true);
    }
    const tag = Math.random().toString(36).slice(2, 9);
    const userId = await withTransaction((conn) => createUser(conn, { usernameBase: `Guest_${tag}`, guest: true, deviceId, displayName: `Guest ${tag.slice(0, 4).toUpperCase()}` }));
    return createSession(userId, meta, uuid(), true);
  },

  /** Turn a guest into a Google account, keeping points, stats and history. */
  async linkGoogle(userId: number, credential: string) {
    const g = await verifyGoogleIdToken(credential);
    const taken = await queryOne<UserRow>(pool, 'SELECT id FROM users WHERE (google_sub = ? OR email = ?) AND id <> ?', [g.sub, g.email, userId]);
    if (taken) throw Errors.conflict('GOOGLE_ACCOUNT_IN_USE', 'That Google account already has a player. Sign out and continue with Google instead.');
    const r = await execute(pool, 'UPDATE users SET is_guest = 0, google_sub = ?, email = ?, email_verified_at = UTC_TIMESTAMP(3) WHERE id = ? AND is_guest = 1', [g.sub, g.email, userId]);
    if (!r.affectedRows) throw Errors.conflict('NOT_A_GUEST', 'This account is already linked');
    await execute(
      pool,
      "UPDATE user_profiles SET display_name = IF(display_name LIKE 'Guest %', ?, display_name), avatar_url = IFNULL(avatar_url, ?) WHERE user_id = ?",
      [displayNameFrom(g), g.picture, userId],
    );
    return { linked: true, email: g.email };
  },

  /** Rotating refresh tokens with reuse detection (a re-used token revokes the whole family). */
  async refresh(refreshToken: string, meta: SessionMeta) {
    const s = await queryOne<RowDataPacket & { id: number; user_id: number; family_id: string; revoked_at: Date | null; expired: number }>(
      pool,
      'SELECT id, user_id, family_id, revoked_at, expires_at < UTC_TIMESTAMP(3) expired FROM user_sessions WHERE refresh_token_hash = ?',
      [sha256(refreshToken)],
    );
    if (!s) throw Errors.unauthorized('Session not found');
    if (s.revoked_at) {
      await execute(pool, "UPDATE user_sessions SET revoked_at = UTC_TIMESTAMP(3), revoked_reason = 'token_reuse' WHERE family_id = ? AND revoked_at IS NULL", [s.family_id]);
      throw Errors.unauthorized('Session revoked');
    }
    if (s.expired) throw Errors.unauthorized('Session expired');
    const u = await queryOne<UserRow>(pool, 'SELECT * FROM users WHERE id = ?', [s.user_id]);
    if (!u) throw Errors.unauthorized();
    assertActive(u);
    const rotated = await execute(pool, "UPDATE user_sessions SET revoked_at = UTC_TIMESTAMP(3), revoked_reason = 'rotated', last_used_at = UTC_TIMESTAMP(3) WHERE id = ? AND revoked_at IS NULL", [s.id]);
    if (rotated.affectedRows !== 1) throw Errors.unauthorized('Session revoked');
    return createSession(u.id, meta, s.family_id, Boolean(u.is_guest));
  },

  async logout(sessionId: number, userId: number) {
    await execute(pool, "UPDATE user_sessions SET revoked_at = UTC_TIMESTAMP(3), revoked_reason = 'logout' WHERE id = ? AND user_id = ? AND revoked_at IS NULL", [sessionId, userId]);
  },

  async listSessions(userId: number) {
    return query(pool, `SELECT id, user_agent, ip, created_at, last_used_at, expires_at FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP(3) ORDER BY id DESC`, [userId]);
  },

  async revokeSession(userId: number, sessionId: number) {
    await execute(pool, "UPDATE user_sessions SET revoked_at = UTC_TIMESTAMP(3), revoked_reason = 'user_revoked' WHERE id = ? AND user_id = ?", [sessionId, userId]);
  },

  /** Used by HTTP and socket auth: token valid + session alive + account active. */
  async authenticate(token: string) {
    const claims = verifyAccessToken(token);
    const userId = Number(claims.sub);
    const row = await queryOne<RowDataPacket & { status: UserRow['status']; status_reason: string | null; revoked_at: Date | null; revoked_reason: string | null }>(
      pool,
      'SELECT u.status, u.status_reason, s.revoked_at, s.revoked_reason FROM users u JOIN user_sessions s ON s.user_id = u.id WHERE u.id = ? AND s.id = ?',
      [userId, claims.sid],
    );
    if (!row) throw Errors.unauthorized();
    assertActive(row); // banned/suspended users get the specific reason, not a generic session error
    // A rotated session keeps its short-lived access token valid until expiry; any other revocation is immediate.
    if (row.revoked_at && row.revoked_reason !== 'rotated') throw Errors.unauthorized('Session ended. Please sign in again.');
    return { userId, sessionId: claims.sid, guest: Boolean(claims.guest) };
  },
};
