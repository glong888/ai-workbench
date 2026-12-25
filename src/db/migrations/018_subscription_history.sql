-- Preserve the initial terms for dates before the subscription was entered.
-- A same-day price change may overwrite the normal daily terms row.
ALTER TABLE subscriptions ADD COLUMN billing_start TEXT;
CREATE TABLE subscription_initial_terms (
  subscription_id INTEGER PRIMARY KEY REFERENCES subscriptions(id) ON DELETE CASCADE,
  price_minor INTEGER,
  currency TEXT NOT NULL,
  billing_cycle TEXT NOT NULL,
  auto_renew INTEGER NOT NULL,
  renew_date TEXT,
  included_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL
);
INSERT INTO subscription_initial_terms
SELECT t.subscription_id, t.price_minor, t.currency, t.billing_cycle, t.auto_renew, t.renew_date, t.included_account_id
FROM subscription_terms t JOIN subscriptions s ON s.id = t.subscription_id
WHERE t.effective_on = date(s.created_at, '+8 hours');
CREATE TRIGGER subscription_initial_terms_insert AFTER INSERT ON subscriptions BEGIN
  INSERT INTO subscription_initial_terms VALUES (NEW.id, NEW.price_minor, NEW.currency,
    NEW.billing_cycle, NEW.auto_renew, NEW.renew_date, NEW.included_account_id);
END;

-- Closed pauses are [paused_on, resumed_on). The current pause remains in archived_at.
CREATE TABLE subscription_pauses (
  subscription_id INTEGER NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  paused_on TEXT NOT NULL,
  resumed_on TEXT NOT NULL CHECK (resumed_on > paused_on),
  PRIMARY KEY (subscription_id, paused_on)
);
