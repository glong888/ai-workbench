CREATE TABLE IF NOT EXISTS dsh_connectors (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('mock', 'local')),
  token_hash TEXT UNIQUE,
  expires_at INTEGER,
  event_id TEXT,
  sampled_at TEXT,
  report_json TEXT,
  PRIMARY KEY (user_id, mode)
);

CREATE TABLE IF NOT EXISTS dsh_usage_daily (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  usage_date TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'deepseek-official',
  model TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  uncached_input_tokens INTEGER NOT NULL DEFAULT 0,
  cached_input_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_cny REAL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, device_id, usage_date, provider, model)
);

CREATE INDEX IF NOT EXISTS dsh_usage_daily_date ON dsh_usage_daily(usage_date, user_id);
CREATE INDEX IF NOT EXISTS dsh_usage_daily_user_date ON dsh_usage_daily(user_id, usage_date);
