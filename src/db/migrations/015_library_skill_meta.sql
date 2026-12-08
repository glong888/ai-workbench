-- Extend library_entries with Skill category, distribution mode, prerequisites,
-- before/after demo fields, and stable curated seed metadata.
ALTER TABLE library_entries ADD COLUMN category TEXT NOT NULL DEFAULT '';
ALTER TABLE library_entries ADD COLUMN distribution TEXT NOT NULL DEFAULT 'inline';
ALTER TABLE library_entries ADD COLUMN install_cmd TEXT NOT NULL DEFAULT '';
ALTER TABLE library_entries ADD COLUMN prerequisites TEXT NOT NULL DEFAULT '';
ALTER TABLE library_entries ADD COLUMN demo_baseline TEXT NOT NULL DEFAULT '';
ALTER TABLE library_entries ADD COLUMN demo_outcome TEXT NOT NULL DEFAULT '';
ALTER TABLE library_entries ADD COLUMN demo_render_mode TEXT NOT NULL DEFAULT 'text';
ALTER TABLE library_entries ADD COLUMN demo_live INTEGER NOT NULL DEFAULT 0;
ALTER TABLE library_entries ADD COLUMN seed_key TEXT NOT NULL DEFAULT '';
ALTER TABLE library_entries ADD COLUMN source_commit TEXT NOT NULL DEFAULT '';
ALTER TABLE library_entries ADD COLUMN license_text TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS library_entries_seed_key
  ON library_entries(kind, seed_key)
  WHERE seed_key <> '';

UPDATE library_entries
SET distribution = 'link'
WHERE kind = 'skill' AND trim(body) = '' AND trim(url) <> '';
