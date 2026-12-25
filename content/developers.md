---
title: "Build on it"
summary: "Reach your invoices, payments and documents from another program."
---

Everything the app does with an account goes through a JSON API, and your own programs can use the same one. It knows no country's rules. What yours needs goes in `extensions`, below.

## Make a key

Log in, open [Settings, API Keys](/settings/keys), and make one for each program. A **read only** key can look at everything in the account. A **read and write** key can also add, change and delete invoices, images and documents. No key can delete the account, change its settings, or make other keys.

Send it with every request:

```sh
curl {origin}/api/invoices -H "Authorization: Bearer $KEY"
```

A key is shown once. Whoever has it can use the account, so keep it on a server and out of web pages: a browser on another site can't use it. If one gets out, delete it: it stops working at once.

Saving needs **Allow Data Sync** to be on under Settings. A key can make 600 requests a minute, and gets a `429` after that.

## Add an invoice

```sh
curl {origin}/api/invoices \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{
    "id": "order-1042",
    "revision": "1",
    "invoiceFields": {
      "companyDetails": { "name": "Kertas & Co" },
      "clientDetails": { "name": "Harbour Pine Coffee", "address": "2 Pier Road" },
      "invoiceDetails": {
        "prefix": "INV-", "serialNumber": "1042", "currency": "EUR",
        "date": "2026-12-20", "dueDate": "2027-01-19",
        "billingDetails": [{ "id": "vat", "label": "VAT", "type": "percentage", "value": "20" }]
      },
      "items": [{ "name": "Paper", "quantity": "3", "unitPrice": "19.90" }]
    }
  }'
```

Choose the `id` yourself, of up to 64 letters, digits, `-` and `_`. Sending the same `id` and `revision` again stores the invoice once, so after an answer that got lost you can simply try again. Without an `id` you get a random one, and a retry is refused because the first try has the number.

- An invoice number, which is `prefix` and `serialNumber` together, can be used once per account.
- `kind` in `invoiceDetails` is `invoice`, `quote` or `credit`.
- A rate in `billingDetails` has a `role`: `tax`, `discount` or `fee`. Its `type` is `percentage` or `fixed`.
- Amounts are text, such as `"19.90"`, so that nothing is lost to rounding. Days are `YYYY-MM-DD`.

## Read invoices

`GET /api/invoices` gives all of them, newest first, without their logos and signatures. `GET /api/invoices/{id}` gives one with both. One that can't be read is `null` in the list.

Each comes with where it stands, so you never have to add it up:

```json
"standing": { "state": "partPaid", "total": "71.64", "paid": "40.00", "refunded": "0", "left": "31.64", "day": "2026-12-22" }
```

`state` is `open`, `sent`, `overdue`, `partPaid`, `paid`, `refunded`, `accepted`, `declined`, `expired` or `void`. `day` is the last day money moved. What's overdue depends on the day, which is the one in UTC unless you add `?today=2026-12-25`. `standing` is `null` when the total is too large to calculate.

## Change an invoice

`PUT /api/invoices/{id}` replaces what's on it:

```json
{ "from": "1", "revision": "2", "invoiceFields": { } }
```

`invoiceFields` is the whole invoice. `from` is the `revision` you read, and `revision` a new name for yours. If someone changed the invoice since, you get a `409` with the code `changed`: read it again and redo your change. Without `from` yours replaces whatever is there.

`DELETE /api/invoices/{id}` deletes it for good. To keep its number on record, void it instead.

## Payments and other events

Nobody sets a status. You say what happened, and the state follows:

```sh
curl {origin}/api/invoices/order-1042/events \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{ "id": "bank-8841", "type": "paid", "day": "2026-12-22", "amount": "40.00", "note": "Bank transfer" }'
```

`type` is `sent`, `paid`, `refunded`, `accepted`, `declined` or `voided`. The same `id` again replaces the event, so a retry never counts twice. Without an `amount`, a payment is all that's left. One that can't happen, such as a payment of a quote, is refused.

`DELETE /api/invoices/{id}/events/{event}` takes one back.

## Keep your own data with it

An invoice, and each of its lines, has `extensions`: a JSON object of at most 64 KB, for whatever your program or your country needs. Put yours under a name of its own:

```json
"extensions": { "com.example.peppol": { "endpoint": "0088:7300010000001" } }
```

The app never reads it, and keeps it through every edit.

## Documents

| Request | What it does |
| --- | --- |
| `GET /api/documents` | Lists the vault |
| `GET /api/documents/search?q=paper` | The ids of the documents with these words |
| `POST /api/documents?id={id}&name={file name}` | Adds a file, sent as `application/octet-stream` with its `Content-Length`, of up to 25 MB |
| `GET /api/documents/{id}/file` | The file |
| `GET /api/documents/{id}/text` | The words in it, once they've been read |
| `PUT /api/documents` | Changes what's written about them: `{"ids": [], "edit": {"title": "", "category": "", "invoice": ""}}` |
| `POST /api/documents/delete` | Deletes them: `{"ids": []}` |

## When something goes wrong

Every refusal is JSON with a `message` for people:

```json
{ "code": "422", "message": "clientDetails.name: Enter who the invoice is for" }
```

| Status | Meaning |
| --- | --- |
| `401` | There's no key, or it doesn't work any more |
| `403` | The key can't do this, data sync is off, or the account is full |
| `404` | It isn't there, or it isn't yours |
| `409` | The number is taken, or the invoice changed since you read it |
| `413` | It's too large |
| `422` | Something in it isn't right, and `message` says what |
| `429` | Too many requests. Wait a minute |
| `5xx` | Our side. Try again with the same `id` |
