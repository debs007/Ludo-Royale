-- 007: practice is free, computer opponents look like any other player, coin recharge via UPI.

-- ── Practice tables (mode 'bot') are always free and never pay out ─────────────────────────────
UPDATE match_categories SET entry_fee = 0, winner_reward = 0, runner_up_reward = 0, commission_percent = 0 WHERE mode = 'bot';

-- The two seeded "free" tables duplicate the Easy / Medium 4P ones now that every practice table is free.
UPDATE match_categories SET status = 'inactive' WHERE mode = 'bot' AND name IN ('Practice · Free', 'Practice · Free 4P');
UPDATE match_categories SET name = CASE name
    WHEN 'Easy Bots' THEN 'Practice · Easy'
    WHEN 'Medium Bots' THEN 'Practice · Medium'
    WHEN 'Medium Bots 4P' THEN 'Practice · Medium 4P'
    WHEN 'Hard Bots' THEN 'Practice · Hard'
    WHEN 'Expert Bots' THEN 'Practice · Expert'
    WHEN 'Expert Bots 4P' THEN 'Practice · Expert 4P'
    ELSE TRIM(REPLACE(REPLACE(name, 'Bots', 'Practice'), 'Bot', 'Practice'))
  END
WHERE mode = 'bot' AND name LIKE '%Bot%';

-- ── Computer opponents: ordinary names and the same avatar set players use ──────────────────────
UPDATE bots SET avatar_url = REPLACE(avatar_url, '/avatars/bot-', '/avatars/avatar-') WHERE avatar_url LIKE '/avatars/bot-%';
UPDATE bots SET name = CASE name
    WHEN 'Lucky Lion' THEN 'Aarav K'
    WHEN 'Dice Duchess' THEN 'Priya S'
    WHEN 'Captain Six' THEN 'Rohit_07'
    WHEN 'Pawn Star' THEN 'Sneha'
    WHEN 'Mango Mia' THEN 'Mia D'
    WHEN 'Turbo Tara' THEN 'Tara M'
    WHEN 'Raja Roll' THEN 'Raja V'
    WHEN 'Zen Zubin' THEN 'Zubin'
    WHEN 'Kiki Kapow' THEN 'Kiran P'
    WHEN 'Bholu Bot' THEN 'Bholu'
    WHEN 'Nova Nisha' THEN 'Nisha R'
    WHEN 'Sultan Safe' THEN 'Sultan A'
    WHEN 'Rocket Ravi' THEN 'Ravi_K'
    WHEN 'Pixie Priya' THEN 'Pooja G'
    WHEN 'Chakra Chetan' THEN 'Chetan'
    WHEN 'Golden Goa' THEN 'Gaurav N'
    WHEN 'Blitz Bunty' THEN 'Bunty S'
    WHEN 'Mellow Meera' THEN 'Meera J'
    WHEN 'Vector Vik' THEN 'Vikram'
    WHEN 'Comet Kavya' THEN 'Kavya M'
    WHEN 'Shadow Shera' THEN 'Shera'
    WHEN 'Tiny Tenzing' THEN 'Tenzing'
    WHEN 'Masala Max' THEN 'Manish_23'
    WHEN 'Lotus Leela' THEN 'Leela'
    ELSE name
  END
WHERE name IN ('Lucky Lion','Dice Duchess','Captain Six','Pawn Star','Mango Mia','Turbo Tara','Raja Roll','Zen Zubin','Kiki Kapow',
               'Bholu Bot','Nova Nisha','Sultan Safe','Rocket Ravi','Pixie Priya','Chakra Chetan','Golden Goa','Blitz Bunty',
               'Mellow Meera','Vector Vik','Comet Kavya','Shadow Shera','Tiny Tenzing','Masala Max','Lotus Leela');

UPDATE announcements SET body = REPLACE(body, 'practise against bots', 'try a free practice match') WHERE body LIKE '%practise against bots%';

-- ── Settings that no longer exist (bot takeover, guest accounts) ────────────────────────────────
DELETE FROM game_settings WHERE setting_key IN (
  'game.timeout_action', 'game.abandon_action', 'game.reconnect_grace_seconds', 'game.allow_reclaim_after_takeover',
  'auth.guest_mode_enabled', 'wallet.guest_signup_bonus'
);

-- ── Coin recharge: admin-defined packs, paid by UPI, credited after an admin verifies the UTR ───
CREATE TABLE recharge_packs (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  coins INT UNSIGNED NOT NULL,
  bonus_coins INT UNSIGNED NOT NULL DEFAULT 0,
  price_inr DECIMAL(10,2) NOT NULL,
  label VARCHAR(40) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  CONSTRAINT chk_pack_coins CHECK (coins > 0),
  CONSTRAINT chk_pack_price CHECK (price_inr > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE recharge_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  pack_id INT UNSIGNED NULL,
  -- Snapshot of the pack when the player paid (the pack may be edited later).
  coins INT UNSIGNED NOT NULL,
  bonus_coins INT UNSIGNED NOT NULL DEFAULT 0,
  price_inr DECIMAL(10,2) NOT NULL,
  upi_id VARCHAR(100) NOT NULL,
  utr VARCHAR(32) NOT NULL,
  -- A UTR can back only one open or approved request; a rejected one may be resubmitted.
  utr_active VARCHAR(32) AS (CASE WHEN status <> 'rejected' THEN utr END) STORED,
  status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  admin_id BIGINT UNSIGNED NULL,
  admin_note VARCHAR(255) NULL,
  transaction_id BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  decided_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_recharge_utr_active (utr_active),
  KEY idx_recharge_status (status, created_at),
  KEY idx_recharge_user (user_id, created_at),
  CONSTRAINT fk_recharge_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_recharge_pack FOREIGN KEY (pack_id) REFERENCES recharge_packs(id),
  CONSTRAINT fk_recharge_admin FOREIGN KEY (admin_id) REFERENCES admin_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE wallet_transactions MODIFY type ENUM(
  'signup_bonus','daily_reward','match_entry_reserve','match_entry_release','match_entry_capture',
  'match_reward','match_commission','match_subsidy','tournament_entry','tournament_prize',
  'tournament_refund','admin_credit','admin_debit','recharge'
) NOT NULL;

INSERT INTO recharge_packs (coins, bonus_coins, price_inr, label, sort_order) VALUES
  (100, 0, 10.00, NULL, 1),
  (500, 25, 49.00, NULL, 2),
  (1000, 100, 99.00, 'Popular', 3),
  (5000, 750, 449.00, 'Best value', 4);
