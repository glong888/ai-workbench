-- Rebuild site_ai_usage to allow the 'skill_compare' feature in the CHECK constraint.
CREATE TABLE site_ai_usage_v20 (
  user_id INTEGER NOT NULL,
  usage_date TEXT NOT NULL,
  feature TEXT NOT NULL CHECK (feature IN ('advisor', 'extract', 'spend_review', 'news_summary', 'test', 'skill_compare')),
  calls INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, usage_date, feature)
);

INSERT INTO site_ai_usage_v20 (user_id, usage_date, feature, calls, input_tokens, output_tokens, updated_at)
SELECT user_id, usage_date, feature, calls, input_tokens, output_tokens, updated_at
FROM site_ai_usage;

DROP TABLE site_ai_usage;
ALTER TABLE site_ai_usage_v20 RENAME TO site_ai_usage;
