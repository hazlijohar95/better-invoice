# Invoice by Better-Accountant

[Invoicely](https://github.com/legions-developer/invoicely) rewritten in [Blood](https://github.com/anomalyco/blood): invoices written in the browser with a live preview, saved in the browser or to an account, and downloaded as PDF or PNG. Its vault keeps the documents that go with them.

It runs on Cloudflare: the API is Blood compiled to wasm in a Worker, and the pages and the browser app are static assets. The data is in [Neon](https://neon.com) Postgres, and the vault's files are in R2.

> Blood is pre-alpha. Think twice before trusting it with other people's data.

## Run it

You need Blood 0.0.21 or later, Node, pnpm and a wasm linker: `rust-lld` from rustup, or `wasm-ld` from LLVM (`brew install lld`).

```sh
pnpm install
cp .env.example .env    # then fill it in
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f migrations/0001_start.sql -f migrations/0002_pictures.sql -f migrations/0003_fill_pictures.sql -f migrations/0004_documents.sql -f migrations/0005_document_details.sql -f migrations/0006_events.sql -f migrations/0007_fill_events.sql -f migrations/0008_api_keys.sql -f migrations/0009_webhooks.sql -f migrations/0010_links.sql -f migrations/0011_connected_apps.sql
pnpm start              # http://localhost:3000
```

Use a Neon branch of its own for local work, so it never touches live data. A branch made from production already has the tables.

`pnpm start` serves the production build. `cf dev` works for the API, but it ignores `public/_redirects`, which the build writes, and `public/_headers`, so addresses such as `/invoices` give a 404 there.

Without the Google client the app still works, and keeps invoices and documents in the browser. Locally, R2 is a folder under `.cloudflare/`.

The browser keeps the scripts it has until the preview is restarted, so restart it after a build.

## Deploy it

1. In `cloudflare.config.ts`, set `accountId` to yours, the route under `triggers` to your domain, and the region under `placement` to your Neon project's.
2. Run the files in `migrations/` that Neon's production branch doesn't have yet, in order, with `psql -v ON_ERROR_STOP=1 -1 -f <file>`. Do this just before deploying: the API needs the new tables and columns, and `0007` drops two that the one before it still used. The vault also needs an R2 bucket named `invoicely-documents`; `pnpm cf r2 buckets create` makes one. Webhooks need a queue named `invoicely-webhooks`; `pnpm cf queues create` makes one.
3. `BASE_URL=https://your-domain pnpm run build`, then `pnpm cf deploy --secrets-file <file>`. The file holds `DATABASE_URL` for the production branch and the two Google values, and nothing else: every line of it becomes a secret. Later deploys keep the secrets and don't need the option.
4. If the domain has redirect rules, exempt the site's paths in them: redirects run before the Worker.
5. Add `https://your-domain/api/auth/callback/google` as a redirect address at Google.

After deploying over a version from before `0002_pictures.sql`, run `0003_fill_pictures.sql` once more. It picks up invoices saved between the migration and the deploy.

### If data is lost

Neon takes a snapshot of production every day at 19:00 UTC and keeps it for 14 days. It can also go back to any moment in the last day. Both are under **Backup & Restore** in its console. Restoring a snapshot gives the database a new password, so afterwards update the Worker's `DATABASE_URL` secret with the new address.

## How it fits together

| Folder | What's in it |
| --- | --- |
| `core` | The invoice: its JSON, validation, decimal totals, currencies, numbering, dashboard figures. Also what the browser and the API send each other |
| `paper` | Lays an invoice out on pages, and writes them as SVG or PDF. Reads and subsets the fonts |
| `server` | The JSON API: accounts, Google sign-in, API keys, connected apps, invoices, images, documents, webhooks, the MCP server for AI |
| `edge` | Builds `server` to wasm, with Postgres, fetch, the clock and randomness supplied by the Worker |
| `worker` | The TypeScript that Cloudflare runs. It passes requests to the wasm and carries out what it asks for |
| `site` | Writes the landing page and its sample invoices, blog, app page, 404 page and sitemap into `public/` at build time |
| `migrations` | The Postgres tables |
| `liquid` | The blood on `/blood`: a particle liquid, built to wasm. `public/app/liquid.js` draws it and `public/app/blood.js` runs the page |
| `bill` | Adds up the sample invoices on `/` and `/blood` with `core`, built to wasm. `public/app/bill.js` calls it |
| `web` | The browser app, built to wasm. Holds the state and writes the HTML |
| `public/app` | The JavaScript a wasm app can't do without: DOM updates, IndexedDB, fetch, files, pointer input |
| `tests` | Tests of the Worker, with a real Postgres, and of `documents.js` |
| `content` | Blog posts, and how to use the API, in Markdown |

The browser and the server run the same validation and totals from `core`. Each line, discount, fee and tax is rounded to what the currency can pay before it's added, so a printed invoice always adds up; taxes are on what's left after discounts and fees. The preview, the PDF and the PNG come from the same layout in `paper`, all made in the browser.

A save names itself with a random id. Sending it again, after an answer that got lost, stores it once; an edit made from an older copy is refused, and the app asks which version to keep. An invoice number can be used once per account.

Each API request is one transaction, in one round trip to Neon: it checks the session or the API key and does the work. Logos and signatures are in their own table, stored once per account however many invoices show them.

Only `/api/*` runs code. Each request gets a new wasm instance, which pauses while Neon or Google answers, so requests don't wait for each other.

`web` is a loop: `host.js` sends an event as JSON, the app answers with its HTML and a list of commands, and `host.js` carries them out. Each result comes back as another event.

The look is in `public/app/style.css`, with its colours and timings at the top, and the shared pieces are in `web/kit.blood`. The drawings on empty screens are in `web/art.blood`. ⌘K (Ctrl K) opens the search in `web/search.blood`, and ⌘S saves the open invoice. The design that new invoices start with is in `paper/standard.blood`.

What's typed is kept as a draft in the browser until it's saved, also for an invoice that goes to the account, and listed under Invoices. A draft for the account is only shown to its owner, and is deleted when they log out, after asking. A new invoice carries on from the last one: sender, currency, taxes, terms, payment information, days to pay and the next number. Clients and items are suggested from saved invoices; there's no separate list of them.

An invoice in the account can be shared: `/i/` and a random link show it to anyone, as it is at that moment, on a page of the app that loads nothing else. `Record.for_others` in `core/model.blood` decides what they don't get: the notes on its events, and what other programs keep with it. The link is a column of the invoice, so it goes when the invoice does.

The app's state has three parts: `library.blood` is what's saved, `writing.blood` the invoice being written, and `dialogs.blood` the open dialog. Only `store.blood` knows how this browser and the account are each reached.

The app's addresses are listed once, in `core/screens.blood`.

## The vault

It takes any file up to 25 MB; an account has room for 2,000 documents or 1 GB. The limits are in `core/vault.blood`. Signed in with data sync on, files go to the account; otherwise they stay in the browser, and can be moved to the account later.

A file never goes through wasm. The browser app holds what's known about a document, and `documents.js` the file. On the server, the API decides, and the Worker streams the file between the browser and R2. What a file is comes from its first bytes, not from its name, and it's always sent as a download that can't run scripts.

The same file is kept once per account, whatever it's called. The browser compares SHA-256 sums and doesn't send a file that's there; the Worker makes its own sum of what arrives, and the table refuses a second one, so two devices at once can't add it twice. A different file under a name that's taken is kept as `Bill (2).pdf`.

`viewer.js` shows a document: PDFs with [pdf.js](https://mozilla.github.io/pdf.js/), and Word, Excel and PowerPoint files with [Extend's viewers](https://www.extend.ai/ui). Both are fetched only when such a file is opened, from this site. No file is sent to anyone else.

A document is found by the words inside it. `documents.js` reads PDFs, CSV files and text files as they're added, in the browser, and stores up to 50 KB of each one's text apart from the list. The account's texts are searched by the API and this browser's by `store.js`. Scans, pictures and Office files are only found by what's written about them. Documents from before this are read when someone asks for it, by a button in the vault.

`core/reading.blood` works out from that text what kind of document it is, its date, its total and who it's from. The app only suggests these; nothing is written down until someone takes it. Where a date or a total can be read in two ways there's no suggestion.

A document can go with one invoice. It holds the invoice's id, which stays the same when the invoice moves to the account, so deleting an invoice leaves its documents in the vault.

The row in Postgres is written after the file, and deleted before it. If the Worker stops in between, a file stays in R2 that nothing points at, and nobody can reach it. Once a day the Worker deletes such files, when they're more than a day old. It deletes none if they outnumber the files that do have a document, since that means something is wrong with the database; the Worker's log then says so.

Documents kept in the browser are only as safe as the browser's storage. The app asks it not to clear them when it's short of room, and the browser may refuse.

## Check it

```sh
blood check
blood lint
blood test core      # or bill, liquid, paper, server, site, web
pnpm typecheck
pnpm test            # after a build: the Worker on Cloudflare's runtime, and the vault's files in the browser
```

## Different from the original

- Images are stored in the database, not in Cloudflare R2, and invoices keep theirs when the image is deleted. Links to images on other sites are refused.
- Nobody sets a status. What happened to an invoice is noted, such as that it was sent or that part of it was paid, and whether it's open, part paid, paid or overdue follows from that. Editing it changes none of this.
- Quotes and credit notes are written on the same form, each with numbers of its own. A quote can be turned into an invoice, which then refers to it.
- A tax can be left off a line, or be in the prices already. A line can be free or take money off.
- Theme, data sync, default details, logos and signatures are together under Settings. People can download what's saved in their browser or account as JSON, and delete either. Neon's snapshots still hold a deleted account until they expire.
- There's no analytics or error tracking, and avatars are initials: nothing about a user goes to a third party except Google at sign-in.
- Shared links show one fixed picture instead of one made per page.
- Text in PDFs isn't kerned.
- Hebrew, Arabic, Thai and Korean print, each from a font that's loaded only when an invoice needs it. A long line of Thai can end between two syllables of a word. Hindi and the other Indian scripts don't print right yet, and the editor says so.
- It has its own name and landing page, and pages start in the light theme.

Invoices, images and default details already saved in a browser by the original load as they are, except pictures that were only links to its storage. Accounts and invoices in the original's Postgres database aren't migrated: the tables are different.

The fonts in `public/fonts` are under the SIL Open Font License. OpenMono's files there are cut down to Latin, Greek, Cyrillic and common symbols, a third of their full size. Noto Sans KR's is cut down to Korean letters and converted from the project's OpenType file to TrueType outlines, the only kind `paper` reads. pdf.js is under Apache 2.0, and Extend's viewers are under MIT; the build puts their licenses beside them, in `public/app/pdf` and `public/app/office/licenses`.

## Build on it

Other programs use the same API as the app, with a key from Settings instead of a session. `content/developers.md` says how, and the site shows it at `/developers`.

A key is `bai_read_…` or `bai_write_…`. What it may do is part of its text, and only a hash of all of it is stored, so a request it isn't good for is refused without a query, and changing the text makes it no key at all. `ROUTES` in `server/api.blood` says which requests a key is good for: none that change the account or its keys. A key counts for more than a cookie that comes along with it. The Worker counts each key's requests and refuses more than 600 a minute; the number is in `cloudflare.config.ts`.

The core knows no country's rules. An invoice, and each of its lines, has `extensions`: a JSON object that holds whatever another program needs, each under a name of its own, such as `{"com.example.peppol": {"id": "9"}}`. The app checks that it's an object of at most 64 KB, never reads it, and keeps it through every edit. A copy of an invoice starts without them, but its lines keep theirs.

Each change to an invoice is noted in `changes`, in the same transaction as the change. Its number comes from the account's row in `users`, which stays locked until the transaction ends, so whoever has seen a number has seen every one below it. `GET /api/changes` lists them. A new way to change an invoice has to note it too, with `Caller.note` in `server/webhooks.blood`, before it writes anything else.

A webhook's row holds the number of the last change it took. `worker/webhooks.ts` sends the ones after that, one at a time. A message on the queue only names a webhook, so one that comes twice does no harm, and the daily job makes up for one that got lost. `next_at` in the row keeps two runs from sending to it at once, and holds the time of the next try after a failure.

An AI connects to `POST /api/mcp`, a Model Context Protocol server in `server/mcp.blood`, with the same keys. It keeps nothing between requests, and speaks version 2026-07-28 and the two before it. Its tools run the same functions as the API's routes, so every rule holds there too. `Tool.writes` says which ones a read key isn't offered. What a client may send is described twice, in the tool's schema and in the struct it's decoded to, so change both.

An AI app gets in with a key, or by asking the account's owner at `/connect`, which is OAuth 2.1 in `server/connect.blood`. No app is known by name. One that has a page about itself uses that page's address as its id, and the Worker fetches it. One that registers gets an id that holds what it said, so nothing is stored for an app until someone allows it. The screen shows the site that people are sent back to, because an app chooses its own name. The tokens are good for `/api/mcp` only. A refresh token is replaced each time it's used, and using an old one ends the connection. The screen's list of what an app may do is in `web/connect.blood`: change it when the tools change.

What happens to an invoice is sent to `POST /api/invoices/{id}/events`:

```json
{ "id": "bank-8841", "type": "paid", "day": "2026-12-20", "amount": "250.00", "note": "Bank transfer" }
```

`type` is `sent`, `paid`, `refunded`, `accepted`, `declined` or `voided`. Choose the `id` yourself: sending the same one again replaces it, so a retry never counts twice. An event that can't happen to the document, like a payment of a quote, is refused. Without an `amount`, a payment is all that's left. `DELETE /api/invoices/{id}/events/{event}` takes one back.
