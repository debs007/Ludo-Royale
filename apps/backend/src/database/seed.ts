import bcrypt from 'bcryptjs';
import type { RowDataPacket } from 'mysql2/promise';
import { randomBytes } from 'node:crypto';
import { closePool, execute, pool, query, queryOne } from './pool';
import { PERMISSIONS } from '../services/admin.service';
import { computedWinnerReward } from '../matches/category.service';
import { redis } from '../redis/client';

/**
 * Idempotent seeder. Safe to run on every deploy.
 *   npm run seed            → roles, permissions, super admin, categories, bots
 *   npm run seed -- --demo  → also banners, announcement and a demo tournament
 */
const demo = process.argv.includes('--demo');

const ROLES: Record<string, string[]> = {
  'Super Admin': Object.keys(PERMISSIONS),
  Operations: ['dashboard.view', 'users.view', 'users.manage', 'bots.view', 'bots.manage', 'categories.manage', 'matches.view', 'matches.manage', 'tournaments.view', 'tournaments.manage', 'content.manage', 'reports.view'],
  Support: ['dashboard.view', 'users.view', 'matches.view', 'tournaments.view', 'reports.view'],
  Finance: ['dashboard.view', 'users.view', 'wallet.adjust', 'recharge.manage', 'reports.view', 'audit.view'],
  'Content Manager': ['dashboard.view', 'content.manage', 'tournaments.view'],
};

const ENTRY_TIERS = [10, 25, 50, 100, 250, 500, 1000, 5000, 10000];

const BOTS: [string, 'easy' | 'medium' | 'hard' | 'expert', number, 'balanced' | 'aggressive' | 'defensive' | 'racer', string][] = [
  ['Aarav K', 'medium', 55, 'balanced', 'Rolls with confidence'],
  ['Priya S', 'hard', 78, 'defensive', 'Never leaves a token exposed'],
  ['Rohit_07', 'expert', 92, 'aggressive', 'Hunts every token in range'],
  ['Sneha', 'easy', 25, 'racer', 'Races ahead, forgets to look back'],
  ['Mia D', 'easy', 18, 'balanced', 'Plays for fun'],
  ['Tara M', 'medium', 48, 'racer', 'Fast and fearless'],
  ['Raja V', 'hard', 72, 'aggressive', 'Loves a capture'],
  ['Zubin', 'hard', 70, 'defensive', 'Patient and careful'],
  ['Kiran P', 'medium', 42, 'aggressive', 'Chaotic energy'],
  ['Bholu', 'easy', 12, 'balanced', 'Still learning the rules'],
  ['Nisha R', 'expert', 96, 'balanced', 'Calculates every move'],
  ['Sultan A', 'medium', 58, 'defensive', 'Star squares are home'],
  ['Ravi_K', 'hard', 66, 'racer', 'Straight to the finish'],
  ['Pooja G', 'easy', 30, 'aggressive', 'Surprisingly bold'],
  ['Chetan', 'expert', 88, 'defensive', 'Unbreakable defence'],
  ['Gaurav N', 'medium', 50, 'balanced', 'Steady and sunny'],
  ['Bunty S', 'hard', 80, 'aggressive', 'Strikes first'],
  ['Meera J', 'easy', 22, 'defensive', 'Takes it slow'],
  ['Vikram', 'expert', 100, 'racer', 'Maximum proficiency'],
  ['Kavya M', 'medium', 45, 'racer', 'Shoots for home'],
  ['Shera', 'hard', 75, 'balanced', 'Quiet but deadly'],
  ['Tenzing', 'easy', 15, 'racer', 'Small steps, big dreams'],
  ['Manish_23', 'medium', 60, 'aggressive', 'Spicy plays'],
  ['Leela', 'expert', 90, 'balanced', 'Graceful and precise'],
];

