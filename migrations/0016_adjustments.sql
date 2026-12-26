-- The entries that each account's owner wrote in the books. SQLite runs this file too, in the tests.
CREATE TABLE adjustments (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    -- All of it as JSON. A change is only stored over the exact text it was made from.
    document TEXT NOT NULL,
    PRIMARY KEY (user_id, id)
);

-- `changes.invoice_id` holds the adjustment's id where `kind` starts with `adjustment.`.
