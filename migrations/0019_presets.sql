-- The products, discounts and reports that each account's owner keeps to use again. SQLite runs this file too, in the tests.
CREATE TABLE presets (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    -- All of it as JSON. A change is only stored over the exact text it was made from.
    document TEXT NOT NULL,
    PRIMARY KEY (user_id, id)
);

-- `changes.invoice_id` holds the preset's id where `kind` starts with `preset.`.
