-- Allow the same user to win on multiple dates and keep daily champion history/quotes.
DROP INDEX IF EXISTS idx_daily_champions_user;
CREATE INDEX IF NOT EXISTS idx_daily_champions_user_date ON daily_champions(user_id, date DESC);
