---
title: "Developer guide"
summary: "Reach your invoices, payments and documents from another program."
---

Everything the app does with an account goes through a JSON API, and your own programs can use the same one. It knows no country's rules. What yours needs goes in `extensions`, below.

## Make a key

Log in, open [Connections, API keys](/connections/keys), and make one for each program. A **read only** key can look at everything in the account. A **read and write** key can also add, change and delete invoices, images and documents. No key can delete the account, change its settings, or make other keys or webhooks.

Send it with every request:

```sh
curl {origin}/api/invoices -H "Authorization: Bearer $KEY"
```

A key is shown once. Whoever has it can use the account, so keep it on a server and out of web pages: a browser on another site can't use it. If one gets out, delete it: it stops working at once.

Saving needs **Data sync** to be on under Settings. A key can make 600 requests a minute, and gets a `429` after that. So can a connected app, with all of its tokens together.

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

Choose the `id` yourself, of up to 64 letters, digits, `-` and `_`. It only has to be unique in your account. Sending the same `id` and `revision` again stores the invoice once, so after an answer that got lost you can simply try again. A client's name, a prefix, a serial number and a tax's label can be 500 bytes each. Without an `id` you get a random one, and a retry is refused because the first try has the number.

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

`invoiceFields` is the whole invoice. `from` is the `revision` you read, and `revision` a new name for yours, up to 64 letters, digits, `-` and `_`. If someone changed the invoice since, you get a `409` with the code `changed`: read it again and redo your change. Without `from` yours replaces whatever is there. The `kind` can't change: an invoice's number and payments belong to it.

`DELETE /api/invoices/{id}` deletes it for good. To keep its number on record, void it instead.

## Payments and other events

Nobody sets a status. You say what happened, and the state follows:

```sh
curl {origin}/api/invoices/order-1042/events \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{ "id": "bank-8841", "type": "paid", "day": "2026-12-22", "amount": "40.00", "note": "Bank transfer" }'
```

`type` is `sent`, `paid`, `refunded`, `accepted`, `declined` or `voided`. The same `id` again replaces the event, so a retry never counts twice. Without an `amount`, a payment is all that's left. Payments and refunds count in the order of their days. One that can't happen, such as a payment of a quote, is refused.

`DELETE /api/invoices/{id}/events/{event}` takes one back.

## Bills and receipts

What was bought is a purchase. `PUT /api/purchases/{id}` saves one, new or changed, under an id you choose:

```sh
curl -X PUT {origin}/api/purchases/hosting-12 \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{ "purchase": { "vendor": "Acme Hosting", "number": "A-7", "date": "2026-12-01", "dueDate": "2026-12-31", "currency": "EUR", "lines": [{ "category": "Software", "amount": "121.00", "tax": "21.00" }] } }'
```

An `amount` has every tax in it. `tax` is the part that the owner can claim back, so leave it out if they can't.

Leave out the `category` unless the owner chose it. It's then worked out from what they chose before, and the line says `"guessed": true`. It stays empty when there's nothing to go by. Leave `guessed` out when you send a category that somebody chose, because one that's guessed can change when they correct another.

A line can count for a department and a location in the owner's reports, with `"department": "Sales"` and `"location": "Penang"`. An invoice has them in its `invoiceDetails`, where nobody but its owner sees them. The lines of [the books](#load-the-books-into-other-software) have them too, and leave them out where there's none. When you replace the lines of a purchase, send back what each one had.

`from` and `revision` work as they do for invoices, but `revision` goes inside `purchase`: with `from` a purchase that changed since isn't replaced.

It's a bill until it's paid. `POST /api/purchases/{id}/events` notes that, with the type `paid`, or `refunded` for money that came back, and `DELETE /api/purchases/{id}/events/{event}` takes one back. A new purchase can bring its payments along in `events`; after that a `PUT` leaves them alone.

`GET /api/purchases` lists them all and `GET /api/purchases/{id}` gives one, each with a `standing` like an invoice's. In the list, `null` stands for one that can't be read. `DELETE /api/purchases/{id}` deletes one for good.

## Load the books into other software

