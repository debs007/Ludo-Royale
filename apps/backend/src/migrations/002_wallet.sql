-- Points wallet with immutable, double-entry ledger
CREATE TABLE user_wallets (
  user_id BIGINT UNSIGNED NOT NULL,
  available BIGINT NOT NULL DEFAULT 0,
  reserved BIGINT NOT NULL DEFAULT 0,
  lifetime_earned BIGINT NOT NULL DEFAULT 0,
  lifetime_spent BIGINT NOT NULL DEFAULT 0,
  version INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id),
  CONSTRAINT chk_wallet_available CHECK (available >= 0),
  CONSTRAINT chk_wallet_reserved CHECK (reserved >= 0),
  CONSTRAINT fk_wallet_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- One row per business operation. The unique key on (user, type, reference) makes every
-- financial operation idempotent at the database level: a duplicate reward, deduction or
-- refund for the same reference is rejected even if application checks are bypassed.
CREATE TABLE wallet_transactions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tx_uuid CHAR(36) NOT NULL,
  user_id BIGINT UNSIGNED NULL,
  user_key BIGINT UNSIGNED AS (IFNULL(user_id, 0)) STORED,
  type ENUM(
    'signup_bonus','daily_reward','match_entry_reserve','match_entry_release','match_entry_capture',
    'match_reward','match_commission','match_subsidy','tournament_entry','tournament_prize',
    'tournament_refund','admin_credit','admin_debit'
  ) NOT NULL,
  direction ENUM('credit','debit','reserve','release','capture','system') NOT NULL,
  amount BIGINT NOT NULL,
  available_before BIGINT NULL,
  available_after BIGINT NULL,
  reserved_before BIGINT NULL,
  reserved_after BIGINT NULL,
  reference_type VARCHAR(32) NOT NULL,
  reference_id VARCHAR(64) NOT NULL,
  match_id CHAR(36) NULL,
  tournament_id BIGINT UNSIGNED NULL,
  status ENUM('completed','reversed') NOT NULL DEFAULT 'completed',
  description VARCHAR(255) NULL,
  actor_type ENUM('system','user','admin') NOT NULL DEFAULT 'system',
  actor_id BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_tx_uuid (tx_uuid),
  UNIQUE KEY uq_tx_reference (user_key, type, reference_type, reference_id),
  KEY idx_tx_user_created (user_id, created_at),
  KEY idx_tx_match (match_id),
  KEY idx_tx_tournament (tournament_id),
  KEY idx_tx_type_created (type, created_at),
  CONSTRAINT chk_tx_amount CHECK (amount > 0),
  CONSTRAINT fk_tx_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- Double-entry lines: for every transaction SUM(debit) = SUM(credit).
-- account examples: user:42:available, user:42:reserved, system:match_pool,
-- system:commission, system:house_subsidy, system:tournament_pool, system:promotions, system:admin
CREATE TABLE wallet_ledger_entries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  transaction_id BIGINT UNSIGNED NOT NULL,
  account VARCHAR(64) NOT NULL,
  debit BIGINT NOT NULL DEFAULT 0,
  credit BIGINT NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_ledger_tx (transaction_id),
  KEY idx_ledger_account (account, created_at),
  CONSTRAINT chk_ledger_side CHECK ((debit >= 0 AND credit >= 0) AND (debit = 0 OR credit = 0)),
  CONSTRAINT fk_ledger_tx FOREIGN KEY (transaction_id) REFERENCES wallet_transactions(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE daily_reward_claims (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  claim_date DATE NOT NULL,
  streak INT UNSIGNED NOT NULL,
  amount BIGINT NOT NULL,
  transaction_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_daily_claim (user_id, claim_date),
  CONSTRAINT fk_daily_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE idempotency_keys (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  owner_type ENUM('user','admin','system') NOT NULL,
  owner_id BIGINT UNSIGNED NOT NULL,
  scope VARCHAR(64) NOT NULL,
  idem_key VARCHAR(128) NOT NULL,
  request_hash CHAR(64) NOT NULL,
  status ENUM('processing','completed','failed') NOT NULL DEFAULT 'processing',
  response_code SMALLINT UNSIGNED NULL,
  response_body JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  expires_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_idem (owner_type, owner_id, scope, idem_key),
  KEY idx_idem_expires (expires_at)
) ENGINE=InnoDB;
