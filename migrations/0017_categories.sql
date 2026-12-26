-- What the account's owner calls the categories of expenses that had another name before, as JSON, or '' for
-- none. SQLite runs this file too, in the tests.
ALTER TABLE users ADD COLUMN categories TEXT NOT NULL DEFAULT '';
