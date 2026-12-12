-- A skipped month and the end of a recurring budget are different events.
-- Preserve earlier monthly_budgets so past bills can still be reconstructed.
CREATE TABLE budget_exclusions (
  month TEXT NOT NULL,
  currency TEXT NOT NULL,
  stop_inheritance INTEGER NOT NULL CHECK (stop_inheritance IN (0, 1)),
  PRIMARY KEY (currency, month)
);
