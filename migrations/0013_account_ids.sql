-- PostgreSQL only. The API before this one can't add invoices or events once this has run, so deploy
-- right after it.

-- An invoice's id only has to be unique to its owner. Before, someone else's could be in the way.
ALTER TABLE events DROP CONSTRAINT events_invoice_id_fkey, DROP CONSTRAINT events_pkey;
ALTER TABLE invoices DROP CONSTRAINT invoices_pkey, ADD PRIMARY KEY (user_id, id);
ALTER TABLE events ADD PRIMARY KEY (user_id, invoice_id, id),
    ADD FOREIGN KEY (user_id, invoice_id) REFERENCES invoices(user_id, id) ON DELETE CASCADE;

-- Kept as it was sent. JSONB writes a number such as 1e131071 out in full whenever it's read, so a small
-- invoice could become many megabytes.
ALTER TABLE invoices ALTER COLUMN document TYPE JSON USING document::json;

-- Finds the pictures that no invoice shows any more, which is asked at each save.
CREATE INDEX invoices_by_logo ON invoices(user_id, logo);
CREATE INDEX invoices_by_signature ON invoices(user_id, signature);
