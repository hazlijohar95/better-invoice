-- What every invoice carries besides its document. SQLite runs this file too, in the tests.

-- An invoice's logo and signature, stored once however many invoices show them.
CREATE TABLE pictures (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    hash TEXT NOT NULL,
    url TEXT NOT NULL,
    PRIMARY KEY (user_id, hash)
);
ALTER TABLE invoices ADD COLUMN logo TEXT;
ALTER TABLE invoices ADD COLUMN signature TEXT;
-- Names the last edit, so that one made from an older copy can be refused.
ALTER TABLE invoices ADD COLUMN revision TEXT NOT NULL DEFAULT '';
-- The prefix and serial number, which a person can use once. `repeated` is 1 for invoices that
-- already shared a number before this rule; they keep it until it's changed.
ALTER TABLE invoices ADD COLUMN number TEXT;
ALTER TABLE invoices ADD COLUMN repeated BIGINT NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX invoices_by_number ON invoices(user_id, number) WHERE repeated = 0;
