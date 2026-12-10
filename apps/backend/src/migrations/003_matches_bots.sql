-- Bots, match categories, matchmaking, matches
CREATE TABLE bots (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(40) NOT NULL,
  -- unique among non-deleted bots only (soft-delete friendly unique index)
  name_active VARCHAR(40) AS (IF(deleted_at IS NULL, name, NULL)) STORED,
  avatar_url VARCHAR(500) NULL,
  description VARCHAR(255) NULL,
  difficulty ENUM('easy','medium','hard','expert') NOT NULL DEFAULT 'medium',
  winning_potency TINYINT UNSIGNED NOT NULL DEFAULT 50,
  playing_style ENUM('balanced','aggressive','defensive','racer') NOT NULL DEFAULT 'balanced',
  status ENUM('active','inactive') NOT NULL DEFAULT 'active',
  metadata JSON NULL,
  import_id BIGINT UNSIGNED NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_bots_name_active (name_active),
  KEY idx_bots_status_difficulty (status, difficulty),
  CONSTRAINT chk_bot_potency CHECK (winning_potency BETWEEN 10 AND 100)
) ENGINE=InnoDB;

CREATE TABLE bot_statistics (
  bot_id BIGINT UNSIGNED NOT NULL,
  games_played INT UNSIGNED NOT NULL DEFAULT 0,
  wins INT UNSIGNED NOT NULL DEFAULT 0,
  losses INT UNSIGNED NOT NULL DEFAULT 0,
  captures INT UNSIGNED NOT NULL DEFAULT 0,
  last_played_at DATETIME(3) NULL,
  PRIMARY KEY (bot_id),
  CONSTRAINT fk_botstats_bot FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE bot_imports (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  admin_id BIGINT UNSIGNED NULL,
  filename VARCHAR(255) NOT NULL,
  total_rows INT UNSIGNED NOT NULL DEFAULT 0,
  imported_rows INT UNSIGNED NOT NULL DEFAULT 0,
  failed_rows INT UNSIGNED NOT NULL DEFAULT 0,
  status ENUM('previewed','completed','failed') NOT NULL DEFAULT 'previewed',
  errors JSON NULL,
  valid_rows JSON NULL,
  failed_csv MEDIUMTEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  completed_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  KEY idx_bot_imports_created (created_at)
) ENGINE=InnoDB;

CREATE TABLE match_categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  mode ENUM('classic','bot') NOT NULL DEFAULT 'classic',
  name VARCHAR(60) NOT NULL,
  entry_fee BIGINT NOT NULL,
  player_count TINYINT UNSIGNED NOT NULL,
  winner_reward BIGINT NOT NULL,
  runner_up_reward BIGINT NOT NULL DEFAULT 0,
  commission_percent DECIMAL(5,2) NOT NULL DEFAULT 10.00,
  max_duration_seconds INT UNSIGNED NOT NULL DEFAULT 1800,
  turn_timeout_seconds SMALLINT UNSIGNED NULL,
  bot_fill_enabled TINYINT(1) NOT NULL DEFAULT 1,
  matchmaking_timeout_seconds SMALLINT UNSIGNED NOT NULL DEFAULT 30,
  min_human_players TINYINT UNSIGNED NOT NULL DEFAULT 1,
  bot_difficulty ENUM('easy','medium','hard','expert') NULL,
  rules_override JSON NULL,
  status ENUM('active','inactive') NOT NULL DEFAULT 'active',
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  KEY idx_categories_mode_status (mode, status, sort_order),
  CONSTRAINT chk_cat_players CHECK (player_count IN (2,4)),
  CONSTRAINT chk_cat_fee CHECK (entry_fee >= 0 AND winner_reward >= 0 AND runner_up_reward >= 0),
  CONSTRAINT chk_cat_minhuman CHECK (min_human_players >= 1 AND min_human_players <= player_count)
) ENGINE=InnoDB;

