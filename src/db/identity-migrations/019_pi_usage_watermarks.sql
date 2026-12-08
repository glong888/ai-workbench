CREATE TABLE IF NOT EXISTS pi_usage_watermarks (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  usage_date TEXT NOT NULL,
  replaced_at TEXT NOT NULL,
  PRIMARY KEY (user_id, device_id, usage_date)
);
