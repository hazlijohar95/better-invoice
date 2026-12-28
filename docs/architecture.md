# How it works

## Invoices

The browser and the server run the same validation and totals from `core`. Each line, discount, fee and tax is rounded to what the currency can pay before it's added, so a printed invoice always adds up; taxes are on what's left after discounts and fees. The preview, the PDF and the PNG come from the same layout in `paper`, all made in the browser.

A save names itself with a random id. Sending it again, after an answer that got lost, stores it once; an edit made from an older copy is refused, and the app asks which version to keep. An invoice number can be used once per account.

What's typed is kept as a draft in the browser until it's saved, also for an invoice that goes to the account, and listed under Invoices. A draft for the account is only shown to its owner, and is deleted when they log out, after asking. A new invoice carries on from the last one: sender, currency, taxes, terms, payment information, days to pay and the next number. Clients and items are suggested from saved invoices; there's no separate list of them.

An invoice in the account can be shared: `/i/` and a random link show it to anyone, as it is at that moment, on a page of the app that loads nothing else. `Record.for_others` in `core/model.blood` decides what they don't get: the notes on its events, and what other programs keep with it. The link is a column of the invoice, so it goes when the invoice does.

## Purchases

What someone buys is one record, a `Purchase` in `core/purchase.blood`, whether it came as a receipt or a bill. A receipt is one that's paid already, and a bill is one that isn't: which it is follows from its payments, as an invoice's state does, by the same `Terms` in `core/events.blood`. So nothing is entered twice. `/bills` has what's still to be paid, on a board or by when it's due. `/expenses`, `/cost-of-revenue` and `/revenue` (`web/flows.blood`) show where the money went and came from. Their figures are the books', so a closed month keeps what it said and a change to it counts as a correction in a later month. Only the list of purchases goes by the day each was made.

A line's amount is what was paid, with every tax in it. The core doesn't know which taxes can be claimed back: that's for the owner to say, on each line, and what they say is left out of the expense. Categories are the owner's own words, with a list to start from.

## Categories

`core/sorting.blood` fills in the categories, in the browser and on the server alike. A `Sorter` is learned from the purchases each time, so there's nothing to train or store, and nothing is sent anywhere. For each line it goes by, in this order: what the owner chose for that vendor before, or for its other branches; a list of known vendors and of words in English and Malay, under what the owner calls that kind of thing; and the words that everything they put in one category has in common. It only fills in what it's sure of. The rest is asked on Expenses, once for each vendor.

A category that was worked out is marked `guessed` on its line. Those teach the `Sorter` nothing, or a mistake would prove itself right, and only those change when the owner corrects another one from the same vendor. What somebody chose and what's in a closed month stay as they are.

A new name for a category is kept as a pair of names (`Names`), in `users.categories` or in this browser's default details, and applied whenever purchases and closings are read. So it counts everywhere at once without a purchase being saved again, and a closed month gets the name without a correction. Renaming to a name that's in use makes the two one.

In the account a purchase is one JSON text, with its payments. A change reads it, changes it in Blood and stores it only over the text it read, or starts again, so two devices that each note a payment both keep it. An account can have 10,000, of 4 MB together. `server/texts.blood` does this for purchases, adjustments, bank statements and presets alike, and in the browser `web/kept.blood` does the same for their lists and for moving them to the account.

A new one is filled in from its document in the vault, with the currency of the vendor's last purchase and the category the `Sorter` gives, until someone types something else. The document holds the purchase's id in the field it has for an invoice's.

## The books

`core/books.blood` turns the invoices, credit notes, purchases, payments and adjustments into double-entry postings. They're worked out each time, so there's no ledger to keep in step: correcting an invoice or a purchase corrects the books. Only closed months are stored. The screen at `/books` shows them and hands them over as CSV.

What a document has in each account follows from what it comes to, the money that moved, and what's owed. A posting is what one event changed in that, so it always balances, what's receivable is what the invoices have left, and what's payable is what the bills have left. When a sale or an expense counts, on its own date or as it's paid, is a choice between two sets of figures from the same documents.

A posting's id is the document's, or the document's and the event's, with `purchase:` before a purchase's and `adjustment:` before an adjustment's. It stays the same when either is edited, so whoever stored it knows what to replace.

Payments and refunds count in the order of their days, not the order they were noted in, both for an invoice's state and in the books. One without a day stays after the one noted before it. Charges from before there were discounts and fees all read as taxes; those that may not be one (`Rate.is_unclear`) count as sales until someone saves the invoice with what they are.

