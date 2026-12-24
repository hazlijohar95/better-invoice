-- Moves the pictures and numbers of the invoices already stored into 0002's columns. PostgreSQL
-- only. Running it again is safe, and picks up invoices the previous version of the API added.
INSERT INTO pictures(user_id, hash, url)
SELECT DISTINCT i.user_id, encode(sha256(convert_to(v.url, 'UTF8')), 'hex'), v.url
FROM invoices i, LATERAL (VALUES (i.document #>> '{companyDetails,logo}'), (i.document #>> '{companyDetails,signature}')) v(url)
WHERE v.url IS NOT NULL
ON CONFLICT DO NOTHING;

WITH named AS (
    SELECT id, user_id, created_at, number IS NULL AS fresh,
        coalesce(number, coalesce(document #>> '{invoiceDetails,prefix}', '') || coalesce(document #>> '{invoiceDetails,serialNumber}', '')) AS number
    FROM invoices
), ranked AS (
    SELECT id, number, fresh, row_number() OVER (PARTITION BY user_id, number ORDER BY fresh, created_at, id) AS place
    FROM named
)
UPDATE invoices i SET
    number = r.number,
    repeated = CASE WHEN r.place > 1 THEN 1 ELSE 0 END,
    logo = coalesce(encode(sha256(convert_to(i.document #>> '{companyDetails,logo}', 'UTF8')), 'hex'), i.logo),
    signature = coalesce(encode(sha256(convert_to(i.document #>> '{companyDetails,signature}', 'UTF8')), 'hex'), i.signature),
    document = i.document #- '{companyDetails,logo}' #- '{companyDetails,signature}'
FROM ranked r WHERE r.id = i.id AND r.fresh;

-- A picture can't go while an invoice shows it.
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_logo, DROP CONSTRAINT IF EXISTS invoices_signature;
ALTER TABLE invoices
    ADD CONSTRAINT invoices_logo FOREIGN KEY (user_id, logo) REFERENCES pictures(user_id, hash),
    ADD CONSTRAINT invoices_signature FOREIGN KEY (user_id, signature) REFERENCES pictures(user_id, hash);
