-- Google Sign-In replaces OTP / password accounts. Players are Google accounts or guests.
ALTER TABLE users
  ADD COLUMN google_sub VARCHAR(64) NULL AFTER email,
  ADD UNIQUE KEY uq_users_google (google_sub);

ALTER TABLE users
  DROP COLUMN password_hash,
  DROP COLUMN phone,
  DROP COLUMN phone_verified_at;

DROP TABLE IF EXISTS otp_codes;