What follows from no document, such as opening balances, payroll and depreciation, is an `Adjustment` (`core/adjustment.blood`): a title, a day and lines that add up to zero, which its owner writes. It's posted as it is, the same for both ways of counting, so closing, corrections and the open format treat it like anything else. Four accounts are there only for these: assets, debts, equity and other income. The form gives the last line without an amount whatever is left, and the server only takes one that adds up. An account can have 2,000, of 1 MB together.

Closing a month (`core/closing.blood`) stores the entries of every month up to it that wasn't closed yet, for both ways of counting. `Books.keep` then shows those instead of what the rules give now. The difference between the two, for each document and currency, is a posting on the first day of the first open month, with `/correction:` and the last closed month in its id. It's worked out like any other until its own month is closed. So a closed month never changes, and all months together always say what the documents say, also when a document is deleted, moved to another day or added late. Only the last closing can be opened again.

The checklist at `/checklist` (`web/month_end.blood`) stores nothing. Each month's count is worked out from the documents, the bank lines and the books' findings, and a finding from a closed month counts in the first open one. A closed month shows what was left in it, without counting it. How far the statements reach goes by account, since one may be closed while another goes on. What only might be wrong (`core/checklist.blood`) is shown without counting, so a month can always be closed.

The browser and the account each close their own books, since another device sees only the account's. A document goes by the closings of where it is, so one that's moved to the account leaves the browser's closings behind. The server works out an account's closing itself, one document at a time to save memory, and stores it only if `last_change` is still what it was before reading. An account's closings can take 8 MB together, about 7,000 paid invoices (`MAX_CLOSED` in `server/closings.blood`).

What can't be posted, such as a payment without a day, is a `Finding`, which the screen shows with the way to put it right. Like the dashboard, the books count an invoice whether or not it was sent. Unlike it, they keep void and refunded invoices, with the entries that undo them.

### Reports

The statements (`core/statements.blood`), what's owed by how late it is (`core/aging.blood`), what changed and how long the money lasts (`core/trends.blood`) and what was sold (`core/items.blood`) are all added up from the postings, never from the documents beside them. So they agree with each other and with the books, closed months included. What was sold comes from the lines of invoices, which don't have discounts or fees, so a row of its own holds what's left between those and the sales. `server/reports.blood` gives the statements and what's owed to other programs and to AI.

## Departments and locations

A cost, an invoice and a line of an adjustment can each name a department and a location (`core/tags.blood`). There's no list of them: the names in use are the ones offered. Each amount takes them into the postings, so the profit and loss has a column for each and one for what has none, and those add up to the whole. A refund of a purchase only counts for a department when all of the purchase does. What's owned and owed isn't split. A closed month keeps the departments it was closed with, and changing only those makes no correction. They're left out of a shared invoice.

## Products, discounts and saved reports

These are `Preset`s (`core/presets.blood`), all in one table. An invoice copies what it uses and doesn't refer to it. A saved report has the query of the app's address for each of its parts, without the period, so `web/reports.blood` shows a part and a report by itself with the same code.

## Bank statements

A `BankStatement` (`core/bank.blood`) is what a bank says about one account: lines, and the balances around them. It never changes the books. `reconcile` ties each line to an entry that moved money: first where someone chose one, then one of the same amount whose client or vendor the line names, within 14 days, then the nearest of the same amount within 5 days, and then a line of another account that's the other side of a transfer. This is worked out each time, so correcting an invoice corrects its match too, and only a person's own choice is stored, in the line's `entry`.

The books have one bank account, whatever number of them there are. So `compare` adds up the accounts, on the last day that all of them have a statement for, and splits the difference into what came before the first statement, lines that aren't in the books, entries that are on no statement, those that are on another side of that day, and gaps between two statements. The parts always add up to the difference.

`core/bank_file.blood` reads the CSV file of any bank: it finds the separator, the row with the names and the columns by what's in them, and checks its reading against the balances. The import form shows the result, and whoever brings the file in can change it. Lines that another statement of the account already has are left out, so files may overlap. An account can have 1,000 statements, of 4 MB together.

## The browser app

`web` is a loop: `host.js` sends an event as JSON, the app answers with its HTML and a list of commands, and `host.js` carries them out. Each result comes back as another event.

The app's state has six parts: `library.blood` is what's saved, `writing.blood` the invoice being written, `purchases.blood` the purchase being written, `adjustments.blood` the adjustment being written, `bank.blood` the bank file being brought in, and `dialogs.blood` the open dialog. Only `store.blood` knows how this browser and the account are each reached.

