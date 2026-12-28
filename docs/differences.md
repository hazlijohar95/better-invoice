# Different from Invoicely

- Images are stored in the database, not in R2, and invoices keep theirs when the image is deleted. Links to images on other sites are refused.
- Nobody sets a status. What happened to an invoice is noted, such as that it was sent or that part of it was paid, and whether it's open, part paid, paid or overdue follows from that. Editing it changes none of this.
- Bills and receipts are kept too, with what's due, what was spent on what, and the document each came from.
- Expenses get their category by themselves, from what their owner chose before and a list of known vendors, without sending anything to another service. Expenses, revenue and the cost of what was sold each have a screen with their months, categories and vendors or customers.
- There are books: each invoice, expense and payment as a double entry, by month, to download as CSV. They follow from those, and an adjustment adds what doesn't, such as opening balances, payroll and depreciation. A month can be closed, after which its figures stay the same and later changes are corrections in the next one.
- There are reports: profit and loss, balance sheet and cash flow side by side for several months or years, who owes what for how long, what was sold, and what changed since the month before and because of whom. Each category, client and vendor there has a page of its own, with its twelve months and every entry behind it. The dashboard shows a month: what changed and because of whom, what's in the bank, gross income, burn, how long the money lasts and the largest categories. Each card leads to how it's worked out, and can be moved or hidden.
- The checklist has what's to be done now, and the steps for closing a month: costs without a category, bank lines that aren't in the books, and what the books point out. It also asks about what came every month and didn't this time, purchases that may be here twice, and what's still unpaid. It ticks itself off as things are done.
- Costs, invoices and adjustments can name a department and a location, and the profit and loss is shown for each, side by side or alone. A report can be saved with its settings, several of them as one, to open and print for any month.
- Products and discounts have a screen each, with what they came to so far, and fill in an invoice.
- Invoices and bills are on a board by what's next for them, or in a list.
- An invoice, an expense or a line of the bank opens in a panel beside its list, and a payment is noted in a second one next to it.
- Categories, vendors and customers are drawn as they add up over twelve months, with one of them picked out next to its year before.
- The sidebar is a narrow strip that opens when it's pointed at. One period is chosen for all screens.
- Clients and vendors have a screen each, with what they came to and what's still open.
- Bank statements come in as the CSV file of any bank. Each line is matched to the books, and what's missing on either side can be put right from there. There's no live connection to a bank.
- Quotes and credit notes are written on the same form, each with numbers of its own. A quote can be turned into an invoice, which then refers to it.
- A tax can be left off a line, or be in the prices already. A line can be free or take money off.
- Theme, data sync, default details, logos and signatures are together under Settings, and API keys, webhooks and connected apps under Connections. People can download what's saved in their browser or account as JSON, and delete either. Neon's snapshots still hold a deleted account until they expire.
- Visits are counted with Cloudflare Web Analytics, except on shared invoices. There's no error tracking, and avatars are initials: nothing else about a user goes to a third party except Google at sign-in. There's no blog.
- Shared links show one fixed picture instead of one made per page.
- Text in PDFs isn't kerned.
- Hebrew, Arabic, Thai and Korean print, each from a font that's loaded only when an invoice needs it. A long line of Thai can end between two syllables of a word. Hindi and the other Indian scripts don't print right yet, and the editor says so.
- It has its own name and landing page, and pages start in the light theme.

Invoices, images and default details that Invoicely saved in a browser load as they are, except pictures that were only links to its storage. Accounts and invoices in its Postgres database aren't migrated: the tables are different.
