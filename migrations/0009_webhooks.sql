-- What happened to each account's invoices, in order, and the addresses that are told about it.
-- SQLite runs this file too, in the tests.

-- The number of the account's last change. Taking the next one locks this row until the change is
-- stored, so nobody sees a number before the ones below it.
ALTER TABLE users ADD COLUMN last_change BIGINT NOT NULL DEFAULT 0;

CREATE TABLE changes (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    number BIGINT NOT NULL,
    kind TEXT NOT NULL,
    -- Not a reference: the invoice may be gone.
    invoice_id TEXT NOT NULL,
    event_id TEXT,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (user_id, number)
);
CREATE INDEX changes_by_time ON changes(created_at);

CREATE TABLE webhooks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    -- Kept as it is, since every message is signed with it.
    secret TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    -- The number of the last change it took.
    received BIGINT NOT NULL,
    sent_at BIGINT,
    -- Nothing is sent before this time: someone is sending now, or the last try failed. NULL when
    -- it's turned off.
    next_at BIGINT DEFAULT 0,
    -- Since when it hasn't taken anything, and why.
    failing_since BIGINT,
    problem TEXT NOT NULL DEFAULT ''
);
CREATE INDEX webhooks_by_user ON webhooks(user_id, created_at);