The sidebar, the dock and where old addresses lead are in `web/places.blood`, and the frame around a screen in `web/shell.blood`. A screen gives a `Page`: its tabs, what's on the left and right of the row above it, and its body. What's opened from another screen or set up now and then, such as the checklist, the categories and a figure by itself, stands alone without the sidebar (`App.stands_alone`), and can have a card beside it (`aside`). A screen says nothing else about the frame. A new screen needs its address in `core/screens.blood`, a route in `web/app.blood` and, to be in the sidebar and the search, a line in `PLACES`.

There's one period for every screen, in the address as `period`: a month, a year, a run of months such as `2026-10..2026-12`, or `all` (`core/periods.blood`, `web/periods.blood`). The dashboard's cards are in `web/board.blood`. Which are shown and in what order is kept in the browser, not in the account. A card that's added later shows up at the end for everyone who has moved theirs.

The colours of the app are named once, under "The colours" at the top of `public/app/style.css`: the light theme in `:root`, the dark one in `.dark`. What follows there says what each is used for, so a new palette only changes those two lists. Messages that pop up, the Google button and the pages outside the app keep their own.

What opens beside a list is in `web/peek.blood`, and in the address as `open`. A link to it keeps the address of the whole document, which is where it leads in a new tab. Payments use the form of the dialog in `web/events.blood`, and it's only a dialog when no panel is open for the same document.

The drawings on empty screens are in `web/art.blood`. ⌘K (Ctrl K) opens the search in `web/search.blood`, and ⌘S saves the open invoice, expense or adjustment.

## The server

Static files are served without running any code. The Worker runs for `/api/*` and `/.well-known/oauth-*`, for the webhooks' queue, and once a day to clean up. Each request gets a new wasm instance, which pauses while Neon or Google answers, so requests don't wait for each other.

The session or the key is checked in the same batch as the first query, so a simple request makes one round trip to Neon. One that has to look before it changes something, such as changing part of an invoice, makes more.

Logos and signatures are in their own table, stored once per account however many invoices show them.

An account can have 10,000 invoices, and `GET /api/invoices` sends all of them at once, without their pictures. A Worker has 128 MB of memory, and reading the list takes several times its size, so an account's invoices and events can take 10 MB together. That's about 7,800 invoices of five lines. `MAX_STORED` in `server/store.blood` is the limit. Paging it would change the API and the app's search, which works on the whole list.

## The vault

It takes any file up to 25 MB; an account has room for 2,000 documents or 1 GB. The limits are in `core/vault.blood`. Signed in with data sync on, files go to the account; otherwise they stay in the browser, and can be moved to the account later.

A file never goes through wasm. The browser app holds what's known about a document, and `documents.js` the file. On the server, the API decides, and the Worker streams the file between the browser and R2. What a file is comes from its first bytes, not from its name, and it's always sent as a download that can't run scripts.

The same file is kept once per account, whatever it's called. The browser compares SHA-256 sums and doesn't send a file that's there; the Worker makes its own sum of what arrives, and the table refuses a second one, so two devices at once can't add it twice. A different file under a name that's taken is kept as `Bill (2).pdf`.

