CREATE TABLE events (
    invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    act TEXT NOT NULL,
    day TEXT NOT NULL,
    amount TEXT,
    note TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (invoice_id, id)
);
CREATE INDEX events_by_user ON events(user_id, created_at);
