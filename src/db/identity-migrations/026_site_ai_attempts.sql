-- Historical quota calls do not tell us how many requests reached the upstream client.
ALTER TABLE site_ai_usage ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE site_ai_usage ADD COLUMN retries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE site_ai_usage ADD COLUMN failed_operations INTEGER NOT NULL DEFAULT 0;