`GET /api/entries` gives the books: every invoice, credit note, purchase, payment and [adjustment](#adjust-the-books) as a double entry, oldest first. It asks nothing of the ledger or the database you load them into. What someone keeps only in their browser isn't in it.

```json
{
  "basis": "accrual",
  "closed": "2026-11",
  "next": "2026-11.1796125424000",
  "lastChange": 12,
  "entries": [{
    "id": "order-1042",
    "day": "2026-12-20",
    "cause": "issued",
    "title": "Invoice INV-1042",
    "about": {
      "id": "order-1042", "storage": "server", "kind": "invoice",
      "number": "INV-1042", "party": "Harbour Pine Coffee", "currency": "EUR"
    },
    "lines": [
      { "account": "receivable", "label": "", "amount": "71.64" },
      { "account": "tax", "label": "VAT", "amount": "-11.94" },
      { "account": "sales", "label": "", "amount": "-59.70" }
    ]
  }],
  "problems": []
}
```

An `amount` is a debit when it's more than zero, and otherwise a credit. The lines of an entry always add up to zero, in the `currency` of what it's `about`. Its `cause` is `issued`, `paid`, `refunded`, `voided` or `corrected`.

| `account` | What's in it |
| --- | --- |
| `bank` | Money that came in or went out |
| `receivable`, `payable` | What clients owe, and what's owed to vendors |
| `tax`, `withheld`, `claimable` | Tax charged, held back by clients, and to claim back |
| `sales`, `refunds` | Sales, and money given back on a settled invoice |
| `expenses`, `returns` | Expenses, and money back on a settled purchase |
| `income` | Money earned in other ways, such as interest |
| `assets`, `debts`, `equity` | Things that last, loans and other debts, and what belongs to the owner |

The `label` says which one: the name of the tax, the category of the expense, or the loan. The owner can rename a category, which changes its label in every month, closed ones too, and isn't in the list of changes. The amounts stay the same. The accounts in the last two rows are only used by adjustments. Give each of these an account in your ledger. Three things can be asked for:

- `?basis=cash` counts sales and expenses when they're paid. Otherwise it's `accrual`: by the date of the invoice.
- `?period=2026-11` gives one month, and `?period=2026` one year.
- `?after=` gives only what comes after the closed months you already have.

To keep a copy up to date:

1. Ask for everything, and keep `next` and `closed`.
2. When something has [changed](#what-changed), ask with `?after=` and the `next` you kept.
3. Take out every entry you have from the months after the `closed` you kept, put in the ones you got, and keep the new `next` and `closed`.

The third step replaces your open months whole, so an edit or a deletion needs nothing special, and doing it twice does no harm. Closed months aren't touched. If they were opened again you get a `409` with the code `reopened`: start again from step 1. `lastChange` is the `number` of the last change that's in the entries, to go on from with `GET /api/changes`.

An entry keeps its `id` for as long as it's there, so a ledger that can only add and replace can go by that.

`problems` lists what the owner has to put right, whatever period you ask for. With `undated`, a document or a payment has no date, and with `tooLarge` a total can't be calculated; those are left out of the entries. The others only need a look: `unclear` is a charge that may not be a tax, `paidVoid` a void invoice that was paid, `overpaid` and `paidBack` too much money, and `taxKept` a refund whose tax still counts. If a document can't be read at all you get an error instead of books with a hole in them.

## Adjust the books

Opening balances, payroll and depreciation don't follow from an invoice or a purchase. `PUT /api/adjustments/{id}` saves an entry for one of those, new or changed, under an id you choose:

```sh
curl -X PUT {origin}/api/adjustments/payroll-2026-12 \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"adjustment": {"title": "Payroll", "date": "2026-12-31", "currency": "EUR", "lines": [
    {"account": "expenses", "label": "Wages", "amount": "3000"},
    {"account": "debts", "label": "Payroll tax", "amount": "-600"},
    {"account": "bank", "amount": "-2400"}]}}'
```

An `amount` is a debit when it's more than zero, and otherwise a credit, and they have to add up to zero. Any `account` in the table above can be used. It counts on its `date`, both by invoice and by payment, and its entry has the id `adjustment:` followed by yours. To change it only if nobody else has, send the `revision` you read as `from`, beside `adjustment`: you get a `409` if it's another one by now. Every change gives it a new one, which is in the answer.

`GET /api/adjustments` lists them all and `GET /api/adjustments/{id}` gives one. In the list, `null` stands for one that can't be read. `DELETE /api/adjustments/{id}` deletes one for good.

## Read reports

`GET /api/reports/{report}` gives a report as the app shows it, from the same books, for each currency by itself:

| Report | What it has |
| --- | --- |
| `profit` | The profit and loss |
| `balance` | The balance sheet at the end of each period |
| `cash` | The cash flow |
| `owed` | What clients owe, by how many days it's late |
| `owing` | What's owed to vendors, by how many days it's late |

```sh
curl "{origin}/api/reports/profit?period=2026-12&span=3" -H "Authorization: Bearer $KEY"
```

`period` is a month or a year, such as `2026`. Without one it's all time, and `balance`, `owed` and `owing` have what there is today. `span` compares that many periods, ending with that one, up to 12; those before the first entry are left out. Of years it's 3 at most, and 12 gives each month of the year. `currency` leaves out the others. With `basis=cash` the statements count sales and expenses when they're paid. `by=department` or `by=location` gives the profit and loss of one period with a column for each, whose names are then in `periods`.

Each of the `rows` of a statement has an amount for each of its `periods`. `problems` lists what makes a report incomplete, as in the books.

## Add bank statements

`PUT /api/statements/{id}` saves what a bank says happened in one account, under an id you choose. The app shows next to it what's in the books, and what's missing on either side:

```sh
curl -X PUT {origin}/api/statements/main-2026-12 \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"statement": {"account": "Current account", "currency": "EUR", "opening": "100.00", "closing": "85.00", "lines": [
        {"day": "2026-12-01", "text": "Mill", "amount": "-20.00"},
        {"day": "2026-12-02", "text": "Orbit", "amount": "5.00"}]}}'
```

An `amount` is more than zero when money came in. `opening` and `closing` are the balances before the first line and after the last one. Leave both out if you don't know them. When the lines don't lead from one to the other, the app says how much is missing. A statement has 10,000 lines at most. A line changes nothing in the books: to note a payment, [add an event](#payments-and-other-events).

The app finds the entry for each line by itself. A line's `entry` says otherwise: the `id` of an entry in the books, or `/` for none. To change a statement only if nobody else has, send the `revision` you read as `from`, beside `statement`.

`GET /api/statements` lists them all and `GET /api/statements/{id}` gives one. In the list, `null` stands for one that can't be read. `DELETE /api/statements/{id}` deletes one for good.

## Products and discounts

`PUT /api/presets/{id}` saves a product or a discount under an id you choose, for its owner to use on invoices:

```sh
curl -X PUT {origin}/api/presets/day \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"preset": {"kind": "product", "name": "Day of work", "description": "On site", "amount": "900.00", "currency": "EUR"}}'
```

A `discount` has in `amount` what it takes off, in its `currency`, or as a percentage with `"percent": true`. An invoice that used one keeps what it had. A `report` holds the `parts` of a report that was saved in the app. To change one only if nobody else has, send the `revision` you read as `from`, beside `preset`.

`GET /api/presets` lists them all, with `null` for one that can't be read, `GET /api/presets/{id}` gives one and `DELETE /api/presets/{id}` deletes it for good.

## Close a month

Once someone has filed a month's figures or loaded them into other software, close it. Its entries in the books then stay as they are, whatever changes later:

```sh
curl -X PUT {origin}/api/closings/2026-11 -H "Authorization: Bearer $KEY"
```

This closes every month up to that one, for sales and expenses counted by invoice (`accrual`) and by payment (`cash`). The answer has the entries of the months that weren't closed yet. The same request again changes nothing. A month that isn't over can't be closed.

Invoices, purchases and adjustments can still be changed. What that does to a closed month is an entry in the first open one, with the cause `corrected`. So you never have to load a closed month twice.

`GET /api/closings` lists them all, oldest first. `DELETE /api/closings/{month}` opens the last one again.

## Share a link

`POST /api/invoices/{id}/link` lets anyone who has its link see an invoice. The answer is the invoice with its `link`, which goes at the end of the address to give to your client:

```
{origin}/i/{link}
```

They see it as it is at that moment, with whether it's paid, and can download the PDF without logging in. The notes on its events and everything in `extensions` are left out. Asking again gives the same `link`. `DELETE /api/invoices/{id}/link` stops it for good, and a new one will be different.

`GET /api/shared/{link}` gives the same as JSON, without a key.

## What changed

`GET /api/changes?after=0` lists what happened to the account's invoices, purchases, adjustments, bank statements, presets and books, oldest first, up to 100 at a time:

```json
[{ "type": "event.added", "timestamp": "2026-12-22T09:30:00Z", "data": { "number": 12, "invoiceId": "order-1042", "purchaseId": null, "adjustmentId": null, "statementId": null, "presetId": null, "month": null, "eventId": "bank-8841" } }]
```

`type` is `invoice.created`, `invoice.edited`, `invoice.deleted`, `event.added`, `event.removed`, `purchase.created`, `purchase.edited`, `purchase.deleted`, `adjustment.created`, `adjustment.edited`, `adjustment.deleted`, `statement.created`, `statement.edited`, `statement.deleted`, `preset.created`, `preset.edited`, `preset.deleted`, `books.closed` or `books.reopened`. A payment of a purchase is an edit of it, with its `eventId`. Keep the last `number` you've seen, and ask for the ones `after` it next time. Numbers only go up, but some are skipped. Changes are kept for 90 days.

A change says which invoice, purchase, adjustment, bank statement or preset to read, by its `invoiceId`, `purchaseId`, `adjustmentId`, `statementId` or `presetId`, or which `month` was closed or reopened, not what's in it, so you always read it as it is now. Nothing is sent when an invoice becomes overdue, since nobody changed it.

## Webhooks

Instead of asking, you can be told. Log in, open [Connections, Webhooks](/connections/webhooks), and enter an `https` address. Each change from then on is sent there as a `POST`, one at a time and in order. The body is one change, as above.

- **Answer with any `2xx` within 10 seconds**, and do slow work afterwards. A redirect counts as a failure.
- **After a failure** the same change is sent again, first after a minute and then less and less often. The ones after it wait. After three days without a success the webhook is turned off, and Connections says so. Turn it on again and it goes on where it stopped.
- **A change can come twice**, when your answer gets lost. It then has the same `webhook-id`.

Messages are signed as [Standard Webhooks](https://www.standardwebhooks.com) describes, and its libraries check them with the secret you got when you added the webhook. To do it yourself, take the HMAC-SHA256 of `{webhook-id}.{webhook-timestamp}.{body}`, with the part of the secret after `whsec_`, decoded from base64, as the key:

```js
import { createHmac, timingSafeEqual } from "node:crypto"

function isOurs(headers, body, secret) {
  const id = headers["webhook-id"], at = headers["webhook-timestamp"]
  const key = Buffer.from(secret.slice("whsec_".length), "base64")
  const sum = Buffer.from("v1," + createHmac("sha256", key).update(`${id}.${at}.${body}`).digest("base64"))
  const sent = Buffer.from(headers["webhook-signature"])
  return sent.length === sum.length && timingSafeEqual(sent, sum) && Math.abs(Date.now() / 1000 - at) < 300
}
```

`body` is the text exactly as it arrived.

## Connect an AI

An AI can work with your invoices and expenses through the [Model Context Protocol](https://modelcontextprotocol.io). The address is `{origin}/api/mcp`.

Most AI apps have a place in their settings to add a connector or a remote MCP server (Streamable HTTP). Give it that address, with nothing else. The app sends you here, where you choose whether it may only read or also write. Connected apps are under [Settings](/connections), where you can disconnect them.

An app that you write yourself, or one without a screen, can send an API key instead:

```sh
curl {origin}/api/mcp -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -H "MCP-Protocol-Version: 2025-11-25" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

If you make an AI app: connecting is OAuth 2.1 with PKCE, as the protocol describes it, and starts from the `WWW-Authenticate` header of a request without a token. An app says who it is with a [Client ID Metadata Document](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) or registers itself. There's nothing to ask us for first. Access lasts an hour, and renews for as long as it's used within 30 days.

An agent in a terminal, or anywhere else that people can't be sent back to, can let you type a code instead. Point it to [{origin}/auth.md](/auth.md), which tells it how.

| Tool | What it does |
| --- | --- |
| `find_invoices` | Lists invoices by words, kind, state, currency or date |
| `read_invoice` | Gives one with its events and where it stands |
| `get_figures` | What's billed, collected, outstanding, spent and still to be paid, in each currency |
| `read_books` | Gives the accounts and entries of a month, a year or all time |
| `list_products` | Lists the products and discounts to use on invoices |
| `read_report` | Gives the profit and loss, balance sheet, cash flow, or who owes what |
| `find_purchases` | Lists bills and receipts by words, state, currency or date |
| `search_documents` | Finds documents in the vault by their words |
| `create_invoice` | Saves a new one, with the next number and the sender, taxes and look of the last |
| `edit_invoice` | Changes only what it's given |
| `add_event` | Notes a payment or another event |
| `remove_event` | Takes one back |
| `save_purchase` | Saves a bill or receipt, or changes only what it's given |
| `add_payment` | Notes that a purchase was paid, or that money came back |
| `remove_payment` | Takes one back |

A **read only** key is offered just the first eight. Start with one of those if you only have questions. No tool deletes an invoice or a purchase, or sends one to anybody. An AI can be misled by what it reads, such as a document from someone else, so let it ask you before it changes anything.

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
