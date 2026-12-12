-- Each provider publishes its own ranking, scoring scale and update schedule.
-- Keep the previous single-source table readable until the first good refresh.
CREATE TABLE IF NOT EXISTS ai_board_snapshots (
  category TEXT NOT NULL CHECK(category IN ('text', 'code', 'vision')),
  provider TEXT NOT NULL,
  attempted_at TEXT NOT NULL,
  checked_at TEXT,
  source_at TEXT,
  changed_at TEXT,
  last_error TEXT NOT NULL DEFAULT '',
  entries_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (category, provider)
);
