-- What each account bought, with its payments. SQLite runs this file too, in the tests.
CREATE TABLE purchases (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    -- All of it as JSON. A change is only stored over the exact text it was made from, so that two at
    -- once both count.
    document TEXT NOT NULL,
    PRIMARY KEY (user_id, id)
);

-- `changes.invoice_id` holds the purchase's id where `kind` starts with `purchase.`.