async function seed() {
  // permissions & roles
  for (const [key, desc] of Object.entries(PERMISSIONS)) {
    await execute(pool, 'INSERT INTO admin_permissions (perm_key, description) VALUES (?,?) ON DUPLICATE KEY UPDATE description = VALUES(description)', [key, desc]);
  }
  for (const [role, perms] of Object.entries(ROLES)) {
    await execute(pool, 'INSERT INTO admin_roles (name, description, is_system) VALUES (?,?,1) ON DUPLICATE KEY UPDATE is_system = 1', [role, `${role} (built-in)`]);
    const r = await queryOne<RowDataPacket & { id: number }>(pool, 'SELECT id FROM admin_roles WHERE name = ?', [role]);
    if (role === 'Super Admin') await execute(pool, 'DELETE FROM admin_role_permissions WHERE role_id = ?', [r!.id]);
    await execute(pool, 'INSERT IGNORE INTO admin_role_permissions (role_id, permission_id) SELECT ?, id FROM admin_permissions WHERE perm_key IN (?)', [r!.id, perms]);
  }

  // super admin
  const email = (process.env.SEED_ADMIN_EMAIL ?? 'admin@ludo.local').toLowerCase();
  const exists = await queryOne(pool, 'SELECT id FROM admin_users WHERE email = ?', [email]);
  const anyAdmin = await queryOne(pool, 'SELECT id FROM admin_users LIMIT 1');
  // First deploy creates the super admin; later deploys only add one when SEED_ADMIN_EMAIL is set explicitly.
  if (!exists && (!anyAdmin || process.env.SEED_ADMIN_EMAIL)) {
    const password = process.env.SEED_ADMIN_PASSWORD ?? randomBytes(9).toString('base64url');
    const role = await queryOne<RowDataPacket & { id: number }>(pool, "SELECT id FROM admin_roles WHERE name = 'Super Admin'");
    await execute(pool, 'INSERT INTO admin_users (name, email, password_hash, role_id) VALUES (?,?,?,?)', ['Super Admin', email, await bcrypt.hash(password, 11), role!.id]);
    console.log(`\n  Super admin created → ${email} / ${password}\n  (change this password after first login)\n`);
  }

  // match categories
  const haveCategories = await queryOne<RowDataPacket & { n: number }>(pool, 'SELECT COUNT(*) n FROM match_categories');
  if (!Number(haveCategories?.n)) {
    let order = 0;
    for (const fee of ENTRY_TIERS) {
      for (const players of [2, 4] as const) {
        await execute(
          pool,
          `INSERT INTO match_categories (mode, name, entry_fee, player_count, winner_reward, commission_percent, matchmaking_timeout_seconds, bot_fill_enabled, sort_order)
           VALUES ('classic', ?, ?, ?, ?, 10, ?, 1, ?)`,
          [`${fee.toLocaleString('en-IN')} Points · ${players}P`, fee, players, computedWinnerReward(fee, players, 10), fee >= 1000 ? 60 : 30, order++],
        );
      }
    }
    // Practice tables: always free, never pay out.
    const practice: [string, number, string][] = [
      ['Practice · Easy', 2, 'easy'],
      ['Practice · Medium', 2, 'medium'],
      ['Practice · Medium 4P', 4, 'medium'],
      ['Practice · Hard', 2, 'hard'],
      ['Practice · Expert', 2, 'expert'],
      ['Practice · Expert 4P', 4, 'expert'],
    ];
    for (const [name, players, diff] of practice) {
      await execute(
        pool,
        `INSERT INTO match_categories (mode, name, entry_fee, player_count, winner_reward, commission_percent, bot_difficulty, bot_fill_enabled, sort_order)
         VALUES ('bot', ?, 0, ?, 0, 0, ?, 1, ?)`,
        [name, players, diff, order++],
      );
    }
  }

  // bots
  for (let i = 0; i < BOTS.length; i++) {
    const [name, difficulty, potency, style, description] = BOTS[i];
    const r = await execute(
      pool,
      `INSERT IGNORE INTO bots (name, avatar_url, description, difficulty, winning_potency, playing_style, status) VALUES (?,?,?,?,?,?, 'active')`,
      [name, `/avatars/avatar-${String((i % 12) + 1).padStart(2, '0')}.svg`, description, difficulty, potency, style],
    );
    if (r.insertId) await execute(pool, 'INSERT IGNORE INTO bot_statistics (bot_id) VALUES (?)', [r.insertId]);
  }

  if (demo) {
    const b = await queryOne<RowDataPacket & { n: number }>(pool, 'SELECT COUNT(*) n FROM banners');
    if (!Number(b?.n)) {
      await execute(pool, `INSERT INTO banners (title, subtitle, image_url, placement, link_type, link_value, sort_order) VALUES
        ('Weekend Royale', 'Knockout tournament · 50,000 points prize pool', '/banners/royale.svg', 'home_slider', 'screen', '/tournaments', 1),
        ('Double the Fun', '4-player tables are live — bring your friends', '/banners/four-player.svg', 'home_slider', 'screen', '/play', 2),
        ('Daily Streak', 'Claim free points every day', '/banners/daily.svg', 'home_promo', 'screen', '/', 1)`);
      await execute(pool, "INSERT INTO announcements (title, body, level) VALUES ('Welcome to Ludo Royale!', 'Claim your daily reward, then jump into a classic match or try a free practice match.', 'info')");
    }
    const t = await queryOne<RowDataPacket & { n: number }>(pool, 'SELECT COUNT(*) n FROM tournaments');
    if (!Number(t?.n)) {
      const now = Date.now();
      const r = await execute(
        pool,
        `INSERT INTO tournaments (name, banner_url, description, rules_text, entry_fee, max_participants, min_participants, registration_opens_at,
          registration_closes_at, starts_at, round_interval_minutes, check_in_seconds, bot_fill_enabled, bot_fill_difficulty, third_place_match,
          prize_pool, status, is_featured) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'registration_open', 1)`,
        [
          'Weekend Royale', '/banners/royale.svg', 'Single-elimination 1v1 knockout. Win every round to take the crown!',
          '1v1 classic rules. Join within 2 minutes of your match being called or you forfeit. Empty seats are filled with computer opponents.',
          100, 1000, 4, new Date(now - 3600_000), new Date(now + 2 * 86400_000), new Date(now + 2 * 86400_000 + 1800_000), 15, 120, 1, 'hard', 1, 50000,
        ],
      );
      await execute(pool, 'INSERT INTO tournament_prizes (tournament_id, place, amount) VALUES (?,1,30000),(?,2,15000),(?,3,5000)', [r.insertId, r.insertId, r.insertId]);
    }
  }
  await redis.del('cache:categories:classic', 'cache:categories:bot', 'cache:settings', 'cache:tournaments:list');
  const counts = await query<RowDataPacket>(
    pool,
    'SELECT (SELECT COUNT(*) FROM match_categories) categories, (SELECT COUNT(*) FROM bots) bots, (SELECT COUNT(*) FROM admin_roles) roles',
  );
  console.log('✓ seed complete', counts[0]);
}

seed()
  .then(async () => {
    await closePool();
    await redis.quit();
  })
  .catch(async (e) => {
    console.error(e);
    await closePool();
    process.exit(1);
  });