`viewer.js` shows a document: PDFs with [pdf.js](https://mozilla.github.io/pdf.js/), and Word, Excel and PowerPoint files with [Extend's viewers](https://www.extend.ai/ui). Both are fetched only when such a file is opened, from this site. No file is sent to anyone else.

A document is found by the words inside it. `documents.js` reads PDFs, CSV files and text files as they're added, in the browser, and stores up to 50 KB of each one's text apart from the list. The account's texts are searched by the API and this browser's by `store.js`. Scans, pictures and Office files are only found by what's written about them. Documents from before this are read when someone asks for it, by a button in the vault.

`core/reading.blood` works out from that text what kind of document it is, its date, its total and who it's from. The app only suggests these; nothing is written down until someone takes it. Where a date or a total can be read in two ways there's no suggestion.

A document can go with one invoice or purchase. It holds that one's id, which stays the same when it moves to the account, so deleting either leaves its documents in the vault.

The row in Postgres is written after the file, and deleted before it. If the Worker stops in between, a file stays in R2 that nothing points at, and nobody can reach it. Once a day the Worker deletes such files, when they're more than a day old. It deletes none if most accounts have more such files than others, since that means something is wrong with the database; the Worker's log then says so.

Documents kept in the browser are only as safe as the browser's storage. The app asks it not to clear them when it's short of room, and the browser may refuse.

## Other programs

Other programs use the same API as the app, with a key from Settings instead of a session. [The guide](../content/developers.md) says how, and the site shows it at `/developers`.

A key is `bai_read_…` or `bai_write_…`. What it may do is part of its text, and only a hash of all of it is stored, so a request it isn't good for is refused without a query, and changing the text makes it no key at all. `ROUTES` in `server/api.blood` says which requests a key is good for: none that change the account or its keys. A key counts for more than a cookie that comes along with it. The Worker counts each key's requests and refuses more than 600 a minute. This limit and the others are in `cloudflare.config.ts`.

The core knows no country's rules. An invoice, and each of its lines, has `extensions`: a JSON object that holds whatever another program needs, each under a name of its own, such as `{"com.example.peppol": {"id": "9"}}`. The app checks that it's an object of at most 64 KB, never reads it, and keeps it through every edit. A copy of an invoice starts without them, but its lines keep theirs.

### The books in another ledger

We write no integrations. `GET /api/entries` gives the books in one format, and whoever wants them in a ledger or a database maps ten accounts to its own. A copy is kept up to date by replacing: a program asks for what comes `after` the closed months it has, and puts that in the place of everything it had from later. So it needs no list of what was edited or deleted, and can't drift. `next` in the answer names the last closing by its month and the time it was closed, so a month that was opened and closed again is another one, and the program is told to start over (`core/entries.blood`).

`server/books.blood` works out an account's books for this, for closing, for the reports and for the AI's `read_books`. A document that can't be read refuses all of them, since leaving it out would take it out of someone's ledger.

### Changes and webhooks

Each change to an invoice or a purchase, and each closing, is noted in `changes`, in the same transaction as the change. Its number comes from the account's row in `users`, which stays locked until the transaction ends, so whoever has seen a number has seen every one below it. `GET /api/changes` lists them. `invoice_id` there holds a purchase's id where the kind starts with `purchase.`, likewise an adjustment's, a bank statement's or a preset's, and a month where it starts with `books.`. A new way to change any of them has to note it too, with `Caller.note` in `server/webhooks.blood`, before it writes anything else.

A webhook's row holds the number of the last change it took. `worker/webhooks.ts` sends the ones after that, one at a time. A message on the queue only names a webhook, so one that comes twice does no harm, and the daily job makes up for one that got lost. `next_at` in the row keeps two runs from sending to it at once, and holds the time of the next try after a failure.

### AI apps

An AI connects to `POST /api/mcp`, a Model Context Protocol server in `server/mcp.blood`, with the same keys. It keeps nothing between requests, and speaks version 2026-07-28 and the two before it. Its tools run the same functions as the API's routes, so every rule holds there too. `Tool.writes` says which ones a read key isn't offered. What a client may send is described twice, in the tool's schema and in the struct it's decoded to, so change both.

An AI app gets in with a key, or by asking the account's owner at `/connect`, which is OAuth 2.1 in `server/connect.blood`. No app is known by name. One that has a page about itself uses that page's address as its id, and the Worker fetches it. One that registers gets an id that holds what it said, so nothing is stored for an app until someone allows it. The screen shows the site that people are sent back to, because an app chooses its own name. The tokens are good for `/api/mcp` only. A refresh token is replaced each time it's used, and using an old one ends the connection. Each token has the connection's id in it, by which the Worker counts them all together: 600 requests a minute, and 20 for new tokens. Fetching an app's page, or asking Google who signs in, is counted by the address of whoever caused it, 30 times a minute. The screen's list of what an app may do is in `web/connect.blood`: change it when the tools change.

An agent without a screen, such as one in a terminal, follows [auth.md](https://workos.com/auth-md), WorkOS's protocol for agents that register themselves. `content/auth.md` tells it how, and the site shows that at `/auth.md`; `agent_auth` in the metadata says the same for programs. It gets a link and a six-digit code to show the account's owner, who logs in at `/connect` and types it. From there it's a connection like any app's. `server/agent.blood` has what differs:

- Only `service_auth` is supported. `anonymous` needs accounts without an owner, and `identity_assertion` a list of companies whose word we take for who someone is.
- What an agent asks is stored in `claims` before anyone allows it, with the email address it gave. It counts for a day, and the daily job deletes it after that. The Worker lets one address register 10 times a minute.
- A code belongs to one link and one email address, lasts 10 minutes and can be typed five times.
- The `identity_assertion` is a JWT in the protocol. Ours is a random token like the others, so disconnecting ends it at once and there's no signing key to keep. Only we ever read it.
