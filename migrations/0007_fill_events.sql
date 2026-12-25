-- A payment or refund becomes an event over the whole amount. `error` and `expired` said nothing that
-- an invoice's events and due date don't, so those become open again. The columns go, since a state
-- is worked out and never stored. The day of a payment is the one it was in UTC.
INSERT INTO events(invoice_id, id, user_id, act, day, amount, note, created_at)
SELECT id, 'paid', user_id, 'paid',
    CASE WHEN paid_at IS NULL THEN '' ELSE to_char(to_timestamp(paid_at / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD') END,
    NULL, '', COALESCE(paid_at, updated_at)
FROM invoices WHERE status IN ('success', 'refunded')
ON CONFLICT (invoice_id, id) DO NOTHING;
INSERT INTO events(invoice_id, id, user_id, act, day, amount, note, created_at)
SELECT id, 'refunded', user_id, 'refunded', '', NULL, '', updated_at + 1
FROM invoices WHERE status = 'refunded'
ON CONFLICT (invoice_id, id) DO NOTHING;
ALTER TABLE invoices DROP COLUMN status;
ALTER TABLE invoices DROP COLUMN paid_at;
