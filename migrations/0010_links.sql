-- The secret end of the address where anyone can see an invoice, NULL while it isn't shared.
-- SQLite runs this file too, in the tests.
ALTER TABLE invoices ADD COLUMN link TEXT;
CREATE UNIQUE INDEX invoices_by_link ON invoices(link);