CREATE TABLE matches (
  id CHAR(36) NOT NULL,
  mode ENUM('classic','bot','tournament') NOT NULL,
  category_id BIGINT UNSIGNED NULL,
  tournament_match_id BIGINT UNSIGNED NULL,
  status ENUM('waiting','active','completed','cancelled','abandoned') NOT NULL DEFAULT 'waiting',
  player_count TINYINT UNSIGNED NOT NULL,
  entry_fee BIGINT NOT NULL DEFAULT 0,
  prize_pool BIGINT NOT NULL DEFAULT 0,
  rules JSON NOT NULL,
  winner_seat TINYINT UNSIGNED NULL,
  winner_user_id BIGINT UNSIGNED NULL,
  winner_bot_id BIGINT UNSIGNED NULL,
  state_version INT UNSIGNED NOT NULL DEFAULT 0,
  end_reason VARCHAR(32) NULL,
  settlement_status ENUM('pending','settled','refunded') NOT NULL DEFAULT 'pending',
  starts_at DATETIME(3) NULL,
  started_at DATETIME(3) NULL,
  ended_at DATETIME(3) NULL,
  settled_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_matches_status (status, created_at),
  KEY idx_matches_category (category_id, created_at),
  KEY idx_matches_tournament_match (tournament_match_id),
  KEY idx_matches_created (created_at),
  CONSTRAINT fk_matches_category FOREIGN KEY (category_id) REFERENCES match_categories(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE matchmaking_tickets (
  id CHAR(36) NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  category_id BIGINT UNSIGNED NOT NULL,
  status ENUM('queued','matched','cancelled','expired') NOT NULL DEFAULT 'queued',
  reserved_amount BIGINT NOT NULL DEFAULT 0,
  match_id CHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_tickets_user_status (user_id, status),
  KEY idx_tickets_category_status (category_id, status, created_at),
  CONSTRAINT fk_tickets_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_tickets_category FOREIGN KEY (category_id) REFERENCES match_categories(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE match_players (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  match_id CHAR(36) NOT NULL,
  seat TINYINT UNSIGNED NOT NULL,
  color ENUM('red','green','yellow','blue') NOT NULL,
  user_id BIGINT UNSIGNED NULL,
  bot_id BIGINT UNSIGNED NULL,
  is_bot TINYINT(1) NOT NULL DEFAULT 0,
  ticket_id CHAR(36) NULL,
  tournament_participant_id BIGINT UNSIGNED NULL,
  entry_fee BIGINT NOT NULL DEFAULT 0,
  status ENUM('joined','playing','disconnected','forfeited','finished') NOT NULL DEFAULT 'joined',
  final_rank TINYINT UNSIGNED NULL,
  reward BIGINT NOT NULL DEFAULT 0,
  captures INT UNSIGNED NOT NULL DEFAULT 0,
  tokens_finished TINYINT UNSIGNED NOT NULL DEFAULT 0,
  missed_turns SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  bot_takeover TINYINT(1) NOT NULL DEFAULT 0,
  joined_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  left_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_match_seat (match_id, seat),
  UNIQUE KEY uq_match_user (match_id, user_id),
  KEY idx_mp_user (user_id, joined_at),
  KEY idx_mp_bot (bot_id),
  CONSTRAINT fk_mp_match FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
  CONSTRAINT fk_mp_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_mp_bot FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- Append-only audit trail of every accepted game action (anti-cheat, dispute resolution)
CREATE TABLE match_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  match_id CHAR(36) NOT NULL,
  state_version INT UNSIGNED NOT NULL,
  event_index SMALLINT UNSIGNED NOT NULL,
  action_id VARCHAR(64) NULL,
  actor ENUM('user','bot','system') NOT NULL,
  seat TINYINT UNSIGNED NULL,
  event_type VARCHAR(32) NOT NULL,
  payload JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_match_event (match_id, state_version, event_index),
  KEY idx_me_action (match_id, action_id),
  CONSTRAINT fk_me_match FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE match_snapshots (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  match_id CHAR(36) NOT NULL,
  state_version INT UNSIGNED NOT NULL,
  state JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_snapshot (match_id, state_version),
  CONSTRAINT fk_ms_match FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
) ENGINE=InnoDB;
