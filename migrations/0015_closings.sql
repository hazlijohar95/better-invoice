-- What the books said in the months that were closed. SQLite runs this file too, in the tests.
CREATE TABLE closings (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- The last month in it, like 2026-11.
    through TEXT NOT NULL,
    -- All of it as JSON. It's never changed, only deleted when the months are opened again.
    document TEXT NOT NULL,
    PRIMARY KEY (user_id, through)
);

-- `changes.invoice_id` holds the month where `kind` starts with `books.`.
