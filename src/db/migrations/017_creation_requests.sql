-- Per-workspace, opaque request IDs allow retry after a lost response.
ALTER TABLE accounts ADD COLUMN creation_request TEXT;
CREATE UNIQUE INDEX account_creation_request ON accounts(creation_request);
ALTER TABLE subscriptions ADD COLUMN creation_request TEXT;
CREATE UNIQUE INDEX subscription_creation_request ON subscriptions(creation_request);
ALTER TABLE cash_entries ADD COLUMN creation_request TEXT;
CREATE UNIQUE INDEX cash_creation_request ON cash_entries(creation_request);
